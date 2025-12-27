/**
 * Request Service
 * Functional service for handling order requests
 * Orchestrates interactions between Bybit client and order service
 */

import type {
  PlaceOrderParams,
  OrderResult,
  OrderStatusResponse,
} from "../../core/types";
import type { RequestServiceConfig } from "./request.types";
import { LogLevel } from "../../infrastructure/logger/logger.types";
import { logWithContext } from "../../infrastructure/logger/logger";
import { OrderType } from "../../core/types";
import { orderStateMachine, OrderState } from "../order/order-state-machine";
import {
  orderEventBus,
  OrderLifecycleEvent,
  OrderCommandEvent,
} from "../order/order-events";
import { idempotencyManager } from "../order/idempotency-manager";
import { commandQueue, type QueuedCommand } from "../order/command-queue";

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
  try {
    logWithContext(LogLevel.Info, "Placing order request", {
      symbol: params.symbol,
      side: params.action,
      orderType: params.orderType,
      quantity: params.quantity,
      price: params.price,
      clientOrderId: params.clientOrderId,
    });

    // 1. Генерировать или использовать clientOrderId
    const strategyId = params.clientOrderId?.split("_")[0] || "webhook";
    const clientOrderId =
      params.clientOrderId ||
      idempotencyManager.generateClientOrderId(strategyId, Date.now());

    // 2. Проверить идемпотентность
    if (idempotencyManager.isDuplicate(clientOrderId)) {
      const existing = idempotencyManager.getProcessedOrder(clientOrderId);
      logWithContext(LogLevel.Warn, "Duplicate order prevented", {
        clientOrderId,
        existingOrderId: existing?.orderId,
      });

      return {
        success: false,
        error: `Duplicate order detected: ${clientOrderId}`,
        data: { clientOrderId, existing },
      };
    }

    // 3. Создать ордер в state machine
    orderStateMachine.createOrder(
      clientOrderId,
      params.symbol,
      params.quantity
    );

    // 4. Добавить команду в очередь (Single-Writer Principle)
    const commandType =
      params.orderType === OrderType.Limit
        ? OrderCommandEvent.PLACE_LIMIT_ORDER
        : OrderCommandEvent.PLACE_MARKET_ORDER;

    const command: QueuedCommand = {
      id: `place_${clientOrderId}_${Date.now()}`,
      type: commandType,
      data: {
        clientOrderId,
        params: {
          ...params,
          clientOrderId,
        },
        timestamp: Date.now(),
      },
      timestamp: Date.now(),
    };

    // 5. Перейти в состояние PLACING
    orderStateMachine.transition(
      clientOrderId,
      OrderState.PLACING,
      "Command enqueued, waiting for execution"
    );

    // 6. Ждать результата от LimitOrderExecutor через события
    const result = await new Promise<OrderResult>((resolve) => {
      let resolved = false;

      // Таймаут для ожидания результата
      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          const state = orderStateMachine.getState(clientOrderId);
          logWithContext(LogLevel.Warn, "Order placement timeout", {
            clientOrderId,
            symbol: params.symbol,
            state,
          });

          resolve({
            success: false,
            error: "Order placement timeout - command may still be processing",
            data: { clientOrderId, state },
          });
        }
      }, 30000); // 30 секунд таймаут

      // Слушать события размещения
      const onPlaced = (data: {
        clientOrderId?: string;
        orderId: string;
        symbol: string;
      }) => {
        if (
          data.clientOrderId === clientOrderId ||
          data.symbol === params.symbol
        ) {
          if (!resolved) {
            resolved = true;
            clearTimeout(timeout);
            orderEventBus.off(OrderLifecycleEvent.ORDER_PLACED, onPlaced);
            orderEventBus.off(OrderLifecycleEvent.ORDER_FAILED, onFailed);

            const orderData = orderStateMachine.getOrderData(clientOrderId);
            resolve({
              success: true,
              orderId: data.orderId,
              filled: false,
              data: orderData,
            });
          }
        }
      };

      const onFailed = (data: {
        clientOrderId?: string;
        symbol: string;
        error?: string;
      }) => {
        if (
          data.clientOrderId === clientOrderId ||
          data.symbol === params.symbol
        ) {
          if (!resolved) {
            resolved = true;
            clearTimeout(timeout);
            orderEventBus.off(OrderLifecycleEvent.ORDER_PLACED, onPlaced);
            orderEventBus.off(OrderLifecycleEvent.ORDER_FAILED, onFailed);

            resolve({
              success: false,
              error: data.error || "Order placement failed",
              data: { clientOrderId },
            });
          }
        }
      };

      orderEventBus.on(OrderLifecycleEvent.ORDER_PLACED, onPlaced);
      orderEventBus.on(OrderLifecycleEvent.ORDER_FAILED, onFailed);

      // Добавить команду в очередь после настройки слушателей
      commandQueue.enqueue(command);
    });

    if (result.success) {
      logWithContext(LogLevel.Info, "Order placed successfully", {
        symbol: params.symbol,
        orderId: result.orderId,
        filled: result.filled,
        filledPrice: result.filledPrice,
      });
    } else {
      logWithContext(LogLevel.Error, "Order placement failed", {
        symbol: params.symbol,
        error: result.error,
      });
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Unexpected error placing order", {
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
 * @param orderType - Optional order type (Market/Limit) - used to interpret "not found" status
 * @returns Order status response
 */
export async function checkOrderStatusRequest(
  config: RequestServiceConfig,
  orderId: string,
  symbol: string,
  orderType?: OrderType
): Promise<OrderStatusResponse> {
  const { bybitClient } = config;

  try {
    logWithContext(LogLevel.Debug, "Checking order status", {
      orderId,
      symbol,
      orderType: orderType || "unknown",
    });

    const status = await bybitClient.getOrderStatus(orderId, symbol, orderType);

    if (status.success) {
      logWithContext(LogLevel.Debug, "Order status retrieved", {
        orderId,
        symbol,
        filled: status.filled,
        orderStatus: status.orderStatus,
        filledPrice: status.filledPrice,
      });
    } else {
      logWithContext(LogLevel.Warn, "Failed to get order status", {
        orderId,
        symbol,
      });
    }

    return status;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Unexpected error checking order status", {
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
    logWithContext(LogLevel.Info, "Closing position request", {
      symbol,
    });

    const result = await bybitClient.closePosition(symbol);

    if (result.success) {
      logWithContext(LogLevel.Info, "Position closed successfully", {
        symbol,
        orderId: result.orderId,
      });
    } else {
      logWithContext(LogLevel.Error, "Position close failed", {
        symbol,
        error: result.error,
      });
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Unexpected error closing position", {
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
      logWithContext(LogLevel.Warn, "Order quantity validation failed", {
        symbol: params.symbol,
        quantity: params.quantity,
      });
      return null;
    }

    // Log adjustment if quantity was changed
    if (quantityValidation.adjusted) {
      logWithContext(LogLevel.Info, "Order quantity adjusted", {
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
    logWithContext(LogLevel.Error, "Error validating order parameters", {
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
      logWithContext(LogLevel.Debug, "Current price retrieved", {
        symbol,
        price,
      });
    } else {
      logWithContext(LogLevel.Warn, "Failed to get current price", {
        symbol,
      });
    }

    return price;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Unexpected error getting current price", {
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
    logWithContext(LogLevel.Debug, "Getting positions", {
      symbol: symbol || "all",
    });

    const positions = await bybitClient.getPositions(symbol);

    logWithContext(LogLevel.Debug, "Positions retrieved", {
      symbol: symbol || "all",
    });

    return positions;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Unexpected error getting positions", {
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
    logWithContext(LogLevel.Info, "Cancelling order", {
      orderId,
      symbol,
    });

    const result = await bybitClient.cancelOrder(orderId, symbol);

    if (result.success) {
      logWithContext(LogLevel.Info, "Order cancelled successfully", {
        orderId,
        symbol,
      });
    } else {
      logWithContext(LogLevel.Warn, "Order cancellation failed", {
        orderId,
        symbol,
        error: result.error,
      });
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Unexpected error cancelling order", {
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
