import { WebsocketClient, WS_KEY_MAP, RestClientV5 } from "bybit-api";
import type { OrderResult, Order, LimitOrder } from "src/types";
import { OrderType, TradingMode } from "src/types";
import { LogLevel } from "src/services/logger/logger.types";
import { logWithContext } from "src/services/logger/logger";
import {
  BYBIT_CATEGORY_LINEAR,
  BYBIT_SUCCESS_CODE,
  DEFAULT_ERROR_MESSAGE,
} from "src/constants";
import {
  fetchAccountFundingSummary,
  type AccountFundingSummary,
  type AccountFundingSummaryOptions,
} from "src/services/accountFunding/fetchAccountFundingSummary";
import type {
  OrderParamsV5,
  OrderResultV5,
  OrderStatusV5,
  WSAccountOrderEventV5,
  WSAccountOrderV5,
  AccountOrderV5,
} from "bybit-api";

interface OrderFillResult {
  filled: boolean;
  orderStatus: OrderStatusV5;
  filledPrice?: number;
  data?: unknown;
}

interface OrderFillPromise {
  resolve: (result: OrderFillResult) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
  lastOrderState?: WSAccountOrderV5;
}

/** Thrown by waitForOrderFill when the order does not reach a final status in time */
export class OrderFillTimeoutError extends Error {
  constructor(orderId: string) {
    super(`Timeout of waiting for order ${orderId} to fill`);
    this.name = "OrderFillTimeoutError";
  }
}

/** How many final order events to keep for waiters that start after the event */
const RECENT_ORDER_EVENTS_LIMIT = 200;

export class BybitWebsocketClient {
  private wsClient: WebsocketClient | null = null;
  private isConnected: boolean = false;
  private isConnecting: boolean = false;
  private reconnectAttempts: number = 0;
  private maxReconnectAttempts: number = 5;
  private reconnectDelay: number = 5000; // 5 seconds
  private reconnectTimer: NodeJS.Timeout | null = null;
  private config: {
    apiKey: string;
    apiSecret: string;
    demoTrading: boolean;
    testnet: boolean;
  };
  private demoTrading: boolean;
  private testnet: boolean;
  // Track pending orders waiting to be filled: orderId -> promise resolver
  private pendingOrderFills: Map<string, OrderFillPromise> = new Map();
  // Final order events that arrived before anyone waited for them: orderId -> result.
  // The fill can come over the private stream before order.create responds.
  private recentOrderEvents: Map<string, OrderFillResult> = new Map();
  // REST client for market data (public endpoints don't require auth, but we keep it consistent)
  private restClient: RestClientV5;

  constructor(config: {
    apiKey: string;
    apiSecret: string;
    demoTrading: boolean;
    testnet: boolean;
  }) {
    this.config = config;
    this.demoTrading = config.demoTrading || false;
    // testnet is separate from demoTrading - WebSocket Trade API supports testnet but not demo trading
    this.testnet = config.testnet || false;

    // Initialize REST client for market data endpoints
    // Note: Market data endpoints are public and don't require authentication,
    // but we initialize with credentials for consistency
    this.restClient = new RestClientV5({
      key: config.apiKey || "",
      secret: config.apiSecret || "",
      testnet: this.testnet,
      demoTrading: this.demoTrading,
    });
  }

