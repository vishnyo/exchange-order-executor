import { OrderSideV5 } from "bybit-api";
import { logWithContext } from "../../services/logger/logger";
import { placeOrderRequest } from "../../services/request/request";
import {
  WebhookPayload,
  LogLevel,
  OrderType,
  MarketOrder,
  LimitOrder,
  PlaceOrderParams,
} from "../../types";
import { truncateString } from "../../utils/utils";

function convertSideToOrderSideV5(side: string): OrderSideV5 {
  return side.toLowerCase() === "buy" ? "Buy" : "Sell";
}

function prepareDataForRequest(
  data: WebhookPayload<MarketOrder | LimitOrder>
): PlaceOrderParams {
  const { symbol, quantity, side, ...rest } = data;
  const symbolWithoutSuffix = symbol.replace(".P", "");
  return {
    symbol: symbolWithoutSuffix,
    quantity: truncateString(quantity, 2),
    side: convertSideToOrderSideV5(side),
    ...rest,
  };
}

export async function processWebhookRequest(
  data: WebhookPayload<MarketOrder | LimitOrder>
) {
  const { orderType, symbol, side, quantity, price, stopLoss, takeProfit } =
    prepareDataForRequest(data);

  try {
    if (orderType === OrderType.Limit) {
      await placeOrderRequest({
        symbol,
        side,
        orderType,
        quantity,
        price,
        stopLoss,
        takeProfit,
      });
    }

    if (orderType === OrderType.Market) {
      await placeOrderRequest({
        symbol,
        side,
        orderType,
        quantity,
      });
    }
    return {
      success: true,
      message: "Order request processed successfully",
    };
  } catch (error) {
    logWithContext(LogLevel.Error, "Error processing webhook request", {
      error,
    });
    throw error;
  }
}
