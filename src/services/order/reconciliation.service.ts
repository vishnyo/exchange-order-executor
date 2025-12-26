/**
 * Reconciliation Service
 * Синхронизация состояний ордеров с биржей при старте
 */

import { LogLevel } from "../../infrastructure/logger/logger.types";
import { logWithContext } from "../../infrastructure/logger/logger";
import type { IOrderStatusChecker } from "../queue/queue.interfaces";
import {
  orderStateMachine,
  OrderState,
  OrderStateMachine,
} from "./order-state-machine";
import { orderEventBus, OrderLifecycleEvent } from "./order-events";

/**
 * Сервис для reconciliation при старте
 */
export class ReconciliationService {
  constructor(private orderStatusChecker: IOrderStatusChecker) {}

  /**
   * Синхронизировать все открытые ордера с биржей
   */
  async reconcileAllSymbols(symbols: string[]): Promise<void> {
    logWithContext(LogLevel.Info, "Starting reconciliation with exchange", {
      symbolsCount: symbols.length,
    });

    for (const symbol of symbols) {
      try {
        await this.reconcileSymbol(symbol);
      } catch (error) {
        logWithContext(LogLevel.Error, "Error during reconciliation", {
          symbol,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logWithContext(LogLevel.Info, "Reconciliation completed", {
      symbolsCount: symbols.length,
    });
  }

  /**
   * Синхронизировать ордера для конкретного символа
   */
  async reconcileSymbol(symbol: string): Promise<void> {
    logWithContext(LogLevel.Debug, "Reconciling symbol", { symbol });

    // 1. Получить открытые ордера с биржи
    const openOrdersResult = await this.orderStatusChecker.checkOpenOrders(symbol);
    if (!openOrdersResult || openOrdersResult.retCode !== 0) {
      logWithContext(LogLevel.Warn, "Failed to get open orders from exchange", {
        symbol,
        retCode: openOrdersResult?.retCode,
      });
      return;
    }

    const exchangeOrders = (openOrdersResult.result?.list || []) as Array<{
      orderId?: string;
      orderLinkId?: string;
      orderStatus?: string;
      cumExecQty?: string;
      avgPrice?: string;
      qty?: string;
    }>;

    // 2. Получить активные ордера из state machine
    const stateMachineOrders = orderStateMachine.getOrdersBySymbol(symbol);

    logWithContext(LogLevel.Debug, "Reconciliation data", {
      symbol,
      exchangeOrdersCount: exchangeOrders.length,
      stateMachineOrdersCount: stateMachineOrders.length,
    });

    // 3. Синхронизировать: обновить состояния в state machine на основе данных биржи
    for (const exchangeOrder of exchangeOrders) {
      if (!exchangeOrder.orderId) continue;

      const orderId = exchangeOrder.orderId;
      const clientOrderId = exchangeOrder.orderLinkId;
      const exchangeStatus = exchangeOrder.orderStatus || "";

      // Найти ордер в state machine
      let orderData = orderStateMachine.getOrderData(orderId);
      if (!orderData && clientOrderId) {
        orderData = orderStateMachine.getOrderData(clientOrderId);
      }

      if (orderData) {
        // Обновить состояние на основе статуса биржи
        const newState = OrderStateMachine.mapExchangeStatusToState(exchangeStatus);
        if (newState) {
          const currentState = orderStateMachine.getState(orderId);
          if (currentState !== newState && orderStateMachine.canTransition(orderId, newState)) {
            orderStateMachine.transition(
              orderId,
              newState,
              `Reconciliation: exchange status ${exchangeStatus}`
            );

            // Обновить информацию о частичном исполнении
            if (exchangeOrder.cumExecQty) {
              const filledQty = parseFloat(exchangeOrder.cumExecQty);
              const filledPrice = exchangeOrder.avgPrice
                ? parseFloat(exchangeOrder.avgPrice)
                : undefined;
              orderStateMachine.updatePartialFill(orderId, filledQty, filledPrice);
            }

            // Эмитнуть события если нужно
            if (newState === OrderState.FILLED) {
              orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_FILLED, {
                orderId,
                clientOrderId: orderData.clientOrderId,
                symbol,
                state: OrderState.FILLED,
                filledQty: parseFloat(exchangeOrder.cumExecQty || "0"),
                totalQty: parseFloat(exchangeOrder.qty || "0"),
                filledPrice: exchangeOrder.avgPrice
                  ? parseFloat(exchangeOrder.avgPrice)
                  : undefined,
                timestamp: Date.now(),
              });
            }
          }
        }
      } else {
        // Ордер есть на бирже, но нет в state machine - возможно был создан до рестарта
        // Создать запись в state machine на основе данных биржи
        logWithContext(LogLevel.Info, "Found orphaned order on exchange", {
          symbol,
          orderId,
          clientOrderId,
          status: exchangeStatus,
        });

        // Можно создать запись, но лучше просто залогировать
        // Т.к. мы не знаем полные параметры ордера
      }
    }

    // 4. Проверить ордера в state machine, которых нет на бирже
    for (const stateMachineOrder of stateMachineOrders) {
      const orderId = stateMachineOrder.orderId;
      if (!orderId) continue;

      const existsOnExchange = exchangeOrders.some(
        (eo) => eo.orderId === orderId || eo.orderLinkId === stateMachineOrder.clientOrderId
      );

      if (!existsOnExchange) {
        // Ордер в state machine, но не на бирже
        // Проверить статус через API
        try {
          const statusResult = await this.orderStatusChecker.checkOrderStatus(orderId, symbol);
          if (statusResult.filled) {
            // Ордер был исполнен
            orderStateMachine.transition(
              orderId,
              OrderState.FILLED,
              "Reconciliation: order filled but not in open orders"
            );
            orderEventBus.emitLifecycleEvent(OrderLifecycleEvent.ORDER_FILLED, {
              orderId,
              clientOrderId: stateMachineOrder.clientOrderId,
              symbol,
              state: OrderState.FILLED,
              filledQty: stateMachineOrder.filledQty,
              totalQty: stateMachineOrder.totalQty,
              filledPrice: stateMachineOrder.filledPrice,
              timestamp: Date.now(),
            });
          } else if (
            statusResult.orderStatus === "Cancelled" ||
            statusResult.orderStatus === "Rejected"
          ) {
            // Ордер был отменен или отклонен
            const newState =
              statusResult.orderStatus === "Cancelled"
                ? OrderState.CANCELED
                : OrderState.REJECTED;
            orderStateMachine.transition(
              orderId,
              newState,
              `Reconciliation: ${statusResult.orderStatus}`
            );
          }
        } catch (error) {
          logWithContext(LogLevel.Warn, "Failed to check order status during reconciliation", {
            symbol,
            orderId,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }
}

