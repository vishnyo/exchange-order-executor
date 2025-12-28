import { OrderSideV5, OrderStatusV5 } from "bybit-api";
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
} from "../../types";
import { truncateString } from "../../utils/utils";
import { bybitWebsocketClient } from "../..";
import {
  addRequestToQueue,
  RequestQueueStatus,
  updateQueueItemStatus,
} from "../../services/requestsQueue/requestsQueue";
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

  addRequestToQueue(queueId, orderParams);

  try {
    placeOrderRequest(orderParams)
      .then((placeOrderResult) => {
        if (placeOrderResult.success && placeOrderResult.data?.orderId) {
          bybitWebsocketClient
            .waitForOrderFill(placeOrderResult.data.orderId)
            .then((orderFillResult) => {
              if (orderFillResult.orderStatus === "Filled") {
                updateQueueItemStatus(queueId, {
                  requestId,
                  status: RequestQueueStatus.Completed,
                });
              } else if (
                orderFillResult.orderStatus ===
                "Timeout of waiting for order to fill"
              ) {
                return cancelOrderRequest(
                  placeOrderResult.data.orderId!,
                  symbol
                ).then(() => {
                  return bybitWebsocketClient
                    .getCurrentPrice(symbol)
                    .then((newPrice) => {
                      return processWebhookRequest(queueId, {
                        ...orderParams,
                        price: newPrice,
                      });
                    });
                });
              } else {
                updateQueueItemStatus(queueId, {
                  requestId,
                  status: RequestQueueStatus.Failed,
                });
                throw new Error("Order retry failed");
              }
            });
        }
      })
      .catch(() => {
        updateQueueItemStatus(queueId, {
          requestId,
          status: RequestQueueStatus.Failed,
        });
      });
  } catch (error) {
    updateQueueItemStatus(queueId, {
      requestId,
      status: RequestQueueStatus.Failed,
    });
    logWithContext(LogLevel.Error, "Order placement failed", {
      requestId,
      symbol,
      error,
    });
    throw error;
  }
}
