// Bybit API Types
export interface BybitConfig {
  apiKey: string;
  apiSecret: string;
  demoTrading?: boolean;
}

export interface PlaceOrderParams {
  symbol: string;
  side: "Buy" | "Sell";
  orderType: "Market" | "Limit";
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
  side: "Buy" | "Sell";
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

// Webhook Types
export interface WebhookPayload {
  action?: string;
  symbol?: string;
  quantity?: number;
  order_type?: "Market" | "Limit";
  price?: number;
  stop_loss?: number;
  take_profit?: number;
  // TradingView format support
  side?: string; // "buy" or "sell" (TradingView format)
  qty?: string | number; // TradingView format for quantity
  // Security: Webhook token for authentication (required if WEBHOOK_SECRET is set)
  webhook_token?: string; // Token to authenticate webhook requests
  // Limit order retry options (snake_case for webhook compatibility)
  limit_order_retry?: {
    enabled?: boolean;
    check_delay_ms?: number;
    price_offset?: number;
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
  mode: "DEMO_TRADING" | "PRODUCTION";
  demoTrading: boolean;
  serverTime: ServerTime;
  balance: WalletBalanceResult;
}

export interface VerifyBybitErrorResponse {
  success: false;
  message: string;
  connected: boolean;
  authenticated: false;
  mode: "DEMO_TRADING" | "PRODUCTION";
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
