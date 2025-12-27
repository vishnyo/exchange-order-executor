/**
 * Queue Service Module (Refactored)
 * Handles sequential processing of orders per symbol with status tracking
 *
 * This is a refactored version that uses better separation of concerns:
 * - QueueProcessor: Handles queue processing logic
 * - OrderRetryManager: Handles retry logic
 * - QueueService: Orchestrates everything
 */

import { logWithContext } from "../../infrastructure/logger/logger";
import {
  REQUEST_TIMEOUT_MS,
  QUEUE_CLEANUP_INTERVAL_MS,
  QUEUE_MAX_AGE_MS,
  ORDER_COMPLETION_CHECK_INTERVAL_MS,
  ORDER_COMPLETION_MAX_WAIT_MS,
  BYBIT_SUCCESS_CODE,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_PRICE_OFFSET,
  MAX_RETRY_ATTEMPTS,
} from "../../core/constants";
import type { QueuedRequest } from "./queue.types";
import { QueueStatus, Action, OrderType, OrderStatus } from "../../core/types";
import type { PlaceOrderParams } from "../../core/types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import type {
  IOrderStatusChecker,
  IOrderOperations,
  QueueServiceConfig,
} from "./queue.interfaces";
import { OrderRetryManager } from "./order-retry.manager";
import { QueueProcessor } from "./queue-processor";

/**
 * Queue Service for managing symbol-specific request queues
 * Also tracks pending orders (orders that are placed but not yet filled)
 */
export class QueueManager {
  private readonly config: QueueServiceConfig;
  private readonly processor: QueueProcessor;
  private readonly retryManager: OrderRetryManager;
  private orderStatusChecker?: IOrderStatusChecker;
  private orderOperations?: IOrderOperations;
  private cleanupInterval?: NodeJS.Timeout;
  private retryInterval?: NodeJS.Timeout;
  // Track symbols that are waiting for pending orders to clear, so we can wake them immediately
  private pendingOrderWaiters: Map<string, Array<() => void>> = new Map();
  // Track order numbers per symbol for sequential numbering
  private orderCounters: Map<string, number> = new Map();

  constructor(config?: Partial<QueueServiceConfig>) {
    // Merge config with defaults
    this.config = {
      requestTimeoutMs: config?.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
      queueCleanupIntervalMs:
        config?.queueCleanupIntervalMs ?? QUEUE_CLEANUP_INTERVAL_MS,
      queueMaxAgeMs: config?.queueMaxAgeMs ?? QUEUE_MAX_AGE_MS,
      orderCompletionCheckIntervalMs:
        config?.orderCompletionCheckIntervalMs ??
        ORDER_COMPLETION_CHECK_INTERVAL_MS,
      orderCompletionMaxWaitMs:
        config?.orderCompletionMaxWaitMs ?? ORDER_COMPLETION_MAX_WAIT_MS,
      defaultRetryDelayMs:
        config?.defaultRetryDelayMs ?? DEFAULT_RETRY_DELAY_MS,
      defaultPriceOffset: config?.defaultPriceOffset ?? DEFAULT_PRICE_OFFSET,
      maxRetryAttempts: config?.maxRetryAttempts ?? MAX_RETRY_ATTEMPTS,
      successCode: config?.successCode ?? BYBIT_SUCCESS_CODE,
    };

    // Initialize processor and retry manager
    this.processor = new QueueProcessor({
      requestTimeoutMs: this.config.requestTimeoutMs,
      queueMaxAgeMs: this.config.queueMaxAgeMs,
    });

    this.retryManager = new OrderRetryManager({
      defaultRetryDelayMs: this.config.defaultRetryDelayMs,
      defaultPriceOffset: this.config.defaultPriceOffset,
      successCode: this.config.successCode,
    });

    // Start periodic cleanup and retry
    this.startPeriodicTasks();
  }

