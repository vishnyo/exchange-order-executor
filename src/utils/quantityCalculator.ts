import { LogLevel } from "src/services/logger/logger.types";
import { logWithContext } from "src/services/logger/logger";
import { truncateString } from "./utils";

const PERCENTAGE_OF_BALANCE = 0.98;

export function calculateQuantityFromBalance(
  symbol: string,
  balance: string,
  price: string
): string | null {
  try {
    const orderPrice = Number(price);

    if (isNaN(orderPrice) || orderPrice <= 0) {
      logWithContext(LogLevel.Error, "Invalid price for calculating quantity", {
        symbol,
        price,
      });
      return null;
    }

    // Calculate quantity: balance / price
    const calculatedQuantity = truncateString(
      `${(Number(balance) * PERCENTAGE_OF_BALANCE) / orderPrice}`
    );

    logWithContext(LogLevel.Info, "Calculated quantity from balance", {
      symbol,
      balance,
      orderPrice,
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
