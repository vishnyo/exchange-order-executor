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
} from "../constants";
import type { QueuedRequest } from "./types";
import { QueueStatus, OrderSide } from "../types";
import { LogLevel } from "../logger/types";
import type { OrderStatusResponse } from "../bybit-client/types";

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
   * Check if there are pending (unfilled) orders for a symbol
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

    while (Date.now() - startTime < timeoutMs) {
      const hasPending = await this.hasPendingOrders(symbol);
      if (!hasPending) {
        logWithContext(LogLevel.Info, "All pending orders cleared", {
          symbol,
          waitTime: Date.now() - startTime,
        });
        return true;
      }

      // Check individual pending orders and mark filled ones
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
            });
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

      // Wait before checking again
      await new Promise((resolve) =>
        setTimeout(resolve, ORDER_COMPLETION_CHECK_INTERVAL_MS)
      );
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
