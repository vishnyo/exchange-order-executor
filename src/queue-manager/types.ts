// Queue Manager Types
import type { QueueStatus } from "../types";

export interface QueuedRequest {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  handler: () => Promise<unknown>;
  timestamp: number; // For cleanup
  status: QueueStatus;
  orderId?: string; // Order ID if order was placed
  action?: string; // Order action (buy/sell/close)
}
