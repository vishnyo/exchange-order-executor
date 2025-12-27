/**
 * Order State Machine
 * Детерминированная машина состояний для лимит-ордеров
 * Защищает от фантомных позиций и невалидных переходов
 */

import { LogLevel } from "../../infrastructure/logger/logger.types";
import { logWithContext } from "../../infrastructure/logger/logger";

/**
 * Состояния ордера в state machine
 */
export enum OrderState {
  NEW = "NEW", // Ордер создан, но еще не отправлен на биржу
  PLACING = "PLACING", // Отправка на биржу в процессе
  OPEN = "OPEN", // Ордер размещен на бирже, ожидает исполнения
  PARTIAL = "PARTIAL", // Ордер частично исполнен
  FILLED = "FILLED", // Ордер полностью исполнен
  CANCELED = "CANCELED", // Ордер отменен
  REJECTED = "REJECTED", // Ордер отклонен биржей
  FAILED = "FAILED", // Ошибка при размещении
}

/**
 * Валидные переходы состояний
 */
const VALID_TRANSITIONS: Map<OrderState, Set<OrderState>> = new Map([
  [OrderState.NEW, new Set([OrderState.PLACING, OrderState.FAILED])],
  [
    OrderState.PLACING,
    new Set([OrderState.OPEN, OrderState.REJECTED, OrderState.FAILED]),
  ],
  [
    OrderState.OPEN,
    new Set([OrderState.PARTIAL, OrderState.FILLED, OrderState.CANCELED]),
  ],
  [OrderState.PARTIAL, new Set([OrderState.FILLED, OrderState.CANCELED])],
  // Финальные состояния - нельзя перейти из них
  [OrderState.FILLED, new Set()],
  [OrderState.CANCELED, new Set()],
  [OrderState.REJECTED, new Set()],
  [OrderState.FAILED, new Set()],
]);

/**
 * Метаданные ордера для state machine
 */
export interface OrderStateData {
  orderId?: string;
  clientOrderId?: string;
  symbol: string;
  state: OrderState;
  timestamp: number;
  filledQty?: number;
  totalQty?: number;
  filledPrice?: number;
  error?: string;
  // История переходов для отладки
  stateHistory: Array<{
    state: OrderState;
    timestamp: number;
    reason?: string;
  }>;
}

/**
 * State Machine для управления состоянием ордера
 */
export class OrderStateMachine {
  private orders: Map<string, OrderStateData> = new Map(); // orderId или clientOrderId -> data

  /**
   * Создать новый ордер в состоянии NEW
   */
  createOrder(
    clientOrderId: string,
    symbol: string,
    totalQty: number
  ): OrderStateData {
    const data: OrderStateData = {
      clientOrderId,
      symbol,
      state: OrderState.NEW,
      timestamp: Date.now(),
      totalQty,
      stateHistory: [{ state: OrderState.NEW, timestamp: Date.now() }],
    };

    this.orders.set(clientOrderId, data);
    logWithContext(LogLevel.Debug, "Order created in state machine", {
      clientOrderId,
      symbol,
      state: OrderState.NEW,
    });

    return data;
  }

  /**
   * Переход в новое состояние с валидацией
   */
  transition(orderKey: string, newState: OrderState, reason?: string): boolean {
    const data = this.orders.get(orderKey);
    if (!data) {
      logWithContext(LogLevel.Warn, "Order not found in state machine", {
        orderKey,
        newState,
      });
      return false;
    }

    const currentState = data.state;
    const validTransitions = VALID_TRANSITIONS.get(currentState);

    if (!validTransitions || !validTransitions.has(newState)) {
      logWithContext(LogLevel.Error, "Invalid state transition", {
        orderKey,
        currentState,
        newState,
        validTransitions: Array.from(validTransitions || []),
      });
      return false;
    }

    // Обновить состояние
    data.state = newState;
    data.timestamp = Date.now();
    if (reason) {
      data.stateHistory.push({
        state: newState,
        timestamp: Date.now(),
        reason,
      });
    } else {
      data.stateHistory.push({
        state: newState,
        timestamp: Date.now(),
      });
    }

    logWithContext(LogLevel.Debug, "Order state transitioned", {
      orderKey,
      from: currentState,
      to: newState,
      reason,
    });

    return true;
  }

