import type {
  PlaceOrderParams,
  OrderResult,
  Order,
  LimitOrder,
} from "src/types";
import { LogLevel } from "src/services/logger/logger.types";
import { logWithContext } from "src/services/logger/logger";
import { bybitWebsocketClient } from "src/index";
import { validateOrderParams } from "src/validators/paramsValidations";
import { prepareLimitOrderParams } from "src/utils/prepareOrder";

export async function placeValidOrder(
  params: Order<LimitOrder>,
  reduceOnly = false
): Promise<OrderResult> {
  const validationResult = validateOrderParams(params);
  if (!validationResult.valid) {
    logWithContext(LogLevel.Error, "Invalid order parameters", {
      error: validationResult.webhookValidationError,
    });
    return { success: false };
  }

  const preparedOrderParams = prepareLimitOrderParams(params);

  logWithContext(LogLevel.Info, "Placing order", {
    params,
    reduceOnly,
  });

  const result = await bybitWebsocketClient.submitOrder(
    preparedOrderParams,
    reduceOnly
  );

  if (result.success) {
    logWithContext(LogLevel.Info, "Order placed", {
      params,
      reduceOnly,
    });
  }

  return result;
}

export async function cancelOrderRequest(
  orderId: string,
  symbol: string
): Promise<OrderResult> {
  try {
    logWithContext(LogLevel.Info, "Canceling order", {
      orderId,
    });

    const result = await bybitWebsocketClient.cancelOrder(orderId, symbol);

    logWithContext(LogLevel.Info, "Order canceled", {
      orderId,
    });

    return result;
  } catch (error) {
    logWithContext(LogLevel.Error, "Error canceling order", {
      orderId,
      symbol,
      error: error instanceof Error ? error.message : String(error),
    });

    return {
      success: false,
    };
  }
}
