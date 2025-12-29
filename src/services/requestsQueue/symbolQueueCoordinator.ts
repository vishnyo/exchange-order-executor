import { LogLevel, WebhookPayload, MarketOrder, LimitOrder } from "src/types";
import { logWithContext } from "src/services/logger/logger";
import { processWebhookRequest } from "src/services/webhookProcessor/webhookProcessor";

/**
 * Symbol-based queue coordinator
 * Ensures orders for the same symbol are processed one after another
 */
class SymbolQueueCoordinator {
  // Map of symbol -> queue of pending requests
  private symbolQueues = new Map<
    string,
    Array<{
      data: WebhookPayload<MarketOrder | LimitOrder>;
    }>
  >();

  // Map of symbol -> boolean (true if currently processing)
  private processingLocks = new Map<string, boolean>();

  /**
   * Queue a request for processing (processes one after another per symbol)
   */
  async queue(data: WebhookPayload<MarketOrder | LimitOrder>): Promise<void> {
    const symbol = data.symbol.replace(".P", "");

    if (!this.symbolQueues.has(symbol)) {
      this.symbolQueues.set(symbol, []);
    }
    this.symbolQueues.get(symbol)!.push({ data });

    logWithContext(LogLevel.Info, "Request added to symbol queue", {
      symbol,
      queueLength: this.symbolQueues.get(symbol)!.length,
    });

    // Try to process if not already processing
    await this.processNext(symbol);
  }

  /**
   * Process the next request in the queue for a symbol
   */
  private async processNext(symbol: string): Promise<void> {
    if (this.processingLocks.get(symbol)) {
      logWithContext(LogLevel.Info, "Symbol queue is locked, waiting", {
        symbol,
        queueLength: this.symbolQueues.get(symbol)?.length || 0,
      });
      return;
    }

    // Get next item from queue
    const queue = this.symbolQueues.get(symbol);
    if (!queue || queue.length === 0) {
      return;
    }

    const nextItem = queue[0];
    if (!nextItem) {
      return;
    }

    this.processingLocks.set(symbol, true);

    logWithContext(LogLevel.Info, "Processing next request in symbol queue", {
      symbol,
      remainingInQueue: queue.length - 1,
    });

    try {
      // Process the request (this will wait for order fill, handle retries, etc.)
      await processWebhookRequest(nextItem.data);
    } catch (error) {
      logWithContext(
        LogLevel.Error,
        "Error processing request in symbol queue",
        {
          symbol,
          error: error instanceof Error ? error.message : String(error),
        }
      );
    } finally {
      queue.shift();

      this.processingLocks.set(symbol, false);

      logWithContext(LogLevel.Info, "Request processing completed", {
        symbol,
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
        this.symbolQueues.delete(symbol);
      }
    }
  }
}

export const symbolQueueCoordinator = new SymbolQueueCoordinator();
