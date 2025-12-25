// Enums
export enum OrderType {
  Market = "Market",
  Limit = "Limit",
}

export enum OrderSide {
  Buy = "Buy",
  Sell = "Sell",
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

// Bybit API Types
export interface BybitConfig {
  apiKey: string;
  apiSecret: string;
  demoTrading?: boolean;
}

export interface PlaceOrderParams {
  symbol: string;
  side: OrderSide;
  orderType: OrderType;
  quantity: number;
  price?: number;
  stopLoss?: number;
  takeProfit?: number;
  // Limit order retry options
  limitOrderRetry?: {
    enabled: boolean;
    checkDelayMs?: number; // Delay before checking order status (default: 5000ms)
    priceOffset?: number; // Price offset as percentage (e.g., 0.0001 = 0.01%, 0.01 = 1%) to add when retrying (default: 0.0001 = 0.01%)
  };
}

export interface BybitResponse<T = unknown> {
  retCode: number;
  retMsg: string;
  result: T;
  time?: number;
}

export interface OrderResult {
  success: boolean;
  orderId?: string;
  error?: string;
  data?: unknown;
  filled?: boolean; // Whether the order was filled
  retried?: boolean; // Whether the order was retried with new price
  filledPrice?: number; // The actual price at which the order was filled
}

export interface Position {
  symbol: string;
  side: OrderSide;
  size: string;
  positionValue?: string;
  entryPrice?: string;
  markPrice?: string;
}

export interface PositionListResult {
  list?: Position[];
}

export interface OrderCreateResult {
  orderId?: string;
  orderLinkId?: string;
}

export interface ApiParams {
  [key: string]: string | number | boolean | undefined;
}

export interface BybitRequestConfig {
  method: "GET" | "POST";
  url: string;
  headers: Record<string, string>;
  data?: ApiParams;
}

/**
 * TradingView Alert Placeholders
 * Reference: https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/
 */
export interface TradingViewPlaceholders {
  // Basic symbol and price data
  ticker?: string; // {{ticker}} - ticker of the symbol (AAPL, BTCUSD, etc.)
  exchange?: string; // {{exchange}} - exchange of the symbol (NASDAQ, NYSE, CME, etc.)
  close?: string | number; // {{close}} - close price of the bar
  open?: string | number; // {{open}} - open price of the bar
  high?: string | number; // {{high}} - high price of the bar
  low?: string | number; // {{low}} - low price of the bar
  time?: string; // {{time}} - time of the bar in UTC (yyyy-MM-ddTHH:mm:ssZ)
  timenow?: string; // {{timenow}} - current fire time of the alert (yyyy-MM-ddTHH:mm:ssZ)
  volume?: string | number; // {{volume}} - volume of the bar
  interval?: string; // {{interval}} - timeframe/resolution of the chart

  // Symbol information
  "syminfo.currency"?: string; // {{syminfo.currency}} - currency code ("EUR", "USD", etc.)
  "syminfo.basecurrency"?: string; // {{syminfo.basecurrency}} - base currency code for currency pairs

  // Indicator plot values (plot_0 through plot_19)
  plot_0?: string | number; // {{plot_0}} - first output series of indicator
  plot_1?: string | number; // {{plot_1}} - second output series of indicator
  plot_2?: string | number;
  plot_3?: string | number;
  plot_4?: string | number;
  plot_5?: string | number;
  plot_6?: string | number;
  plot_7?: string | number;
  plot_8?: string | number;
  plot_9?: string | number;
  plot_10?: string | number;
  plot_11?: string | number;
  plot_12?: string | number;
  plot_13?: string | number;
  plot_14?: string | number;
  plot_15?: string | number;
  plot_16?: string | number;
  plot_17?: string | number;
  plot_18?: string | number;
  plot_19?: string | number; // {{plot_19}} - twentieth output series of indicator

