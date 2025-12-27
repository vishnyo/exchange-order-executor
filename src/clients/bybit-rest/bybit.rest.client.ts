import { RestClientV5 } from "bybit-api";
import type {
  BybitConfig,
  BybitApiResponse,
  BybitOpenOrdersResponse,
  BybitErrorResponse,
  BybitSimpleError,
  BybitOrderError,
  OrderStatusResponse,
  OrderData,
  HistoricOrderData,
  PositionsResponse,
  SubmitOrderData,
  InstrumentData,
  TickerData,
  SimpleError,
  InstrumentInfo,
} from "./bybit.types";
import type { PlaceOrderParams, OrderResult } from "../../core/types";
import {
  OrderType,
  Action,
  TradingMode,
  OrderStatus,
} from "../../core/types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import {
  BYBIT_CATEGORY_LINEAR,
  BYBIT_ACCOUNT_TYPE_UNIFIED,
  DEFAULT_ERROR_MESSAGE,
  POSITION_CLOSE_ERROR,
  BYBIT_SUCCESS_CODE,
} from "../../core/constants";
import { logger, logWithContext } from "../../infrastructure/logger/logger";

export class BybitClient {
  private client: RestClientV5;
  private demoTrading: boolean;
  private instrumentCache: Map<string, InstrumentInfo> = new Map();
  private checkOrderFilledFn?: (symbol: string, orderId: string) => boolean;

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
      logWithContext(LogLevel.Debug, "BybitClientSDK initialized", {
        mode: this.demoTrading ? TradingMode.Demo : TradingMode.Production,
        demoTrading: this.demoTrading,
        apiKeyLength: config.apiKey?.length || 0,
        apiSecretLength: config.apiSecret?.length || 0,
        note: "SDK automatically sets baseUrl based on configuration",
      });
    }
  }

  isDemoTrading(): boolean {
    return this.demoTrading;
  }

  /**
   * Set a function to check if an order is already marked as filled (e.g., from queue manager)
   * This allows getOrderStatus to check WebSocket-confirmed fills before making REST API calls
   * @param fn - Function that returns true if order is already marked as filled
   */
  setOrderFilledChecker(
    fn: (symbol: string, orderId: string) => boolean
  ): void {
    this.checkOrderFilledFn = fn;
  }

  async getAccountBalance(): Promise<BybitApiResponse> {
    try {
      const result = await this.client.getWalletBalance({
        accountType: BYBIT_ACCOUNT_TYPE_UNIFIED,
      });
      // SDK returns result directly, wrap it in our format
      if (result && typeof result === "object" && "retCode" in result) {
        return result as BybitApiResponse;
      }
      return {
        retCode: 0,
        retMsg: "OK",
        result: result || {},
      };
    } catch (error) {
      logWithContext(LogLevel.Error, "SDK getAccountBalance error", {
        error: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      // SDK errors can be in different formats
      const err = error as BybitErrorResponse;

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
        DEFAULT_ERROR_MESSAGE;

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
        category: BYBIT_CATEGORY_LINEAR,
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
      const err = error as BybitSimpleError;
      return {
        retCode: err.retCode || err.response?.retCode || -1,
        retMsg: err.retMsg || err.response?.retMsg || DEFAULT_ERROR_MESSAGE,
        result: { list: [] },
      };
    }
  }

  /**
   * Get open orders for a symbol
   * @param symbol - Trading symbol
   * @returns List of open orders or empty array
   */
  async getOpenOrders(symbol: string): Promise<BybitOpenOrdersResponse> {
    try {
      // Use the proper SDK method: getActiveOrders
      const result = await this.client.getActiveOrders({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      // Log raw API response for verification
      const orderList = Array.isArray(result?.result?.list)
        ? result.result.list
        : [];
      
      if (orderList.length > 0) {
        logWithContext(
          LogLevel.Debug,
          "getOpenOrders - order properties verification",
          {
            symbol,
            orderCount: orderList.length,
            sampleOrder: orderList[0],
            allOrderKeys: orderList.length > 0
              ? Object.keys(orderList[0] as Record<string, unknown>)
              : [],
            orderStatuses: orderList.map(
              (o: unknown) => (o as OrderData)?.orderStatus
            ),
            orderIds: orderList.map(
              (o: unknown) => (o as OrderData)?.orderId
            ),
            orderLinkIds: orderList.map(
              (o: unknown) => (o as OrderData)?.orderLinkId
            ),
            rawResponse: JSON.stringify(result, null, 2),
          }
        );
      }

      // Convert SDK response format to our expected format
      if (result && result.retCode === BYBIT_SUCCESS_CODE && result.result) {
        return {
          retCode: result.retCode,
          retMsg: result.retMsg,
          result: {
            list: orderList,
          },
        };
      }
      return {
        retCode: result?.retCode || 0,
        retMsg: result?.retMsg || "OK",
        result: { list: [] },
      };
    } catch (error) {
      const err = error as BybitSimpleError;
      return {
        retCode: err.retCode || err.response?.retCode || -1,
        retMsg: err.retMsg || err.response?.retMsg || DEFAULT_ERROR_MESSAGE,
        result: { list: [] },
      };
    }
  }

  /**
   * Place an order (simple API call, no business logic)
   * @param params - Order parameters (quantity should already be validated/adjusted)
   * @returns Order result
   */
  async placeOrder(params: PlaceOrderParams): Promise<OrderResult> {
    try {
      const submitParams: {
        category: typeof BYBIT_CATEGORY_LINEAR;
        symbol: string;
        side: string;
        orderType: string;
        qty: string;
        price?: string;
        stopLoss?: string;
        takeProfit?: string;
        orderLinkId?: string;
      } = {
        category: BYBIT_CATEGORY_LINEAR,
        symbol: params.symbol,
        side: params.action,
        orderType: params.orderType,
        qty: String(params.quantity),
        price: params.price ? String(params.price) : undefined,
        stopLoss: params.stopLoss ? String(params.stopLoss) : undefined,
        takeProfit: params.takeProfit ? String(params.takeProfit) : undefined,
      };

      // Add clientOrderId (orderLinkId in Bybit API) for idempotency
      if (params.clientOrderId) {
        submitParams.orderLinkId = params.clientOrderId;
      }

      const result = await this.client.submitOrder(submitParams as any);

      if (result.retCode === BYBIT_SUCCESS_CODE) {
        const orderData = result.result as SubmitOrderData;
        return {
          success: true,
          orderId: orderData.orderId,
          filled: false, // Client doesn't determine filled status
          data: result.result,
        };
      } else {
        return {
          success: false,
          error: result.retMsg || DEFAULT_ERROR_MESSAGE,
          data: result,
        };
      }
    } catch (error) {
      const err = error as BybitOrderError;
      return {
        success: false,
        error: err.retMsg || err.message || DEFAULT_ERROR_MESSAGE,
        data: error,
      };
    }
  }

  async closePosition(symbol: string): Promise<OrderResult> {
    try {
      // First, get current position
      const positions = await this.getPositions(symbol);
      const positionsResult = positions as PositionsResponse;

      if (positionsResult.retCode !== BYBIT_SUCCESS_CODE) {
        return {
          success: false,
          error: `Failed to get positions: ${
            positionsResult.retMsg || DEFAULT_ERROR_MESSAGE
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
      const closeAction: Action =
        side === Action.Buy ? Action.Sell : Action.Buy;

      logWithContext(LogLevel.Info, "Closing position", {
        symbol,
        closeAction,
        size,
      });

      return await this.placeOrder({
        symbol,
        action: closeAction,
        orderType: OrderType.Market,
        quantity: size,
      });
    } catch (error) {
      const err = error as SimpleError;
      return {
        success: false,
        error: err.message || POSITION_CLOSE_ERROR,
        data: error,
      };
    }
  }

  async getServerTime(): Promise<BybitApiResponse> {
    try {
      const result = await this.client.getServerTime();
      // SDK returns result directly, wrap it in our format
      if (result && typeof result === "object" && "retCode" in result) {
        return result as BybitApiResponse;
      }
      return {
        retCode: 0,
        retMsg: "OK",
        result: result || {},
      };
    } catch (error) {
      const err = error as BybitSimpleError;
      return {
        retCode: err.retCode || err.response?.retCode || -1,
        retMsg: err.retMsg || err.response?.retMsg || DEFAULT_ERROR_MESSAGE,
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
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      if (result.retCode === BYBIT_SUCCESS_CODE && result.result?.list?.[0]) {
        const instrument = result.result.list[0] as InstrumentData;

        const info: InstrumentInfo = {
          qtyStep: instrument.lotSizeFilter?.qtyStep || instrument.qtyStep,
          minOrderQty: instrument.lotSizeFilter?.minOrderQty,
          maxOrderQty: instrument.lotSizeFilter?.maxOrderQty,
          priceFilter: instrument.priceFilter,
          tickSize: instrument.priceFilter?.tickSize || instrument.tickSize,
        };

        // Cache the result
        this.instrumentCache.set(symbol, info);

        logWithContext(LogLevel.Debug, "Retrieved instrument info", {
          symbol,
          info,
        });

        return info;
      }

      return null;
    } catch (error) {
      logWithContext(LogLevel.Error, "Failed to get instrument info", {
        symbol,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Get current market price (ticker) for a symbol
   * @param symbol - Trading symbol
   * @returns Current market price or null if failed
   */
  async getCurrentPrice(symbol: string): Promise<number | null> {
    try {
      const result = await this.client.getTickers({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      if (result.retCode === BYBIT_SUCCESS_CODE && result.result?.list?.[0]) {
        const ticker = result.result.list[0] as TickerData;
        const price = parseFloat(ticker.lastPrice || ticker.markPrice || "0");
        return price > 0 ? price : null;
      }

      return null;
    } catch (error) {
      logWithContext(LogLevel.Error, "Failed to get current price", {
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
   * @param orderType - Optional order type (Market/Limit) - used to interpret "not found" status
   * @returns Order status information
   */
  async getOrderStatus(
    orderId: string,
    symbol: string,
    orderType?: OrderType
  ): Promise<OrderStatusResponse> {
    try {
      // First check if order is already marked as filled (e.g., via WebSocket in queue manager)
      if (this.checkOrderFilledFn && this.checkOrderFilledFn(symbol, orderId)) {
        logWithContext(
          LogLevel.Debug,
          "Order already marked as filled (likely via WebSocket), skipping REST API check",
          {
            orderId,
            symbol,
          }
        );
        return {
          success: true,
          filled: true,
          orderStatus: OrderStatus.Filled,
        };
      }

      // Query open orders for the symbol using the proper SDK method
      const openOrdersResult = await this.client.getActiveOrders({
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
      });

      // Log raw API response for verification
      logWithContext(LogLevel.Debug, "Open orders API response (verification)", {
        orderId,
        symbol,
        retCode: openOrdersResult?.retCode,
        retMsg: openOrdersResult?.retMsg,
        hasResult: !!openOrdersResult?.result,
        listLength: Array.isArray(openOrdersResult?.result?.list)
          ? openOrdersResult.result.list.length
          : 0,
        rawResponse: JSON.stringify(openOrdersResult, null, 2),
      });

      if (
        openOrdersResult &&
        openOrdersResult.retCode === BYBIT_SUCCESS_CODE &&
        openOrdersResult.result
      ) {
        const orderList = Array.isArray(openOrdersResult.result.list)
          ? openOrdersResult.result.list
          : [];

        // Log all order properties for verification
        if (orderList.length > 0) {
          logWithContext(
            LogLevel.Debug,
            "Sample order properties from open orders (verification)",
            {
              symbol,
              sampleOrder: orderList[0],
              allOrderKeys: orderList.length > 0
                ? Object.keys(orderList[0] as Record<string, unknown>)
                : [],
              orderStatuses: orderList.map(
                (o: unknown) => (o as OrderData)?.orderStatus
              ),
            }
          );
        }

        // Check if our order is in the open orders list
        // Search by both orderId and orderLinkId (clientOrderId) since the input might be either
        const openOrder = orderList.find(
          (order: unknown) => {
            const orderData = order as OrderData;
            const matchesOrderId = orderData?.orderId === orderId;
            const matchesOrderLinkId = orderData?.orderLinkId === orderId;
            
            // Log search attempt for verification
            if (orderData) {
              logWithContext(LogLevel.Debug, "Checking order match (verification)", {
                searchOrderId: orderId,
                orderOrderId: orderData.orderId,
                orderOrderLinkId: orderData.orderLinkId,
                matchesOrderId,
                matchesOrderLinkId,
                allProperties: Object.keys(orderData),
              });
            }
            
            return matchesOrderId || matchesOrderLinkId;
          }
        );

        if (openOrder) {
          // Order is still open
          const order = openOrder as OrderData;
          const orderStatus = order.orderStatus || OrderStatus.New;
          
          // Log all available properties for verification
          logWithContext(LogLevel.Debug, "Found order in open orders - all properties (verification)", {
            orderId,
            symbol,
            orderStatus,
            allProperties: Object.keys(order),
            propertyValues: {
              orderId: order.orderId,
              orderLinkId: order.orderLinkId,
              orderStatus: order.orderStatus,
              cumExecQty: order.cumExecQty,
              leavesQty: order.leavesQty,
              price: order.price,
              avgPrice: order.avgPrice,
              cumExecValue: order.cumExecValue,
            },
            rawOrder: JSON.stringify(order, null, 2),
          });

          // Check if order is partially filled (has executed quantity)
          const isPartiallyFilled =
            order.cumExecQty &&
            parseFloat(order.cumExecQty) > 0 &&
            order.leavesQty &&
            parseFloat(order.leavesQty) > 0;

          logWithContext(LogLevel.Debug, "Order is open", {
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
        const historyResult = await this.client.getHistoricOrders({
          category: BYBIT_CATEGORY_LINEAR,
          symbol: symbol,
        });

        // Log raw API response for verification
        logWithContext(LogLevel.Debug, "Order history API response (verification)", {
          orderId,
          symbol,
          retCode: historyResult?.retCode,
          retMsg: historyResult?.retMsg,
          hasResult: !!historyResult?.result,
          listLength: Array.isArray(historyResult?.result?.list)
            ? historyResult.result.list.length
            : 0,
          rawResponse: JSON.stringify(historyResult, null, 2),
        });

        if (
          historyResult &&
          historyResult.retCode === BYBIT_SUCCESS_CODE &&
          historyResult.result
        ) {
          const historyList = Array.isArray(historyResult.result.list)
            ? historyResult.result.list
            : [];
          
          // Log all order properties for verification
          if (historyList.length > 0) {
            logWithContext(
              LogLevel.Debug,
              "Sample order properties from history (verification)",
              {
                symbol,
                sampleOrder: historyList[0],
                allOrderKeys: historyList.length > 0
                  ? Object.keys(historyList[0] as Record<string, unknown>)
                  : [],
                orderStatuses: historyList.map(
                  (o: unknown) => (o as HistoricOrderData)?.orderStatus
                ),
              }
            );
          }
          
          // Search by both orderId and orderLinkId (clientOrderId) since the input might be either
          const historicOrder = historyList.find(
            (order: unknown) => {
              const orderData = order as OrderData;
              const matchesOrderId = orderData?.orderId === orderId;
              const matchesOrderLinkId = orderData?.orderLinkId === orderId;
              
              // Log search attempt for verification
              if (orderData) {
                logWithContext(LogLevel.Debug, "Checking history order match (verification)", {
                  searchOrderId: orderId,
                  orderOrderId: orderData.orderId,
                  orderOrderLinkId: orderData.orderLinkId,
                  matchesOrderId,
                  matchesOrderLinkId,
                  allProperties: Object.keys(orderData),
                });
              }
              
              return matchesOrderId || matchesOrderLinkId;
            }
          );

          if (historicOrder) {
            const order = historicOrder as HistoricOrderData;
            const status = order.orderStatus || "";
            
            // Log all available properties for verification
            logWithContext(LogLevel.Debug, "Found order in history - all properties (verification)", {
              orderId,
              symbol,
              orderStatus: status,
              allProperties: Object.keys(order),
              propertyValues: {
                orderId: order.orderId,
                orderLinkId: (order as unknown as OrderData).orderLinkId,
                orderStatus: order.orderStatus,
                price: order.price,
                avgPrice: order.avgPrice,
                cumExecValue: order.cumExecValue,
                cumExecQty: order.cumExecQty,
              },
              rawOrder: JSON.stringify(order, null, 2),
            });
            // OrderStatus: Filled, PartiallyFilled, Cancelled, Rejected, New
            const isFilled =
              status === OrderStatus.Filled ||
              status === OrderStatus.PartiallyFilled;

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
        logWithContext(LogLevel.Warn, "Could not get order history", {
          orderId,
          error:
            historyError instanceof Error
              ? historyError.message
              : String(historyError),
        });
      }

      // If order not found in open orders or history (checked by both orderId and orderLinkId), it could be:
      // 1. Filled (most likely if it was a Market order - Market orders execute immediately)
      // 2. Cancelled
      // 3. Not yet in history (recently filled/cancelled)
      // 4. Invalid orderId (wrong ID passed, or orderLinkId when we need orderId)
      //
      // KEY INSIGHT: For Market orders, "not found" usually means "filled"
      // Market orders execute immediately, so if not in open orders, they're likely filled
      // For Limit orders, we'll be conservative and assume not filled (for retry logic)
      const isMarketOrder = orderType === OrderType.Market;
      
      if (isMarketOrder) {
        // Market order not found = likely filled (Market orders execute immediately)
        logWithContext(
          LogLevel.Info,
          "Market order not found - assuming filled (Market orders execute immediately)",
          {
            orderId,
            symbol,
            orderType: "Market",
            note:
              "Market orders execute immediately. If not in open orders, they're likely filled. " +
              "Order may not appear in history yet due to API delay, but execution is confirmed.",
          }
        );
        
        // Try to get filled price from current market price
        let filledPrice: number | undefined;
        try {
          const currentPrice = await this.getCurrentPrice(symbol);
          if (currentPrice) {
            filledPrice = currentPrice;
          }
        } catch (error) {
          // Non-critical - filled price not available
        }
        
        return {
          success: true,
          filled: true, // Assume filled for Market orders
          orderStatus: OrderStatus.Filled,
          filledPrice,
        };
      } else {
        // Limit order not found - assume not filled (for retry logic)
        // This way we'll retry with adjusted price if needed
        logWithContext(
          LogLevel.Debug,
          "Limit order not found - assuming not filled (for retry logic)",
          {
            orderId,
            symbol,
            orderType: "Limit",
            note:
              "Limit orders may not appear in history if cancelled. " +
              "Assuming not filled to allow retry with adjusted price.",
          }
        );
        return {
          success: true,
          filled: false,
          orderStatus: OrderStatus.Unknown,
        };
      }
    } catch (error) {
      logWithContext(LogLevel.Error, "Failed to get order status", {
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
        category: BYBIT_CATEGORY_LINEAR,
        symbol: symbol,
        orderId: orderId,
      });

      if (result.retCode === BYBIT_SUCCESS_CODE) {
        return { success: true };
      } else {
        return {
          success: false,
          error: result.retMsg || "Failed to cancel order",
        };
      }
    } catch (error) {
      const err = error as BybitOrderError;
      return {
        success: false,
        error: err.retMsg || err.message || "Failed to cancel order",
      };
    }
  }
}
