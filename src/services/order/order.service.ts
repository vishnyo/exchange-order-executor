/**
 * Order Service
 * Handles business logic for order operations:
 * - Quantity validation and adjustment
 * - Price calculations
 * - Order filled detection
 * - Limit order retry logic
 */

import type { QuantityValidation, BybitClientInterface } from "./order.types";
import type { PlaceOrderParams, OrderResult } from "../../core/types";
import type {
  SubmitOrderData,
  HistoricOrderData,
} from "../../clients/bybit-rest/bybit.types";
import { OrderType, Action, OrderStatus } from "../../core/types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import {
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_PRICE_OFFSET,
  MAX_RETRY_ATTEMPTS,
} from "../../core/constants";
import { logWithContext } from "../../infrastructure/logger/logger";

/**
 * Order Service class
 */
export class OrderService {
  constructor(private client: BybitClientInterface) {}

  /**
   * Validate and prepare order parameters (validate quantity, adjust if needed)
   * @param params - Order parameters
   * @returns Validated and adjusted parameters or null if validation fails
   */
  private async validateAndPrepareOrderParams(
    params: PlaceOrderParams
  ): Promise<PlaceOrderParams | null> {
    const quantityValidation = await this.validateAndAdjustQuantity(
      params.symbol,
      params.quantity
    );

    if (!quantityValidation) {
      return null;
    }

    // Log adjustment if quantity was changed
    if (quantityValidation.adjusted) {
      logWithContext(LogLevel.Info, "Quantity adjusted", {
        symbol: params.symbol,
        reason: quantityValidation.reason,
        original: params.quantity,
        adjusted: quantityValidation.quantity,
      });
    }

    return {
      ...params,
      quantity: quantityValidation.quantity,
    };
  }

  /**
   * Round quantity down to valid qtyStep (always rounds to smaller value)
   * @param quantity - Original quantity
   * @param qtyStep - Quantity step (e.g., "0.01", "0.1")
   * @returns Rounded down quantity
   */
  roundQuantityToStep(quantity: number, qtyStep: string): number {
    const step = parseFloat(qtyStep);
    if (step <= 0 || isNaN(step)) {
      // If no valid step, truncate to 2 decimal places (cut off, not round)
      return Math.floor(quantity * 100) / 100;
    }

    // Round down to nearest step (always to smaller value)
    // Example: quantity=0.1691, step=0.001 -> 0.1691/0.001=169.1 -> floor(169.1)=169 -> 169*0.001=0.169
    const rounded = Math.floor(quantity / step) * step;

    // Truncate to max 2 decimal places (cut off, not round)
    // Example: 0.169 -> 0.16, 0.1691 -> 0.16
    let result = Math.floor(rounded * 100) / 100;

    // Additional validation: ensure result is a multiple of step (handle floating point errors)
    const remainder = Math.abs(result % step);
    const epsilon = step * 0.0001; // Allow very small floating point errors
    if (remainder > epsilon && remainder < step - epsilon) {
      // If not a perfect multiple, truncate down again to be safe
      result = Math.floor(result / step) * step;
      result = Math.floor(result * 100) / 100; // Truncate to 2 decimals
      logWithContext(
        LogLevel.Warn,
        "Quantity required additional truncation due to floating point error",
        {
          originalQuantity: quantity,
          firstTruncate: Math.floor(rounded * 100) / 100,
          finalResult: result,
          qtyStep,
          step,
          remainder: remainder.toFixed(10),
        }
      );
    }

    // Debug logging for quantity truncation
    if (result !== quantity) {
      logWithContext(LogLevel.Debug, "Quantity truncated down", {
        originalQuantity: quantity,
        truncatedQuantity: result,
        qtyStep,
        step,
        calculation: `floor(${quantity} / ${step}) * ${step} = ${rounded} -> truncate to 2 decimals = ${result}`,
        method: "truncate (cut off, not round)",
      });
    }

    return result;
  }