  /**
   * Initialize and connect WebSocket client
   */
  async connect(): Promise<void> {
    if (this.isConnected || this.isConnecting) {
      return;
    }

    if (!this.config.apiKey || !this.config.apiSecret) {
      logWithContext(
        LogLevel.Warn,
        "WebSocket: API credentials not provided, skipping connection",
        {}
      );
      return;
    }

    this.isConnecting = true;

    try {
      this.wsClient = new WebsocketClient({
        key: this.config.apiKey,
        secret: this.config.apiSecret,
        // WebSocket Trade API supports testnet but NOT demo trading
        // Use testnet flag for WebSocket (testnet endpoints work)
        testnet: this.testnet,
        // Don't use demoTrading for WebSocket as it's not supported by Trade API
      });

      // Set up event handlers BEFORE connecting
      this.setupEventHandlers();

      // Connect private WebSocket FIRST (this will authenticate)
      // Authentication happens automatically when connecting to private channel
      await this.wsClient.connectPrivate();

      // Wait a bit for authentication to complete
      // The SDK handles auth automatically, but we need to wait for the 'open' event
      await new Promise<void>((resolve) => {
        if (!this.wsClient) {
          resolve();
          return;
        }

        const timeout = setTimeout(() => {
          resolve(); // Resolve after timeout even if no open event
        }, 2000); // 2 second timeout

        const onOpen = () => {
          clearTimeout(timeout);
          this.wsClient?.off("open", onOpen);
          resolve();
        };

        this.wsClient.on("open", onOpen);

        // If already connected, resolve immediately
        if (this.isConnected) {
          clearTimeout(timeout);
          this.wsClient.off("open", onOpen);
          resolve();
        }
      });

      // Now subscribe to private channel for order updates
      // "order" is a private topic that requires authentication
      await Promise.all(
        this.wsClient.subscribeV5("order", BYBIT_CATEGORY_LINEAR, true) // true = isPrivateTopic
      );

      // Ensure WebSocket API connection is ready for order submission
      // This connects to v5PrivateTrade which is used for WS API requests (different from v5Private for subscriptions)
      await this.wsClient.connectWSAPI();

      this.isConnected = true;
      this.isConnecting = false;
      this.reconnectAttempts = 0;

      logWithContext(LogLevel.Info, "WebSocket connected successfully", {
        mode: this.testnet
          ? "TESTNET"
          : this.demoTrading
            ? TradingMode.Demo
            : TradingMode.Production,
        testnet: this.testnet,
        channel: "order",
        category: BYBIT_CATEGORY_LINEAR,
      });
    } catch (error) {
      this.isConnecting = false;
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logWithContext(LogLevel.Error, "WebSocket connection failed", {
        error: errorMessage,
        attempt: this.reconnectAttempts + 1,
      });

      // Schedule reconnection
      this.scheduleReconnect();
    }
  }

