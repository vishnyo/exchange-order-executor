/**
 * Queue Service Adapters
 * Converts function-based APIs to interface-based APIs for dependency injection
 */

import type { PlaceOrderParams, OrderResult, OrderStatusResponse, OrderType } from "../../core/types";
import type { IOrderStatusChecker, IOrderOperations } from "./queue.interfaces";

/**
 * Adapter to convert function-based order status checking to interface-based
 */
export class OrderStatusCheckerAdapter implements IOrderStatusChecker {
  constructor(
    private checkOrderStatusFn: (
      orderId: string,
      symbol: string,
      orderType?: OrderType
    ) => Promise<OrderStatusResponse>,
    private checkOpenOrdersFn: (symbol: string) => Promise<{
      retCode: number;
      result?: { list?: unknown[] };
    }>
  ) {}

  async checkOrderStatus(
    orderId: string,
    symbol: string,
    orderType?: OrderType
  ): Promise<OrderStatusResponse> {
    return this.checkOrderStatusFn(orderId, symbol, orderType);
  }

  async checkOpenOrders(symbol: string): Promise<{
    retCode: number;
    result?: { list?: unknown[] };
  }> {
    return this.checkOpenOrdersFn(symbol);
  }
}

/**
 * Adapter to convert function-based order operations to interface-based
 */
export class OrderOperationsAdapter implements IOrderOperations {
  constructor(
    private placeOrderFn: (
      params: PlaceOrderParams
    ) => Promise<OrderResult>,
    private cancelOrderFn: (
      orderId: string,
      symbol: string
    ) => Promise<{ success: boolean; error?: string }>,
    private getCurrentPriceFn: (symbol: string) => Promise<number | null>,
    private getInstrumentInfoFn: (
      symbol: string
    ) => Promise<{ tickSize?: string } | null>
  ) {}

  async placeOrder(params: PlaceOrderParams): Promise<OrderResult> {
    return this.placeOrderFn(params);
  }

  async cancelOrder(
    orderId: string,
    symbol: string
  ): Promise<{ success: boolean; error?: string }> {
    return this.cancelOrderFn(orderId, symbol);
  }

  async getCurrentPrice(symbol: string): Promise<number | null> {
    return this.getCurrentPriceFn(symbol);
  }

  async getInstrumentInfo(
    symbol: string
  ): Promise<{ tickSize?: string } | null> {
    return this.getInstrumentInfoFn(symbol);
  }
}

