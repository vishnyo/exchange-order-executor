import { OrderSideV5 } from "bybit-api";

// Global Types - Shared across the entire application

// Enums
export enum OrderType {
  Market = "Market",
  Limit = "Limit",
}

export enum Action {
  Buy = "buy",
  Sell = "sell",
  Close = "close",
}

export enum QueueStatus {
  Pending = "pending",
  Processing = "processing",
  Completed = "completed",
  Failed = "failed",
}

export enum TradingMode {
  Demo = "DEMO_TRADING",
  Production = "PRODUCTION",
}

export enum OrderStatus {
  Filled = "Filled",
  PartiallyFilled = "PartiallyFilled",
  New = "New",
  Cancelled = "Cancelled",
  Rejected = "Rejected",
  Unknown = "Unknown",
}

// Order Types (shared)
export interface PlaceOrderParams {
  symbol: string;
  side: OrderSideV5;
  orderType: OrderType;
  quantity: string;
  price?: string;
  stopLoss?: string;
  takeProfit?: string;
}

export interface OrderResult {
  success: boolean;
  orderId?: string;
  error?: string;
  data?: unknown;
  filled?: boolean; // Whether the order was filled
  filledPrice?: number; // The actual price at which the order was filled
}

// TradingView Types
/**
 * TradingView Alert Placeholders
 * Reference: https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/
 */
export interface TradingViewPlaceholders {
  // Basic symbol and price data
  ticker?: string; // {{ticker}} - ticker of the symbol (AAPL, BTCUSD, etc.)
  exchange?: string; // {{exchange}} - exchange of the symbol (NASDAQ, NYSE, CME, etc.)
  close?: string; // {{close}} - close price of the bar
  open?: string; // {{open}} - open price of the bar
  high?: string; // {{high}} - high price of the bar
  low?: string; // {{low}} - low price of the bar
  time?: string; // {{time}} - time of the bar in UTC (yyyy-MM-ddTHH:mm:ssZ)
  timenow?: string; // {{timenow}} - current fire time of the alert (yyyy-MM-ddTHH:mm:ssZ)
  volume?: string; // {{volume}} - volume of the bar
  interval?: string; // {{interval}} - timeframe/resolution of the chart

  // Symbol information
  "syminfo.currency"?: string; // {{syminfo.currency}} - currency code ("EUR", "USD", etc.)
  "syminfo.basecurrency"?: string; // {{syminfo.basecurrency}} - base currency code for currency pairs

  // Indicator plot values (plot_0 through plot_19)
  plot_0?: string; // {{plot_0}} - first output series of indicator
  plot_1?: string; // {{plot_1}} - second output series of indicator
  plot_2?: string;
  plot_3?: string;
  plot_4?: string;
  plot_5?: string;
  plot_6?: string;
  plot_7?: string;
  plot_8?: string;
  plot_9?: string;
  plot_10?: string;
  plot_11?: string;
  plot_12?: string;
  plot_13?: string;
  plot_14?: string;
  plot_15?: string;
  plot_16?: string;
  plot_17?: string;
  plot_18?: string;
  plot_19?: string; // {{plot_19}} - twentieth output series of indicator

  // Strategy placeholders (only available in strategy alerts)
  "strategy.position_size"?: string; // {{strategy.position_size}} - size of current position
  "strategy.order.action"?: string; // {{strategy.order.action}} - "buy" or "sell"
  "strategy.order.contracts"?: string; // {{strategy.order.contracts}} - number of contracts
  "strategy.order.price"?: string; // {{strategy.order.price}} - execution price
  "strategy.order.id"?: string; // {{strategy.order.id}} - order ID
  "strategy.order.comment"?: string; // {{strategy.order.comment}} - order comment
  "strategy.order.alert_message"?: string; // {{strategy.order.alert_message}} - alert message from Pine code
  "strategy.market_position"?: string; // {{strategy.market_position}} - "long", "flat", or "short"
  "strategy.market_position_size"?: string; // {{strategy.market_position_size}} - absolute position size
  "strategy.prev_market_position"?: string; // {{strategy.prev_market_position}} - previous position ("long", "flat", "short")
  "strategy.prev_market_position_size"?: string; // {{strategy.prev_market_position_size}} - previous absolute position size
}

export interface MarketOrder {
  side: OrderSideV5;
  orderType: OrderType.Market;
}

export interface LimitOrder {
  side: OrderSideV5;
  orderType: OrderType.Limit;
  price: string;
  stopLoss?: string;
  takeProfit?: string;
}

export type WebhookPayload<T extends MarketOrder | LimitOrder> = T & {
  quantity: string;
  symbol: string; // "BTCUSDT.P", "ETHUSDT.P"
  webhookToken?: string;
};

// Generic Error Types
export interface GenericError {
  message?: string;
  response?: { data?: unknown };
}

// Re-export service-specific types for convenience
export type {
  BybitConfig,
  InstrumentInfo,
  OrderStatusResponse,
  ServerTimeResponse,
  SimpleError,
  SubmitOrderData,
  HistoricOrderData,
  ServerTime,
  CoinBalance,
  AccountBalance,
  WalletBalanceResult,
  VerifyBybitSuccessResponse,
  VerifyBybitErrorResponse,
  VerifyBybitResponse,
} from "./clients/bybit-rest/bybit.types";
export { LogLevel } from "./services/logger/logger.types";