  /**
   * Set up WebSocket event handlers
   */
  private setupEventHandlers(): void {
    if (!this.wsClient) return;

    // Handle order updates - listen for 'update' events on order topic
    // Event signature: { wsKey: string, ...data }
    this.wsClient.on(
      "update",
      (response: { wsKey: string; [key: string]: unknown }) => {
        try {
          this.handleOrderUpdate(response);
        } catch (error) {
          logWithContext(LogLevel.Error, "Error handling order update", {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    );

    // Handle exceptions (replaces deprecated 'error' event)
    this.wsClient.on(
      "exception",
      (response: { wsKey: string; [key: string]: unknown }) => {
        this.handleWebSocketException(response);
      }
    );

    // Handle disconnection
    this.wsClient.on("close", (evt: { wsKey: string; event: unknown }) => {
      logWithContext(LogLevel.Warn, "WebSocket disconnected", {
        wsKey: evt.wsKey,
      });
      this.isConnected = false;
      this.scheduleReconnect();
    });

    // Handle connection open
    this.wsClient.on("open", (evt: { wsKey: string; event: unknown }) => {
      logWithContext(LogLevel.Info, "WebSocket connection opened", {
        wsKey: evt.wsKey,
      });
      this.isConnected = true;
      this.reconnectAttempts = 0;
    });

    // Handle reconnection
    this.wsClient.on(
      "reconnected",
      (evt: { wsKey: string; event: unknown }) => {
        logWithContext(LogLevel.Info, "WebSocket reconnected", {
          wsKey: evt.wsKey,
        });
        this.isConnected = true;
        this.reconnectAttempts = 0;
      }
    );
  }

  /**
   * Handle order update events from WebSocket
   * Processes order status updates and resolves pending fill promises
   */
  private handleOrderUpdate(
    response: WSAccountOrderEventV5 | { wsKey: string; [key: string]: unknown }
  ): void {
    if (!response || typeof response !== "object") {
      return;
    }

    const orderData = response as WSAccountOrderEventV5;

    // Only process order topic updates (ignore other topics like position, execution, etc.)
    if (orderData.topic !== "order") {
      return;
    }

    // Process order updates
    if (orderData.data && Array.isArray(orderData.data)) {
      for (const order of orderData.data) {
        if (!order.orderId && !order.orderLinkId) {
          continue;
        }

        // Check for pending fills by orderId or orderLinkId
        const orderId = order.orderId || order.orderLinkId;
        if (!orderId) continue;

        const pendingFill = this.pendingOrderFills.get(orderId);
        const orderStatus = order.orderStatus;

        const isFilled = orderStatus === "Filled";
        const isCancelled = orderStatus === "Cancelled";
        const isRejected = orderStatus === "Rejected";

        if (pendingFill) {
          pendingFill.lastOrderState = order;
        }

        // Extract filled price if available
        let filledPrice: number | undefined;
        if (order.avgPrice) {
          filledPrice = parseFloat(order.avgPrice);
        } else if (order.cumExecValue && order.cumExecQty) {
          const execValue = parseFloat(order.cumExecValue);
          const execQty = parseFloat(order.cumExecQty);
          if (execQty > 0) {
            filledPrice = execValue / execQty;
          }
        }

        // Resolve the promise if order is filled, cancelled, or rejected
        if (isFilled || isCancelled || isRejected) {
          const result: OrderFillResult = {
            filled: isFilled,
            orderStatus: orderStatus,
            filledPrice:
              filledPrice && filledPrice > 0 ? filledPrice : undefined,
            data: order,
          };

          if (!pendingFill) {
            // Nobody is waiting yet: keep the event for a later waitForOrderFill
            this.rememberOrderEvent(orderId, result);
            continue;
          }

          clearTimeout(pendingFill.timeout);
          this.pendingOrderFills.delete(orderId);

          pendingFill.resolve(result);

          logWithContext(LogLevel.Info, "Order status update via WebSocket", {
            orderId,
            orderStatus,
            filled: isFilled,
            filledPrice,
          });
        }
      }
    }
  }

  async cancelAllOrders(symbol: string): Promise<OrderResult> {
    try {
      logWithContext(LogLevel.Info, "Canceling all orders for symbol", {
        symbol,
      });

      const response = await this.restClient.cancelAllOrders({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      if (response.retCode === BYBIT_SUCCESS_CODE) {
        logWithContext(LogLevel.Info, "All orders canceled successfully", {
          symbol,
          amount: response.result.list.length,
          retCode: response.retCode,
        });

        return {
          success: true,
        };
      } else {
        logWithContext(LogLevel.Error, "Failed to cancel all orders", {
          symbol,
          retCode: response.retCode,
          retMsg: response.retMsg,
        });

        return {
          success: false,
        };
      }
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logWithContext(LogLevel.Error, "Error canceling multiple orders", {
        symbol,
        error: errorMessage,
      });

      return {
        success: false,
      };
    }
  }

  async cancelOrder(orderId: string, symbol: string): Promise<OrderResult> {
    try {
      if (!this.wsClient) {
        return {
          success: false,
        };
      }

      const response = await this.wsClient.sendWSAPIRequest(
        WS_KEY_MAP.v5PrivateTrade,
        "order.cancel",
        {
          category: BYBIT_CATEGORY_LINEAR,
          symbol: symbol,
          orderId: orderId,
        }
      );

      return {
        success: true,
        data: response.data as OrderResultV5,
      };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logWithContext(LogLevel.Error, "Error canceling order", {
        error: errorMessage,
      });

      return {
        success: false,
      };
    }
  }

  /**
   * Handle WebSocket exceptions
   * Distinguishes between connection errors (reconnect) and API errors (don't reconnect)
   */
  private handleWebSocketException(response: {
    wsKey: string;
    [key: string]: unknown;
  }): void {
    interface ExceptionData {
      wsKey: string;
      req_id?: string;
      success?: boolean;
      ret_msg?: string;
      retMsg?: string;
      retCode?: number;
      op?: string;
      isWSAPIResponse?: boolean;
    }

    const exceptionData = response as ExceptionData;

    // Handle authentication errors
    if (this.isAuthenticationError(exceptionData)) {
      this.handleAuthenticationError(exceptionData);
      return;
    }

    // Handle API response errors (business logic errors, not connection errors)
    if (this.isApiResponseError(exceptionData)) {
      return;
    }

    // Handle connection-related exceptions
    this.handleConnectionException(response);
  }

  /**
   * Check if exception is an authentication error
   */
  private isAuthenticationError(data: {
    op?: string;
    success?: boolean;
  }): boolean {
    return data.op === "auth" && data.success === false;
  }

  /**
   * Check if exception is an API response error (business logic error)
   */
  private isApiResponseError(data: {
    isWSAPIResponse?: boolean;
    retCode?: number;
    op?: string;
  }): boolean {
    return (
      data.isWSAPIResponse === true ||
      (data.retCode !== undefined &&
        data.op !== undefined &&
        data.op !== "auth")
    );
  }

  /**
   * Handle authentication errors - don't reconnect as they won't succeed
   */
  private handleAuthenticationError(data: {
    wsKey: string;
    ret_msg?: string;
    retMsg?: string;
  }): void {
    logWithContext(
      LogLevel.Error,
      "WebSocket authentication failed - check API credentials and demo/production mismatch",
      {
        wsKey: data.wsKey,
        error: data.ret_msg || data.retMsg || "Authentication failed",
        demoTrading: this.demoTrading,
        troubleshooting: {
          message:
            "Ensure your API key matches the environment (demo vs production)",
          demoTrading: this.demoTrading
            ? "Using demo trading - ensure API key is from demo trading environment"
            : "Using production - ensure API key is from production environment",
        },
      }
    );
    this.isConnecting = false;
    this.isConnected = false;
  }

  /**
   * Handle connection-related exceptions - reconnect
   */
  private handleConnectionException(response: {
    wsKey: string;
    [key: string]: unknown;
  }): void {
    logWithContext(LogLevel.Error, "WebSocket connection exception", {
      wsKey: response.wsKey,
      response,
    });
    this.isConnected = false;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
    }

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      logWithContext(
        LogLevel.Error,
        "WebSocket: Max reconnection attempts reached, giving up",
        {
          attempts: this.reconnectAttempts,
        }
      );
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectDelay * this.reconnectAttempts; // Linear backoff: 5s, 10s, 15s...

    logWithContext(LogLevel.Info, "WebSocket: Scheduling reconnection", {
      attempt: this.reconnectAttempts,
      delayMs: delay,
    });

    this.reconnectTimer = setTimeout(() => {
      this.connect().catch((error) => {
        logWithContext(LogLevel.Error, "WebSocket reconnection failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }, delay);
  }

  async disconnect(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.wsClient) {
      try {
        logWithContext(LogLevel.Info, "WebSocket disconnecting");
      } catch (error) {
        logWithContext(LogLevel.Error, "Error disconnecting WebSocket", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      this.wsClient = null;
    }

    this.isConnected = false;
    this.isConnecting = false;
  }

  isWebSocketConnected(): boolean {
    return this.isConnected;
  }

  getStatus(): {
    connected: boolean;
    connecting: boolean;
    reconnectAttempts: number;
  } {
    return {
      connected: this.isConnected,
      connecting: this.isConnecting,
      reconnectAttempts: this.reconnectAttempts,
    };
  }

  async submitOrder(
    params: Order<LimitOrder>,
    reduceOnly = false
  ): Promise<OrderResult> {
    // WebSocket Trade API does NOT support demo trading per Bybit documentation
    // https://bybit-exchange.github.io/docs/v5/websocket/trade/guideline
    // However, it DOES support testnet (wss://stream-testnet.bybit.com/v5/trade)
    if (this.demoTrading && !this.testnet) {
      logWithContext(
        LogLevel.Warn,
        "WebSocket Trade API does not support demo trading - use REST API or testnet instead",
        {
          symbol: params.symbol,
          note: "WebSocket Trade API supports production and testnet, but NOT demo trading. Use BybitRestClient.placeOrder() for demo trading, or set testnet: true for WebSocket.",
        }
      );
      return {
        success: false,
      };
    }

    if (!this.wsClient) {
      return {
        success: false,
      };
    }

    try {
      // Ensure WebSocket API connection is ready
      // This connects to wss://stream.bybit.com/v5/trade (or testnet equivalent)
      await this.wsClient.connectWSAPI();

      // Convert to OrderParamsV5 format - matches REST API create order parameters
      // Per API docs: "args array, support one item only for now.
      // order.create: refer to create order request parameters"
      // Build base params
      const wsOrderParams: OrderParamsV5 = {
        category: BYBIT_CATEGORY_LINEAR,
        symbol: params.symbol,
        side: params.side,
        orderType: params.orderType as OrderParamsV5["orderType"], // Cast enum to literal type
        qty: params.quantity,
        ...(reduceOnly ? { reduceOnly: true } : {}),
      };

      // For Limit orders: price and timeInForce are required
      if (params.orderType === OrderType.Limit) {
        wsOrderParams.price = params.price;
        wsOrderParams.timeInForce = "GTC"; // Default to Good Till Cancel
      } else if (params.price) {
        // For Market orders, price is optional
        wsOrderParams.price = params.price;
      }

      // Optional fields
      if (params.takeProfit) {
        wsOrderParams.takeProfit = params.takeProfit;
      }
      if (params.stopLoss) {
        wsOrderParams.stopLoss = params.stopLoss;
      }
      const response = await this.wsClient.sendWSAPIRequest(
        WS_KEY_MAP.v5PrivateTrade,
        "order.create",
        wsOrderParams
      );

      // Handle response - WS API response format uses 'data' instead of 'result'
      // Per API docs: retCode 0 = success, data contains OrderResultV5
      if (response.retCode === BYBIT_SUCCESS_CODE || response.retCode === 0) {
        const orderResult = response.data as OrderResultV5;
        logWithContext(LogLevel.Info, "Order submitted via WebSocket", {
          orderId: orderResult.orderId,
          symbol: params.symbol,
          side: params.side,
          orderType: params.orderType,
        });

        return {
          success: true,
          data: orderResult,
        };
      } else {
        const errorMsg = response.retMsg || DEFAULT_ERROR_MESSAGE;
        logWithContext(LogLevel.Error, "WebSocket order submission failed", {
          retCode: response.retCode,
          retMsg: errorMsg,
          symbol: params.symbol,
        });

        return {
          success: false,
        };
      }
    } catch (error) {
      logWithContext(LogLevel.Error, "Error submitting order via WebSocket", {
        error,
        symbol: params.symbol,
      });

      return {
        success: false,
      };
    }
  }

  private rememberOrderEvent(orderId: string, result: OrderFillResult): void {
    this.recentOrderEvents.delete(orderId);
    this.recentOrderEvents.set(orderId, result);

    if (this.recentOrderEvents.size > RECENT_ORDER_EVENTS_LIMIT) {
      const oldestOrderId = this.recentOrderEvents.keys().next().value;
      if (oldestOrderId !== undefined) {
        this.recentOrderEvents.delete(oldestOrderId);
      }
    }
  }

  async waitForOrderFill(
    orderId: string,
    options: {
      timeoutMs?: number;
    } = {}
  ): Promise<{
    orderStatus: OrderStatusV5;
    filledPrice?: number;
    data?: unknown;
  }> {
    const { timeoutMs = 5000 } = options; // Default 5 seconds

    return new Promise((resolve, reject) => {
      // The final event may have arrived before we started waiting
      const earlyResult = this.recentOrderEvents.get(orderId);
      if (earlyResult) {
        this.recentOrderEvents.delete(orderId);
        logWithContext(
          LogLevel.Info,
          "Order reached final status before wait",
          {
            orderId,
            orderStatus: earlyResult.orderStatus,
          }
        );
        resolve(earlyResult);
        return;
      }

      // Check if already waiting for this order
      if (this.pendingOrderFills.has(orderId)) {
        reject(new Error(`Already waiting for order ${orderId}`));
        return;
      }

      // Set up timeout
      const timeout = setTimeout(() => {
        this.pendingOrderFills.delete(orderId);
        logWithContext(LogLevel.Warn, "Timeout of waiting for order to fill", {
          orderId,
        });
        reject(new OrderFillTimeoutError(orderId));
      }, timeoutMs);

      // Store the promise resolver
      this.pendingOrderFills.set(orderId, {
        resolve,
        reject,
        timeout,
      });

      logWithContext(LogLevel.Info, "Waiting for order fill via WebSocket", {
        orderId,
      });
    });
  }

  async getCurrentPrice(symbol: string): Promise<string | null> {
    try {
      logWithContext(LogLevel.Info, "Getting current price", {
        symbol,
      });

      const response = await this.restClient.getTickers({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      if (response.retCode === BYBIT_SUCCESS_CODE && response.result?.list) {
        const ticker = response.result.list[0];
        if (ticker) {
          const tickerData = ticker as {
            lastPrice?: string;
            bid1Price?: string;
            ask1Price?: string;
          };

          if (tickerData.lastPrice) {
            logWithContext(LogLevel.Info, "Current price retrieved", {
              symbol,
              currentPrice: tickerData.lastPrice,
            });

            return tickerData.lastPrice;
          }
        }
      }

      logWithContext(LogLevel.Error, "Retrieved price is null", {
        symbol,
      });

      return null;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logWithContext(LogLevel.Error, "Error getting current price", {
        symbol,
        error: errorMessage,
      });

      return null;
    }
  }

  async getAvailableBalance(): Promise<string | null> {
    try {
      // Get wallet balance
      const walletResponse = await this.restClient.getWalletBalance({
        accountType: "UNIFIED",
      });

      if (
        walletResponse.retCode !== BYBIT_SUCCESS_CODE ||
        !walletResponse.result
      ) {
        logWithContext(LogLevel.Error, "Failed to retrieve wallet balance", {
          retCode: walletResponse.retCode,
          retMsg: walletResponse.retMsg,
        });
        return null;
      }

      const walletData = walletResponse.result;

      if (!walletData.list || walletData.list.length === 0) {
        logWithContext(LogLevel.Error, "No wallet data found");
        return null;
      }

      const account = walletData.list[0];

      if (!account.coin || account.coin.length === 0) {
        logWithContext(LogLevel.Error, "No coin data found in wallet");
        return null;
      }

      // Find USDT balance (or first coin if USDT not found)
      const usdtCoin =
        account.coin.find((c: { coin?: string }) => c.coin === "USDT") ||
        account.coin[0];

      // According to WalletBalanceV5Coin type, use 'free' field for available balance for trading
      const coinData = usdtCoin as {
        coin?: string;
        free?: string; // Available balance for trading
        walletBalance?: string; // Total wallet balance
      };

      // Use 'free' field which represents available balance for trading
      // If 'free' is not available, fall back to walletBalance
      const availableBalance = coinData.free || coinData.walletBalance || "0";

      logWithContext(LogLevel.Info, "Retrieved available balance", {
        availableBalance,
        coin: usdtCoin.coin || "USDT",
        free: coinData.free || "0",
        walletBalance: coinData.walletBalance || "0",
      });

      return availableBalance;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logWithContext(LogLevel.Error, "Error getting available balance", {
        error: errorMessage,
      });

      return null;
    }
  }

  /**
   * Aggregate successful on-chain deposits and withdrawals (Bybit asset API) plus current UNIFIED wallet
   * balances for one coin. May perform many API calls for full history.
   */
  async getAccountFundingSummary(
    coin: string = "USDT",
    options?: AccountFundingSummaryOptions
  ): Promise<AccountFundingSummary> {
    return fetchAccountFundingSummary(this.restClient, coin, options);
  }

  /**
   * Get current position for a symbol
   * @param symbol Trading symbol (e.g., "BTCUSDT")
   * @returns Position data with size and side, or null if no position exists
   */
  async getPosition(symbol: string): Promise<{
    size: string;
    side: "Buy" | "Sell";
  } | null> {
    try {
      const response = await this.restClient.getPositionInfo({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      if (response.retCode !== BYBIT_SUCCESS_CODE || !response.result) {
        logWithContext(LogLevel.Error, "Failed to retrieve position", {
          retCode: response.retCode,
          retMsg: response.retMsg,
          symbol,
        });
        return null;
      }

      const positionData = response.result;

      if (!positionData.list || positionData.list.length === 0) {
        logWithContext(LogLevel.Info, "No position found", {
          symbol,
        });
        return null;
      }

      const position = positionData.list[0] as {
        size?: string;
        side?: string;
      };

      if (!position.size || parseFloat(position.size) === 0) {
        logWithContext(LogLevel.Info, "Position size is zero", {
          symbol,
        });
        return null;
      }

      return {
        size: position.size,
        side: (position.side === "Buy" ? "Buy" : "Sell") as "Buy" | "Sell",
      };
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logWithContext(LogLevel.Error, "Error getting position", {
        symbol,
        error: errorMessage,
      });

      return null;
    }
  }

  /**
   * Get order history for a specific order by orderId
   * @param orderId Order ID to query
   * @param symbol Trading symbol (e.g., "BTCUSDT")
   * @returns Order
   */
  async getOrderHistory(
    orderId: string,
    symbol: string
  ): Promise<AccountOrderV5 | null> {
    try {
      logWithContext(LogLevel.Info, "Getting order history", {
        orderId,
        symbol,
      });

      const response = await this.restClient.getHistoricOrders({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
        orderId: orderId,
        limit: 1,
      });

      if (
        response.retCode !== BYBIT_SUCCESS_CODE ||
        !response.result ||
        !response.result.list ||
        response.result.list.length === 0
      ) {
        logWithContext(LogLevel.Warn, "Order not found in history", {
          orderId,
          symbol,
          retCode: response.retCode,
          retMsg: response.retMsg,
        });
        return null;
      }

      const order = response.result.list[0];

      logWithContext(LogLevel.Info, "Order history retrieved", {
        orderId,
        symbol,
        order,
      });

      return order;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logWithContext(LogLevel.Error, "Error getting order history", {
        orderId,
        symbol,
        error: errorMessage,
      });

      return null;
    }
  }
}
