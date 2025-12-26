/**
 * Order Events System
 * Event-Driven архитектура для lifecycle ордеров
 */

import { EventEmitter } from "events";
import type { PlaceOrderParams, OrderResult } from "../../core/types";
import { OrderState } from "./order-state-machine";

/**
 * События для размещения ордеров
 */
export enum OrderCommandEvent {
  PLACE_LIMIT_ORDER = "PLACE_LIMIT_ORDER",
  PLACE_MARKET_ORDER = "PLACE_MARKET_ORDER",
  CANCEL_ORDER = "CANCEL_ORDER",
  MOVE_ORDER = "MOVE_ORDER", // Отменить и разместить новый с другой ценой
}

/**
 * События lifecycle ордера
 */
export enum OrderLifecycleEvent {
  ORDER_PLACED = "ORDER_PLACED", // Ордер успешно размещен на бирже
  ORDER_PARTIALLY_FILLED = "ORDER_PARTIALLY_FILLED", // Ордер частично исполнен
  ORDER_FILLED = "ORDER_FILLED", // Ордер полностью исполнен
  ORDER_CANCELED = "ORDER_CANCELED", // Ордер отменен
  ORDER_REJECTED = "ORDER_REJECTED", // Ордер отклонен биржей
  ORDER_FAILED = "ORDER_FAILED", // Ошибка при размещении
  ORDER_STATE_CHANGED = "ORDER_STATE_CHANGED", // Изменение состояния в state machine
}

/**
 * События от биржи
 */
export enum ExchangeEvent {
  EXCHANGE_ORDER_UPDATE = "EXCHANGE_ORDER_UPDATE", // Обновление от WebSocket/REST
  TIMEOUT = "TIMEOUT", // Таймаут ожидания исполнения
}

/**
 * Данные события размещения ордера
 */
export interface PlaceOrderEventData {
  clientOrderId: string;
  params: PlaceOrderParams;
  timestamp: number;
}

/**
 * Данные события отмены ордера
 */
export interface CancelOrderEventData {
  orderId: string;
  clientOrderId?: string;
  symbol: string;
  reason?: string;
  timestamp: number;
}

/**
 * Данные события перемещения ордера (cancel + replace)
 */
export interface MoveOrderEventData {
  orderId: string;
  clientOrderId: string;
  symbol: string;
  newPrice: number;
  timestamp: number;
}

/**
 * Данные события lifecycle ордера
 */
export interface OrderLifecycleEventData {
  orderId: string;
  clientOrderId?: string;
  symbol: string;
  state: OrderState;
  filledQty?: number;
  totalQty?: number;
  filledPrice?: number;
  error?: string;
  timestamp: number;
}

/**
 * Данные события обновления от биржи
 */
export interface ExchangeOrderUpdateEventData {
  orderId: string;
  symbol: string;
  status: string;
  filledQty?: string;
  avgPrice?: string;
  timestamp: number;
}

/**
 * Event Bus для ордеров
 */
export class OrderEventBus extends EventEmitter {
  /**
   * Эмитнуть команду размещения ордера
   */
  emitPlaceOrder(
    clientOrderId: string,
    params: PlaceOrderParams
  ): void {
    const eventType =
      params.orderType === "Limit"
        ? OrderCommandEvent.PLACE_LIMIT_ORDER
        : OrderCommandEvent.PLACE_MARKET_ORDER;

    const data: PlaceOrderEventData = {
      clientOrderId,
      params,
      timestamp: Date.now(),
    };

    this.emit(eventType, data);
  }

  /**
   * Эмитнуть команду отмены ордера
   */
  emitCancelOrder(
    orderId: string,
    symbol: string,
    clientOrderId?: string,
    reason?: string
  ): void {
    const data: CancelOrderEventData = {
      orderId,
      clientOrderId,
      symbol,
      reason,
      timestamp: Date.now(),
    };

    this.emit(OrderCommandEvent.CANCEL_ORDER, data);
  }

  /**
   * Эмитнуть команду перемещения ордера
   */
  emitMoveOrder(
    orderId: string,
    clientOrderId: string,
    symbol: string,
    newPrice: number
  ): void {
    const data: MoveOrderEventData = {
      orderId,
      clientOrderId,
      symbol,
      newPrice,
      timestamp: Date.now(),
    };

    this.emit(OrderCommandEvent.MOVE_ORDER, data);
  }

  /**
   * Эмитнуть событие lifecycle
   */
  emitLifecycleEvent(
    event: OrderLifecycleEvent,
    data: OrderLifecycleEventData
  ): void {
    this.emit(event, data);
  }

  /**
   * Эмитнуть обновление от биржи
   */
  emitExchangeUpdate(data: ExchangeOrderUpdateEventData): void {
    this.emit(ExchangeEvent.EXCHANGE_ORDER_UPDATE, data);
  }

  /**
   * Эмитнуть таймаут
   */
  emitTimeout(orderId: string, symbol: string): void {
    this.emit(ExchangeEvent.TIMEOUT, {
      orderId,
      symbol,
      timestamp: Date.now(),
    });
  }

  /**
   * Подписаться на команды размещения ордеров
   */
  onPlaceOrder(
    callback: (data: PlaceOrderEventData) => void | Promise<void>
  ): void {
    this.on(OrderCommandEvent.PLACE_LIMIT_ORDER, callback);
    this.on(OrderCommandEvent.PLACE_MARKET_ORDER, callback);
  }

  /**
   * Подписаться на команды отмены ордеров
   */
  onCancelOrder(
    callback: (data: CancelOrderEventData) => void | Promise<void>
  ): void {
    this.on(OrderCommandEvent.CANCEL_ORDER, callback);
  }

  /**
   * Подписаться на события lifecycle
   */
  onLifecycleEvent(
    event: OrderLifecycleEvent,
    callback: (data: OrderLifecycleEventData) => void | Promise<void>
  ): void {
    this.on(event, callback);
  }

  /**
   * Подписаться на все события lifecycle
   */
  onAllLifecycleEvents(
    callback: (event: OrderLifecycleEvent, data: OrderLifecycleEventData) => void | Promise<void>
  ): void {
    Object.values(OrderLifecycleEvent).forEach((event) => {
      this.on(event, (data: OrderLifecycleEventData) => callback(event, data));
    });
  }

  /**
   * Подписаться на обновления от биржи
   */
  onExchangeUpdate(
    callback: (data: ExchangeOrderUpdateEventData) => void | Promise<void>
  ): void {
    this.on(ExchangeEvent.EXCHANGE_ORDER_UPDATE, callback);
  }
}

// Singleton instance
export const orderEventBus = new OrderEventBus();

