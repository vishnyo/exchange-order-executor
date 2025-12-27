/**
 * Queue Service Interfaces
 * Defines interfaces for dependency injection to improve testability
 */

import type { PlaceOrderParams, OrderResult, OrderStatusResponse, OrderType } from "../../core/types";

/**
 * Interface for checking order status
 */
export interface IOrderStatusChecker {
  /**
   * Check the status of a specific order
   * @param orderId - Order ID to check
   * @param symbol - Trading symbol
   * @param orderType - Optional order type (Market/Limit) - used to interpret "not found" status
   */
  checkOrderStatus(
    orderId: string,
    symbol: string,
    orderType?: OrderType
  ): Promise<OrderStatusResponse>;

  /**
   * Check all open orders for a symbol
   */
  checkOpenOrders(symbol: string): Promise<{
    retCode: number;
    result?: { list?: unknown[] };
  }>;
}

/**
 * Interface for order operations (place, cancel, get price, etc.)
 */
export interface IOrderOperations {
  /**
   * Place an order
   */
  placeOrder(params: PlaceOrderParams): Promise<OrderResult>;

  /**
   * Cancel an order
   */
  cancelOrder(
    orderId: string,
    symbol: string
  ): Promise<{ success: boolean; error?: string }>;

  /**
   * Get current market price for a symbol
   */
  getCurrentPrice(symbol: string): Promise<number | null>;

  /**
   * Get instrument information (for tick size, etc.)
   */
  getInstrumentInfo(symbol: string): Promise<{ tickSize?: string } | null>;
}

/**
 * Configuration for queue service
 */
export interface QueueServiceConfig {
  requestTimeoutMs: number;
  queueCleanupIntervalMs: number;
  queueMaxAgeMs: number;
  orderCompletionCheckIntervalMs: number;
  orderCompletionMaxWaitMs: number;
  defaultRetryDelayMs: number;
  defaultPriceOffset: number;
  maxRetryAttempts: number;
  successCode: number;
}

