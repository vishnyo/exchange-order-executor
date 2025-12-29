import type { PlaceOrderParams, OrderResult } from "../../types";
import { LogLevel } from "../logger/logger.types";
import { logWithContext } from "../logger/logger";
import { bybitWebsocketClient } from "../../index";

export async function placeOrderRequest(
  params: PlaceOrderParams
): Promise<OrderResult> {
  try {
    logWithContext(LogLevel.Info, "Placing order", {
      params,
    });

    const result = await bybitWebsocketClient.submitOrder(params);

    if (result.success) {
      logWithContext(LogLevel.Info, "Order placed", {
        params,
      });
    }

    return result;
  } catch (error) {
    logWithContext(LogLevel.Error, "Error placing order", {
      params,
      error,
    });

    throw error;
  }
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
