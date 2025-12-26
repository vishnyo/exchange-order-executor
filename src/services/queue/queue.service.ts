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
import { QueueStatus, OrderSide, OrderType } from "../../core/types";
import type { PlaceOrderParams } from "../../core/types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import type { OrderStatusResponse } from "../../clients/bybit-rest/bybit.types";
import type {
  WebSocketService,
  OrderUpdateEvent,
} from "../../clients/bybit-websocket/bybit.websocket.client";
import type {
  IOrderStatusChecker,
  IOrderOperations,
  IWebSocketService,
  QueueServiceConfig,
} from "./queue.interfaces";
import { OrderRetryManager } from "./order-retry.manager";
import { QueueProcessor } from "./queue-processor";

/**
 * Adapter class to convert function-based API to interface-based API
 */
class OrderStatusCheckerAdapter implements IOrderStatusChecker {
  constructor(
    private checkOrderStatusFn: (
      orderId: string,
      symbol: string
    ) => Promise<OrderStatusResponse>,
    private checkOpenOrdersFn: (symbol: string) => Promise<{
      retCode: number;
      result?: { list?: unknown[] };
    }>
  ) {}

  async checkOrderStatus(
    orderId: string,
    symbol: string
  ): Promise<OrderStatusResponse> {
    return this.checkOrderStatusFn(orderId, symbol);
  }

  async checkOpenOrders(symbol: string): Promise<{
    retCode: number;
    result?: { list?: unknown[] };
  }> {
    return this.checkOpenOrdersFn(symbol);
  }
}

/**
 * Adapter class to convert function-based API to interface-based API
 */
class OrderOperationsAdapter implements IOrderOperations {
  constructor(
    private placeOrderFn: (
      params: PlaceOrderParams
    ) => Promise<import("../../core/types").OrderResult>,
    private cancelOrderFn: (
      orderId: string,
      symbol: string
    ) => Promise<{ success: boolean; error?: string }>,
    private getCurrentPriceFn: (symbol: string) => Promise<number | null>,
    private getInstrumentInfoFn: (
      symbol: string
    ) => Promise<{ tickSize?: string } | null>
  ) {}

  async placeOrder(
    params: PlaceOrderParams
  ): Promise<import("../../core/types").OrderResult> {
    return this.placeOrderFn(params);
  }

  async cancelOrder(
    orderId: string,
    symbol: string
  ): Promise<{ success: boolean; error?: string }> {
    return this.cancelOrderFn(orderId, symbol);
  }

  async getCurrentPrice(symbol: string): Promise<number | null> {
    return this.getCurrentPriceFn(symbol);
  }

  async getInstrumentInfo(
    symbol: string
  ): Promise<{ tickSize?: string } | null> {
    return this.getInstrumentInfoFn(symbol);
  }
}

/**
 * Adapter class to convert WebSocketService to IWebSocketService
 */
class WebSocketServiceAdapter implements IWebSocketService {
  constructor(private wsService: WebSocketService) {}

  subscribeToOrder(
    orderId: string,
    callback: (event: OrderUpdateEvent) => void
  ): void {
    this.wsService.subscribeToOrder(orderId, callback);
  }
}

/**
 * Queue Service for managing symbol-specific request queues
 * Also tracks pending orders (orders that are placed but not yet filled)
 *
 * @deprecated The class name "QueueManager" is kept for backward compatibility
 * but the implementation has been refactored. Consider using QueueService in new code.
 */
export class QueueManager {
  private readonly config: QueueServiceConfig;
  private readonly processor: QueueProcessor;
  private readonly retryManager: OrderRetryManager;
  private orderStatusChecker?: IOrderStatusChecker;
  private orderOperations?: IOrderOperations;
  private wsService?: IWebSocketService;
  private useWebSocket: boolean = false;
  private cleanupInterval?: NodeJS.Timeout;
  private retryInterval?: NodeJS.Timeout;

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
    // Cleanup old queues periodically
    this.cleanupInterval = setInterval(() => {
      this.processor.cleanupAllOldQueues();
    }, this.config.queueCleanupIntervalMs);

