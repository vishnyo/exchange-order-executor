/**
 * Command Queue
 * Строгая очередь команд для Single-Writer Principle
 * Все команды на размещение/отмену/перемещение ордеров проходят через эту очередь
 */

import { EventEmitter } from "events";
import { logWithContext } from "../../infrastructure/logger/logger";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import {
  orderEventBus,
  OrderCommandEvent,
  type PlaceOrderEventData,
  type CancelOrderEventData,
  type MoveOrderEventData,
} from "./order-events";

/**
 * Команда в очереди
 */
export interface QueuedCommand {
  id: string;
  type: OrderCommandEvent;
  data: PlaceOrderEventData | CancelOrderEventData | MoveOrderEventData;
  timestamp: number;
  priority?: number; // Приоритет (меньше = выше приоритет)
}

/**
 * Command Queue для строгой последовательности команд
 * Обеспечивает Single-Writer Principle - только один поток обрабатывает команды
 */
export class CommandQueue extends EventEmitter {
  private queue: QueuedCommand[] = [];
  private processing: boolean = false;
  private currentCommand: QueuedCommand | null = null;

  /**
   * Добавить команду в очередь
   */
  enqueue(command: QueuedCommand): void {
    // Вставить с учетом приоритета
    if (command.priority !== undefined) {
      const insertIndex = this.queue.findIndex(
        (c) => (c.priority || 999) > command.priority!
      );
      if (insertIndex >= 0) {
        this.queue.splice(insertIndex, 0, command);
      } else {
        this.queue.push(command);
      }
    } else {
      this.queue.push(command);
    }

    logWithContext(LogLevel.Debug, "Command enqueued", {
      commandId: command.id,
      type: command.type,
      queueLength: this.queue.length,
    });

    // Запустить обработку если не обрабатывается
    if (!this.processing) {
      this.processNext();
    }
  }

  /**
   * Обработать следующую команду в очереди
   */
  private async processNext(): Promise<void> {
    if (this.processing || this.queue.length === 0) {
      return;
    }

    this.processing = true;
    const command = this.queue.shift()!;
    this.currentCommand = command;

    logWithContext(LogLevel.Debug, "Processing command", {
      commandId: command.id,
      type: command.type,
      queueLength: this.queue.length,
    });

    try {
      // Эмитнуть событие для обработки executor'ом
      this.emit("command", command);

      // Подождать обработки (executor должен эмитнуть событие "command:processed")
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(() => {
          logWithContext(LogLevel.Warn, "Command processing timeout", {
            commandId: command.id,
            type: command.type,
          });
          resolve();
        }, 30000); // 30 секунд таймаут

        this.once(`command:processed:${command.id}`, () => {
          clearTimeout(timeout);
          resolve();
        });
      });
    } catch (error) {
      logWithContext(LogLevel.Error, "Error processing command", {
        commandId: command.id,
        type: command.type,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      this.currentCommand = null;
      this.processing = false;

      // Обработать следующую команду
      setImmediate(() => this.processNext());
    }
  }

  /**
   * Пометить команду как обработанную
   */
  markProcessed(commandId: string): void {
    this.emit(`command:processed:${commandId}`);
  }

  /**
   * Получить текущую команду
   */
  getCurrentCommand(): QueuedCommand | null {
    return this.currentCommand;
  }

  /**
   * Получить длину очереди
   */
  getQueueLength(): number {
    return this.queue.length;
  }

  /**
   * Очистить очередь
   */
  clear(): void {
    this.queue = [];
    logWithContext(LogLevel.Info, "Command queue cleared");
  }

  /**
   * Получить статистику очереди
   */
  getStats(): {
    queueLength: number;
    processing: boolean;
    currentCommand: string | null;
  } {
    return {
      queueLength: this.queue.length,
      processing: this.processing,
      currentCommand: this.currentCommand?.id || null,
    };
  }
}

// Singleton instance
export const commandQueue = new CommandQueue();

