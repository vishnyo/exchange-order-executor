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
// import {
//   addRequestToQueue,
//   RequestQueueStatus,
//   updateQueueItemStatus,
// } from "../../services/requestsQueue/requestsQueue";
import { v4 as uuidv4 } from "uuid";

function convertSideToOrderSideV5(side: string): OrderSideV5 {
  return side.toLowerCase() === "buy" ? "Buy" : "Sell";
}

function prepareDataForRequest(
  data: WebhookPayload<MarketOrder | LimitOrder>
): PlaceOrderParams {
  const { symbol, quantity, side, ...rest } = data;
  const symbolWithoutSuffix = symbol.replace(".P", "");
  return {
    requestId: uuidv4(),
    symbol: symbolWithoutSuffix,
    quantity: truncateString(quantity, 2),
    side: convertSideToOrderSideV5(side),
    ...rest,
  };
}

export async function processWebhookRequest(
  queueId: string,
  data: WebhookPayload<MarketOrder | LimitOrder>
) {
  const {
    orderType,
    symbol,
    side,
    quantity,
    price,
    stopLoss,
    takeProfit,
    requestId,
  } = prepareDataForRequest(data);

  const orderParams: PlaceOrderParams = {
    requestId,
    symbol,
    side,
    orderType,
    quantity,
    price,
    stopLoss,
    takeProfit,
  };

  // Place order
  const placeOrderResult = await placeOrderRequest(orderParams);

  if (!placeOrderResult.success || !placeOrderResult.data?.orderId) {
    return;
  }

  const orderId = placeOrderResult.data.orderId;

  // Order placement successful, waiting for fill
  try {
    const orderFillResult =
      await bybitWebsocketClient.waitForOrderFill(orderId);

    if (orderFillResult.orderStatus === "Filled") {
      logWithContext(LogLevel.Info, "Order filled successfully", {
        queueId,
        requestId,
        orderId,
        symbol,
        filledPrice: orderFillResult.filledPrice,
      });
    } else if (
      orderFillResult.orderStatus === "Cancelled" ||
      orderFillResult.orderStatus === "Rejected"
    ) {
      logWithContext(LogLevel.Warn, "Order cancelled or rejected", {
        queueId,
        requestId,
        orderId,
        symbol,
        orderStatus: orderFillResult.orderStatus,
      });
    }
  } catch (error) {
    const isTimeout =
      error instanceof Error && error.message.includes("Timeout");

    if (isTimeout) {
      await cancelOrderRequest(orderId, symbol);

      const newPrice = await bybitWebsocketClient.getCurrentPrice(symbol);

      if (!newPrice) {
        return;
      }

      const retryOrderParams: PlaceOrderParams = {
        requestId: uuidv4(), // New requestId for retry
        symbol,
        side,
        orderType: OrderType.Limit,
        quantity,
        price: newPrice,
        stopLoss,
        takeProfit,
      };

      await processWebhookRequest(queueId, {
        ...retryOrderParams,
        price: newPrice,
      } as WebhookPayload<LimitOrder>);
    }
  }
}
