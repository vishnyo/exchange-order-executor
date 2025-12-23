import { RestClientV5 } from "bybit-api";
import type {
  BybitConfig,
  PlaceOrderParams,
  OrderResult,
  Position,
} from "./types";

/**
 * Bybit Client using the official bybit-api SDK
 * This is a wrapper around the SDK to match our existing interface
 */
interface InstrumentInfo {
  qtyStep?: string;
  minOrderQty?: string;
  maxOrderQty?: string;
}

export class BybitClientSDK {
  private client: RestClientV5;
  private demoTrading: boolean;
  private instrumentCache: Map<string, InstrumentInfo> = new Map();

  constructor(config: BybitConfig) {
    this.demoTrading = config.demoTrading || false;

    if (!config.apiKey || !config.apiSecret) {
      console.warn("Bybit API credentials not provided");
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

      console.log("BybitClientSDK initialized:", {
        mode: this.demoTrading ? "DEMO_TRADING" : "PRODUCTION",
        demoTrading: this.demoTrading,
        expectedBaseUrl,
        apiKeyLength: config.apiKey?.length || 0,
        apiSecretLength: config.apiSecret?.length || 0,
        apiKeyPrefix: config.apiKey?.substring(0, 10) + "...",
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
      console.error("SDK getAccountBalance error:", error);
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

  async placeOrder(params: PlaceOrderParams): Promise<OrderResult> {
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
        console.log(
          `Quantity adjusted for ${params.symbol}: ${quantityValidation.reason}`
        );
        if (process.env.DEBUG === "true") {
          console.log(
            `Original: ${params.quantity}, Adjusted: ${finalQuantity}`
          );
        }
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
        return {
          success: true,
          orderId: result.result?.orderId,
          data: {
            ...result.result,
            originalQuantity: params.quantity,
            adjustedQuantity: quantityValidation.adjusted
              ? finalQuantity
              : undefined,
            adjustmentReason: quantityValidation.reason,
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

      console.log(
        `Closing position: ${symbol}, side=${closeSide}, size=${size}`
      );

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
        };

        const info: InstrumentInfo = {
          qtyStep: instrument.lotSizeFilter?.qtyStep || instrument.qtyStep,
          minOrderQty: instrument.lotSizeFilter?.minOrderQty,
          maxOrderQty: instrument.lotSizeFilter?.maxOrderQty,
        };

        // Cache the result
        this.instrumentCache.set(symbol, info);

        if (process.env.DEBUG === "true") {
          console.log(`Instrument info for ${symbol}:`, info);
        }

        return info;
      }

      return null;
    } catch (error) {
      console.error(`Failed to get instrument info for ${symbol}:`, error);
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
      console.warn(
        `Could not fetch instrument info for ${symbol}, using original quantity`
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