  /**
   * Start periodic cleanup and retry tasks
   */
  private startPeriodicTasks(): void {
    // Cleanup old queues periodically (только для старых completed/failed запросов)
    this.cleanupInterval = setInterval(() => {
      this.processor.cleanupAllOldQueues();
    }, this.config.queueCleanupIntervalMs);

    // Periodically check and retry all unfilled orders
    // WebSocket events are handled via Event Bus, but we still need periodic retries
    // for limit orders (to adjust prices) and as fallback
    const retryInterval = this.config.orderCompletionCheckIntervalMs;

    this.retryInterval = setInterval(() => {
      this.retryAllUnfilledOrders().catch((error) => {
        logWithContext(LogLevel.Error, "Error in retryAllUnfilledOrders", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, retryInterval);
  }

  /**
   * Stop periodic tasks (useful for testing or cleanup)
   */
  stop(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = undefined;
    }
    if (this.retryInterval) {
      clearInterval(this.retryInterval);
      this.retryInterval = undefined;
    }
  }

  /**
   * Set the order status checker (dependency injection)
   */
  setOrderStatusChecker(checker: IOrderStatusChecker): void {
    this.orderStatusChecker = checker;
    this.retryManager.setOrderStatusChecker(checker);
  }

  /**
   * Set order operations (dependency injection)
   */
  setOrderOperations(operations: IOrderOperations): void {
    // Always use current market price from API (no caching)
    // This ensures orders are placed at current market conditions
    this.orderOperations = operations;
    this.retryManager.setOrderOperations(operations);
  }

  // WebSocket updates are handled via Event Bus - no direct service needed

  /**
   * Process webhook requests for a symbol sequentially
   */
  async processSymbolRequest<T>(
    symbol: string,
    handler: () => Promise<T>,
    action?: string
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queuedRequest: QueuedRequest = {
        resolve: resolve as (value: unknown) => void,
        reject,
        handler: handler as () => Promise<unknown>,
        timestamp: Date.now(),
        status: QueueStatus.Pending,
        action,
      };

      this.processor.enqueue(symbol, queuedRequest);
      logWithContext(LogLevel.Info, "Order added to queue", {
        symbol,
        action,
        queuePosition: this.processor.getQueue(symbol).length,
        status: QueueStatus.Pending,
      });

      this.processNextInQueue(symbol);
    });
  }

  /**
   * Queue an order request (non-blocking)
   */
  queueOrderRequest(
    symbol: string,
    handler: () => Promise<unknown>,
    action?: string
  ): void {
    const queuedRequest: QueuedRequest = {
      resolve: () => {}, // No-op for non-blocking
      reject: (error) => {
        logWithContext(
          LogLevel.Error,
          "Error processing queued order request",
          {
            symbol,
            action,
            error: error instanceof Error ? error.message : String(error),
          }
        );
      },
      handler,
      timestamp: Date.now(),
      status: QueueStatus.Pending,
      action,
    };

    this.processor.enqueue(symbol, queuedRequest);
    logWithContext(LogLevel.Info, "Order request queued (non-blocking)", {
      symbol,
      action,
      queuePosition: this.processor.getQueue(symbol).length,
      status: QueueStatus.Pending,
      note: "Order will be placed sequentially after previous orders are filled",
    });

    this.processNextInQueue(symbol);
  }

  /**
   * Process the next request in the queue for a symbol
   */
  private async processNextInQueue(symbol: string): Promise<void> {
    await this.processor.processNext(symbol, () => {
      this.processNextInQueue(symbol);
    });
  }

  /**
   * Track an order after placement
   */
  trackOrder(
    symbol: string,
    action: string,
    orderId: string,
    orderSide: Action,
    orderParams?: PlaceOrderParams
  ): void {
    // Get or increment order counter for this symbol
    const currentCount = this.orderCounters.get(symbol) || 0;
    const orderNumber = currentCount + 1;
    this.orderCounters.set(symbol, orderNumber);

    this.processor.updateRequest(
      symbol,
      (req) => req.status === QueueStatus.Processing && req.action === action,
      (req) => {
        req.orderId = orderId;
        req.orderIds = [orderId]; // Initialize order IDs history
        req.orderSide = orderSide;
        // Don't overwrite orderFilled if it's already true (race condition protection)
        // This handles the case where WebSocket fill event arrives before trackOrder is called
        if (req.orderFilled !== true) {
          req.orderFilled = false;
        }
        req.orderParams = orderParams;
        req.orderNumber = orderNumber; // Assign sequential order number
      }
    );

    // After tracking, check if order was already filled (race condition: WebSocket might have filled it already)
    // This handles orders that close positions and fill instantly
    const trackedRequest = this.processor.findRequest(
      symbol,
      (req) => req.orderId === orderId
    );

    if (trackedRequest && !trackedRequest.orderFilled) {
      // Check if order is already filled (might have filled instantly, e.g., closing a position)
      // This is a safety check - the order might have been filled via WebSocket before tracking
      if (this.orderStatusChecker) {
        // Use setImmediate to avoid blocking, but check asynchronously
        setImmediate(async () => {
          try {
            const orderStatus = await this.orderStatusChecker!.checkOrderStatus(
              orderId,
              symbol,
              orderParams?.orderType
            );
            if (orderStatus.filled) {
              // Order was already filled - mark it as filled
              this.markOrderFilled(symbol, orderId, orderStatus.filledPrice);
            }
          } catch (error) {
            // Non-critical - if check fails, order will be checked later via normal flow
          }
        });
      }
    }

    // WebSocket updates are handled via Event Bus in index.ts
    // LimitOrderExecutor processes events and updates state machine
    // QueueManager receives updates through lifecycle events
  }

  /**
   * Mark an order as filled
   * @param symbol - Trading symbol
   * @param orderId - Order ID
   * @param filledPrice - Optional filled price (from WebSocket avgPrice) to pass to next order
   * @returns true if order was actually marked as filled (not already filled), false otherwise
   */
  markOrderFilled(
    symbol: string,
    orderId: string,
    filledPrice?: number
  ): boolean {
    // First check if order is already marked as filled to prevent duplicate processing
    const existingRequest = this.processor.findRequest(
      symbol,
      (req) =>
        (req.orderId === orderId || req.orderIds?.includes(orderId) || false) &&
        req.orderFilled === true
    );

    if (existingRequest) {
      return false;
    }

    // Find request by current orderId or any orderId in history (for retry)
    let orderNumber: number | undefined;
    const updated = this.processor.updateRequest(
      symbol,
      (req) =>
        req.orderId === orderId || req.orderIds?.includes(orderId) || false,
      (req) => {
        req.orderFilled = true;
        orderNumber = req.orderNumber; // Capture order number before update
      }
    );

    if (updated) {
      this.retryManager.clearRetryTracking(orderId);

      logWithContext(
        LogLevel.Info,
        "✅ Order #" + (orderNumber || "?") + " filled",
        {
          symbol,
          orderId,
          orderNumber: orderNumber !== undefined ? orderNumber : undefined,
          filledPrice: filledPrice?.toFixed(2),
        }
      );

      // Wake up any waiters that are waiting for pending orders to clear
      // This must happen BEFORE processNextInQueue to ensure waiters see the updated state
      this.wakePendingOrderWaiters(symbol);

      // Immediately trigger processing of next order
      // Use setImmediate to ensure markOrderFilled completes first, then process next
      // This ensures the orderFilled flag is set before the next handler checks hasPendingOrders
      setImmediate(() => {
        // Double-check that we're not already processing (to avoid race conditions)
        // But still try to process next even if something is processing, as the current
        // handler might be waiting and will complete soon
        this.processNextInQueue(symbol).catch((error) => {
          logWithContext(
            LogLevel.Warn,
            "Error processing next order after fill",
            {
              symbol,
              orderId,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        });
      });
      return true;
    }

    return false;
  }

  /**
   * Mark an order as canceled
   */
  markOrderCanceled(symbol: string, orderId: string): void {
    // Find request by current orderId or any orderId in history
    // BUT: if orderId is in history but not current, it might be from retry - check if retry is in progress
    const updated = this.processor.updateRequest(
      symbol,
      (req) => {
        // Only mark as canceled if it's the current orderId
        // If it's an old orderId from retry, ignore (retry handles cancellation)
        return req.orderId === orderId;
      },
      (req) => {
        req.orderFilled = true; // Mark as "filled" from queue perspective
      }
    );

    if (updated) {
      this.retryManager.clearRetryTracking(orderId);
      logWithContext(
        LogLevel.Info,
        "Order marked as canceled/cleared in queue",
        {
          symbol,
          orderId,
          note: "Order was canceled externally, allowing next order to proceed",
        }
      );

      // Wake up any waiters that are waiting for pending orders to clear
      this.wakePendingOrderWaiters(symbol);

      // Immediately trigger processing of next order
      setImmediate(() => this.processNextInQueue(symbol));
    }
  }

  /**
   * Wake up any waiters that are waiting for pending orders to clear for this symbol
   */
  private wakePendingOrderWaiters(symbol: string): void {
    const waiters = this.pendingOrderWaiters.get(symbol);
    if (waiters && waiters.length > 0) {
      // Wake all waiters (they will check hasPendingOrders and continue if cleared)
      // Use setImmediate to ensure orderFilled flag is set before waiters check
      setImmediate(() => {
        waiters.forEach((wake) => {
          try {
            wake();
          } catch (error) {
            logWithContext(LogLevel.Warn, "Error waking pending order waiter", {
              symbol,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        });
        this.pendingOrderWaiters.delete(symbol);
      });
    }
  }

  /**
   * Check if an order is marked as filled
   */
  isOrderFilled(symbol: string, orderId: string): boolean {
    const request = this.processor.findRequest(
      symbol,
      (req) =>
        req.orderId === orderId || req.orderIds?.includes(orderId) || false
    );
    return request?.orderFilled === true;
  }

  /**
   * Check if there are pending (unfilled) orders for a symbol
   * @param skipApiCheck - If true, skip API check for faster response (use when order was just filled)
   *                       NOTE: We still check exchange orders when queue is empty to detect manual orders
   */
  async hasPendingOrders(
    symbol: string,
    skipApiCheck: boolean = false
  ): Promise<boolean> {
    const queue = this.processor.getQueue(symbol);
    // Check both Processing and Completed status - Processing orders are also pending
    const unfilledOrders = queue.filter(
      (req) =>
        req.orderId &&
        req.orderFilled === false &&
        (req.status === QueueStatus.Completed ||
          req.status === QueueStatus.Processing)
    );

    if (unfilledOrders.length === 0) {
      // IMPORTANT: Always check exchange orders when queue is empty, even if skipApiCheck is true
      // This is critical to detect manual orders placed outside the bot (e.g., on Bybit UI)
      // Without this check, a manual BUY order would be missed, and a webhook SELL order
      // would be placed immediately, potentially creating position conflicts
      if (this.orderStatusChecker) {
        try {
          const openOrdersResult =
            await this.orderStatusChecker.checkOpenOrders(symbol);
          if (
            openOrdersResult &&
            openOrdersResult.retCode === this.config.successCode
          ) {
            const orderList = openOrdersResult.result?.list || [];
            if (orderList.length > 0) {
              logWithContext(
                LogLevel.Info,
                "Found open orders on exchange (may include manual orders)",
                {
                  symbol,
                  openOrderCount: orderList.length,
                  note: "These orders may have been placed manually on Bybit",
                }
              );
              return true;
            }
          }
        } catch (error) {
          logWithContext(LogLevel.Warn, "Failed to check open orders", {
            symbol,
            error: error instanceof Error ? error.message : String(error),
            note: "Proceeding with order placement, but manual orders may exist",
          });
          // If API check fails and skipApiCheck is true, assume no orders (optimization)
          // This is safe because the error is logged and user is aware
          if (skipApiCheck) {
            return false;
          }
        }
      }

      // No tracked orders and no exchange orders found
      return false;
    }

    // Verify orders are still open (not canceled externally)
    if (this.orderStatusChecker) {
      try {
        const openOrdersResult =
          await this.orderStatusChecker.checkOpenOrders(symbol);
        if (
          openOrdersResult &&
          openOrdersResult.retCode === this.config.successCode
        ) {
          const orderList = (openOrdersResult.result?.list || []) as Array<{
            orderId?: string;
            orderStatus?: string;
          }>;
          const openOrderIds = new Set(
            orderList.map((order) => order.orderId).filter(Boolean)
          );

          // Check if any tracked orders are no longer open
          for (const request of unfilledOrders) {
            if (request.orderId && !openOrderIds.has(request.orderId)) {
              // Order not in open orders - check status
              try {
                // Pass orderType to help detect orders that close positions
                const orderStatus =
                  await this.orderStatusChecker.checkOrderStatus(
                    request.orderId,
                    symbol,
                    request.orderParams?.orderType
                  );

                // Check if order is filled (including orders that close positions)
                if (orderStatus.filled) {
                  // Order was filled - mark as filled
                  const filledPrice = orderStatus.filledPrice;
                  this.markOrderFilled(symbol, request.orderId, filledPrice);
                  logWithContext(
                    LogLevel.Info,
                    "Detected filled order (may have closed position)",
                    {
                      symbol,
                      orderId: request.orderId,
                      status: orderStatus.orderStatus,
                      filledPrice: filledPrice?.toFixed(2),
                      note: "Order was filled, possibly closing a position",
                    }
                  );
                } else if (
                  orderStatus.orderStatus === "Cancelled" ||
                  orderStatus.orderStatus === "Rejected" ||
                  orderStatus.orderStatus === "Canceled"
                ) {
                  // Order was canceled externally - mark as cleared
                  this.markOrderCanceled(symbol, request.orderId);
                  logWithContext(
                    LogLevel.Info,
                    "Detected externally canceled order",
                    {
                      symbol,
                      orderId: request.orderId,
                      status: orderStatus.orderStatus,
                      note: "Order was canceled on Bybit, clearing from queue",
                    }
                  );
                }
              } catch (error) {
                // If we can't check status, assume it's still pending
                logWithContext(
                  LogLevel.Debug,
                  "Could not verify order status",
                  {
                    symbol,
                    orderId: request.orderId,
                    error:
                      error instanceof Error ? error.message : String(error),
                  }
                );
              }
            }
          }

          // Re-check after potential updates
          const stillUnfilled = queue.filter(
            (req) =>
              req.orderId &&
              req.orderFilled === false &&
              (req.status === QueueStatus.Completed ||
                req.status === QueueStatus.Processing)
          );
          return stillUnfilled.length > 0;
        }
      } catch (error) {
        logWithContext(LogLevel.Warn, "Failed to check open orders", {
          symbol,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return true;
  }

  /**
   * Wait for pending orders to be cleared (filled or canceled)
   */
  async waitForPendingOrdersCleared(
    symbol: string,
    timeoutMs: number
  ): Promise<boolean> {
    if (!this.orderStatusChecker) {
      logWithContext(
        LogLevel.Warn,
        "Order status checker not set, cannot wait for pending orders",
        { symbol }
      );
      return false;
    }

    const startTime = Date.now();
    // Use wake-up mechanism for instant notification via Event Bus
    // Fallback to polling if needed
    const checkInterval = this.config.orderCompletionCheckIntervalMs * 10; // Fallback interval

    // Create a promise that will be resolved when pending orders are cleared
    let wakeUpResolver: (() => void) | null = null;
    const wakeUpPromise = new Promise<void>((resolve) => {
      wakeUpResolver = resolve;
    });

    // Register as a waiter for this symbol (Event Bus will wake up)
    if (wakeUpResolver) {
      if (!this.pendingOrderWaiters.has(symbol)) {
        this.pendingOrderWaiters.set(symbol, []);
      }
      this.pendingOrderWaiters.get(symbol)!.push(wakeUpResolver);
    }

    while (Date.now() - startTime < timeoutMs) {
      // Check immediately (use skipApiCheck=true for faster response after fill)
      const hasPending = await this.hasPendingOrders(symbol, true);
      if (!hasPending) {
        // Clean up waiter
        if (wakeUpResolver) {
          const waiters = this.pendingOrderWaiters.get(symbol);
          if (waiters) {
            const index = waiters.indexOf(wakeUpResolver);
            if (index > -1) {
              waiters.splice(index, 1);
            }
            if (waiters.length === 0) {
              this.pendingOrderWaiters.delete(symbol);
            }
          }
        }

        logWithContext(LogLevel.Info, "All pending orders cleared", {
          symbol,
          waitTime: Date.now() - startTime,
          method: "Event Bus (instant) or REST API polling",
        });
        return true;
      }

      // Wait for either wake-up (Event Bus) or timeout (fallback/polling)
      // Use shorter interval for faster response when order is filled
      const waitInterval = Math.min(checkInterval, 100); // Check at least every 100ms
      await Promise.race([
        wakeUpPromise,
        new Promise((resolve) => setTimeout(resolve, waitInterval)),
      ]);

      // Retry unfilled orders
      const queue = this.processor.getQueue(symbol);
      const unfilledOrders = queue.filter(
        (req) =>
          req.orderId &&
          req.orderFilled === false &&
          (req.status === QueueStatus.Completed ||
            req.status === QueueStatus.Processing) &&
          req.orderParams
      );

      for (const request of unfilledOrders) {
        if (!request.orderId || !request.orderParams) continue;

        // Skip if order was already marked as filled (race condition protection)
        if (request.orderFilled === true) continue;

        try {
          // Check if order is filled
          // Pass orderType to help interpret "not found" status
          // Market orders that are not found are likely filled (they execute immediately)
          const orderStatus = await this.orderStatusChecker.checkOrderStatus(
            request.orderId,
            symbol,
            request.orderParams?.orderType
          );

          if (orderStatus.filled) {
            const filledPrice = orderStatus.filledPrice;
            const wasMarked = this.markOrderFilled(
              symbol,
              request.orderId,
              filledPrice
            );
            if (wasMarked) {
              logWithContext(LogLevel.Info, "Pending order filled and marked", {
                symbol,
                orderId: request.orderId,
                side: request.orderSide,
                filledPrice: filledPrice?.toFixed(2),
              });

              // Immediately re-check if all pending orders are cleared
              // This allows us to exit early instead of waiting for the next interval
              const hasPending = await this.hasPendingOrders(symbol, true);
              if (!hasPending) {
                // Clean up waiter
                if (wakeUpResolver) {
                  const waiters = this.pendingOrderWaiters.get(symbol);
                  if (waiters) {
                    const index = waiters.indexOf(wakeUpResolver);
                    if (index > -1) {
                      waiters.splice(index, 1);
                    }
                    if (waiters.length === 0) {
                      this.pendingOrderWaiters.delete(symbol);
                    }
                  }
                }

                logWithContext(LogLevel.Info, "All pending orders cleared", {
                  symbol,
                  waitTime: Date.now() - startTime,
                  method: "Order filled and checked",
                });
                return true;
              }
            }
            break;
          }

          // Try to retry if it's a limit order
          if (
            request.orderParams.orderType === OrderType.Limit &&
            request.orderParams.price &&
            this.retryManager.canRetryOrder(request) &&
            this.retryManager.canRetryNow(
              request.orderId,
              request.orderParams.limitOrderRetry?.checkDelayMs
            )
          ) {
            await this.retryManager.retryOrder(
              symbol,
              request.orderId,
              request.orderParams,
              (newOrderId) => {
                this.processor.updateRequest(
                  symbol,
                  (req) => req.orderId === request.orderId,
                  (req) => {
                    // Update orderId and add to history for retry tracking
                    const oldOrderId = req.orderId;
                    req.orderId = newOrderId;
                    if (!req.orderIds) {
                      req.orderIds = oldOrderId ? [oldOrderId] : [];
                    }
                    if (oldOrderId && !req.orderIds.includes(oldOrderId)) {
                      req.orderIds.push(oldOrderId);
                    }
                    if (!req.orderIds.includes(newOrderId)) {
                      req.orderIds.push(newOrderId);
                    }
                  }
                );
              },
              (sym, oid, filledPrice) =>
                this.markOrderFilled(sym, oid, filledPrice),
              (sym, oid) => this.markOrderCanceled(sym, oid)
            );
          }
        } catch (error) {
          logWithContext(
            LogLevel.Debug,
            "Could not check/retry pending order",
            {
              symbol,
              orderId: request.orderId,
              error: error instanceof Error ? error.message : String(error),
            }
          );
        }
      }

      // Wait before checking again
      await new Promise((resolve) => setTimeout(resolve, checkInterval));
    }

    const queue = this.processor.getQueue(symbol);
    const remainingUnfilled = queue.filter(
      (req) =>
        req.orderId &&
        req.orderFilled === false &&
        (req.status === QueueStatus.Completed ||
          req.status === QueueStatus.Processing)
    ).length;

    logWithContext(
      LogLevel.Warn,
      "Timeout waiting for pending orders to clear",
      {
        symbol,
        timeout: timeoutMs,
        remainingPending: remainingUnfilled,
      }
    );
    return false;
  }

  /**
   * Retry all unfilled orders across all symbols
   */
  private async retryAllUnfilledOrders(): Promise<void> {
    if (!this.orderOperations || !this.orderStatusChecker) {
      return;
    }

    const unfilledOrders = this.processor.getAllUnfilledOrders();

    for (const { symbol, request } of unfilledOrders) {
      if (!request.orderId || !request.orderParams) continue;

      try {
        // Event Bus handles fill detection via WebSocket
        // Use REST API as fallback to check order status
        // Pass orderType to help interpret "not found" status
        const orderStatus = await this.orderStatusChecker.checkOrderStatus(
          request.orderId,
          symbol,
          request.orderParams?.orderType
        );
        if (orderStatus.filled) {
          const filledPrice = orderStatus.filledPrice;
          this.markOrderFilled(symbol, request.orderId, filledPrice);
          continue;
        }

        // Check if we can retry this order
        if (
          !this.retryManager.canRetryOrder(request) ||
          !this.retryManager.canRetryNow(
            request.orderId,
            request.orderParams.limitOrderRetry?.checkDelayMs
          )
        ) {
          continue;
        }

        // Retry the order
        await this.retryManager.retryOrder(
          symbol,
          request.orderId,
          request.orderParams,
          (newOrderId) => {
            this.processor.updateRequest(
              symbol,
              (req) => req.orderId === request.orderId,
              (req) => {
                req.orderId = newOrderId;
              }
            );
          },
          (sym, oid) => this.markOrderFilled(sym, oid),
          (sym, oid) => this.markOrderCanceled(sym, oid)
        );
      } catch (error) {
        // Error retrying - will retry on next cycle
      }
    }
  }

  /**
   * Get queue status for a symbol
   */
  getQueueStatus(symbol: string): {
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
  } {
    return this.processor.getQueueStatus(symbol);
  }
}

// Export singleton instance
export const queueManager = new QueueManager();
