import { RestClientV5 } from "bybit-api";
import type {
  BybitConfig,
  PlaceOrderParams,
  OrderResult,
  Position,
} from "./types";
import {
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_PRICE_OFFSET,
  MAX_RETRY_ATTEMPTS,
} from "./constants";
import { logger, logWithContext } from "./logger";

/**
 * Bybit Client using the official bybit-api SDK
 * This is a wrapper around the SDK to match our existing interface
 */
interface InstrumentInfo {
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

export class BybitClientSDK {
  private client: RestClientV5;
  private demoTrading: boolean;
  private instrumentCache: Map<string, InstrumentInfo> = new Map();

  constructor(config: BybitConfig) {
    this.demoTrading = config.demoTrading || false;

    if (!config.apiKey || !config.apiSecret) {
      logger.warn("Bybit API credentials not provided");
    }

    // SDK automatically handles URLs:
    // - Production: https://api.bybit.com (default)
    // - Demo Trading: https://api-demo.bybit.com (demoTrading: true)
    this.client = new RestClientV5({
      key: config.apiKey,
      secret: config.apiSecret,
      demoTrading: this.demoTrading,
    });

    if (process.env.DEBUG === "true") {
      const expectedBaseUrl = this.demoTrading
        ? "https://api-demo.bybit.com"
        : "https://api.bybit.com";

      logWithContext("debug", "BybitClientSDK initialized", {
        mode: this.demoTrading ? "DEMO_TRADING" : "PRODUCTION",
        demoTrading: this.demoTrading,
        expectedBaseUrl,
        apiKeyLength: config.apiKey?.length || 0,
        apiSecretLength: config.apiSecret?.length || 0,
        note: "SDK automatically sets baseUrl based on configuration",
      });
    }
  }

  isDemoTrading(): boolean {
    return this.demoTrading;
  }

