// Bybit Client Types
import type { Action } from "../../types";

export interface BybitConfig {
  apiKey: string;
  apiSecret: string;
  demoTrading?: boolean; // For demo trading environment (not supported by WebSocket Trade API)
  testnet?: boolean; // For testnet environment (supported by WebSocket Trade API)
}

export interface BybitResponse<T = unknown> {
  retCode: number;
  retMsg: string;
  result: T;
  time?: number;
}

export interface BybitApiResponse {
  retCode: number;
  retMsg: string;
  result?: unknown;
}

export interface BybitOpenOrdersResponse {
  retCode: number;
  retMsg: string;
  result: {
    list: unknown[];
  };
}

export interface BybitErrorResponse {
  retCode?: number;
  retMsg?: string;
  response?: {
    retCode?: number;
    retMsg?: string;
    data?: {
      retCode?: number;
      retMsg?: string;
    };
  };
  body?: {
    retCode?: number;
    retMsg?: string;
  };
  statusCode?: number;
  message?: string;
}

export interface BybitSimpleError {
  retCode?: number;
  retMsg?: string;
  response?: {
    retCode?: number;
    retMsg?: string;
  };
}

export interface BybitOrderError {
  retCode?: number;
  retMsg?: string;
  message?: string;
}

export interface OrderStatusResponse {
  success: boolean;
  filled: boolean;
  orderStatus?: string;
  filledPrice?: number;
  data?: unknown;
}

export interface OrderData {
  orderId?: string;
  orderLinkId?: string; // clientOrderId in Bybit API
  orderStatus?: string;
  cumExecQty?: string;
  leavesQty?: string;
  price?: string;
  avgPrice?: string;
  cumExecValue?: string;
}

export interface HistoricOrderData {
  orderId?: string;
  orderStatus?: string;
  price?: string;
  avgPrice?: string;
  cumExecValue?: string;
  cumExecQty?: string;
}

export interface PositionsResponse {
  retCode: number;
  retMsg: string;
  result?: {
    list: Position[];
  };
}

export interface Position {
  symbol: string;
  side: Action; // Buy or Sell (not Close)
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

export interface InstrumentInfo {
  qtyStep?: string;
  minOrderQty?: string;
  maxOrderQty?: string;
  priceFilter?: {
    minPrice?: string;
    maxPrice?: string;
    tickSize?: string;
  };
  tickSize?: string;
}

export interface InstrumentData {
  lotSizeFilter?: {
    qtyStep?: string;
    minOrderQty?: string;
    maxOrderQty?: string;
  };
  qtyStep?: string;
  priceFilter?: {
    minPrice?: string;
    maxPrice?: string;
    tickSize?: string;
  };
  tickSize?: string;
}

export interface TickerData {
  lastPrice?: string;
  markPrice?: string;
}

export interface ServerTimeResponse {
  timeSecond: string;
  timeNano: string;
}

export interface SimpleError {
  message?: string;
}

export interface SubmitOrderData {
  orderId?: string;
  avgPrice?: string;
  price?: string;
  orderStatus?: string;
  cumExecValue?: string;
  cumExecQty?: string;
}

export interface HistoricOrderData {
  orderId?: string;
  orderLinkId?: string; // clientOrderId in Bybit API
  orderStatus?: string;
  avgPrice?: string;
  price?: string;
  cumExecValue?: string;
  cumExecQty?: string;
}

// Bybit API Response Types (used in verify endpoint and account operations)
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

// Verify Bybit Response Types
export interface VerifyBybitSuccessResponse {
  success: true;
  message: string;
  connected: true;
  authenticated: true;
  mode: import("../../types").TradingMode;
  demoTrading: boolean;
  serverTime: ServerTimeResponse;
  balance: WalletBalanceResult;
}

export interface VerifyBybitErrorResponse {
  success: false;
  message: string;
  connected: boolean;
  authenticated: false;
  mode: import("../../types").TradingMode;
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
  serverTime?: ServerTimeResponse;
}

export type VerifyBybitResponse =
  | VerifyBybitSuccessResponse
  | VerifyBybitErrorResponse;
