/**
 * Queue Manager Module
 * Handles sequential processing of orders per symbol with status tracking
 */

import { logger, logWithContext } from "../../infrastructure/logger/logger";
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
import type { PlaceOrderParams, OrderResult } from "../../core/types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import type { OrderStatusResponse } from "../../clients/bybit-rest/bybit.types";
import type {
  WebSocketService,
  OrderUpdateEvent,
} from "../../clients/bybit-websocket/bybit.websocket.client";

/**
 * Queue Manager class for managing symbol-specific request queues
 * Also tracks pending orders (orders that are placed but not yet filled)
 */
export class QueueManager {
  private symbolQueues: Map<string, QueuedRequest[]> = new Map();
  private symbolLocks: Map<string, boolean> = new Map();
  private checkOrderStatusFn?: (
    orderId: string,
    symbol: string
  ) => Promise<OrderStatusResponse>;
  private checkOpenOrdersFn?: (symbol: string) => Promise<{
    retCode: number;
    result?: { list?: unknown[] };
  }>;
  private placeOrderFn?: (params: PlaceOrderParams) => Promise<OrderResult>;
  private cancelOrderFn?: (
    orderId: string,
    symbol: string
  ) => Promise<{ success: boolean; error?: string }>;
  private getCurrentPriceFn?: (symbol: string) => Promise<number | null>;
  private getInstrumentInfoFn?: (symbol: string) => Promise<{
    tickSize?: string;
  } | null>;
  private wsService?: WebSocketService;
  private useWebSocket: boolean = false;
  private lastRetryTime: Map<string, number> = new Map(); // Track last retry time per order ID
  private retryInProgress: Set<string> = new Set(); // Track orders currently being retried to prevent duplicate retries