  // Strategy placeholders (only available in strategy alerts)
  "strategy.position_size"?: string | number; // {{strategy.position_size}} - size of current position
  "strategy.order.action"?: string; // {{strategy.order.action}} - "buy" or "sell"
  "strategy.order.contracts"?: string | number; // {{strategy.order.contracts}} - number of contracts
  "strategy.order.price"?: string | number; // {{strategy.order.price}} - execution price
  "strategy.order.id"?: string; // {{strategy.order.id}} - order ID
  "strategy.order.comment"?: string; // {{strategy.order.comment}} - order comment
  "strategy.order.alert_message"?: string; // {{strategy.order.alert_message}} - alert message from Pine code
  "strategy.market_position"?: string; // {{strategy.market_position}} - "long", "flat", or "short"
  "strategy.market_position_size"?: string | number; // {{strategy.market_position_size}} - absolute position size
  "strategy.prev_market_position"?: string; // {{strategy.prev_market_position}} - previous position ("long", "flat", "short")
  "strategy.prev_market_position_size"?: string | number; // {{strategy.prev_market_position_size}} - previous absolute position size
}

// Webhook Types
export interface WebhookPayload extends Partial<TradingViewPlaceholders> {
  // Standard format fields
  action?: Action | string; // "buy", "sell", or "close" (string for backward compatibility)
  symbol?: string; // Trading pair symbol (e.g., "BTCUSDT", "ETHUSDT")
  quantity?: number; // Order quantity (standard format)
  order_type?: OrderType | string; // Order type (string for backward compatibility)
  price?: number; // Limit price (optional, required for Limit orders)
  stop_loss?: number; // Stop loss price
  take_profit?: number; // Take profit price

  // TradingView format support (alternative to standard format)
  side?: string; // "buy" or "sell" (TradingView format, maps to action)
  qty?: string | number; // TradingView format for quantity (maps to quantity)

  // Security: Webhook token for authentication (required if WEBHOOK_SECRET is set)
  webhook_token?: string; // Token to authenticate webhook requests