  /**
   * Validate and adjust quantity based on instrument requirements
   * IMPORTANT: Only rounds DOWN to qtyStep (never increases quantity)
   * This ensures order size is never increased, only adjusted to meet exchange requirements
   * @param symbol - Trading symbol
   * @param quantity - Original quantity
   * @returns Adjusted quantity (rounded down) or null if validation fails
   */
  async validateAndAdjustQuantity(
    symbol: string,
    quantity: number
  ): Promise<QuantityValidation | null> {
    const instrumentInfo = await this.client.getInstrumentInfo(symbol);

    if (!instrumentInfo) {
      // If we can't get instrument info, proceed with original quantity
      // (might fail, but we'll let Bybit API handle the error)
      logWithContext(
        LogLevel.Warn,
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
        logWithContext(LogLevel.Warn, "Quantity below minimum", {
          symbol,
          quantity,
          minQty,
        });
        return null; // Quantity too small
      }
    }

    // Check maximum quantity
    if (instrumentInfo.maxOrderQty) {
      const maxQty = parseFloat(instrumentInfo.maxOrderQty);
      if (quantity > maxQty) {
        logWithContext(LogLevel.Warn, "Quantity above maximum", {
          symbol,
          quantity,
          maxQty,
        });
        return null; // Quantity too large
      }
    }

    // Round DOWN to qtyStep if available (never increase quantity)
    // This ensures we meet exchange requirements without increasing order size
    // IMPORTANT: Result will always have max 2 decimal places
    if (instrumentInfo.qtyStep) {
      const originalQty = adjustedQuantity;
      adjustedQuantity = this.roundQuantityToStep(
        adjustedQuantity,
        instrumentInfo.qtyStep
      );

      if (adjustedQuantity !== originalQty) {
        adjusted = true;
        reasons.push(
          `Truncated from ${originalQty} to ${adjustedQuantity} (qtyStep: ${instrumentInfo.qtyStep}, max 2 decimals) - order size reduced to meet exchange requirements`
        );
        logWithContext(
          LogLevel.Info,
          "Quantity truncated to qtyStep (max 2 decimals)",
          {
            symbol,
            originalQuantity: originalQty,
            adjustedQuantity,
            qtyStep: instrumentInfo.qtyStep,
            note: "Quantity was rounded DOWN to meet exchange requirements and limited to 2 decimal places. Order size was NOT increased.",
          }
        );
      }
    } else {
      // If no qtyStep, still truncate to 2 decimal places
      const originalQty = adjustedQuantity;
      adjustedQuantity = Math.floor(adjustedQuantity * 100) / 100;
      if (adjustedQuantity !== originalQty) {
        adjusted = true;
        reasons.push(
          `Truncated from ${originalQty} to ${adjustedQuantity} (max 2 decimals) - no qtyStep available`
        );
        logWithContext(
          LogLevel.Info,
          "Quantity truncated to 2 decimals (no qtyStep)",
          {
            symbol,
            originalQuantity: originalQty,
            adjustedQuantity,
            note: "Quantity was truncated (cut off) to 2 decimal places. qtyStep not available from exchange.",
          }
        );
      }
    }

    return {
      quantity: adjustedQuantity,
      adjusted,
      reason: reasons.join(", "),
    };
  }

  /**
   * Determine if an order is filled based on order data
   * @param orderData - Order data from Bybit API
   * @param orderType - Order type (Market or Limit)
   * @returns true if order is filled, false otherwise
   */
  isOrderFilled(orderData: SubmitOrderData, orderType: OrderType): boolean {
    const isMarketOrder = orderType === OrderType.Market;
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
    return (
      (isMarketOrder &&
        (immediateStatus === OrderStatus.Filled ||
          immediateStatus === OrderStatus.PartiallyFilled)) ||
      hasExecutionData
    );
  }

