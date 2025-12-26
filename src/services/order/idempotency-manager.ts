/**
 * Idempotency Manager
 * Защита от дубликатов ордеров через clientOrderId
 */

import { logWithContext } from "../../infrastructure/logger/logger";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import type { PlaceOrderParams } from "../../core/types";
import { orderStateMachine, OrderState } from "./order-state-machine";

/**
 * Менеджер идемпотентности
 */
export class IdempotencyManager {
  private processedOrders: Map<string, {
    orderId?: string;
    timestamp: number;
    params: PlaceOrderParams;
  }> = new Map();

  // Track processed webhook payloads to prevent duplicate webhook processing
  private processedWebhooks: Map<string, {
    timestamp: number;
    clientOrderId: string;
  }> = new Map();

  private readonly maxAgeMs = 24 * 60 * 60 * 1000; // 24 часа
  private readonly webhookDedupWindowMs = 60 * 1000; // 60 seconds - prevent same webhook from being processed twice within this window

  /**
   * Генерировать clientOrderId если не предоставлен
   * Формат: strategyId_timestamp_sequence (best practice для идемпотентности)
   * @param strategyId - ID стратегии (по умолчанию "webhook")
   * @param timestamp - Временная метка (по умолчанию текущее время)
   * @param sequence - Последовательный номер (автоматически генерируется)
   */
  generateClientOrderId(
    strategyId: string = "webhook",
    timestamp?: number,
    sequence?: number
  ): string {
    const ts = timestamp || Date.now();
    const seq = sequence !== undefined ? sequence : this.getSequence(strategyId, ts);
    return `${strategyId}_${ts}_${seq}`;
  }

  /**
   * Получить sequence number для timestamp
   * Увеличивает sequence для каждого нового ордера с тем же timestamp
   * FIXED: Properly checks all existing orders with same timestamp prefix
   */
  private getSequence(strategyId: string, timestamp: number): number {
    // Find maximum sequence for this timestamp by checking all existing orders
    let maxSeq = 0;
    const prefix = `${strategyId}_${timestamp}_`;
    
    for (const [clientOrderId] of this.processedOrders.entries()) {
      if (clientOrderId.startsWith(prefix)) {
        const parts = clientOrderId.split("_");
        const seq = parseInt(parts[parts.length - 1], 10);
        if (!isNaN(seq) && seq > maxSeq) {
          maxSeq = seq;
        }
      }
    }
    
    // Return next sequence number (maxSeq + 1)
    return maxSeq + 1;
  }

  /**
   * Проверить, был ли уже обработан ордер с таким clientOrderId
   */
  isDuplicate(clientOrderId: string): boolean {
    const existing = this.processedOrders.get(clientOrderId);
    if (!existing) {
      return false;
    }

    // Проверить возраст
    const age = Date.now() - existing.timestamp;
    if (age > this.maxAgeMs) {
      // Слишком старый, удалить
      this.processedOrders.delete(clientOrderId);
      return false;
    }

    // Проверить состояние в state machine
    const state = orderStateMachine.getState(clientOrderId);
    if (state && state !== OrderState.FAILED && state !== OrderState.REJECTED) {
      logWithContext(LogLevel.Warn, "Duplicate order detected", {
        clientOrderId,
        existingOrderId: existing.orderId,
        state,
        age,
      });
      return true;
    }

    return false;
  }

  /**
   * Зарегистрировать ордер как обработанный
   */
  registerOrder(
    clientOrderId: string,
    params: PlaceOrderParams,
    orderId?: string
  ): void {
    this.processedOrders.set(clientOrderId, {
      orderId,
      timestamp: Date.now(),
      params,
    });

    logWithContext(LogLevel.Debug, "Order registered for idempotency", {
      clientOrderId,
      orderId,
    });
  }

  /**
   * Получить информацию о ранее обработанном ордере
   */
  getProcessedOrder(clientOrderId: string): {
    orderId?: string;
    timestamp: number;
    params: PlaceOrderParams;
  } | null {
    const existing = this.processedOrders.get(clientOrderId);
    if (!existing) {
      return null;
    }

    const age = Date.now() - existing.timestamp;
    if (age > this.maxAgeMs) {
      this.processedOrders.delete(clientOrderId);
      return null;
    }

    return existing;
  }

  /**
   * Check if webhook payload was already processed (deduplication)
   * Creates a hash from webhook payload to detect duplicate webhooks
   */
  isDuplicateWebhook(payloadHash: string): {
    isDuplicate: boolean;
    existingClientOrderId?: string;
  } {
    const existing = this.processedWebhooks.get(payloadHash);
    if (!existing) {
      return { isDuplicate: false };
    }

    // Check age
    const age = Date.now() - existing.timestamp;
    if (age > this.webhookDedupWindowMs) {
      // Too old, remove
      this.processedWebhooks.delete(payloadHash);
      return { isDuplicate: false };
    }

    logWithContext(LogLevel.Warn, "Duplicate webhook detected", {
      payloadHash,
      existingClientOrderId: existing.clientOrderId,
      age,
    });

    return {
      isDuplicate: true,
      existingClientOrderId: existing.clientOrderId,
    };
  }

  /**
   * Register webhook as processed
   */
  registerWebhook(payloadHash: string, clientOrderId: string): void {
    this.processedWebhooks.set(payloadHash, {
      timestamp: Date.now(),
      clientOrderId,
    });

    logWithContext(LogLevel.Debug, "Webhook registered for deduplication", {
      payloadHash,
      clientOrderId,
    });
  }

  /**
   * Очистить старые записи
   */
  cleanup(): void {
    const now = Date.now();
    let cleaned = 0;
    let webhooksCleaned = 0;

    // Clean old orders
    for (const [key, value] of this.processedOrders.entries()) {
      const age = now - value.timestamp;
      if (age > this.maxAgeMs) {
        this.processedOrders.delete(key);
        cleaned++;
      }
    }

    // Clean old webhook deduplication entries
    for (const [key, value] of this.processedWebhooks.entries()) {
      const age = now - value.timestamp;
      if (age > this.webhookDedupWindowMs) {
        this.processedWebhooks.delete(key);
        webhooksCleaned++;
      }
    }

    if (cleaned > 0 || webhooksCleaned > 0) {
      logWithContext(LogLevel.Debug, "Idempotency cleanup completed", {
        ordersCleaned: cleaned,
        webhooksCleaned,
        remainingOrders: this.processedOrders.size,
        remainingWebhooks: this.processedWebhooks.size,
      });
    }
  }

  /**
   * Получить статистику
   */
  getStats(): {
    total: number;
    oldest: number | null;
    newest: number | null;
  } {
    if (this.processedOrders.size === 0) {
      return { total: 0, oldest: null, newest: null };
    }

    const timestamps = Array.from(this.processedOrders.values()).map(
      (v) => v.timestamp
    );
    return {
      total: this.processedOrders.size,
      oldest: Math.min(...timestamps),
      newest: Math.max(...timestamps),
    };
  }
}

// Singleton instance
export const idempotencyManager = new IdempotencyManager();

// Периодическая очистка старых записей
setInterval(() => {
  idempotencyManager.cleanup();
}, 60 * 60 * 1000); // Каждый час