  constructor() {
    // Cleanup old queues periodically to prevent memory leaks
    setInterval(() => {
      this.cleanupOldQueues();
    }, QUEUE_CLEANUP_INTERVAL_MS);

    // Periodically check and retry all unfilled orders (first, middle, and last)
    setInterval(() => {
      this.retryAllUnfilledOrders().catch((error) => {
        logWithContext(LogLevel.Error, "Error in retryAllUnfilledOrders", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, ORDER_COMPLETION_CHECK_INTERVAL_MS);
  }

  /**
   * Retry all unfilled orders across all symbols (first, middle, and last)
   * This is called periodically to ensure all orders are actively retried
   */
  private async retryAllUnfilledOrders(): Promise<void> {
    if (
      !this.checkOrderStatusFn ||
      !this.placeOrderFn ||
      !this.cancelOrderFn ||
      !this.getCurrentPriceFn
    ) {
      return;
    }

    // Iterate through all symbol queues
    for (const [symbol, queue] of this.symbolQueues.entries()) {
      // Get all unfilled orders (completed orders that haven't been filled yet)
      const unfilledOrders = queue.filter(
        (req) =>
          req.orderId &&
          req.orderFilled === false &&
          req.status === QueueStatus.Completed &&
          req.orderParams && // Only retry if we have order params
          req.orderParams.orderType === OrderType.Limit && // Only limit orders
          req.orderParams.price // Must have a price
      );

      for (const request of unfilledOrders) {
        if (!request.orderId || !request.orderParams) continue;

        try {
          // Check if order is already filled
          const orderStatus = await this.checkOrderStatusFn(
            request.orderId,
            symbol
          );
          if (orderStatus.filled) {
            this.markOrderFilled(symbol, request.orderId);
            continue;
          }

          // Check retry configuration
          const retryConfig = request.orderParams.limitOrderRetry || {
            enabled: true,
            priceOffset: DEFAULT_PRICE_OFFSET,
          };

          if (!retryConfig.enabled) {
            continue;
          }

          const delay = retryConfig.checkDelayMs || DEFAULT_RETRY_DELAY_MS;
          const lastRetry = this.lastRetryTime.get(request.orderId) || 0;
          const timeSinceLastRetry = Date.now() - lastRetry;

          // Only retry if enough time has passed since last retry (or first time)
          if (timeSinceLastRetry >= delay) {
            // Store old order ID before retry (it may change after retryPendingOrder)
            const oldOrderIdBeforeRetry = request.orderId;
            // Retry the order with adjusted price (this will update request.orderId if successful)
            await this.retryPendingOrder(
              symbol,
              request.orderId,
              request.orderParams
            );
            // Update last retry time - use the request object directly (it's updated by retryPendingOrder)
            if (request.orderId) {
              this.lastRetryTime.set(request.orderId, Date.now());
              // Clean up old order ID from retry tracking if order ID changed after retry
              if (
                oldOrderIdBeforeRetry &&
                request.orderId !== oldOrderIdBeforeRetry
              ) {
                this.lastRetryTime.delete(oldOrderIdBeforeRetry);
              }
            }
          }
        } catch (error) {
          logWithContext(LogLevel.Debug, "Error retrying unfilled order", {
            symbol,
            orderId: request.orderId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  /**
   * Set the order status check function (dependency injection)
   * @param fn - Function to check order status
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
    this.checkOrderStatusFn = checkOrderStatusFn;
    this.checkOpenOrdersFn = checkOpenOrdersFn;
  }

  /**
   * Set functions for order operations (dependency injection for retry logic)
   * @param placeOrderFn - Function to place an order
   * @param cancelOrderFn - Function to cancel an order
   * @param getCurrentPriceFn - Function to get current market price
   * @param getInstrumentInfoFn - Function to get instrument info (for tick size)
   */
  setOrderOperations(
    placeOrderFn: (params: PlaceOrderParams) => Promise<OrderResult>,
    cancelOrderFn: (
      orderId: string,
      symbol: string
    ) => Promise<{ success: boolean; error?: string }>,
    getCurrentPriceFn: (symbol: string) => Promise<number | null>,
    getInstrumentInfoFn: (
      symbol: string
    ) => Promise<{ tickSize?: string } | null>
  ): void {
    this.placeOrderFn = placeOrderFn;
    this.cancelOrderFn = cancelOrderFn;
    this.getCurrentPriceFn = getCurrentPriceFn;
    this.getInstrumentInfoFn = getInstrumentInfoFn;
  }

  /**
   * Set WebSocket service for real-time order updates
   * @param wsService - WebSocket service instance
   */
  setWebSocketService(wsService: WebSocketService): void {
    this.wsService = wsService;
    this.useWebSocket = true;

    logWithContext(
      LogLevel.Info,
      "WebSocket service configured for queue manager",
      {
        useWebSocket: true,
      }
    );
  }

  /**
   * Cleanup old completed/failed requests from queues
   * Keep completed requests if they have unfilled orders
   */
  private cleanupOldQueues(): void {
    const now = Date.now();
    for (const [symbol, queue] of this.symbolQueues.entries()) {
      const filtered = queue.filter((req) => {
        // Keep pending/processing requests
        if (
          req.status === QueueStatus.Pending ||
          req.status === QueueStatus.Processing
        ) {
          return true;
        }
        // Keep completed requests with unfilled orders
        if (
          req.status === QueueStatus.Completed &&
          req.orderId &&
          req.orderFilled === false
        ) {
          // Only remove if too old
          return now - req.timestamp < ORDER_COMPLETION_MAX_WAIT_MS;
        }
        // Keep recent completed/failed requests
        return now - req.timestamp < QUEUE_MAX_AGE_MS;
      });
      if (filtered.length === 0) {
        this.symbolQueues.delete(symbol);
      } else {
        this.symbolQueues.set(symbol, filtered);
      }
    }
  }

  /**
   * Process webhook requests for a symbol sequentially to prevent race conditions
   * @param symbol - Trading symbol
   * @param handler - Async function to execute
   * @param action - Order action (buy/sell/close) for tracking
   * @returns Promise that resolves when the handler completes
   */
  async processSymbolRequest<T>(
    symbol: string,
    handler: () => Promise<T>,
    action?: string
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const queue = this.symbolQueues.get(symbol) || [];
      this.symbolQueues.set(symbol, queue);

      const queuedRequest: QueuedRequest = {
        resolve: resolve as (value: unknown) => void,
        reject,
        handler: handler as () => Promise<unknown>,
        timestamp: Date.now(),
        status: QueueStatus.Pending,
        action,
      };

      queue.push(queuedRequest);
      logWithContext(LogLevel.Info, "Order added to queue", {
        symbol,
        action,
        queuePosition: queue.length,
        status: QueueStatus.Pending,
      });
      this.processNextInQueue(symbol);
    });
  }

  /**
   * Queue an order request and process it in the background (non-blocking)
   * Returns immediately - order will be placed sequentially after previous orders are filled
   * @param symbol - Trading symbol
   * @param handler - Async function to execute (places the order)
   * @param action - Order action (buy/sell/close) for tracking
   */
  queueOrderRequest(
    symbol: string,
    handler: () => Promise<unknown>,
    action?: string
  ): void {
    const queue = this.symbolQueues.get(symbol) || [];
    this.symbolQueues.set(symbol, queue);

    const queuedRequest: QueuedRequest = {
      resolve: () => {}, // No-op - we don't need to resolve anything
      reject: (error) => {
        // Log error but don't throw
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

    queue.push(queuedRequest);
    logWithContext(LogLevel.Info, "Order request queued (non-blocking)", {
      symbol,
      action,
      queuePosition: queue.length,
      status: QueueStatus.Pending,
      note: "Order will be placed sequentially after previous orders are filled",
    });
    this.processNextInQueue(symbol);
  }

  /**
   * Process the next request in the queue for a symbol
   * @param symbol - Trading symbol
   */
  private async processNextInQueue(symbol: string): Promise<void> {
    // If already processing, wait
    if (this.symbolLocks.get(symbol)) {
      return;
    }

    const queue = this.symbolQueues.get(symbol);
    if (!queue || queue.length === 0) {
      return;
    }

    // Find the first pending request
    const pendingIndex = queue.findIndex(
      (req) => req.status === QueueStatus.Pending
    );
    if (pendingIndex === -1) {
      // No pending requests, clean up completed/failed ones
      const now = Date.now();
      const filtered = queue.filter(
        (req) =>
          req.status === "pending" ||
          req.status === "processing" ||
          now - req.timestamp < QUEUE_MAX_AGE_MS
      );
      this.symbolQueues.set(symbol, filtered);
      return;
    }

    // Lock this symbol
    this.symbolLocks.set(symbol, true);
    const request = queue[pendingIndex];

    // Update queue: Mark as processing BEFORE execution
    request.status = QueueStatus.Processing;
    logWithContext(LogLevel.Info, "Order execution started", {
      symbol,
      action: request.action,
      queuePosition: pendingIndex + 1,
      totalInQueue: queue.length,
      status: QueueStatus.Processing,
    });

    try {
      // Add timeout to handler
      const timeoutPromise = new Promise((_, timeoutReject) => {
        setTimeout(() => {
          timeoutReject(
            new Error(`Request timeout after ${REQUEST_TIMEOUT_MS}ms`)
          );
        }, REQUEST_TIMEOUT_MS);
      });

      const result = await Promise.race([request.handler(), timeoutPromise]);

      // Update queue: Mark as completed AFTER execution
      request.status = QueueStatus.Completed;
      logWithContext(LogLevel.Info, "Order execution completed", {
        symbol,
        action: request.action,
        orderId: request.orderId,
        status: QueueStatus.Completed,
      });

      request.resolve(result);
    } catch (error) {
      // Update queue: Mark as failed AFTER execution error
      request.status = QueueStatus.Failed;
      logger.error("Error processing queued request", {
        symbol,
        action: request.action,
        error: error instanceof Error ? error.message : String(error),
        status: QueueStatus.Failed,
      });
      request.reject(error);
    } finally {
      // Unlock and process next
      this.symbolLocks.set(symbol, false);
      // Process next request in queue
      setImmediate(() => this.processNextInQueue(symbol));
    }
  }

  /**
   * Update queue with order ID and side after order placement
   * @param symbol - Trading symbol
   * @param action - Order action
   * @param orderId - Order ID to record
   * @param orderSide - Order side (Buy/Sell)
   * @param orderParams - Original order parameters (for retry logic)
   */
  trackOrder(
    symbol: string,
    action: string,
    orderId: string,
    orderSide: OrderSide,
    orderParams?: PlaceOrderParams
  ): void {
    const queue = this.symbolQueues.get(symbol) || [];
    const currentRequest = queue.find(
      (req) => req.status === QueueStatus.Processing && req.action === action
    );
    if (currentRequest) {
      currentRequest.orderId = orderId;
      currentRequest.orderSide = orderSide;
      currentRequest.orderFilled = false; // Initially not filled
      currentRequest.orderParams = orderParams; // Store params for retry logic
      logWithContext(LogLevel.Info, "Order tracked in queue", {
        symbol,
        action,
        orderId,
        orderSide,
      });

      // Subscribe to WebSocket updates for this order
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
            // Order was canceled or rejected - mark as cleared so next order can proceed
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
  }

  /**
   * Mark an order as filled
   * @param symbol - Trading symbol
   * @param orderId - Order ID
   */
  markOrderFilled(symbol: string, orderId: string): void {
    const queue = this.symbolQueues.get(symbol) || [];
    const request = queue.find((req) => req.orderId === orderId);
    if (request) {
      request.orderFilled = true;
      // Clean up retry tracking for this order
      this.lastRetryTime.delete(orderId);
      logWithContext(LogLevel.Info, "Order marked as filled in queue", {
        symbol,
        orderId,
      });

      // Immediately trigger processing of next order in queue (don't wait for interval)
      // This ensures the next order is placed immediately when the current one is filled
      setImmediate(() => this.processNextInQueue(symbol));
    }
  }

  /**
   * Mark an order as canceled/cleared (so it doesn't block next orders)
   * @param symbol - Trading symbol
   * @param orderId - Order ID
   */
  markOrderCanceled(symbol: string, orderId: string): void {
    const queue = this.symbolQueues.get(symbol) || [];
    const request = queue.find((req) => req.orderId === orderId);
    if (request) {
      // Mark as "filled" from queue perspective (cleared, won't block next order)
      request.orderFilled = true;
      // Clean up retry tracking for this order
      this.lastRetryTime.delete(orderId);
      logWithContext(
        LogLevel.Info,
        "Order marked as canceled/cleared in queue",
        {
          symbol,
          orderId,
          note: "Order was canceled externally, allowing next order to proceed",
        }
      );

      // Immediately trigger processing of next order in queue (don't wait for interval)
      // This ensures the next order is placed immediately when the current one is canceled
      setImmediate(() => this.processNextInQueue(symbol));
    }
  }

  /**
   * Check if an order is marked as filled in the queue
   * @param symbol - Trading symbol
   * @param orderId - Order ID
   * @returns true if order is marked as filled, false otherwise
   */
  isOrderFilled(symbol: string, orderId: string): boolean {
    const queue = this.symbolQueues.get(symbol) || [];
    const request = queue.find((req) => req.orderId === orderId);
    return request?.orderFilled === true;
  }

  /**
   * Check if there are pending (unfilled and not canceled) orders for a symbol
   * @param symbol - Trading symbol
   * @returns true if there are pending orders, false otherwise
   */
  async hasPendingOrders(symbol: string): Promise<boolean> {
    const queue = this.symbolQueues.get(symbol) || [];
    const unfilledOrders = queue.filter(
      (req) =>
        req.orderId &&
        req.orderFilled === false &&
        req.status === QueueStatus.Completed
    );

    if (unfilledOrders.length > 0) {
      // Double-check these orders are still actually open (not canceled externally)
      // This handles the case where user canceled order on Bybit but we haven't detected it yet
      if (this.checkOpenOrdersFn) {
        try {
          const openOrdersResult = await this.checkOpenOrdersFn(symbol);
          if (
            openOrdersResult &&
            openOrdersResult.retCode === BYBIT_SUCCESS_CODE
          ) {
            const orderList = (openOrdersResult.result?.list || []) as Array<{
              orderId?: string;
              orderStatus?: string;
            }>;
            const openOrderIds = new Set(
              orderList.map((order) => order.orderId).filter(Boolean)
            );

            // Check if any of our tracked orders are no longer in open orders
            // If they're not in open orders and not filled, they might be canceled
            for (const request of unfilledOrders) {
              if (request.orderId && !openOrderIds.has(request.orderId)) {
                // Order is not in open orders - check its status
                if (this.checkOrderStatusFn) {
                  try {
                    const orderStatus = await this.checkOrderStatusFn(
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
                          error instanceof Error
                            ? error.message
                            : String(error),
                      }
                    );
                  }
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
            if (stillUnfilled.length === 0) {
              return false; // All orders cleared
            }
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

    // Also check for open orders via Bybit API (in case we missed tracking some)
    if (this.checkOpenOrdersFn) {
      try {
        const openOrdersResult = await this.checkOpenOrdersFn(symbol);
        if (
          openOrdersResult &&
          openOrdersResult.retCode === BYBIT_SUCCESS_CODE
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

  /**
   * Calculate price with offset for retry
   * @param currentPrice - Current market price
   * @param priceOffset - Price offset percentage (e.g., 0.0001 = 0.01%)
   * @param side - Order side (Buy or Sell)
   * @param tickSize - Optional tick size for rounding
   * @returns New price with offset applied
   */
  private calculatePriceWithOffset(
    currentPrice: number,
    priceOffset: number,
    side: OrderSide,
    tickSize?: string
  ): number {
    // Calculate new price: current price + percentage offset
    // For Buy orders, we want to buy at a slightly higher price (more aggressive)
    // For Sell orders, we want to sell at a slightly lower price (more aggressive)
    const offsetAmount = currentPrice * priceOffset;
    let newPrice: number;
    if (side === OrderSide.Buy) {
      newPrice = currentPrice + offsetAmount;
    } else {
      newPrice = currentPrice - offsetAmount;
    }

    // Round price to valid tickSize if available
    if (tickSize) {
      const tick = parseFloat(tickSize);
      if (tick > 0) {
        newPrice = Math.round(newPrice / tick) * tick;
        const decimals = tickSize.includes(".")
          ? tickSize.split(".")[1].length
          : 0;
        newPrice = parseFloat(newPrice.toFixed(decimals));
      }
    }

    return newPrice;
  }

  /**
   * Retry a pending limit order with price offset adjustment
   * @param symbol - Trading symbol
   * @param orderId - Order ID to retry
   * @param orderParams - Original order parameters
   * @returns true if order was filled, false otherwise
   */
  private async retryPendingOrder(
    symbol: string,
    orderId: string,
    orderParams: PlaceOrderParams
  ): Promise<boolean> {
    // Prevent duplicate retries for the same order ID
    const retryKey = `${symbol}:${orderId}`;
    if (this.retryInProgress.has(retryKey)) {
      logWithContext(LogLevel.Debug, "Retry already in progress for order", {
        symbol,
        orderId,
        note: "Skipping duplicate retry request",
      });
      return false;
    }

    this.retryInProgress.add(retryKey);

    try {
      if (
        !this.checkOrderStatusFn ||
        !this.placeOrderFn ||
        !this.cancelOrderFn ||
        !this.getCurrentPriceFn
      ) {
        return false;
      }

      // Only retry limit orders
      if (orderParams.orderType !== OrderType.Limit || !orderParams.price) {
        return false;
      }

      // Get retry configuration
      const retryConfig = orderParams.limitOrderRetry || {
        enabled: true,
        checkDelayMs: DEFAULT_RETRY_DELAY_MS,
        priceOffset: DEFAULT_PRICE_OFFSET,
      };

      if (!retryConfig.enabled) {
        return false;
      }

      const priceOffset = retryConfig.priceOffset || DEFAULT_PRICE_OFFSET;

      // Check if order is already filled
      const orderStatus = await this.checkOrderStatusFn(orderId, symbol);
      if (orderStatus.filled) {
        this.markOrderFilled(symbol, orderId);
        return true;
      }

      // Cancel the original order
      const cancelResult = await this.cancelOrderFn(orderId, symbol);
      if (!cancelResult.success) {
        logWithContext(LogLevel.Warn, "Failed to cancel order for retry", {
          orderId,
          symbol,
          error: cancelResult.error,
          note: "Continuing anyway - order might already be cancelled",
        });
      }

      // Get current market price
      const currentPrice = await this.getCurrentPriceFn(symbol);
      if (!currentPrice) {
        logWithContext(
          LogLevel.Error,
          "Failed to get current market price for retry",
          {
            orderId,
            symbol,
          }
        );
        return false;
      }

      // Get instrument info for tick size
      const instrumentInfo = this.getInstrumentInfoFn
        ? await this.getInstrumentInfoFn(symbol)
        : null;

      // Calculate new price with offset
      const newPrice = this.calculatePriceWithOffset(
        currentPrice,
        priceOffset,
        orderParams.side,
        instrumentInfo?.tickSize
      );

      logWithContext(
        LogLevel.Info,
        "Retrying pending order with adjusted price",
        {
          symbol,
          originalOrderId: orderId,
          side: orderParams.side,
          quantity: orderParams.quantity,
          originalPrice: orderParams.price,
          newPrice: newPrice.toFixed(2),
          currentPrice,
          offsetPercent: (priceOffset * 100).toFixed(4),
        }
      );

      // Place new order with adjusted price
      const retryParams: PlaceOrderParams = {
        ...orderParams,
        price: newPrice,
        limitOrderRetry: { enabled: false }, // Disable retry for the retry order itself
      };

      const retryResult = await this.placeOrderFn(retryParams);

      if (retryResult.success && retryResult.orderId) {
        // Update the tracked order ID in the queue
        const queueAfterRetry = this.symbolQueues.get(symbol) || [];
        const requestAfterRetry = queueAfterRetry.find(
          (req) => req.orderId === orderId
        );
        if (requestAfterRetry) {
          const oldOrderId = orderId;
          const newOrderId = retryResult.orderId;

          // Clean up old order ID from retry tracking
          this.lastRetryTime.delete(oldOrderId);
          // Also clean up the retry key for the old order ID
          this.retryInProgress.delete(`${symbol}:${oldOrderId}`);

          // Update to new order ID
          requestAfterRetry.orderId = newOrderId;

          // IMPORTANT: Track the new order ID (subscribe to WebSocket updates, etc.)
          // This ensures the new retry order is properly monitored
          if (this.useWebSocket && this.wsService) {
            this.wsService.subscribeToOrder(
              newOrderId,
              (event: OrderUpdateEvent) => {
                if (event.filled) {
                  logWithContext(
                    LogLevel.Info,
                    "Retried order filled via WebSocket",
                    {
                      symbol,
                      orderId: newOrderId,
                      status: event.status,
                      filledQty: event.filledQty,
                      avgPrice: event.avgPrice,
                    }
                  );
                  this.markOrderFilled(symbol, newOrderId);
                } else if (
                  event.status === "Cancelled" ||
                  event.status === "Rejected" ||
                  event.status === "Canceled"
                ) {
                  this.markOrderCanceled(symbol, newOrderId);
                  logWithContext(
                    LogLevel.Info,
                    "Retried order canceled/rejected via WebSocket",
                    {
                      symbol,
                      orderId: newOrderId,
                      status: event.status,
                      note: "Order cleared from queue, next order can proceed",
                    }
                  );
                }
              }
            );
          }

          logWithContext(LogLevel.Info, "Order retried successfully", {
            symbol,
            originalOrderId: oldOrderId,
            newOrderId: newOrderId,
          });
        }
        return false; // Not filled yet, but retry was successful
      } else {
        logWithContext(LogLevel.Error, "Failed to retry order", {
          symbol,
          originalOrderId: orderId,
          error: retryResult.error,
        });
        return false;
      }
    } finally {
      // Always remove from retryInProgress, even if an error occurred
      this.retryInProgress.delete(retryKey);
    }
  }

  /**
   * Wait for pending orders to be cleared (filled or cancelled)
   * Note: Active retry logic is now handled by retryAllUnfilledOrders() which runs periodically
   * This method still checks for pending orders but relies on the periodic retry for retries
   * @param symbol - Trading symbol
   * @param timeoutMs - Maximum time to wait
   * @returns true if pending orders cleared, false if timeout
   */
  async waitForPendingOrdersCleared(
    symbol: string,
    timeoutMs: number
  ): Promise<boolean> {
    if (!this.checkOrderStatusFn) {
      logWithContext(
        LogLevel.Warn,
        "Order status checker not set, cannot wait for pending orders",
        { symbol }
      );
      return false;
    }

    const startTime = Date.now();

    // If using WebSocket, wait for updates with shorter polling interval
    // WebSocket will update orderFilled status in real-time
    const checkInterval = this.useWebSocket
      ? ORDER_COMPLETION_CHECK_INTERVAL_MS / 2 // Check more frequently with WebSocket
      : ORDER_COMPLETION_CHECK_INTERVAL_MS;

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

      // Get pending orders and actively retry them with price offsets
      const queue = this.symbolQueues.get(symbol) || [];
      const unfilledOrders = queue.filter(
        (req) =>
          req.orderId &&
          req.orderFilled === false &&
          req.status === QueueStatus.Completed &&
          req.orderParams // Only retry if we have order params
      );

      for (const request of unfilledOrders) {
        if (!request.orderId || !request.orderParams) continue;

        try {
          // Check if order is filled
          const orderStatus = await this.checkOrderStatusFn!(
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
            // markOrderFilled already triggers processNextInQueue, so we can continue
            // Break out of the loop to avoid waiting for interval - we want immediate progression
            break;
          }

          // If order is not filled and it's a limit order, retry it with price offset
          if (
            request.orderParams.orderType === OrderType.Limit &&
            request.orderParams.price &&
            this.placeOrderFn &&
            this.cancelOrderFn
          ) {
            const retryConfig =
              request.orderParams.limitOrderRetry ||
              (request.orderParams.orderType === OrderType.Limit
                ? { enabled: true, priceOffset: DEFAULT_PRICE_OFFSET }
                : undefined);

            if (retryConfig?.enabled) {
              const delay = retryConfig.checkDelayMs || DEFAULT_RETRY_DELAY_MS;
              const lastRetry = this.lastRetryTime.get(request.orderId) || 0;
              const timeSinceLastRetry = Date.now() - lastRetry;

              // Only retry if enough time has passed since last retry (or first time)
              if (timeSinceLastRetry >= delay) {
                const oldOrderId = request.orderId;
                // Retry the order with adjusted price
                await this.retryPendingOrder(
                  symbol,
                  request.orderId,
                  request.orderParams
                );

                // Update last retry time for the new order ID (retryPendingOrder updates request.orderId)
                // Re-fetch the request from queue to get the updated orderId
                const queueAfterRetry = this.symbolQueues.get(symbol) || [];
                const requestAfterRetry = queueAfterRetry.find(
                  (req) =>
                    req.status === QueueStatus.Completed &&
                    req.orderParams === request.orderParams &&
                    req.orderFilled === false &&
                    (req.orderId === oldOrderId || req.orderId !== oldOrderId) // Match by params, not orderId
                );
                if (requestAfterRetry?.orderId) {
                  this.lastRetryTime.set(requestAfterRetry.orderId, Date.now());
                }
              }
            }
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

    const queue = this.symbolQueues.get(symbol) || [];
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
   * Get queue status for a symbol (for debugging/monitoring)
   * @param symbol - Trading symbol
   * @returns Queue status information
   */
  getQueueStatus(symbol: string): {
    total: number;
    pending: number;
    processing: number;
    completed: number;
    failed: number;
  } {
    const queue = this.symbolQueues.get(symbol) || [];
    return {
      total: queue.length,
      pending: queue.filter((req) => req.status === QueueStatus.Pending).length,
      processing: queue.filter((req) => req.status === QueueStatus.Processing)
        .length,
      completed: queue.filter((req) => req.status === QueueStatus.Completed)
        .length,
      failed: queue.filter((req) => req.status === QueueStatus.Failed).length,
    };
  }
}

// Export singleton instance
export const queueManager = new QueueManager();
