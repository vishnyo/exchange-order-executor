// Order Service Types
import type {
  PlaceOrderParams,
  OrderResult,
  OrderStatusResponse,
} from "../types";
import type { InstrumentInfo } from "../bybit-client/types";

export interface BybitClientInterface {
  getInstrumentInfo(symbol: string): Promise<InstrumentInfo | null>;
  getCurrentPrice(symbol: string): Promise<number | null>;
  getOrderStatus(orderId: string, symbol: string): Promise<OrderStatusResponse>;
  cancelOrder(
    orderId: string,
    symbol: string
  ): Promise<{ success: boolean; error?: string }>;
  placeOrder(params: PlaceOrderParams): Promise<OrderResult>;
}

export interface QuantityValidation {
  quantity: number;
  adjusted: boolean;
  reason?: string;
}