  // Limit order retry options (snake_case for webhook compatibility)
  limit_order_retry?: {
    enabled?: boolean; // Enable retry logic (default: true)
    check_delay_ms?: number; // Delay before checking if order filled (default: 5000ms)
    price_offset?: number; // Price offset as percentage (default: 0.0001 = 0.01%)
  };
}

// Verify Bybit Response Types
export interface ServerTime {
  timeSecond: string;
  timeNano: string;
}

export interface CoinBalance {
  coin: string;
  walletBalance: string;
  equity: string;
  usdValue: string;
  unrealisedPnl: string;
  locked: string;
  marginCollateral: boolean;
  spotBorrow?: string;
  availableToBorrow?: string;
  bonus?: string;
  accruedInterest?: string;
  availableToWithdraw?: string;
  totalOrderIM?: string;
  totalPositionMM?: string;
  borrowAmount?: string;
  totalPositionIM?: string;
  cumRealisedPnl?: string;
  collateralSwitch?: boolean;
  spotHedgingQty?: string;
}

export interface AccountBalance {
  accountType: string;
  totalEquity: string;
  totalWalletBalance: string;
  totalPerpUPL: string;
  accountIMRate?: string;
  totalMaintenanceMarginByMp?: string;
  totalInitialMargin?: string;
  accountMMRate?: string;
  accountMMRateByMp?: string;
  accountIMRateByMp?: string;
  totalInitialMarginByMp?: string;
  totalMaintenanceMargin?: string;
  totalMarginBalance?: string;
  totalAvailableBalance?: string;
  accountLTV?: string;
  coin: CoinBalance[];
}

export interface WalletBalanceResult {
  list: Array<Record<string, unknown>>;
}

export interface VerifyBybitSuccessResponse {
  success: true;
  message: string;
  connected: true;
  authenticated: true;
  mode: TradingMode;
  demoTrading: boolean;
  serverTime: ServerTime;
  balance: WalletBalanceResult;
}

export interface VerifyBybitErrorResponse {
  success: false;
  message: string;
  connected: boolean;
  authenticated: false;
  mode: TradingMode;
  demoTrading: boolean;
  error: string;
  troubleshooting?: {
    checkApiKeys?: string;
    checkPermissions?: string;
    checkMode?: string;
    checkIP?: string;
  };
  details?: unknown;
  envFile?: string;
  serverTime?: ServerTime;
}

export type VerifyBybitResponse =
  | VerifyBybitSuccessResponse
  | VerifyBybitErrorResponse;

// Queue Types
export interface QueuedRequest {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  handler: () => Promise<unknown>;
  timestamp: number; // For cleanup
  status: QueueStatus;
  orderId?: string; // Order ID if order was placed
  action?: string; // Order action (buy/sell/close)
}

// Pending Order Types
export interface PendingOrder {
  symbol: string;
  orderId: string;
  side: OrderSide;
  timestamp: number;
}

// Bybit Client Types
export interface InstrumentInfo {
  qtyStep?: string;
  minOrderQty?: string;
  maxOrderQty?: string;
  priceFilter?: {
    minPrice?: string;
    maxPrice?: string;
    tickSize?: string; // Price step (priceStep)
  };
  tickSize?: string; // Price step (alternative location)
}

// Validation Types
export interface ValidationResult {
  valid: boolean;
  error?: string;
}

// Bybit API Response Types
export interface BybitApiResponse {
  retCode: number;
  retMsg: string;
  result: unknown;
}

export interface BybitOpenOrdersResponse {
  retCode: number;
  retMsg: string;
  result?: { list?: unknown[] };
}

export interface BybitErrorResponse {
  retCode?: number;
  retMsg?: string;
  response?: {
    retCode?: number;
    retMsg?: string;
    data?: { retCode?: number; retMsg?: string };
  };
  message?: string;
  body?: { retCode?: number; retMsg?: string };
  statusCode?: number;
}

export interface BybitSimpleError {
  retCode?: number;
  retMsg?: string;
  response?: { retCode?: number; retMsg?: string };
}

export interface BybitOrderError {
  retCode?: number;
  retMsg?: string;
  message?: string;
}

// Order Status Types
export interface OrderStatusResponse {
  success: boolean;
  filled: boolean;
  orderStatus?: string;
  filledPrice?: number;
  data?: unknown;
}

export interface OrderData {
  orderId?: string;
  orderStatus?: string;
  avgPrice?: string;
  price?: string;
  leavesQty?: string;
  cumExecQty?: string;
  cumExecValue?: string;
}

export interface HistoricOrderData {
  orderId?: string;
  orderStatus?: string;
  avgPrice?: string;
  price?: string;
  cumExecValue?: string;
  cumExecQty?: string;
}

// Position Response Types
export interface PositionsResponse {
  retCode?: number;
  retMsg?: string;
  result?: { list?: Position[] };
}

// Quantity Validation Types
export interface QuantityValidation {
  quantity: number;
  adjusted: boolean;
  reason?: string;
}

// Order Data Types (from submitOrder response)
export interface SubmitOrderData {
  orderId?: string;
  avgPrice?: string;
  price?: string;
  orderStatus?: string;
  cumExecValue?: string;
  cumExecQty?: string;
}

// Instrument Data Types (from getInstrumentsInfo response)
export interface InstrumentData {
  qtyStep?: string;
  lotSizeFilter?: {
    qtyStep?: string;
    minOrderQty?: string;
    maxOrderQty?: string;
  };
  priceFilter?: {
    minPrice?: string;
    maxPrice?: string;
    tickSize?: string;
  };
  tickSize?: string;
}

// Ticker Data Types (from getTickers response)
export interface TickerData {
  lastPrice?: string;
  markPrice?: string;
}

// Server Time Response Types (from API response)
export interface ServerTimeResponse {
  timeSecond: string;
  timeNano: string;
}

// Generic Error Types
export interface GenericError {
  message?: string;
  response?: { data?: unknown };
}

export interface SimpleError {
  message?: string;
}
