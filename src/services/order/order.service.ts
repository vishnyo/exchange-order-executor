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
import type { SubmitOrderData, HistoricOrderData } from "../../clients/bybit-rest/bybit.types";
import { OrderType, OrderSide, OrderStatus } from "../../core/types";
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
      return quantity;
    }

    // Round down to nearest step (always to smaller value)
    const rounded = Math.floor(quantity / step) * step;

    // Preserve precision based on qtyStep decimal places
    const decimals = qtyStep.includes(".") ? qtyStep.split(".")[1].length : 0;

    return parseFloat(rounded.toFixed(decimals));
  }

  /**
   * Validate quantity based on instrument requirements
   * IMPORTANT: Does NOT adjust/round quantity - returns original quantity if valid
   * @param symbol - Trading symbol
   * @param quantity - Original quantity (will NOT be changed)
   * @returns Validation result with original quantity or null if validation fails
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

    // Validate qtyStep (check if quantity is valid, but don't adjust it)
    if (instrumentInfo.qtyStep) {
      const step = parseFloat(instrumentInfo.qtyStep);
      if (step > 0) {
        const remainder = quantity % step;
        // Allow small floating point errors (0.00000001)
        if (remainder > 0.00000001 && remainder < step - 0.00000001) {
          logWithContext(LogLevel.Warn, "Quantity does not match qtyStep", {
            symbol,
            quantity,
            qtyStep: instrumentInfo.qtyStep,
            remainder: remainder.toFixed(10),
            note: "Quantity will be sent as-is, Bybit API may reject or adjust it",
          });
          // Don't reject - let Bybit API handle it, but log warning
          // Return original quantity without adjustment
        }
      }
    }

    // Return original quantity without any adjustments
    return {
      quantity,
      adjusted: false,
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
    side: OrderSide,
    tickSize?: string
  ): number {
    // Calculate new price: current price + percentage offset
    // For Buy orders, we want to buy at a slightly higher price (more aggressive)
    // For Sell orders, we want to sell at a slightly lower price (more aggressive)
    // priceOffset is a percentage (e.g., 0.0001 = 0.01%, 0.01 = 1%)
    const offsetAmount = currentPrice * priceOffset;
    let newPrice: number;
    if (side === OrderSide.Buy) {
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
      side: validatedParams.side,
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
      params.side,
      instrumentInfo?.tickSize
    );

    logWithContext(
      LogLevel.Info,
      "Placing new limit order with adjusted price",
      {
        symbol: params.symbol,
        side: params.side,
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