    // Periodically check and retry all unfilled orders
    this.retryInterval = setInterval(() => {
      this.retryAllUnfilledOrders().catch((error) => {
        logWithContext(LogLevel.Error, "Error in retryAllUnfilledOrders", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, this.config.orderCompletionCheckIntervalMs);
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
   * @deprecated Consider using setOrderStatusCheckerInterface instead
   */
  setOrderStatusChecker(
    checkOrderStatusFn: (
      orderId: string,
      symbol: string
    ) => Promise<OrderStatusResponse>,
    checkOpenOrdersFn: (symbol: string) => Promise<{
      retCode: number;
      result?: { list?: unknown[] };
    }>
  ): void {
    const adapter = new OrderStatusCheckerAdapter(
      checkOrderStatusFn,
      checkOpenOrdersFn
    );
    this.orderStatusChecker = adapter;
    this.retryManager.setOrderStatusChecker(adapter);
  }

  /**
   * Set order operations (dependency injection)
   * @deprecated Consider using setOrderOperationsInterface instead
   */
  setOrderOperations(
    placeOrderFn: (
      params: PlaceOrderParams
    ) => Promise<import("../../core/types").OrderResult>,
    cancelOrderFn: (
      orderId: string,
      symbol: string
    ) => Promise<{ success: boolean; error?: string }>,
    getCurrentPriceFn: (symbol: string) => Promise<number | null>,
    getInstrumentInfoFn: (
      symbol: string
    ) => Promise<{ tickSize?: string } | null>
  ): void {
    const adapter = new OrderOperationsAdapter(
      placeOrderFn,
      cancelOrderFn,
      getCurrentPriceFn,
      getInstrumentInfoFn
    );
    this.orderOperations = adapter;
    this.retryManager.setOrderOperations(adapter);
  }

  /**
   * Set WebSocket service for real-time order updates
   */
  setWebSocketService(service: WebSocketService): void {
    const adapter = new WebSocketServiceAdapter(service);
    this.wsService = adapter;
    this.useWebSocket = true;
    this.retryManager.setWebSocketService(adapter);

    logWithContext(
      LogLevel.Info,
      "WebSocket service configured for queue service",
      {
        useWebSocket: true,
      }
    );
  }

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
    orderSide: OrderSide,
    orderParams?: PlaceOrderParams
  ): void {
    this.processor.updateRequest(
      symbol,
      (req) => req.status === QueueStatus.Processing && req.action === action,
      (req) => {
        req.orderId = orderId;
        req.orderSide = orderSide;
        req.orderFilled = false;
        req.orderParams = orderParams;
      }
    );

    logWithContext(LogLevel.Info, "Order tracked in queue", {
      symbol,
      action,
      orderId,
      orderSide,
    });

    // Subscribe to WebSocket updates
    if (this.useWebSocket && this.wsService) {
      this.wsService.subscribeToOrder(orderId, (event: OrderUpdateEvent) => {
        if (event.filled) {
          logWithContext(LogLevel.Info, "Order filled via WebSocket", {
            symbol,
            orderId,
            status: event.status,
            filledQty: event.filledQty,
            avgPrice: event.avgPrice,
          });
          this.markOrderFilled(symbol, orderId);
        } else if (
          event.status === "Cancelled" ||
          event.status === "Rejected" ||
          event.status === "Canceled"
        ) {
          this.markOrderCanceled(symbol, orderId);
          logWithContext(
            LogLevel.Info,
            "Order canceled/rejected via WebSocket",
            {
              symbol,
              orderId,
              status: event.status,
              note: "Order cleared from queue, next order can proceed",
            }
          );
        }
      });
    }
  }

  /**
   * Mark an order as filled
   */
  markOrderFilled(symbol: string, orderId: string): void {
    const updated = this.processor.updateRequest(
      symbol,
      (req) => req.orderId === orderId,
      (req) => {
        req.orderFilled = true;
      }
    );

    if (updated) {
      this.retryManager.clearRetryTracking(orderId);
      logWithContext(LogLevel.Info, "Order marked as filled in queue", {
        symbol,
        orderId,
      });
      // Immediately trigger processing of next order
      setImmediate(() => this.processNextInQueue(symbol));
    }
  }

  /**
   * Mark an order as canceled
   */
  markOrderCanceled(symbol: string, orderId: string): void {
    const updated = this.processor.updateRequest(
      symbol,
      (req) => req.orderId === orderId,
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
      // Immediately trigger processing of next order
      setImmediate(() => this.processNextInQueue(symbol));
    }
  }

  /**
   * Check if an order is marked as filled
   */
  isOrderFilled(symbol: string, orderId: string): boolean {
    const request = this.processor.findRequest(
      symbol,
      (req) => req.orderId === orderId
    );
    return request?.orderFilled === true;
  }

  /**
   * Check if there are pending (unfilled) orders for a symbol
   */
  async hasPendingOrders(symbol: string): Promise<boolean> {
    const queue = this.processor.getQueue(symbol);
    const unfilledOrders = queue.filter(
      (req) =>
        req.orderId &&
        req.orderFilled === false &&
        req.status === QueueStatus.Completed
    );

    if (unfilledOrders.length === 0) {
      // Also check for open orders via API (in case we missed tracking some)
      if (this.orderStatusChecker) {
        try {
          const openOrdersResult =
            await this.orderStatusChecker.checkOpenOrders(symbol);
          if (
            openOrdersResult &&
            openOrdersResult.retCode === this.config.successCode
          ) {
            const orderList = openOrdersResult.result?.list || [];
            return orderList.length > 0;
          }
        } catch (error) {
          logWithContext(LogLevel.Warn, "Failed to check open orders", {
            symbol,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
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
                const orderStatus =
                  await this.orderStatusChecker.checkOrderStatus(
                    request.orderId,
                    symbol
                  );
                if (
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
              req.status === QueueStatus.Completed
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
    const checkInterval = this.useWebSocket
      ? this.config.orderCompletionCheckIntervalMs / 2
      : this.config.orderCompletionCheckIntervalMs;

    while (Date.now() - startTime < timeoutMs) {
      const hasPending = await this.hasPendingOrders(symbol);
      if (!hasPending) {
        logWithContext(LogLevel.Info, "All pending orders cleared", {
          symbol,
          waitTime: Date.now() - startTime,
          method: this.useWebSocket ? "WebSocket" : "REST API polling",
        });
        return true;
      }

      // Retry unfilled orders
      const queue = this.processor.getQueue(symbol);
      const unfilledOrders = queue.filter(
        (req) =>
          req.orderId &&
          req.orderFilled === false &&
          req.status === QueueStatus.Completed &&
          req.orderParams
      );

      for (const request of unfilledOrders) {
        if (!request.orderId || !request.orderParams) continue;

        try {
          // Check if order is filled
          const orderStatus = await this.orderStatusChecker.checkOrderStatus(
            request.orderId,
            symbol
          );
          if (orderStatus.filled) {
            this.markOrderFilled(symbol, request.orderId);
            logWithContext(LogLevel.Info, "Pending order filled and marked", {
              symbol,
              orderId: request.orderId,
              side: request.orderSide,
            });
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
                    req.orderId = newOrderId;
                  }
                );
              },
              (sym, oid) => this.markOrderFilled(sym, oid),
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
        req.status === QueueStatus.Completed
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
        // Check if order is already filled
        const orderStatus = await this.orderStatusChecker.checkOrderStatus(
          request.orderId,
          symbol
        );
        if (orderStatus.filled) {
          this.markOrderFilled(symbol, request.orderId);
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
        logWithContext(LogLevel.Debug, "Error retrying unfilled order", {
          symbol,
          orderId: request.orderId,
          error: error instanceof Error ? error.message : String(error),
        });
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
