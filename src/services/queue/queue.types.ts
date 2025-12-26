// Queue Service Types
import type { QueueStatus, OrderSide } from "../../core/types";
import type { PlaceOrderParams } from "../../core/types";

export interface QueuedRequest {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  handler: () => Promise<unknown>;
  timestamp: number; // For cleanup
  status: QueueStatus;
  orderId?: string; // Order ID if order was placed
  action?: string; // Order action (buy/sell/close)
  orderSide?: OrderSide; // Order side (Buy/Sell) - for tracking pending orders
  orderFilled?: boolean; // Whether the order has been filled
  orderParams?: PlaceOrderParams; // Original order parameters for retry logic
}
