/**
 * WebSocket Service for Bybit Real-Time Order Updates
 * Replaces polling with real-time WebSocket subscriptions
 */

import { WebsocketClient } from "bybit-api";
import type { BybitConfig } from "../bybit-rest/bybit.types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import { logWithContext } from "../../infrastructure/logger/logger";
import { TradingMode } from "../../core/types";
import { BYBIT_CATEGORY_LINEAR } from "../../core/constants";

export interface OrderUpdateEvent {
  orderId: string;
  symbol: string;
  filled: boolean;
  status: string;
  filledQty?: string;
  avgPrice?: string;
}

export type OrderUpdateCallback = (event: OrderUpdateEvent) => void;

/**
 * WebSocket Service for real-time order status updates
 */
export class WebSocketService {
  private wsClient: WebsocketClient | null = null;
  private isConnected: boolean = false;
  private isConnecting: boolean = false;
  private reconnectAttempts: number = 0;
  private maxReconnectAttempts: number = 5;
  private reconnectDelay: number = 5000; // 5 seconds
  private reconnectTimer: NodeJS.Timeout | null = null;
  private orderCallbacks: Map<string, OrderUpdateCallback> = new Map(); // orderId -> callback
  private symbolCallbacks: Map<string, Set<OrderUpdateCallback>> = new Map(); // symbol -> callbacks
  private config: BybitConfig;
  private demoTrading: boolean;

  constructor(config: BybitConfig) {
    this.config = config;
    this.demoTrading = config.demoTrading || false;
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
        demoTrading: this.demoTrading, // Use demoTrading to match REST API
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

      this.isConnected = true;
      this.isConnecting = false;
      this.reconnectAttempts = 0;

      logWithContext(LogLevel.Info, "WebSocket connected successfully", {
        mode: this.demoTrading ? TradingMode.Demo : TradingMode.Production,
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

    // Must be order topic
    if (orderData.topic !== "order") {
      return;
    }

    if (!orderData.data || !Array.isArray(orderData.data)) {
      return;
    }

    // Process each order update
    for (const order of orderData.data) {
      if (!order.orderId || !order.symbol) {
        continue;
      }

      const orderId = order.orderId;
      const symbol = order.symbol;
      const status = order.orderStatus || "";
      const filledQty = order.cumExecQty || "0";
      const avgPrice = order.avgPrice;

      // Determine if order is filled
      // Order is filled if status is "Filled" or if cumExecQty > 0
      const filled =
        status === "Filled" ||
        (filledQty !== undefined &&
          filledQty !== null &&
          parseFloat(filledQty) > 0);

      const event: OrderUpdateEvent = {
        orderId,
        symbol,
        filled,
        status,
        filledQty,
        avgPrice,
      };

      // Notify callbacks
      this.notifyOrderUpdate(event);
    }
  }

  /**
   * Notify registered callbacks about order updates
   */
  private notifyOrderUpdate(event: OrderUpdateEvent): void {
    // Notify order-specific callbacks
    const orderCallback = this.orderCallbacks.get(event.orderId);
    if (orderCallback) {
      try {
        orderCallback(event);
      } catch (error) {
        logWithContext(LogLevel.Error, "Error in order update callback", {
          orderId: event.orderId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Notify symbol-specific callbacks
    const symbolCallbacks = this.symbolCallbacks.get(event.symbol);
    if (symbolCallbacks) {
      for (const callback of symbolCallbacks) {
        try {
          callback(event);
        } catch (error) {
          logWithContext(LogLevel.Error, "Error in symbol update callback", {
            symbol: event.symbol,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  /**
   * Subscribe to order updates for a specific order ID
   * @param orderId - Order ID to track
   * @param callback - Callback function to call when order updates
   */
  subscribeToOrder(orderId: string, callback: OrderUpdateCallback): void {
    this.orderCallbacks.set(orderId, callback);

    logWithContext(LogLevel.Debug, "Subscribed to order updates", {
      orderId,
    });

    // Ensure WebSocket is connected
    if (!this.isConnected && !this.isConnecting) {
      this.connect().catch((error) => {
        logWithContext(LogLevel.Error, "Failed to connect WebSocket", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  /**
   * Subscribe to order updates for all orders of a symbol
   * @param symbol - Trading symbol
   * @param callback - Callback function to call when any order updates
   */
  subscribeToSymbol(symbol: string, callback: OrderUpdateCallback): void {
    if (!this.symbolCallbacks.has(symbol)) {
      this.symbolCallbacks.set(symbol, new Set());
    }
    this.symbolCallbacks.get(symbol)?.add(callback);

    logWithContext(LogLevel.Debug, "Subscribed to symbol order updates", {
      symbol,
    });

    // Ensure WebSocket is connected
    if (!this.isConnected && !this.isConnecting) {
      this.connect().catch((error) => {
        logWithContext(LogLevel.Error, "Failed to connect WebSocket", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
    }
  }

  /**
   * Unsubscribe from order updates
   * @param orderId - Order ID to unsubscribe from
   */
  unsubscribeFromOrder(orderId: string): void {
    this.orderCallbacks.delete(orderId);
    logWithContext(LogLevel.Debug, "Unsubscribed from order updates", {
      orderId,
    });
  }

  /**
   * Unsubscribe from symbol updates
   * @param symbol - Trading symbol
   * @param callback - Optional callback to remove (if not provided, removes all)
   */
  unsubscribeFromSymbol(symbol: string, callback?: OrderUpdateCallback): void {
    const callbacks = this.symbolCallbacks.get(symbol);
    if (callbacks) {
      if (callback) {
        callbacks.delete(callback);
      } else {
        callbacks.clear();
      }

      if (callbacks.size === 0) {
        this.symbolCallbacks.delete(symbol);
      }
    }

    logWithContext(LogLevel.Debug, "Unsubscribed from symbol order updates", {
      symbol,
    });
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
    this.orderCallbacks.clear();
    this.symbolCallbacks.clear();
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
    subscribedOrders: number;
    subscribedSymbols: number;
  } {
    return {
      connected: this.isConnected,
      connecting: this.isConnecting,
      reconnectAttempts: this.reconnectAttempts,
      subscribedOrders: this.orderCallbacks.size,
      subscribedSymbols: this.symbolCallbacks.size,
    };
  }
}
