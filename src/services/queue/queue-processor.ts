/**
 * Queue Processor
 * Handles processing of queued requests sequentially
 */

import type { QueuedRequest } from "./queue.types";
import { QueueStatus } from "../../core/types";
import { logWithContext, logger } from "../../infrastructure/logger/logger";
import { LogLevel } from "../../infrastructure/logger/logger.types";

export interface QueueProcessorConfig {
  requestTimeoutMs: number;
  queueMaxAgeMs: number;
}

/**
 * Processes queued requests sequentially for each symbol
 */
export class QueueProcessor {
  private readonly config: QueueProcessorConfig;
  private readonly symbolQueues: Map<string, QueuedRequest[]> = new Map();
  private readonly symbolLocks: Map<string, boolean> = new Map();

  constructor(config: QueueProcessorConfig) {
    this.config = config;
  }

  /**
   * Add a request to the queue
   */
  enqueue(symbol: string, request: QueuedRequest): void {
    const queue = this.symbolQueues.get(symbol) || [];
    queue.push(request);
    this.symbolQueues.set(symbol, queue);
  }

  /**
   * Get the queue for a symbol
   */
  getQueue(symbol: string): QueuedRequest[] {
    return this.symbolQueues.get(symbol) || [];
  }

  /**
   * Process the next request in the queue for a symbol
   */
  async processNext(
    symbol: string,
    onComplete?: (symbol: string) => void
  ): Promise<void> {
    // Check if already processing
    // NOTE: We allow processing even if locked if there are multiple pending requests
    // This handles the case where the current handler is waiting for an order to fill
    // and we want to process the next order immediately after the fill
    const isLocked = this.symbolLocks.get(symbol);
    const queue = this.symbolQueues.get(symbol);
    
    if (!queue || queue.length === 0) {
      return;
    }

    const pendingCount = queue.filter(
      (req) => req.status === QueueStatus.Pending
    ).length;

    // If locked and only one pending request, wait (current handler will process it)
    // If locked but multiple pending requests, allow processing (current handler is waiting)
    if (isLocked && pendingCount <= 1) {
      return;
    }

    // Find the first pending request
    const pendingIndex = queue.findIndex(
      (req) => req.status === QueueStatus.Pending
    );

    if (pendingIndex === -1) {
      // No pending requests, clean up old ones
      this.cleanupOldRequests(symbol);
      return;
    }

    // Lock this symbol
    this.symbolLocks.set(symbol, true);
    const request = queue[pendingIndex];

    // Mark as processing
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
            new Error(`Request timeout after ${this.config.requestTimeoutMs}ms`)
          );
        }, this.config.requestTimeoutMs);
      });

      const result = await Promise.race([request.handler(), timeoutPromise]);

      // Mark as completed
      request.status = QueueStatus.Completed;
      logWithContext(LogLevel.Info, "Order execution completed", {
        symbol,
        action: request.action,
        orderId: request.orderId,
        status: QueueStatus.Completed,
      });

      request.resolve(result);
    } catch (error) {
      // Mark as failed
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
      if (onComplete) {
        setImmediate(() => onComplete(symbol));
      }
    }
  }

  /**
   * Find a request in the queue
   */
  findRequest(
    symbol: string,
    predicate: (req: QueuedRequest) => boolean
  ): QueuedRequest | undefined {
    const queue = this.symbolQueues.get(symbol);
    return queue?.find(predicate);
  }

  /**
   * Update a request in the queue
   */
  updateRequest(
    symbol: string,
    predicate: (req: QueuedRequest) => boolean,
    updater: (req: QueuedRequest) => void
  ): boolean {
    const queue = this.symbolQueues.get(symbol);
    const request = queue?.find(predicate);
    if (request) {
      updater(request);
      return true;
    }
    return false;
  }

  /**
   * Clean up old completed/failed requests from a queue
   */
  cleanupOldRequests(symbol: string): void {
    const queue = this.symbolQueues.get(symbol);
    if (!queue) {
      return;
    }

    const now = Date.now();
    const filtered = queue.filter((req) => {
      // Keep pending/processing requests
      if (
        req.status === QueueStatus.Pending ||
        req.status === QueueStatus.Processing
      ) {
        return true;
      }
      // Keep recent completed/failed requests
      return now - req.timestamp < this.config.queueMaxAgeMs;
    });

    if (filtered.length === 0) {
      this.symbolQueues.delete(symbol);
    } else {
      this.symbolQueues.set(symbol, filtered);
    }
  }

  /**
   * Clean up all old queues
   */
  cleanupAllOldQueues(): void {
    for (const symbol of this.symbolQueues.keys()) {
      this.cleanupOldRequests(symbol);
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

  /**
   * Check if symbol queue is locked
   */
  isLocked(symbol: string): boolean {
    return this.symbolLocks.get(symbol) === true;
  }

  /**
   * Get all symbols that have queues
   */
  getAllSymbols(): string[] {
    return Array.from(this.symbolQueues.keys());
  }

  /**
   * Get all unfilled orders across all symbols
   */
  getAllUnfilledOrders(): Array<{ symbol: string; request: QueuedRequest }> {
    const result: Array<{ symbol: string; request: QueuedRequest }> = [];
    for (const [symbol, queue] of this.symbolQueues.entries()) {
      const unfilled = queue.filter(
        (req) =>
          req.orderId &&
          req.orderFilled === false &&
          req.status === QueueStatus.Completed &&
          req.orderParams
      );
      for (const request of unfilled) {
        result.push({ symbol, request });
      }
    }
    return result;
  }
}
