// Request Service Types
import type { ByBitClient } from "../bybit-client/bybit-client";
import type { OrderService } from "../order-service/order-service";

export interface RequestServiceConfig {
  bybitClient: ByBitClient;
  orderService: OrderService;
}

