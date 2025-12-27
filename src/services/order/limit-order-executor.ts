/**
 * Limit Order Executor (Event-Driven)
 * Single-Writer компонент для исполнения лимит-ордеров
 * Слушает события команд и обрабатывает их строго последовательно
 *
 * Архитектура:
 * - Event-Driven: реагирует на события, не вызывается напрямую
 * - Single-Writer: только этот executor может отправлять ордера на биржу
 * - State Machine: каждый ордер имеет детерминированное состояние
 * - WebSocket = источник истины, REST = fallback
 */

import type { PlaceOrderParams, OrderResult } from "../../core/types";
import { OrderType } from "../../core/types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import { logWithContext } from "../../infrastructure/logger/logger";
import type { BybitClientInterface } from "./order.types";
import {
  orderStateMachine,
  OrderState,
  OrderStateMachine,
} from "./order-state-machine";
import {
  orderEventBus,
  OrderCommandEvent,
  OrderLifecycleEvent,
  ExchangeEvent,
  type PlaceOrderEventData,
  type CancelOrderEventData,
  type MoveOrderEventData,
} from "./order-events";
import { idempotencyManager } from "./idempotency-manager";
import { OrderService } from "./order.service";
import { commandQueue, type QueuedCommand } from "./command-queue";

/**
 * Event-Driven Limit Order Executor
 * Обрабатывает команды из очереди и управляет lifecycle ордеров
 */
export class LimitOrderExecutor {
  private timeoutTimers: Map<string, NodeJS.Timeout> = new Map();
  private readonly defaultTimeoutMs = 5 * 60 * 1000; // 5 минут по умолчанию

  constructor(
    private client: BybitClientInterface,
    private orderService: OrderService
  ) {
    this.setupCommandHandlers();
    this.setupExchangeUpdateHandler();
    this.setupTimeoutHandler();
  }

