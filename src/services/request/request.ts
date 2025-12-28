import type { PlaceOrderParams, OrderResult } from "../../types";
import { LogLevel } from "../logger/logger.types";
import { logWithContext } from "../logger/logger";
import { BybitRestClient } from "../../clients/bybit-rest/bybitRestClient";
import { loadEnvironment } from "../../utils/envLoader";
import { bybitWebsocketClient } from "../../index";

loadEnvironment();

const bybitRestClient = new BybitRestClient({
  apiKey: process.env.BYBIT_API_KEY || "",
  apiSecret: process.env.BYBIT_API_SECRET || "",
  demoTrading: process.env.BYBIT_DEMO_TRADING === "true",
});

export async function placeOrderRequest(
  params: PlaceOrderParams
): Promise<OrderResult> {
  console.log("params", params);

  try {
    // const result = await bybitRestClient.placeOrder(params);
    const result = await bybitWebsocketClient.submitOrder(params);

    if (result.success && result.orderId) {
      try {
        // Wait for order to be filled (up to 60 seconds by default)
        const fillResult = await bybitWebsocketClient.waitForOrderFill(
          result.orderId,
          {
            timeoutMs: 60000, // Optional: timeout in milliseconds (default: 60s)
            symbol: "BTCUSDT", // Optional: for logging
          }
        );

        if (fillResult.filled) {
          console.log("Order filled!");
          console.log("Status:", fillResult.orderStatus);
          console.log("Filled price:", fillResult.filledPrice);
        } else {
          console.log("Order cancelled or rejected:", fillResult.orderStatus);
        }
      } catch (error) {
        // Timeout or error occurred
        console.error("Error waiting for order fill:", error);
      }
    }

    return result;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logWithContext(LogLevel.Error, "Error placing order", {
      error: errorMessage,
    });

    return {
      success: false,
      error: errorMessage,
    };
  }
}
