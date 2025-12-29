import {
  LogLevel,
  PlaceOrderParams,
  WebhookPayload,
  MarketOrder,
  LimitOrder,
} from "../../types";
import { logWithContext } from "../logger/logger";
import { processWebhookRequest } from "../../api/webhook/webhookProcessor";

/**
 * Symbol-based queue coordinator
 * Ensures orders for the same symbol are processed sequentially
 */
class SymbolQueueCoordinator {
  // Map of symbol -> queue of pending requests
  private symbolQueues = new Map<
    string,
    Array<{
      queueId: string;
      data: WebhookPayload<MarketOrder | LimitOrder>;
    }>
  >();

  // Map of symbol -> boolean (true if currently processing)
  private processingLocks = new Map<string, boolean>();

  /**
   * Add a request to the symbol queue and process if available
   */
  async enqueueAndProcess(
    queueId: string,
    data: WebhookPayload<MarketOrder | LimitOrder>
  ): Promise<void> {
    const symbol = data.symbol.replace(".P", "");

    // Add to queue
    if (!this.symbolQueues.has(symbol)) {
      this.symbolQueues.set(symbol, []);
    }
    this.symbolQueues.get(symbol)!.push({ queueId, data });

    logWithContext(LogLevel.Debug, "Request added to symbol queue", {
      symbol,
      queueId,
      queueLength: this.symbolQueues.get(symbol)!.length,
    });

    // Try to process if not already processing
    await this.processNext(symbol);
  }

  /**
   * Process the next request in the queue for a symbol
   */
  private async processNext(symbol: string): Promise<void> {
    // Check if already processing
    if (this.processingLocks.get(symbol)) {
      logWithContext(LogLevel.Debug, "Symbol queue is locked, waiting", {
        symbol,
        queueLength: this.symbolQueues.get(symbol)?.length || 0,
      });
      return;
    }

    // Get next item from queue
    const queue = this.symbolQueues.get(symbol);
    if (!queue || queue.length === 0) {
      return; // Queue is empty
    }

    const nextItem = queue[0];
    if (!nextItem) {
      return;
    }

    // Lock the symbol
    this.processingLocks.set(symbol, true);

    logWithContext(LogLevel.Info, "Processing next request in symbol queue", {
      symbol,
      queueId: nextItem.queueId,
      remainingInQueue: queue.length - 1,
    });

    try {
      // Process the request (this will wait for order fill, handle retries, etc.)
      await processWebhookRequest(nextItem.queueId, nextItem.data);
    } catch (error) {
      logWithContext(
        LogLevel.Error,
        "Error processing request in symbol queue",
        {
          symbol,
          queueId: nextItem.queueId,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    } finally {
      // Remove processed item from queue
      queue.shift();

      // Unlock the symbol
      this.processingLocks.set(symbol, false);

      logWithContext(LogLevel.Debug, "Request processing completed", {
        symbol,
        queueId: nextItem.queueId,
        remainingInQueue: queue.length,
      });

      // Process next item if available
      if (queue.length > 0) {
        // Use setImmediate to allow event loop to process other tasks
        setImmediate(() => {
          this.processNext(symbol).catch((error) => {
            logWithContext(LogLevel.Error, "Error processing next in queue", {
              symbol,
              error: error instanceof Error ? error.message : String(error),
            });
          });
        });
      } else {
        // Clean up empty queue
        this.symbolQueues.delete(symbol);
      }
    }
  }

  /**
   * Get queue status for a symbol
   */
  getQueueStatus(symbol: string): {
    queueLength: number;
    isProcessing: boolean;
  } {
    const queue = this.symbolQueues.get(symbol);
    return {
      queueLength: queue?.length || 0,
      isProcessing: this.processingLocks.get(symbol) || false,
    };
  }
}

export const symbolQueueCoordinator = new SymbolQueueCoordinator();
