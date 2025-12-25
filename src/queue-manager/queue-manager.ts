/**
 * Queue Manager Module
 * Handles sequential processing of orders per symbol with status tracking
 */

import { logger, logWithContext } from "../logger/logger";
import {
  REQUEST_TIMEOUT_MS,
  QUEUE_CLEANUP_INTERVAL_MS,
  QUEUE_MAX_AGE_MS,
  ORDER_COMPLETION_CHECK_INTERVAL_MS,
  ORDER_COMPLETION_MAX_WAIT_MS,
  BYBIT_SUCCESS_CODE,
} from "../constants";
import type { QueuedRequest } from "./types";
import { QueueStatus, OrderSide } from "../types";
import { LogLevel } from "../logger/types";
import type { OrderStatusResponse } from "../bybit-client/types";
import type {
  WebSocketService,
  OrderUpdateEvent,
} from "../websocket/websocket-service";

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
  private wsService?: WebSocketService;
  private useWebSocket: boolean = false;

  constructor() {
    // Cleanup old queues periodically to prevent memory leaks
    setInterval(() => {
      this.cleanupOldQueues();
    }, QUEUE_CLEANUP_INTERVAL_MS);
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
        logWithContext(LogLevel.Error, "Error processing queued order request", {
          symbol,
          action,
          error: error instanceof Error ? error.message : String(error),
        });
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
   */
  trackOrder(
    symbol: string,
    action: string,
    orderId: string,
    orderSide: OrderSide
  ): void {
    const queue = this.symbolQueues.get(symbol) || [];
    const currentRequest = queue.find(
      (req) => req.status === QueueStatus.Processing && req.action === action
    );
    if (currentRequest) {
      currentRequest.orderId = orderId;
      currentRequest.orderSide = orderSide;
      currentRequest.orderFilled = false; // Initially not filled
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
      logWithContext(LogLevel.Info, "Order marked as filled in queue", {
        symbol,
        orderId,
      });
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
      logWithContext(
        LogLevel.Info,
        "Order marked as canceled/cleared in queue",
        {
          symbol,
          orderId,
          note: "Order was canceled externally, allowing next order to proceed",
        }
      );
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
        if (openOrdersResult && openOrdersResult.retCode === 0) {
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
   * Wait for pending orders to be cleared (filled or cancelled)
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

      // Only poll REST API if WebSocket is not available or not connected
      // WebSocket will automatically update orderFilled status via callbacks
      if (!this.useWebSocket || !this.wsService?.isWebSocketConnected()) {
        // Fallback to REST API polling
        const queue = this.symbolQueues.get(symbol) || [];
        const unfilledOrders = queue.filter(
          (req) =>
            req.orderId &&
            req.orderFilled === false &&
            req.status === QueueStatus.Completed
        );

        for (const request of unfilledOrders) {
          if (!request.orderId) continue;
          try {
            const orderStatus = await this.checkOrderStatusFn(
              request.orderId,
              symbol
            );
            if (orderStatus.filled) {
              this.markOrderFilled(symbol, request.orderId);
              logWithContext(LogLevel.Info, "Pending order filled and marked", {
                symbol,
                orderId: request.orderId,
                side: request.orderSide,
                method: "REST API polling",
              });
            } else if (
              orderStatus.orderStatus === "Cancelled" ||
              orderStatus.orderStatus === "Rejected" ||
              orderStatus.orderStatus === "Canceled"
            ) {
              // Order was canceled or rejected externally - mark as cleared
              this.markOrderCanceled(symbol, request.orderId);
              logWithContext(
                LogLevel.Info,
                "Pending order canceled/rejected and cleared",
                {
                  symbol,
                  orderId: request.orderId,
                  side: request.orderSide,
                  status: orderStatus.orderStatus,
                  method: "REST API polling",
                  note: "Order was canceled externally, allowing next order to proceed",
                }
              );
            }
          } catch (error) {
            // If we can't check, continue
            logWithContext(
              LogLevel.Debug,
              "Could not check pending order status",
              {
                symbol,
                orderId: request.orderId,
                error: error instanceof Error ? error.message : String(error),
              }
            );
          }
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
