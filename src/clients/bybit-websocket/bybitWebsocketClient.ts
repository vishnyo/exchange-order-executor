import { WebsocketClient, WS_KEY_MAP, RestClientV5 } from "bybit-api";
import type { PlaceOrderParams, OrderResult } from "../../types";
import { OrderType, TradingMode, OrderStatus } from "../../types";
import { LogLevel } from "../../services/logger/logger.types";
import { logWithContext } from "../../services/logger/logger";
import {
  BYBIT_CATEGORY_LINEAR,
  BYBIT_SUCCESS_CODE,
  DEFAULT_ERROR_MESSAGE,
} from "../../constants";
import type { OrderParamsV5, OrderResultV5, OrderStatusV5 } from "bybit-api";

interface OrderFillPromise {
  resolve: (result: {
    filled: boolean;
    orderStatus: "Filled" | "PartiallyFilled" | "Cancelled" | "Rejected";
    filledPrice?: number;
    data?: unknown;
  }) => void;
  reject: (error: Error) => void;
  timeout: NodeJS.Timeout;
}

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
        const exceptionData = response as {
          wsKey: string;
          req_id?: string;
          success?: boolean;
          ret_msg?: string;
          op?: string;
        };

        // Check if this is an authentication error
        if (exceptionData.op === "auth" && exceptionData.success === false) {
          logWithContext(
            LogLevel.Error,
            "WebSocket authentication failed - check API credentials and demo/production mismatch",
            {
              wsKey: exceptionData.wsKey,
              error: exceptionData.ret_msg || "Authentication failed",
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
          // Don't retry on auth errors - they won't succeed
          this.isConnecting = false;
          this.isConnected = false;
          return;
        }

        logWithContext(LogLevel.Error, "WebSocket exception", {
          wsKey: response.wsKey,
          response,
        });
        this.isConnected = false;
        this.scheduleReconnect();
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
  private handleOrderUpdate(response: {
    wsKey: string;
    [key: string]: unknown;
  }): void {
    // Parse the order update data
    // Bybit WebSocket order updates have this structure:
    // { wsKey: string, topic: 'order', type: 'snapshot' | 'delta', data: [...] }
    if (!response || typeof response !== "object") {
      return;
    }

    const orderData = response as {
      wsKey: string;
      topic?: string;
      type?: string;
      data?: Array<{
        orderId?: string;
        orderLinkId?: string;
        symbol?: string;
        orderStatus?: string;
        cumExecQty?: string;
        avgPrice?: string;
        cumExecValue?: string;
        leavesQty?: string;
      }>;
    };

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
        if (!pendingFill) {
          continue; // No one is waiting for this order
        }

        const orderStatus = order.orderStatus || "";
        const isFilled =
          orderStatus === "Filled" ||
          orderStatus === "PartiallyFilled" ||
          orderStatus === OrderStatus.Filled ||
          orderStatus === OrderStatus.PartiallyFilled;

        const isCancelled =
          orderStatus === "Cancelled" || orderStatus === OrderStatus.Cancelled;
        const isRejected =
          orderStatus === "Rejected" || orderStatus === OrderStatus.Rejected;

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
          clearTimeout(pendingFill.timeout);
          this.pendingOrderFills.delete(orderId);

          pendingFill.resolve({
            filled: isFilled,
            orderStatus: orderStatus,
            filledPrice:
              filledPrice && filledPrice > 0 ? filledPrice : undefined,
            data: order,
          });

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
   * Schedule reconnection attempt
   */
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
    const delay = this.reconnectDelay * this.reconnectAttempts; // Exponential backoff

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

  /**
   * Disconnect WebSocket
   */
  async disconnect(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.wsClient) {
      try {
        // Close all WebSocket connections
        // The SDK doesn't have closeAll, but we can close individual connections
        // For now, just set to null and let garbage collection handle it
        // The SDK will handle cleanup on its own
        logWithContext(LogLevel.Info, "WebSocket disconnecting", {});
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

  /**
   * Check if WebSocket is connected
   */
  isWebSocketConnected(): boolean {
    return this.isConnected;
  }

  /**
   * Get connection status
   */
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

  /**
   * Submit an order via WebSocket API
   *
   * Uses Bybit WebSocket Trade API: https://bybit-exchange.github.io/docs/v5/websocket/trade/guideline
   *
   * IMPORTANT: WebSocket Trade API does NOT support demo trading per Bybit documentation.
   * This method will reject requests in demo mode - use REST API instead.
   *
   * The SDK automatically handles:
   * - reqId generation (optional per API docs, but required by SDK for promise matching)
   * - Authentication headers (X-BAPI-TIMESTAMP, X-BAPI-RECV-WINDOW, signature)
   * - Request/response matching via reqId
   *
   * @param params - Order parameters (same format as REST API)
   * @returns Order result with orderId
   */
  async submitOrder(params: PlaceOrderParams): Promise<OrderResult> {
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
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      logWithContext(LogLevel.Error, "Error submitting order via WebSocket", {
        error: errorMessage,
        symbol: params.symbol,
      });

      return {
        success: false,
      };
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
      // Check if already waiting for this order
      if (this.pendingOrderFills.has(orderId)) {
        reject(new Error(`Already waiting for order ${orderId}`));
        return;
      }

      // Set up timeout
      const timeout = setTimeout(() => {
        this.pendingOrderFills.delete(orderId);
        resolve({
          orderStatus: "Timeout of waiting for order to fill",
          filledPrice: undefined,
          data: undefined,
        });
      }, timeoutMs);

      // Store the promise resolver
      this.pendingOrderFills.set(orderId, {
        resolve,
        reject,
        timeout,
      });

      logWithContext(LogLevel.Debug, "Waiting for order fill via WebSocket", {
        orderId,
        timeoutMs,
      });
    });
  }

  /**
   * Get current price for a symbol
   * Uses Bybit REST API market endpoint: GET /v5/market/tickers
   *
   * @param symbol - Trading pair symbol (e.g., "BTCUSDT", "ETHUSDT")
   * @returns Promise resolving to current price, or null if error
   *
   * @example
   * const price = await wsClient.getCurrentPrice("BTCUSDT");
   * if (price) {
   *   console.log(`Current BTCUSDT price: ${price}`);
   * }
   */
  async getCurrentPrice(symbol: string): Promise<string | null> {
    try {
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
            logWithContext(LogLevel.Debug, "Current price retrieved");

            return tickerData.lastPrice;
          }
        }
      }

      logWithContext(LogLevel.Warn, "Failed to get current price", {
        symbol,
        retCode: response.retCode,
        retMsg: response.retMsg,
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

  /**
   * Get ticker data for a symbol (includes current price, bid, ask, 24h stats, etc.)
   * Uses Bybit REST API market endpoint: GET /v5/market/tickers
   *
   * @param symbol - Trading pair symbol (e.g., "BTCUSDT", "ETHUSDT")
   * @returns Promise resolving to ticker data, or null if error
   *
   * @example
   * const ticker = await wsClient.getTicker("BTCUSDT");
   * if (ticker) {
   *   console.log(`Last Price: ${ticker.lastPrice}`);
   *   console.log(`Bid: ${ticker.bid1Price}, Ask: ${ticker.ask1Price}`);
   *   console.log(`24h High: ${ticker.highPrice24h}, Low: ${ticker.lowPrice24h}`);
   * }
   */
  async getTicker(symbol: string): Promise<{
    symbol: string;
    lastPrice: string;
    bid1Price: string;
    ask1Price: string;
    highPrice24h: string;
    lowPrice24h: string;
    volume24h: string;
    turnover24h: string;
  } | null> {
    try {
      const response = await this.restClient.getTickers({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      if (response.retCode === BYBIT_SUCCESS_CODE && response.result?.list) {
        const ticker = response.result.list[0];
        if (ticker) {
          logWithContext(LogLevel.Debug, "Ticker data retrieved", {
            symbol,
            lastPrice: (ticker as { lastPrice?: string }).lastPrice,
          });

          const tickerData = ticker as {
            symbol?: string;
            lastPrice?: string;
            bid1Price?: string;
            ask1Price?: string;
            highPrice24h?: string;
            lowPrice24h?: string;
            volume24h?: string;
            turnover24h?: string;
          };

          return {
            symbol: tickerData.symbol || symbol,
            lastPrice: tickerData.lastPrice || "0",
            bid1Price: tickerData.bid1Price || "0",
            ask1Price: tickerData.ask1Price || "0",
            highPrice24h: tickerData.highPrice24h || "0",
            lowPrice24h: tickerData.lowPrice24h || "0",
            volume24h: tickerData.volume24h || "0",
            turnover24h: tickerData.turnover24h || "0",
          };
        }
      }

      logWithContext(LogLevel.Warn, "Failed to get ticker data", {
        symbol,
        retCode: response.retCode,
        retMsg: response.retMsg,
      });

      return null;
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);

      logWithContext(LogLevel.Error, "Error getting ticker data", {
        symbol,
        error: errorMessage,
      });

      return null;
    }
  }
}