  /**
   * Extract filled price from order data
   * @param orderData - Order data from Bybit API
   * @returns Filled price if available, undefined otherwise
   */
  extractFilledPrice(
    orderData: SubmitOrderData | HistoricOrderData
  ): number | undefined {
    if (orderData.avgPrice) {
      return parseFloat(orderData.avgPrice);
    } else if (orderData.cumExecValue && orderData.cumExecQty) {
      // Calculate average price from executed value and quantity
      const execValue = parseFloat(orderData.cumExecValue);
      const execQty = parseFloat(orderData.cumExecQty);
      if (execQty > 0) {
        return execValue / execQty;
      }
    } else if (orderData.price && "orderStatus" in orderData) {
      // For historic orders, use price if available
      const status = (orderData as HistoricOrderData).orderStatus || "";
      if (
        status === OrderStatus.Filled ||
        status === OrderStatus.PartiallyFilled
      ) {
        return parseFloat(orderData.price);
      }
    }
    return undefined;
  }

  /**
   * Calculate new price with offset for retry
   * @param currentPrice - Current market price
   * @param priceOffset - Price offset percentage (e.g., 0.0001 = 0.01%)
   * @param side - Order side (Buy or Sell)
   * @param tickSize - Optional tick size for rounding
   * @returns New price with offset applied
   */
  calculatePriceWithOffset(
    currentPrice: number,
    priceOffset: number,
    action: Action,
    tickSize?: string
  ): number {
    // Calculate new price: current price + percentage offset
    // For Buy orders, we want to buy at a slightly higher price (more aggressive)
    // For Sell orders, we want to sell at a slightly lower price (more aggressive)
    // priceOffset is a percentage (e.g., 0.0001 = 0.01%, 0.01 = 1%)
    const offsetAmount = currentPrice * priceOffset;
    let newPrice: number;
    if (action === Action.Buy) {
      newPrice = currentPrice + offsetAmount;
    } else {
      newPrice = currentPrice - offsetAmount;
    }

    // Round price to valid tickSize if available
    if (tickSize) {
      const tick = parseFloat(tickSize);
      if (tick > 0) {
        // Round to nearest tick size
        newPrice = Math.round(newPrice / tick) * tick;
        // Preserve precision based on tickSize decimal places
        const decimals = tickSize.includes(".")
          ? tickSize.split(".")[1].length
          : 0;
        newPrice = parseFloat(newPrice.toFixed(decimals));
      }
    }

    return newPrice;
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
    if (params.orderType !== OrderType.Limit) {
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
      // First validate and adjust quantity
      const validatedParams = await this.validateAndPrepareOrderParams(params);
      if (!validatedParams) {
        return {
          success: false,
          error: `Invalid order parameters for symbol ${params.symbol}. Check quantity requirements.`,
          data: { symbol: params.symbol, quantity: params.quantity },
        };
      }
      return await this.client.placeOrder(validatedParams);
    }

    const delay = retryConfig.checkDelayMs || DEFAULT_RETRY_DELAY_MS;
    const priceOffset = retryConfig.priceOffset || DEFAULT_PRICE_OFFSET;

    // Step 1: Validate and adjust quantity, then place initial limit order
    const validatedParams = await this.validateAndPrepareOrderParams(params);
    if (!validatedParams) {
      return {
        success: false,
        error: `Invalid order parameters for symbol ${params.symbol}. Check quantity requirements.`,
        data: { symbol: params.symbol, quantity: params.quantity },
      };
    }

    logWithContext(LogLevel.Info, "Placing limit order with retry", {
      symbol: validatedParams.symbol,
      side: validatedParams.action,
      quantity: validatedParams.quantity,
      price: validatedParams.price,
    });
    const initialResult = await this.client.placeOrder(validatedParams);

    if (!initialResult.success || !initialResult.orderId) {
      return initialResult;
    }

    const orderId = initialResult.orderId;

    // Run retry logic in background (fire and forget)
    // This allows the webhook to return immediately without blocking other requests
    // The retry will happen asynchronously after the delay
    this.handleLimitOrderRetry(orderId, params, delay, priceOffset, 0).catch(
      (error) => {
        logWithContext(LogLevel.Error, "Error in background retry logic", {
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
      logWithContext(LogLevel.Warn, "Max retry attempts reached", {
        orderId,
        symbol: params.symbol,
        attempts: attempt,
        maxAttempts: MAX_RETRY_ATTEMPTS,
      });
      return;
    }

    // Step 2: Wait for delay
    logWithContext(LogLevel.Debug, "Waiting before checking order status", {
      orderId,
      delay,
      attempt: attempt + 1,
    });
    await new Promise((resolve) => setTimeout(resolve, delay));

    // Step 3: Check if order was filled
    const orderStatus = await this.client.getOrderStatus(
      orderId,
      params.symbol
    );

    if (!orderStatus.success) {
      logWithContext(
        LogLevel.Warn,
        "Failed to get order status, proceeding with retry",
        {
          orderId,
          attempt: attempt + 1,
        }
      );
    } else if (orderStatus.filled) {
      logWithContext(LogLevel.Info, "Order was filled, no retry needed", {
        orderId,
        filledPrice: orderStatus.filledPrice,
      });
      return; // Order filled, no retry needed
    }

    // Step 4: Order not filled - cancel and place new order with adjusted price
    logWithContext(LogLevel.Info, "Order not filled, cancelling and retrying", {
      orderId,
      status: orderStatus.orderStatus || OrderStatus.Unknown,
      attempt: attempt + 1,
      maxAttempts: MAX_RETRY_ATTEMPTS,
    });

    // Cancel the original order
    const cancelResult = await this.client.cancelOrder(orderId, params.symbol);
    if (!cancelResult.success) {
      logWithContext(LogLevel.Warn, "Failed to cancel order", {
        orderId,
        error: cancelResult.error,
        note: "Continuing anyway - order might already be cancelled",
      });
      // Continue anyway - might already be cancelled
    }

    // Get current market price
    const currentPrice = await this.client.getCurrentPrice(params.symbol);
    if (!currentPrice) {
      logWithContext(
        LogLevel.Error,
        "Failed to get current market price for retry",
        {
          orderId,
          symbol: params.symbol,
        }
      );
      return;
    }

    // Get instrument info for tick size
    const instrumentInfo = await this.client.getInstrumentInfo(params.symbol);

    // Calculate new price with offset
    const newPrice = this.calculatePriceWithOffset(
      currentPrice,
      priceOffset,
      params.action,
      instrumentInfo?.tickSize
    );

    logWithContext(
      LogLevel.Info,
      "Placing new limit order with adjusted price",
      {
        symbol: params.symbol,
        side: params.action,
        quantity: params.quantity,
        newPrice: newPrice.toFixed(2),
        currentPrice,
        offsetPercent: (priceOffset * 100).toFixed(4),
        offsetAmount: (currentPrice * priceOffset).toFixed(4),
        attempt: attempt + 1,
      }
    );

    // Place new order with adjusted price (with retry logic for additional attempts)
    const retryParams: PlaceOrderParams = {
      symbol: params.symbol,
      action: params.action,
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

    // Validate and adjust quantity for retry order
    const validatedRetryParams =
      await this.validateAndPrepareOrderParams(retryParams);
    if (!validatedRetryParams) {
      logWithContext(
        LogLevel.Error,
        "Failed to validate retry order parameters",
        {
          originalOrderId: orderId,
          symbol: retryParams.symbol,
        }
      );
      return;
    }

    const retryResult = await this.client.placeOrder(validatedRetryParams);

    if (retryResult.success && retryResult.orderId) {
      logWithContext(LogLevel.Info, "Retry order placed successfully", {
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
          logWithContext(LogLevel.Error, "Error in subsequent retry logic", {
            orderId: retryResult.orderId,
            error: error instanceof Error ? error.message : String(error),
          });
        });
      }
    } else {
      logWithContext(LogLevel.Error, "Failed to place retry order", {
        originalOrderId: orderId,
        error: retryResult.error,
        attempt: attempt + 1,
      });
    }
  }
}
