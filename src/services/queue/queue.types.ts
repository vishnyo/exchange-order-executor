// Queue Service Types
import type { QueueStatus, Action } from "../../core/types";
import type { PlaceOrderParams } from "../../core/types";

export interface QueuedRequest {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  handler: () => Promise<unknown>;
  timestamp: number; // For cleanup
  status: QueueStatus;
  orderId?: string; // Current order ID (updated on retry)
  orderIds?: string[]; // History of order IDs (for retry tracking)
  action?: string; // Order action (buy/sell/close)
  orderSide?: Action; // Order side (Buy/Sell) - for tracking pending orders (Close uses Sell)
  orderFilled?: boolean; // Whether the order has been filled
  orderParams?: PlaceOrderParams; // Original order parameters for retry logic
  orderNumber?: number; // Sequential order number for this symbol (for tracking/logging)
}
