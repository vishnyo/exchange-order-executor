/**
 * Queue Manager Module
 * Handles sequential processing of orders per symbol with status tracking
 */

import { logger, logWithContext } from "../logger/logger";
import {
  REQUEST_TIMEOUT_MS,
  QUEUE_CLEANUP_INTERVAL_MS,
  QUEUE_MAX_AGE_MS,
} from "../constants";
import type { QueuedRequest } from "./types";
import { QueueStatus } from "../types";
import { LogLevel } from "../logger/types";

/**
 * Queue Manager class for managing symbol-specific request queues
 */
export class QueueManager {
  private symbolQueues: Map<string, QueuedRequest[]> = new Map();
  private symbolLocks: Map<string, boolean> = new Map();

  constructor() {
    // Cleanup old queues periodically to prevent memory leaks
    setInterval(() => {
      this.cleanupOldQueues();
    }, QUEUE_CLEANUP_INTERVAL_MS);
  }

  /**
   * Cleanup old completed/failed requests from queues
   */
  private cleanupOldQueues(): void {
    const now = Date.now();
    for (const [symbol, queue] of this.symbolQueues.entries()) {
      const filtered = queue.filter(
        (req) =>
          req.status === "pending" ||
          req.status === "processing" ||
          now - req.timestamp < QUEUE_MAX_AGE_MS
      );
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
   * Update queue with order ID after order placement
   * @param symbol - Trading symbol
   * @param action - Order action
   * @param orderId - Order ID to record
   */
  updateOrderId(symbol: string, action: string, orderId: string): void {
    const queue = this.symbolQueues.get(symbol) || [];
    const currentRequest = queue.find(
      (req) => req.status === QueueStatus.Processing && req.action === action
    );
    if (currentRequest) {
      currentRequest.orderId = orderId;
      logWithContext(LogLevel.Info, "Order ID recorded in queue", {
        symbol,
        action,
        orderId,
      });
    }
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
