// Request Service Types
import type { BybitClient } from "../../clients/bybit-rest/bybit.rest.client";
import type { OrderService } from "../order/order.service";

export interface RequestServiceConfig {
  bybitClient: BybitClient;
  orderService: OrderService;
}
