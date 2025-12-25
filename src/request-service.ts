/**
 * Request Service
 * Functional service for handling order requests
 * Orchestrates interactions between Bybit client and order service
 */

import type {
  PlaceOrderParams,
  OrderResult,
  OrderStatusResponse,
} from "./types";
import type { ByBitClient } from "./bybit-client";
import type { OrderService } from "./order-service";
import { logWithContext } from "./logger";

/**
 * Request service configuration
 */
export interface RequestServiceConfig {
  bybitClient: ByBitClient;
  orderService: OrderService;
}

/**
 * Place an order request
 * Handles the complete flow of placing an order with validation and retry logic
 * @param config - Request service configuration
 * @param params - Order parameters
 * @returns Order result
 */
export async function placeOrderRequest(
  config: RequestServiceConfig,
  params: PlaceOrderParams
): Promise<OrderResult> {
  const { bybitClient, orderService } = config;

  try {
    logWithContext("info", "Placing order request", {
      symbol: params.symbol,
      side: params.side,
      orderType: params.orderType,
      quantity: params.quantity,
      price: params.price,
    });

    // Use bybit client's placeOrder which handles retry logic internally
    const result = await bybitClient.placeOrder(params);

    if (result.success) {
      logWithContext("info", "Order placed successfully", {
        symbol: params.symbol,
        orderId: result.orderId,
        filled: result.filled,
        filledPrice: result.filledPrice,
      });
    } else {
      logWithContext("error", "Order placement failed", {
        symbol: params.symbol,
        error: result.error,
      });
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext("error", "Unexpected error placing order", {
      symbol: params.symbol,
      error: errorMessage,
      stack: error instanceof Error ? error.stack : undefined,
    });

    return {
      success: false,
      error: errorMessage,
      data: error,
    };
  }
}

/**
 * Check order status request
 * @param config - Request service configuration
 * @param orderId - Order ID to check
 * @param symbol - Trading symbol
 * @returns Order status response
 */
export async function checkOrderStatusRequest(
  config: RequestServiceConfig,
  orderId: string,
  symbol: string
): Promise<OrderStatusResponse> {
  const { bybitClient } = config;

  try {
    logWithContext("debug", "Checking order status", {
      orderId,
      symbol,
    });

    const status = await bybitClient.getOrderStatus(orderId, symbol);

    if (status.success) {
      logWithContext("debug", "Order status retrieved", {
        orderId,
        symbol,
        filled: status.filled,
        orderStatus: status.orderStatus,
        filledPrice: status.filledPrice,
      });
    } else {
      logWithContext("warn", "Failed to get order status", {
        orderId,
        symbol,
      });
    }

    return status;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext("error", "Unexpected error checking order status", {
      orderId,
      symbol,
      error: errorMessage,
      stack: error instanceof Error ? error.stack : undefined,
    });

    return {
      success: false,
      filled: false,
    };
  }
}

/**
 * Close position request
 * @param config - Request service configuration
 * @param symbol - Trading symbol
 * @returns Order result
 */
export async function closePositionRequest(
  config: RequestServiceConfig,
  symbol: string
): Promise<OrderResult> {
  const { bybitClient } = config;

  try {
    logWithContext("info", "Closing position request", {
      symbol,
    });

    const result = await bybitClient.closePosition(symbol);

    if (result.success) {
      logWithContext("info", "Position closed successfully", {
        symbol,
        orderId: result.orderId,
      });
    } else {
      logWithContext("error", "Position close failed", {
        symbol,
        error: result.error,
      });
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext("error", "Unexpected error closing position", {
      symbol,
      error: errorMessage,
      stack: error instanceof Error ? error.stack : undefined,
    });

    return {
      success: false,
      error: errorMessage,
      data: error,
    };
  }
}

/**
 * Validate and prepare order parameters
 * Uses order service to validate and adjust quantity
 * @param config - Request service configuration
 * @param params - Order parameters
 * @returns Validated and adjusted order parameters or null if validation fails
 */
export async function validateOrderParams(
  config: RequestServiceConfig,
  params: PlaceOrderParams
): Promise<PlaceOrderParams | null> {
  const { orderService } = config;

  try {
    // Validate and adjust quantity
    const quantityValidation = await orderService.validateAndAdjustQuantity(
      params.symbol,
      params.quantity
    );

    if (!quantityValidation) {
      logWithContext("warn", "Order quantity validation failed", {
        symbol: params.symbol,
        quantity: params.quantity,
      });
      return null;
    }

    // Log adjustment if quantity was changed
    if (quantityValidation.adjusted) {
      logWithContext("info", "Order quantity adjusted", {
        symbol: params.symbol,
        reason: quantityValidation.reason,
        original: params.quantity,
        adjusted: quantityValidation.quantity,
      });
    }

    // Return adjusted parameters
    return {
      ...params,
      quantity: quantityValidation.quantity,
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext("error", "Error validating order parameters", {
      symbol: params.symbol,
      error: errorMessage,
    });
    return null;
  }
}

/**
 * Place order with validation
 * Validates order parameters first, then places the order
 * @param config - Request service configuration
 * @param params - Order parameters
 * @returns Order result
 */
export async function placeOrderWithValidation(
  config: RequestServiceConfig,
  params: PlaceOrderParams
): Promise<OrderResult> {
  // First validate and adjust parameters
  const validatedParams = await validateOrderParams(config, params);

  if (!validatedParams) {
    return {
      success: false,
      error: `Invalid order parameters for symbol ${params.symbol}. Check quantity requirements.`,
      data: { symbol: params.symbol, quantity: params.quantity },
    };
  }

  // Then place the order
  return await placeOrderRequest(config, validatedParams);
}

/**
 * Get current price request
 * @param config - Request service configuration
 * @param symbol - Trading symbol
 * @returns Current market price or null
 */
export async function getCurrentPriceRequest(
  config: RequestServiceConfig,
  symbol: string
): Promise<number | null> {
  const { bybitClient } = config;

  try {
    const price = await bybitClient.getCurrentPrice(symbol);

    if (price) {
      logWithContext("debug", "Current price retrieved", {
        symbol,
        price,
      });
    } else {
      logWithContext("warn", "Failed to get current price", {
        symbol,
      });
    }

    return price;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext("error", "Unexpected error getting current price", {
      symbol,
      error: errorMessage,
    });
    return null;
  }
}

/**
 * Get positions request
 * @param config - Request service configuration
 * @param symbol - Optional trading symbol to filter positions
 * @returns Positions response
 */
export async function getPositionsRequest(
  config: RequestServiceConfig,
  symbol?: string
): Promise<unknown> {
  const { bybitClient } = config;

  try {
    logWithContext("debug", "Getting positions", {
      symbol: symbol || "all",
    });

    const positions = await bybitClient.getPositions(symbol);

    logWithContext("debug", "Positions retrieved", {
      symbol: symbol || "all",
    });

    return positions;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext("error", "Unexpected error getting positions", {
      symbol,
      error: errorMessage,
    });
    throw error;
  }
}

/**
 * Cancel order request
 * @param config - Request service configuration
 * @param orderId - Order ID to cancel
 * @param symbol - Trading symbol
 * @returns Success status
 */
export async function cancelOrderRequest(
  config: RequestServiceConfig,
  orderId: string,
  symbol: string
): Promise<{ success: boolean; error?: string }> {
  const { bybitClient } = config;

  try {
    logWithContext("info", "Cancelling order", {
      orderId,
      symbol,
    });

    const result = await bybitClient.cancelOrder(orderId, symbol);

    if (result.success) {
      logWithContext("info", "Order cancelled successfully", {
        orderId,
        symbol,
      });
    } else {
      logWithContext("warn", "Order cancellation failed", {
        orderId,
        symbol,
        error: result.error,
      });
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext("error", "Unexpected error cancelling order", {
      orderId,
      symbol,
      error: errorMessage,
    });

    return {
      success: false,
      error: errorMessage,
    };
  }
}
