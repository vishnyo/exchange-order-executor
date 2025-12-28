import type { PlaceOrderParams, OrderResult } from "../../types";
import { LogLevel } from "../logger/logger.types";
import { logWithContext } from "../logger/logger";
import { bybitWebsocketClient } from "../../index";

export async function placeOrderRequest(
  params: PlaceOrderParams
): Promise<OrderResult> {
  console.log("params", params);

  try {
    const result = await bybitWebsocketClient.submitOrder(params);

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Error placing order", {
      error: errorMessage,
    });

    return {
      success: false,
    };
  }
}

export async function cancelOrderRequest(
  orderId: string,
  symbol: string
): Promise<OrderResult | undefined> {
  try {
    const result = await bybitWebsocketClient.cancelOrder(orderId, symbol);
    return result;
  } catch (error) {
    logWithContext(LogLevel.Error, "Error canceling order", {
      error,
    });
  }
}
