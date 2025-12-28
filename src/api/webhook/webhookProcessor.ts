import { OrderSideV5 } from "bybit-api";
import { logWithContext } from "../../services/logger/logger";
import {
  cancelOrderRequest,
  placeOrderRequest,
} from "../../services/request/request";
import {
  WebhookPayload,
  LogLevel,
  OrderType,
  MarketOrder,
  LimitOrder,
  PlaceOrderParams,
} from "../../types";
import { truncateString } from "../../utils/utils";
import { bybitWebsocketClient } from "../..";
import {
  addRequestToQueue,
  removeRequestFromQueue,
  RequestQueueStatus,
  updateRequestInQueue,
} from "../../services/requestsQueue/requestsQueue";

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
  id: string,
  data: WebhookPayload<MarketOrder | LimitOrder>
) {
  const { orderType, symbol, side, quantity, price, stopLoss, takeProfit } =
    prepareDataForRequest(data);

  addRequestToQueue(id, {
    symbol,
    side,
    orderType,
    quantity,
    price,
    stopLoss,
    takeProfit,
  });

  try {
    if (orderType === OrderType.Limit) {
      placeOrderRequest({
        symbol,
        side,
        orderType,
        quantity,
        price,
        stopLoss,
        takeProfit,
      })
        .then((result) => {
          if (result.success && result.data?.orderId) {
            return bybitWebsocketClient
              .waitForOrderFill(result.data.orderId, {
                timeoutMs: 1000,
              })
              .then((fillResult) => {
                if (fillResult.orderStatus === "Filled") {
                  updateRequestInQueue(id, RequestQueueStatus.OrderFilled);
                  removeRequestFromQueue(id);
                } else if (
                  fillResult.orderStatus ===
                  "Timeout of waiting for order to fill"
                ) {
                  return cancelOrderRequest(
                    result!.data!.orderId!,
                    symbol
                  ).then(() => {
                    console.log("new Data", result);
                    return processWebhookRequest(id, data);
                  });
                }
              });
          }
        })
        .catch((error) => {
          logWithContext(LogLevel.Error, "Error placing order", {
            error,
          });
          updateRequestInQueue(id, RequestQueueStatus.Failed);
          throw error;
        });
    }
  } catch (error) {
    logWithContext(LogLevel.Error, "Error processing webhook request", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