  /**
   * Обновить orderId после размещения на бирже
   */
  setOrderId(clientOrderId: string, orderId: string): boolean {
    const data = this.orders.get(clientOrderId);
    if (!data) {
      return false;
    }

    data.orderId = orderId;
    // Также добавить в map по orderId для быстрого поиска
    this.orders.set(orderId, data);

    logWithContext(LogLevel.Debug, "Order ID set in state machine", {
      clientOrderId,
      orderId,
      state: data.state,
    });

    return true;
  }

  /**
   * Обновить информацию о частичном исполнении
   */
  updatePartialFill(
    orderKey: string,
    filledQty: number,
    filledPrice?: number
  ): boolean {
    const data = this.orders.get(orderKey);
    if (!data) {
      return false;
    }

    // Don't update if already in final state (FILLED)
    // This prevents unnecessary updates when WebSocket sends duplicate fill notifications
    if (data.state === OrderState.FILLED) {
      logWithContext(
        LogLevel.Debug,
        "Order already filled, skipping partial fill update",
        {
          orderKey,
          filledQty,
          currentFilledQty: data.filledQty,
        }
      );
      return false;
    }

    data.filledQty = filledQty;
    if (filledPrice) {
      data.filledPrice = filledPrice;
    }

    // Перейти в PARTIAL если еще не там
    if (data.state === OrderState.OPEN) {
      this.transition(orderKey, OrderState.PARTIAL, "Partial fill detected");
    }

    logWithContext(LogLevel.Debug, "Partial fill updated", {
      orderKey,
      filledQty,
      filledPrice,
      totalQty: data.totalQty,
      state: data.state,
    });

    return true;
  }

  /**
   * Получить текущее состояние ордера
   */
  getState(orderKey: string): OrderState | null {
    const data = this.orders.get(orderKey);
    return data?.state || null;
  }

  /**
   * Получить данные ордера
   */
  getOrderData(orderKey: string): OrderStateData | null {
    return this.orders.get(orderKey) || null;
  }

  /**
   * Проверить, можно ли перейти в состояние
   */
  canTransition(orderKey: string, newState: OrderState): boolean {
    const data = this.orders.get(orderKey);
    if (!data) {
      return false;
    }

    const validTransitions = VALID_TRANSITIONS.get(data.state);
    return validTransitions?.has(newState) || false;
  }

  /**
   * Маппинг OrderStatus от биржи в OrderState
   */
  static mapExchangeStatusToState(exchangeStatus: string): OrderState | null {
    const statusUpper = exchangeStatus.toUpperCase();
    switch (statusUpper) {
      case "NEW":
      case "CREATED":
        return OrderState.OPEN;
      case "PARTIALLYFILLED":
      case "PARTIALLY_FILLED":
        return OrderState.PARTIAL;
      case "FILLED":
        return OrderState.FILLED;
      case "CANCELLED":
      case "CANCELED":
        return OrderState.CANCELED;
      case "REJECTED":
        return OrderState.REJECTED;
      default:
        return null;
    }
  }

  /**
   * Удалить ордер из state machine (после финального состояния)
   */
  removeOrder(orderKey: string): boolean {
    const data = this.orders.get(orderKey);
    if (!data) {
      return false;
    }

    // Удалить по обоим ключам если есть orderId
    this.orders.delete(orderKey);
    if (data.orderId && data.orderId !== orderKey) {
      this.orders.delete(data.orderId);
    }
    if (data.clientOrderId && data.clientOrderId !== orderKey) {
      this.orders.delete(data.clientOrderId);
    }

    logWithContext(LogLevel.Debug, "Order removed from state machine", {
      orderKey,
      finalState: data.state,
    });

    return true;
  }

  /**
   * Получить все активные ордера (не в финальных состояниях)
   */
  getActiveOrders(): OrderStateData[] {
    const finalStates = new Set([
      OrderState.FILLED,
      OrderState.CANCELED,
      OrderState.REJECTED,
      OrderState.FAILED,
    ]);

    return Array.from(this.orders.values()).filter(
      (data) => !finalStates.has(data.state)
    );
  }

  /**
   * Получить ордера по символу
   */
  getOrdersBySymbol(symbol: string): OrderStateData[] {
    return Array.from(this.orders.values()).filter(
      (data) => data.symbol === symbol
    );
  }
}

// Singleton instance
export const orderStateMachine = new OrderStateMachine();