  async getAccountBalance(): Promise<{
    retCode: number;
    retMsg: string;
    result: unknown;
  }> {
    try {
      const result = await this.client.getWalletBalance({
        accountType: "UNIFIED",
      });
      // SDK returns result directly, wrap it in our format
      if (result && typeof result === "object" && "retCode" in result) {
        return result as { retCode: number; retMsg: string; result: unknown };
      }
      return {
        retCode: 0,
        retMsg: "OK",
        result: result || {},
      };
    } catch (error) {
      logWithContext("error", "SDK getAccountBalance error", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      // SDK errors can be in different formats
      const err = error as {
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
      };

      // Try to extract error from various possible locations
      const retCode =
        err.retCode ||
        err.response?.retCode ||
        err.response?.data?.retCode ||
        err.body?.retCode ||
        (err.statusCode && err.statusCode !== 200 ? err.statusCode : -1);

      const retMsg =
        err.retMsg ||
        err.response?.retMsg ||
        err.response?.data?.retMsg ||
        err.body?.retMsg ||
        err.message ||
        "Unknown error";

      if (process.env.DEBUG === "true") {
        console.log(
          "Error details:",
          JSON.stringify(
            {
              retCode,
              retMsg,
              errorKeys: Object.keys(err),
              hasResponse: !!err.response,
              hasBody: !!err.body,
            },
            null,
            2
          )
        );
      }

      return {
        retCode,
        retMsg,
        result: {},
      };
    }
  }

  async getPositions(symbol?: string): Promise<unknown> {
    try {
      const result = await this.client.getPositionInfo({
        category: "linear",
        symbol: symbol,
      });
      // SDK returns result directly
      if (result && typeof result === "object" && "retCode" in result) {
        return result;
      }
      return {
        retCode: 0,
        retMsg: "OK",
        result: { list: result ? [result] : [] },
      };
    } catch (error) {
      const err = error as {
        retCode?: number;
        retMsg?: string;
        response?: { retCode?: number; retMsg?: string };
      };
      return {
        retCode: err.retCode || err.response?.retCode || -1,
        retMsg: err.retMsg || err.response?.retMsg || "Unknown error",
        result: { list: [] },
      };
    }
  }

  /**
   * Get open orders for a symbol
   * @param symbol - Trading symbol
   * @returns List of open orders or empty array
   */
  async getOpenOrders(symbol: string): Promise<{
    retCode: number;
    retMsg: string;
    result?: { list?: unknown[] };
  }> {
    try {
      // Use the internal method that's already used in getOrderStatus
      const result = await (
        this.client as unknown as {
          getOpenOrders?: (params: {
            category: string;
            symbol: string;
          }) => Promise<{
            retCode: number;
            retMsg: string;
            result?: { list?: unknown[] };
          }>;
        }
      ).getOpenOrders?.({
        category: "linear",
        symbol: symbol,
      });

      if (result && typeof result === "object" && "retCode" in result) {
        return result as {
          retCode: number;
          retMsg: string;
          result?: { list?: unknown[] };
        };
      }
      return {
        retCode: 0,
        retMsg: "OK",
        result: { list: [] },
      };
    } catch (error) {
      const err = error as {
        retCode?: number;
        retMsg?: string;
        response?: { retCode?: number; retMsg?: string };
      };
      return {
        retCode: err.retCode || err.response?.retCode || -1,
        retMsg: err.retMsg || err.response?.retMsg || "Unknown error",
        result: { list: [] },
      };
    }
  }

  async placeOrder(params: PlaceOrderParams): Promise<OrderResult> {
    // If it's a Limit order with retry enabled, use the retry logic
    if (
      params.orderType === "Limit" &&
      params.limitOrderRetry?.enabled !== false
    ) {
      return await this.placeLimitOrderWithRetry(params);
    }

    // Use internal method to place order without retry logic
    return await this._placeOrderInternal(params);
  }

  /**
   * Internal method to place orders without retry logic (to avoid infinite recursion)
   * @param params - Order parameters
   * @returns Order result
   */
  private async _placeOrderInternal(
    params: PlaceOrderParams
  ): Promise<OrderResult> {
    try {
      // Validate and adjust quantity before placing order
      const quantityValidation = await this.validateAndAdjustQuantity(
        params.symbol,
        params.quantity
      );

      if (!quantityValidation) {
        return {
          success: false,
          error: `Quantity ${params.quantity} is invalid for symbol ${params.symbol}. Check min/max order quantity requirements.`,
          data: { quantity: params.quantity, symbol: params.symbol },
        };
      }

      const finalQuantity = quantityValidation.quantity;

      // Log adjustment if quantity was changed
      if (quantityValidation.adjusted) {
        logWithContext("info", "Quantity adjusted", {
          symbol: params.symbol,
          reason: quantityValidation.reason,
          original: params.quantity,
          adjusted: finalQuantity,
        });
      }

      const result = await this.client.submitOrder({
        category: "linear",
        symbol: params.symbol,
        side: params.side,
        orderType: params.orderType,
        qty: String(finalQuantity),
        price: params.price ? String(params.price) : undefined,
        stopLoss: params.stopLoss ? String(params.stopLoss) : undefined,
        takeProfit: params.takeProfit ? String(params.takeProfit) : undefined,
      });

      if (result.retCode === 0) {
        const orderData = result.result as {
          orderId?: string;
          avgPrice?: string;
          price?: string;
          orderStatus?: string;
          cumExecValue?: string;
          cumExecQty?: string;
        };

        // For Limit orders, don't trust the immediate orderStatus from submitOrder
        // Bybit may return "Filled" status immediately even though the order is still pending
        // Only Market orders can be immediately filled, or Limit orders with actual execution data
        const isMarketOrder = params.orderType === "Market";
        const immediateStatus = orderData.orderStatus || "";

        // Check if we have actual execution data (proves the order was filled)
        const hasExecutionData = !!(
          orderData.avgPrice ||
          (orderData.cumExecValue && orderData.cumExecQty)
        );

        // Only consider it filled if:
        // 1. It's a Market order with "Filled" status, OR
        // 2. We have actual execution data (avgPrice or cumExecValue/cumExecQty)
        // For Limit orders without execution data, we'll check status later in retry logic
        const isFilled: boolean =
          (isMarketOrder &&
            (immediateStatus === "Filled" ||
              immediateStatus === "PartiallyFilled")) ||
          hasExecutionData;

        // Extract filled price if available from initial response
        let filledPrice: number | undefined;
        if (isFilled && hasExecutionData) {
          if (orderData.avgPrice) {
            filledPrice = parseFloat(orderData.avgPrice);
          } else if (orderData.cumExecValue && orderData.cumExecQty) {
            // Calculate average price from executed value and quantity
            const execValue = parseFloat(orderData.cumExecValue);
            const execQty = parseFloat(orderData.cumExecQty);
            if (execQty > 0) {
              filledPrice = execValue / execQty;
            }
          }
        }

        // For Market orders that are filled but we don't have price, query order status
        if (
          isMarketOrder &&
          isFilled &&
          (!filledPrice || filledPrice <= 0) &&
          orderData.orderId
        ) {
          logWithContext(
            "debug",
            "Market order filled but price missing, querying status",
            {
              orderId: orderData.orderId,
              symbol: params.symbol,
            }
          );
          const orderStatus = await this.getOrderStatus(
            orderData.orderId,
            params.symbol
          );
          if (orderStatus.filledPrice && orderStatus.filledPrice > 0) {
            filledPrice = orderStatus.filledPrice;
            logWithContext(
              "debug",
              "Retrieved filled price from order status",
              {
                orderId: orderData.orderId,
                filledPrice,
              }
            );
          }
        }

        return {
          success: true,
          orderId: orderData.orderId,
          filled: isFilled,
          filledPrice: filledPrice && filledPrice > 0 ? filledPrice : undefined,
          data: {
            ...result.result,
            originalQuantity: params.quantity,
            adjustedQuantity: quantityValidation.adjusted
              ? finalQuantity
              : undefined,
            adjustmentReason: quantityValidation.reason,
            filledPrice:
              filledPrice && filledPrice > 0 ? filledPrice : undefined,
          },
        };
      } else {
        return {
          success: false,
          error: result.retMsg || "Unknown error",
          data: result,
        };
      }
    } catch (error) {
      const err = error as {
        retCode?: number;
        retMsg?: string;
        message?: string;
      };
      return {
        success: false,
        error: err.retMsg || err.message || "Failed to place order",
        data: error,
      };
    }
  }

  async closePosition(symbol: string): Promise<OrderResult> {
    try {
      // First, get current position
      const positions = await this.getPositions(symbol);
      const positionsResult = positions as {
        retCode?: number;
        retMsg?: string;
        result?: { list?: Position[] };
      };

      if (positionsResult.retCode !== 0) {
        return {
          success: false,
          error: `Failed to get positions: ${
            positionsResult.retMsg || "Unknown error"
          }`,
        };
      }

      const positionList = positionsResult.result?.list || [];

      if (!positionList || positionList.length === 0) {
        return {
          success: false,
          error: `No open position found for ${symbol}`,
        };
      }

      const position = positionList[0];
      const side = position.side;
      const size = parseFloat(position.size || "0");

      if (size === 0) {
        return {
          success: false,
          error: `Position size is 0 for ${symbol}`,
        };
      }

      // Close position by placing opposite order
      const closeSide: "Buy" | "Sell" = side === "Buy" ? "Sell" : "Buy";

      logWithContext("info", "Closing position", {
        symbol,
        closeSide,
        size,
      });

      return await this.placeOrder({
        symbol,
        side: closeSide,
        orderType: "Market",
        quantity: size,
      });
    } catch (error) {
      const err = error as { message?: string };
      return {
        success: false,
        error: err.message || "Failed to close position",
        data: error,
      };
    }
  }

  async getServerTime(): Promise<{
    retCode: number;
    retMsg: string;
    result: unknown;
  }> {
    try {
      const result = await this.client.getServerTime();
      // SDK returns result directly, wrap it in our format
      if (result && typeof result === "object" && "retCode" in result) {
        return result as { retCode: number; retMsg: string; result: unknown };
      }
      return {
        retCode: 0,
        retMsg: "OK",
        result: result || {},
      };
    } catch (error) {
      const err = error as {
        retCode?: number;
        retMsg?: string;
        response?: { retCode?: number; retMsg?: string };
      };
      return {
        retCode: err.retCode || err.response?.retCode || -1,
        retMsg: err.retMsg || err.response?.retMsg || "Unknown error",
        result: {},
      };
    }
  }

  /**
   * Get instrument information including qtyStep, minOrderQty, maxOrderQty
   * Results are cached to avoid repeated API calls
   */
  async getInstrumentInfo(symbol: string): Promise<InstrumentInfo | null> {
    // Check cache first
    if (this.instrumentCache.has(symbol)) {
      return this.instrumentCache.get(symbol) || null;
    }

    try {
      const result = await this.client.getInstrumentsInfo({
        category: "linear",
        symbol: symbol,
      });

      if (result.retCode === 0 && result.result?.list?.[0]) {
        const instrument = result.result.list[0] as {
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
        };

        const info: InstrumentInfo = {
          qtyStep: instrument.lotSizeFilter?.qtyStep || instrument.qtyStep,
          minOrderQty: instrument.lotSizeFilter?.minOrderQty,
          maxOrderQty: instrument.lotSizeFilter?.maxOrderQty,
          priceFilter: instrument.priceFilter,
          tickSize: instrument.priceFilter?.tickSize || instrument.tickSize,
        };

        // Cache the result
        this.instrumentCache.set(symbol, info);

        logWithContext("debug", "Retrieved instrument info", {
          symbol,
          info,
        });

        return info;
      }

      return null;
    } catch (error) {
      logWithContext("error", "Failed to get instrument info", {
        symbol,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Round quantity down to valid qtyStep (always rounds to smaller value)
   * @param quantity - Original quantity
   * @param qtyStep - Quantity step (e.g., "0.01", "0.1")
   * @returns Rounded down quantity
   */
  private roundQuantityToStep(quantity: number, qtyStep: string): number {
    const step = parseFloat(qtyStep);
    if (step <= 0 || isNaN(step)) {
      return quantity;
    }

    // Round down to nearest step (always to smaller value)
    const rounded = Math.floor(quantity / step) * step;

    // Preserve precision based on qtyStep decimal places
    const decimals = qtyStep.includes(".") ? qtyStep.split(".")[1].length : 0;

    return parseFloat(rounded.toFixed(decimals));
  }

  /**
   * Get current market price (ticker) for a symbol
   * @param symbol - Trading symbol
   * @returns Current market price or null if failed
   */
  async getCurrentPrice(symbol: string): Promise<number | null> {
    try {
      const result = await this.client.getTickers({
        category: "linear",
        symbol: symbol,
      });

      if (result.retCode === 0 && result.result?.list?.[0]) {
        const ticker = result.result.list[0] as {
          lastPrice?: string;
          markPrice?: string;
        };
        const price = parseFloat(ticker.lastPrice || ticker.markPrice || "0");
        return price > 0 ? price : null;
      }

      return null;
    } catch (error) {
      logWithContext("error", "Failed to get current price", {
        symbol,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Get order status by order ID
   * @param orderId - Order ID to check
   * @param symbol - Trading symbol
   * @returns Order status information
   */
  async getOrderStatus(
    orderId: string,
    symbol: string
  ): Promise<{
    success: boolean;
    filled: boolean;
    orderStatus?: string;
    filledPrice?: number;
    data?: unknown;
  }> {
    try {
      // Query open orders for the symbol
      const openOrdersResult = await (
        this.client as unknown as {
          getOpenOrders?: (params: {
            category: string;
            symbol: string;
          }) => Promise<{
            retCode: number;
            retMsg: string;
            result?: { list?: unknown[] };
          }>;
        }
      ).getOpenOrders?.({
        category: "linear",
        symbol: symbol,
      });

      if (openOrdersResult && openOrdersResult.retCode === 0) {
        const orderList =
          (openOrdersResult.result as { list?: unknown[] })?.list || [];

        // Check if our order is in the open orders list
        const openOrder = orderList.find(
          (order: unknown) =>
            (order as { orderId?: string })?.orderId === orderId
        );

        if (openOrder) {
          // Order is still open
          const order = openOrder as {
            orderStatus?: string;
            avgPrice?: string;
            price?: string;
            leavesQty?: string;
            cumExecQty?: string;
          };
          const orderStatus = order.orderStatus || "New";

          // Check if order is partially filled (has executed quantity)
          const isPartiallyFilled =
            order.cumExecQty &&
            parseFloat(order.cumExecQty) > 0 &&
            order.leavesQty &&
            parseFloat(order.leavesQty) > 0;

          logWithContext("debug", "Order is open", {
            orderId,
            orderStatus,
            cumExecQty: order.cumExecQty,
            leavesQty: order.leavesQty,
            isPartiallyFilled,
          });

          return {
            success: true,
            filled: false,
            orderStatus: orderStatus,
            data: order,
          };
        }
      }

      // Order not found in open orders - try to get order history
      try {
        const historyResult = await (
          this.client as unknown as {
            getHistoricOrders?: (params: {
              category: string;
              symbol: string;
            }) => Promise<{
              retCode: number;
              retMsg: string;
              result?: { list?: unknown[] };
            }>;
          }
        ).getHistoricOrders?.({
          category: "linear",
          symbol: symbol,
        });

        if (historyResult && historyResult.retCode === 0) {
          const historyList =
            (historyResult.result as { list?: unknown[] })?.list || [];
          const historicOrder = historyList.find(
            (order: unknown) =>
              (order as { orderId?: string })?.orderId === orderId
          );

          if (historicOrder) {
            const order = historicOrder as {
              orderStatus?: string;
              avgPrice?: string;
              price?: string;
              cumExecValue?: string;
              cumExecQty?: string;
            };
            const status = order.orderStatus || "";
            // OrderStatus: Filled, PartiallyFilled, Cancelled, Rejected, New
            const isFilled =
              status === "Filled" || status === "PartiallyFilled";

            // Extract filled price - prefer avgPrice (average execution price), fallback to price
            let filledPrice: number | undefined;
            if (isFilled) {
              if (order.avgPrice) {
                filledPrice = parseFloat(order.avgPrice);
              } else if (order.price) {
                filledPrice = parseFloat(order.price);
              } else if (order.cumExecValue && order.cumExecQty) {
                // Calculate average price from executed value and quantity
                const execValue = parseFloat(order.cumExecValue);
                const execQty = parseFloat(order.cumExecQty);
                if (execQty > 0) {
                  filledPrice = execValue / execQty;
                }
              }
            }

            return {
              success: true,
              filled: isFilled,
              orderStatus: status,
              filledPrice:
                filledPrice && filledPrice > 0 ? filledPrice : undefined,
              data: order,
            };
          }
        }
      } catch (historyError) {
        // If we can't get history, continue with assumption
        logWithContext("warn", "Could not get order history", {
          orderId,
          error:
            historyError instanceof Error
              ? historyError.message
              : String(historyError),
        });
      }

      // If order not found in open orders or history, it could be:
      // 1. Filled (most likely if it was a Market order or aggressive Limit)
      // 2. Cancelled
      // 3. Not yet in history (recently filled/cancelled)
      // For Limit orders in retry logic, we'll be conservative and assume not filled
      // This way we'll retry with adjusted price if needed
      logWithContext("debug", "Order not found in open orders or history", {
        orderId,
        note: "Status unknown - assuming not filled for retry logic",
      });
      return {
        success: true,
        filled: false,
        orderStatus: "Unknown",
      };
    } catch (error) {
      logWithContext("error", "Failed to get order status", {
        orderId,
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      // On error, assume order is not filled so we can retry
      return {
        success: false,
        filled: false,
      };
    }
  }

  /**
   * Cancel an order by order ID
   * @param orderId - Order ID to cancel
   * @param symbol - Trading symbol
   * @returns Success status
   */
  async cancelOrder(
    orderId: string,
    symbol: string
  ): Promise<{ success: boolean; error?: string }> {
    try {
      const result = await this.client.cancelOrder({
        category: "linear",
        symbol: symbol,
        orderId: orderId,
      });

      if (result.retCode === 0) {
        return { success: true };
      } else {
        return {
          success: false,
          error: result.retMsg || "Failed to cancel order",
        };
      }
    } catch (error) {
      const err = error as { retMsg?: string; message?: string };
      return {
        success: false,
        error: err.retMsg || err.message || "Failed to cancel order",
      };
    }
  }

  /**
   * Place a limit order with retry logic (runs retry in background):
   * 1. Places limit order and returns immediately
   * 2. In background: Waits for specified delay
   * 3. In background: Checks if order was filled
   * 4. In background: If not filled, cancels and places new order with current price + offset
   * @param params - Order parameters
   * @returns Order result (returns immediately after placing initial order)
   */
  async placeLimitOrderWithRetry(
    params: PlaceOrderParams
  ): Promise<OrderResult> {
    if (params.orderType !== "Limit") {
      return {
        success: false,
        error: "placeLimitOrderWithRetry only works with Limit orders",
      };
    }

    if (!params.price) {
      return {
        success: false,
        error: "Price is required for limit orders",
      };
    }

    const retryConfig = params.limitOrderRetry || {
      enabled: true,
      checkDelayMs: DEFAULT_RETRY_DELAY_MS,
      priceOffset: DEFAULT_PRICE_OFFSET,
    };

    if (!retryConfig.enabled) {
      // Just place the order normally (without retry logic)
      return await this._placeOrderInternal(params);
    }

    const delay = retryConfig.checkDelayMs || DEFAULT_RETRY_DELAY_MS;
    const priceOffset = retryConfig.priceOffset || DEFAULT_PRICE_OFFSET;

    // Step 1: Place initial limit order (without retry logic to avoid recursion)
    logWithContext("info", "Placing limit order with retry", {
      symbol: params.symbol,
      side: params.side,
      quantity: params.quantity,
      price: params.price,
    });
    const initialResult = await this._placeOrderInternal(params);

    if (!initialResult.success || !initialResult.orderId) {
      return initialResult;
    }

    const orderId = initialResult.orderId;

    // Run retry logic in background (fire and forget)
    // This allows the webhook to return immediately without blocking other requests
    // The retry will happen asynchronously after the delay
    this.handleLimitOrderRetry(orderId, params, delay, priceOffset, 0).catch(
      (error) => {
        logWithContext("error", "Error in background retry logic", {
          orderId,
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
      }
    );

    // Return immediately with initial order result
    // The retry logic will run in the background
    return {
      ...initialResult,
      data: {
        ...(initialResult.data as Record<string, unknown>),
        retryInProgress: true,
        retryDelayMs: delay,
        note: "Retry logic is running in background. Check order status separately if needed.",
      },
    };
  }

  /**
   * Handle limit order retry logic in background
   * This runs asynchronously so it doesn't block other webhook requests
   * @param orderId - Initial order ID
   * @param params - Original order parameters
   * @param delay - Delay before checking order status
   * @param priceOffset - Price offset percentage
   * @param attempt - Current retry attempt (0-based)
   */
  private async handleLimitOrderRetry(
    orderId: string,
    params: PlaceOrderParams,
    delay: number,
    priceOffset: number,
    attempt: number
  ): Promise<void> {
    // Prevent infinite retries
    if (attempt >= MAX_RETRY_ATTEMPTS) {
      logWithContext("warn", "Max retry attempts reached", {
        orderId,
        symbol: params.symbol,
        attempts: attempt,
        maxAttempts: MAX_RETRY_ATTEMPTS,
      });
      return;
    }
    // Step 2: Wait for delay
    logWithContext("debug", "Waiting before checking order status", {
      orderId,
      delay,
      attempt: attempt + 1,
    });
    await new Promise((resolve) => setTimeout(resolve, delay));

    // Step 3: Check if order was filled
    const orderStatus = await this.getOrderStatus(orderId, params.symbol);

    if (!orderStatus.success) {
      logWithContext(
        "warn",
        "Failed to get order status, proceeding with retry",
        {
          orderId,
          attempt: attempt + 1,
        }
      );
    } else if (orderStatus.filled) {
      logWithContext("info", "Order was filled, no retry needed", {
        orderId,
        filledPrice: orderStatus.filledPrice,
      });
      return; // Order filled, no retry needed
    }

    // Step 4: Order not filled - cancel and place new order with adjusted price
    logWithContext("info", "Order not filled, cancelling and retrying", {
      orderId,
      status: orderStatus.orderStatus || "Unknown",
      attempt: attempt + 1,
      maxAttempts: MAX_RETRY_ATTEMPTS,
    });

    // Cancel the original order
    const cancelResult = await this.cancelOrder(orderId, params.symbol);
    if (!cancelResult.success) {
      logWithContext("warn", "Failed to cancel order", {
        orderId,
        error: cancelResult.error,
        note: "Continuing anyway - order might already be cancelled",
      });
      // Continue anyway - might already be cancelled
    }

    // Get current market price
    const currentPrice = await this.getCurrentPrice(params.symbol);
    if (!currentPrice) {
      logWithContext("error", "Failed to get current market price for retry", {
        orderId,
        symbol: params.symbol,
      });
      return;
    }

    // Calculate new price: current price + percentage offset
    // For Buy orders, we want to buy at a slightly higher price (more aggressive)
    // For Sell orders, we want to sell at a slightly lower price (more aggressive)
    // priceOffset is a percentage (e.g., 0.0001 = 0.01%, 0.01 = 1%)
    const offsetAmount = currentPrice * priceOffset;
    let newPrice: number;
    if (params.side === "Buy") {
      newPrice = currentPrice + offsetAmount;
    } else {
      newPrice = currentPrice - offsetAmount;
    }

    // Round price to valid tickSize if available
    const instrumentInfo = await this.getInstrumentInfo(params.symbol);
    if (instrumentInfo?.tickSize) {
      const tickSize = parseFloat(instrumentInfo.tickSize);
      if (tickSize > 0) {
        // Round to nearest tick size
        newPrice = Math.round(newPrice / tickSize) * tickSize;
        // Preserve precision based on tickSize decimal places
        const decimals = instrumentInfo.tickSize.includes(".")
          ? instrumentInfo.tickSize.split(".")[1].length
          : 0;
        newPrice = parseFloat(newPrice.toFixed(decimals));
      }
    }

    logWithContext("info", "Placing new limit order with adjusted price", {
      symbol: params.symbol,
      side: params.side,
      quantity: params.quantity,
      newPrice: newPrice.toFixed(2),
      currentPrice,
      offsetPercent: (priceOffset * 100).toFixed(4),
      offsetAmount: offsetAmount.toFixed(4),
      attempt: attempt + 1,
    });

    // Place new order with adjusted price (with retry logic for additional attempts)
    const retryParams: PlaceOrderParams = {
      symbol: params.symbol,
      side: params.side,
      orderType: params.orderType,
      quantity: params.quantity,
      price: newPrice,
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
      // Allow one more retry attempt if we haven't reached max
      limitOrderRetry:
        attempt + 1 < MAX_RETRY_ATTEMPTS
          ? {
              enabled: true,
              checkDelayMs: delay,
              priceOffset,
            }
          : { enabled: false }, // Disable retry if we're at max attempts
    };

    const retryResult = await this._placeOrderInternal(retryParams);

    if (retryResult.success && retryResult.orderId) {
      logWithContext("info", "Retry order placed successfully", {
        originalOrderId: orderId,
        newOrderId: retryResult.orderId,
        attempt: attempt + 1,
      });

      // If retry is enabled for this new order, start the retry process again
      if (retryParams.limitOrderRetry?.enabled) {
        this.handleLimitOrderRetry(
          retryResult.orderId,
          retryParams,
          delay,
          priceOffset,
          attempt + 1
        ).catch((error) => {
          logWithContext("error", "Error in subsequent retry logic", {
            orderId: retryResult.orderId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    } else {
      logWithContext("error", "Failed to place retry order", {
        originalOrderId: orderId,
        error: retryResult.error,
        attempt: attempt + 1,
      });
    }
  }

  /**
   * Validate and adjust quantity based on instrument requirements
   * @param symbol - Trading symbol
   * @param quantity - Original quantity
   * @returns Adjusted quantity or null if validation fails
   */
  async validateAndAdjustQuantity(
    symbol: string,
    quantity: number
  ): Promise<{ quantity: number; adjusted: boolean; reason?: string } | null> {
    const instrumentInfo = await this.getInstrumentInfo(symbol);

    if (!instrumentInfo) {
      // If we can't get instrument info, proceed with original quantity
      // (might fail, but we'll let Bybit API handle the error)
      logWithContext(
        "warn",
        "Could not fetch instrument info, using original quantity",
        {
          symbol,
        }
      );
      return { quantity, adjusted: false };
    }

    let adjustedQuantity = quantity;
    let adjusted = false;
    const reasons: string[] = [];

    // Check minimum quantity
    if (instrumentInfo.minOrderQty) {
      const minQty = parseFloat(instrumentInfo.minOrderQty);
      if (quantity < minQty) {
        return null; // Quantity too small
      }
    }

    // Check maximum quantity
    if (instrumentInfo.maxOrderQty) {
      const maxQty = parseFloat(instrumentInfo.maxOrderQty);
      if (quantity > maxQty) {
        return null; // Quantity too large
      }
    }

    // Round to qtyStep if available
    if (instrumentInfo.qtyStep) {
      const originalQty = adjustedQuantity;
      adjustedQuantity = this.roundQuantityToStep(
        adjustedQuantity,
        instrumentInfo.qtyStep
      );

      if (adjustedQuantity !== originalQty) {
        adjusted = true;
        reasons.push(
          `Rounded down from ${originalQty} to ${adjustedQuantity} (qtyStep: ${instrumentInfo.qtyStep})`
        );
      }
    }

    return {
      quantity: adjustedQuantity,
      adjusted,
      reason: reasons.join(", "),
    };
  }
}