  /**
   * Настроить обработчики команд из очереди
   */
  private setupCommandHandlers(): void {
    // Слушать команды из очереди
    commandQueue.on("command", async (command: QueuedCommand) => {
      try {
        await this.handleCommand(command);
      } catch (error) {
        logWithContext(LogLevel.Error, "Error handling command", {
          commandId: command.id,
          type: command.type,
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        // Пометить команду как обработанную
        commandQueue.markProcessed(command.id);
      }
    });
  }

  /**
   * Обработать команду из очереди
   */
  private async handleCommand(command: QueuedCommand): Promise<void> {
    switch (command.type) {
      case OrderCommandEvent.PLACE_LIMIT_ORDER:
      case OrderCommandEvent.PLACE_MARKET_ORDER:
        await this.handlePlaceOrder(command.data as PlaceOrderEventData);
        break;
      case OrderCommandEvent.CANCEL_ORDER:
        await this.handleCancelOrder(command.data as CancelOrderEventData);
        break;
      case OrderCommandEvent.MOVE_ORDER:
        await this.handleMoveOrder(command.data as MoveOrderEventData);
        break;
      default:
        logWithContext(LogLevel.Warn, "Unknown command type", {
          commandId: command.id,
          type: command.type,
        });
    }
  }

  /**
   * Обработать команду размещения ордера
   */
  private async handlePlaceOrder(data: PlaceOrderEventData): Promise<void> {
    const { clientOrderId, params } = data;

    // 1. Проверить идемпотентность
    if (idempotencyManager.isDuplicate(clientOrderId)) {
      const existing = idempotencyManager.getProcessedOrder(clientOrderId);
      logWithContext(LogLevel.Warn, "Duplicate order prevented", {
        clientOrderId,
        existingOrderId: existing?.orderId,
      });

      orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_FAILED, {
        orderId: clientOrderId, // Используем clientOrderId как orderId до размещения
        clientOrderId,
        symbol: params.symbol,
        state: OrderState.FAILED,
        error: `Duplicate order detected: ${clientOrderId}`,
        timestamp: Date.now(),
      });
      return;
    }

    // 2. Создать ордер в state machine (если еще не создан)
    let stateData = orderStateMachine.getOrderData(clientOrderId);
    if (!stateData) {
      stateData = orderStateMachine.createOrder(
        clientOrderId,
        params.symbol,
        params.quantity
      );
    }

    // 3. Перейти в состояние PLACING
    if (orderStateMachine.getState(clientOrderId) === OrderState.NEW) {
      orderStateMachine.transition(
        clientOrderId,
        OrderState.PLACING,
        "Starting order placement"
      );
    }

    try {
      // 4. Валидация и подготовка параметров
      const validatedParams = await this.orderService.validateAndAdjustQuantity(
        params.symbol,
        params.quantity
      );

      if (!validatedParams) {
        orderStateMachine.transition(
          clientOrderId,
          OrderState.FAILED,
          "Validation failed"
        );
        orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_FAILED, {
          orderId: clientOrderId, // Используем clientOrderId как orderId до размещения
          clientOrderId,
          symbol: params.symbol,
          state: OrderState.FAILED,
          error: "Validation failed",
          timestamp: Date.now(),
        });
        return;
      }

      // 5. Округлить цену для limit ордеров (если указана)
      let finalPrice = params.price;
      if (params.orderType === OrderType.Limit && params.price !== undefined) {
        try {
          const instrumentInfo = await this.client.getInstrumentInfo(
            params.symbol
          );
          if (instrumentInfo?.tickSize) {
            const tick = parseFloat(instrumentInfo.tickSize);
            if (tick > 0) {
              // Round to nearest tick size
              finalPrice = Math.round(params.price / tick) * tick;
              // Preserve precision based on tickSize decimal places
              const decimals = instrumentInfo.tickSize.includes(".")
                ? instrumentInfo.tickSize.split(".")[1].length
                : 0;
              finalPrice = parseFloat(finalPrice.toFixed(decimals));

              if (finalPrice !== params.price) {
                logWithContext(LogLevel.Info, "Price rounded to tickSize", {
                  symbol: params.symbol,
                  originalPrice: params.price,
                  roundedPrice: finalPrice,
                  tickSize: instrumentInfo.tickSize,
                });
              }
            }
          }
        } catch (error) {
          logWithContext(
            LogLevel.Warn,
            "Failed to get instrument info for price rounding",
            {
              symbol: params.symbol,
              error: error instanceof Error ? error.message : String(error),
              note: "Using original price without rounding",
            }
          );
        }
      }

      // 6. Разместить ордер на бирже
      const orderParams: PlaceOrderParams = {
        ...params,
        clientOrderId,
        quantity: validatedParams.quantity, // Quantity НЕ изменяется - используется оригинальное значение
        price: finalPrice, // Цена округлена по tickSize
      };

      let result: OrderResult;

      if (
        params.orderType === OrderType.Limit &&
        params.limitOrderRetry?.enabled
      ) {
        // Использовать retry логику для лимит-ордеров
        result = await this.orderService.placeLimitOrderWithRetry(orderParams);
      } else {
        // Обычное размещение
        result = await this.client.placeOrder(orderParams);
      }

      // 6. Обработать результат
      if (result.success && result.orderId) {
        // Зарегистрировать в idempotency manager
        idempotencyManager.registerOrder(
          clientOrderId,
          orderParams,
          result.orderId
        );

        // Обновить state machine с orderId
        orderStateMachine.setOrderId(clientOrderId, result.orderId);

        // Перейти в состояние OPEN
        orderStateMachine.transition(
          clientOrderId,
          OrderState.OPEN,
          "Order placed successfully"
        );

        // Эмитнуть событие размещения
        orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_PLACED, {
          orderId: result.orderId,
          clientOrderId,
          symbol: params.symbol,
          state: OrderState.OPEN,
          totalQty: params.quantity,
          timestamp: Date.now(),
        });

        // Установить таймаут для лимит-ордеров
        if (params.orderType === OrderType.Limit) {
          this.setOrderTimeout(result.orderId, params.symbol, clientOrderId);
        }

        logWithContext(LogLevel.Info, "Order placed successfully", {
          orderId: result.orderId,
          clientOrderId,
          symbol: params.symbol,
          state: OrderState.OPEN,
        });
      } else {
        // Ошибка размещения
        orderStateMachine.transition(
          clientOrderId,
          OrderState.FAILED,
          result.error || "Placement failed"
        );

        orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_FAILED, {
          orderId: result.orderId || clientOrderId,
          clientOrderId,
          symbol: params.symbol,
          state: OrderState.FAILED,
          error: result.error,
          timestamp: Date.now(),
        });

        logWithContext(LogLevel.Error, "Order placement failed", {
          clientOrderId,
          symbol: params.symbol,
          error: result.error,
        });
      }
    } catch (error) {
      // Обработка исключений
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      orderStateMachine.transition(
        clientOrderId,
        OrderState.FAILED,
        errorMessage
      );

      orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_FAILED, {
        orderId: clientOrderId, // Используем clientOrderId как orderId до размещения
        clientOrderId,
        symbol: params.symbol,
        state: OrderState.FAILED,
        error: errorMessage,
        timestamp: Date.now(),
      });

      logWithContext(LogLevel.Error, "Exception during order placement", {
        clientOrderId,
        symbol: params.symbol,
        error: errorMessage,
        stack: error instanceof Error ? error.stack : undefined,
      });
    }
  }

  /**
   * Обработать команду отмены ордера
   */
  private async handleCancelOrder(data: CancelOrderEventData): Promise<void> {
    const { orderId, symbol, clientOrderId, reason } = data;

    const orderKey = orderId || clientOrderId;
    if (!orderKey) {
      logWithContext(
        LogLevel.Warn,
        "Cannot cancel order: no orderId or clientOrderId",
        {
          symbol,
        }
      );
      return;
    }

    const orderData = orderStateMachine.getOrderData(orderKey);
    if (!orderData) {
      logWithContext(LogLevel.Warn, "Order not found in state machine", {
        orderKey,
        symbol,
      });
      return;
    }

    const currentState = orderStateMachine.getState(orderKey);
    if (
      currentState === OrderState.FILLED ||
      currentState === OrderState.CANCELED
    ) {
      logWithContext(LogLevel.Warn, "Cannot cancel order in final state", {
        orderKey,
        state: currentState,
      });
      return;
    }

    // Отменить таймаут если есть
    this.clearOrderTimeout(orderId || orderKey);

    // Отменить ордер на бирже
    const result = await this.client.cancelOrder(orderId || orderKey, symbol);

    if (result.success) {
      orderStateMachine.transition(
        orderKey,
        OrderState.CANCELED,
        reason || "Order canceled"
      );
      orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_CANCELED, {
        orderId: orderId || orderKey,
        clientOrderId: clientOrderId || orderKey,
        symbol,
        state: OrderState.CANCELED,
        timestamp: Date.now(),
      });

      logWithContext(LogLevel.Info, "Order canceled successfully", {
        orderId: orderId || orderKey,
        symbol,
        reason,
      });
    } else {
      logWithContext(LogLevel.Error, "Failed to cancel order", {
        orderId: orderId || orderKey,
        symbol,
        error: result.error,
      });
    }
  }

  /**
   * Обработать команду перемещения ордера (cancel + replace)
   */
  private async handleMoveOrder(data: MoveOrderEventData): Promise<void> {
    const { orderId, clientOrderId, symbol, newPrice } = data;

    logWithContext(LogLevel.Info, "Moving order (cancel + replace)", {
      orderId,
      clientOrderId,
      symbol,
      newPrice,
    });

    // 1. Отменить текущий ордер
    await this.handleCancelOrder({
      orderId,
      clientOrderId,
      symbol,
      reason: "Moving order to new price",
      timestamp: Date.now(),
    });

    // 2. Получить параметры оригинального ордера
    const orderData = orderStateMachine.getOrderData(orderId || clientOrderId);
    if (!orderData) {
      logWithContext(
        LogLevel.Error,
        "Cannot move order: original order data not found",
        {
          orderId,
          clientOrderId,
          symbol,
        }
      );
      return;
    }

    // 3. Получить параметры из idempotency manager
    const processedOrder = idempotencyManager.getProcessedOrder(clientOrderId);
    if (!processedOrder || !processedOrder.params) {
      logWithContext(
        LogLevel.Error,
        "Cannot move order: original params not found",
        {
          orderId,
          clientOrderId,
          symbol,
        }
      );
      return;
    }

    // 4. Создать новый ордер с новой ценой
    const strategyId = clientOrderId?.split("_")[0] || "webhook";
    const newClientOrderId = idempotencyManager.generateClientOrderId(
      strategyId,
      Date.now()
    );

    const newParams: PlaceOrderParams = {
      ...processedOrder.params,
      clientOrderId: newClientOrderId,
      price: newPrice,
    };

    // 5. Добавить команду размещения в очередь
    const placeCommand: QueuedCommand = {
      id: `move_${Date.now()}_${Math.random()}`,
      type: OrderCommandEvent.PLACE_LIMIT_ORDER,
      data: {
        clientOrderId: newClientOrderId,
        params: newParams,
        timestamp: Date.now(),
      },
      timestamp: Date.now(),
    };

    commandQueue.enqueue(placeCommand);

    logWithContext(LogLevel.Info, "Order move command enqueued", {
      originalOrderId: orderId,
      newClientOrderId,
      symbol,
      newPrice,
    });
  }

  /**
   * Обработать обновление от биржи (WebSocket или REST)
   */
  private handleExchangeUpdate(
    orderId: string,
    symbol: string,
    status: string,
    filledQty?: string,
    avgPrice?: string
  ): void {
    // Найти ордер по orderId или clientOrderId
    const orderData = orderStateMachine.getOrderData(orderId);
    if (!orderData) {
      logWithContext(LogLevel.Debug, "Order not found in state machine", {
        orderId,
        symbol,
        status,
      });
      return;
    }

    const clientOrderId = orderData.clientOrderId || orderId;
    const newState = OrderStateMachine.mapExchangeStatusToState(status);

    // Обновить информацию о частичном исполнении
    if (filledQty) {
      const filledQtyNum = parseFloat(filledQty);
      const filledPriceNum = avgPrice ? parseFloat(avgPrice) : undefined;

      orderStateMachine.updatePartialFill(
        orderId,
        filledQtyNum,
        filledPriceNum
      );

      // Если частично исполнен, эмитнуть событие
      if (orderStateMachine.getState(orderId) === OrderState.PARTIAL) {
        orderEventBus.emitLifecycleEvent(
          OrderLifecycleEvent.ORDER_PARTIALLY_FILLED,
          {
            orderId,
            clientOrderId,
            symbol,
            state: OrderState.PARTIAL,
            filledQty: filledQtyNum,
            totalQty: orderData.totalQty,
            filledPrice: filledPriceNum,
            timestamp: Date.now(),
          }
        );
      }
    }

    // Перейти в новое состояние если нужно
    if (newState) {
      const currentState = orderStateMachine.getState(orderId);

      // Prevent duplicate state transitions and events
      // If already in final state (FILLED, CANCELED, etc.), skip processing
      if (currentState === newState) {
        logWithContext(
          LogLevel.Debug,
          "Order already in target state, skipping duplicate update",
          {
            orderId,
            symbol,
            state: currentState,
            status,
          }
        );
        return;
      }

      // Additional check: if already in FILLED state, don't process any more updates
      if (currentState === OrderState.FILLED) {
        logWithContext(
          LogLevel.Debug,
          "Order already filled, ignoring subsequent updates",
          {
            orderId,
            symbol,
            status,
          }
        );
        return;
      }

      if (orderStateMachine.canTransition(orderId, newState)) {
        orderStateMachine.transition(
          orderId,
          newState,
          `Exchange update: ${status}`
        );

        // Очистить таймаут при финальных состояниях
        if (
          newState === OrderState.FILLED ||
          newState === OrderState.CANCELED ||
          newState === OrderState.REJECTED ||
          newState === OrderState.FAILED
        ) {
          this.clearOrderTimeout(orderId);
        }

        // Эмитнуть соответствующие события
        // Only emit if we actually transitioned (not already in that state)
        if (newState === OrderState.FILLED) {
          const data = orderStateMachine.getOrderData(orderId);
          orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_FILLED, {
            orderId,
            clientOrderId,
            symbol,
            state: OrderState.FILLED,
            filledQty: data?.filledQty,
            totalQty: data?.totalQty,
            filledPrice: data?.filledPrice,
            timestamp: Date.now(),
          });
        } else if (newState === OrderState.CANCELED) {
          orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_CANCELED, {
            orderId,
            clientOrderId,
            symbol,
            state: OrderState.CANCELED,
            timestamp: Date.now(),
          });
        } else if (newState === OrderState.REJECTED) {
          orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_REJECTED, {
            orderId,
            clientOrderId,
            symbol,
            state: OrderState.REJECTED,
            timestamp: Date.now(),
          });
        }
      } else {
        logWithContext(LogLevel.Warn, "Invalid state transition attempted", {
          orderId,
          symbol,
          currentState,
          newState,
          status,
        });
      }
    }
  }

  /**
   * Настроить обработчик обновлений от биржи
   */
  private setupExchangeUpdateHandler(): void {
    orderEventBus.onExchangeUpdate((data) => {
      this.handleExchangeUpdate(
        data.orderId,
        data.symbol,
        data.status,
        data.filledQty,
        data.avgPrice
      );
    });
  }

  /**
   * Установить таймаут для ордера
   */
  private setOrderTimeout(
    orderId: string,
    symbol: string,
    clientOrderId: string,
    timeoutMs?: number
  ): void {
    // Очистить существующий таймаут если есть
    this.clearOrderTimeout(orderId);

    const timeout = timeoutMs || this.defaultTimeoutMs;
    const timer = setTimeout(() => {
      // Проверить состояние ордера
      const state = orderStateMachine.getState(orderId);
      if (
        state === OrderState.OPEN ||
        state === OrderState.PARTIAL ||
        state === OrderState.PLACING
      ) {
        // Эмитнуть событие таймаута
        orderEventBus.emitTimeout(orderId, symbol);
        logWithContext(LogLevel.Warn, "Order timeout", {
          orderId,
          clientOrderId,
          symbol,
          state,
          timeoutMs: timeout,
        });
      }

      this.timeoutTimers.delete(orderId);
    }, timeout);

    this.timeoutTimers.set(orderId, timer);
  }

  /**
   * Очистить таймаут ордера
   */
  private clearOrderTimeout(orderId: string): void {
    const timer = this.timeoutTimers.get(orderId);
    if (timer) {
      clearTimeout(timer);
      this.timeoutTimers.delete(orderId);
    }
  }

  /**
   * Очистить таймаут по orderId (публичный метод для очистки при удалении ордера)
   */
  clearTimeoutForOrder(orderId: string): void {
    this.clearOrderTimeout(orderId);
  }

  /**
   * Настроить обработчик таймаутов
   */
  private setupTimeoutHandler(): void {
    orderEventBus.on(
      ExchangeEvent.TIMEOUT,
      (data: { orderId: string; symbol: string }) => {
        const { orderId, symbol } = data;
        const orderData = orderStateMachine.getOrderData(orderId);
        if (!orderData) {
          return;
        }

        const state = orderStateMachine.getState(orderId);
        logWithContext(LogLevel.Info, "Processing order timeout", {
          orderId,
          symbol,
          state,
        });

        // По умолчанию отменяем ордер при таймауте
        // Можно настроить другую логику (например, market fallback)
        if (state === OrderState.OPEN || state === OrderState.PARTIAL) {
          const cancelCommand: QueuedCommand = {
            id: `timeout_cancel_${Date.now()}_${Math.random()}`,
            type: OrderCommandEvent.CANCEL_ORDER,
            data: {
              orderId,
              clientOrderId: orderData.clientOrderId,
              symbol,
              reason: "Order timeout",
              timestamp: Date.now(),
            },
            timestamp: Date.now(),
          };

          commandQueue.enqueue(cancelCommand);
        }
      }
    );
  }
}
