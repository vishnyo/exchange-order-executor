import { OrderSideV5 } from "bybit-api";
import { logWithContext } from "../../services/logger/logger";
import {
  cancelOrderRequest,
  placeOrderRequest,
} from "../../services/request/request";
import {
  WebhookPayload,
  LogLevel,
  MarketOrder,
  LimitOrder,
  PlaceOrderParams,
  OrderType,
} from "../../types";
import { truncateString } from "../../utils/utils";
import { bybitWebsocketClient } from "../..";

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
  const orderParams = prepareDataForRequest(data);

  // Place order
  const placeOrderResult = await placeOrderRequest(orderParams);

  if (!placeOrderResult.success || !placeOrderResult.data?.orderId) {
    // Not enough equity to place order
    return;
  }

  const orderId = placeOrderResult.data.orderId;

  // Order placement successful, waiting for fill
  try {
    const orderFillResult =
      await bybitWebsocketClient.waitForOrderFill(orderId);

    if (orderFillResult.orderStatus === "Filled") {
      logWithContext(LogLevel.Info, "Order filled successfully", {
        orderId,
        symbol: orderParams.symbol,
        filledPrice: orderFillResult.filledPrice,
      });
    } else if (
      orderFillResult.orderStatus === "Cancelled" ||
      orderFillResult.orderStatus === "Rejected"
    ) {
      logWithContext(LogLevel.Warn, "Order cancelled or rejected", {
        orderId,
        symbol: orderParams.symbol,
        orderStatus: orderFillResult.orderStatus,
      });
    }
  } catch (error) {
    const isTimeout =
      error instanceof Error && error.message.includes("Timeout");

    if (isTimeout) {
      await cancelOrderRequest(orderId, orderParams.symbol);

      const newPrice = await bybitWebsocketClient.getCurrentPrice(
        orderParams.symbol
      );

      if (!newPrice) {
        return;
      }

      const retryOrderParams: PlaceOrderParams = {
        symbol: orderParams.symbol,
        side: orderParams.side,
        orderType: OrderType.Limit,
        quantity: orderParams.quantity,
        price: newPrice,
        stopLoss: orderParams.stopLoss,
        takeProfit: orderParams.takeProfit,
      };

      await processWebhookRequest(
        retryOrderParams as WebhookPayload<LimitOrder>
      );
    }
  }
}
