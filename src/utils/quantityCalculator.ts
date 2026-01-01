import { LogLevel } from "src/services/logger/logger.types";
import { logWithContext } from "src/services/logger/logger";
import { truncateString } from "./utils";

export function calculateQuantityFromBalance(
  symbol: string,
  balance: number,
  price: string
): string | null {
  try {
    const orderPrice = parseFloat(price);

    if (isNaN(orderPrice) || orderPrice <= 0) {
      logWithContext(LogLevel.Error, "Invalid price for calculating quantity", {
        symbol,
        price,
      });
      return null;
    }

    // Calculate quantity: balance / price
    const calculatedQuantity = truncateString(
      (balance / orderPrice).toFixed(8)
    );

    logWithContext(LogLevel.Info, "Calculated quantity from balance", {
      symbol,
      balance: balance.toFixed(8),
      orderPrice: orderPrice.toFixed(8),
      calculatedQuantity,
    });

    return calculatedQuantity;
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);

    logWithContext(LogLevel.Error, "Error calculating quantity from balance", {
      symbol,
      error: errorMessage,
    });

    return null;
  }
}
