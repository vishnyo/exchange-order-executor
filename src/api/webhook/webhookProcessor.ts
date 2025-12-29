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
  OrderType,
} from "../../types";
import { truncateString } from "../../utils/utils";
import { bybitWebsocketClient } from "../..";
import {
  addRequestToQueue,
  RequestQueueStatus,
  updateQueueItemStatus,
} from "../../services/requestsQueue/requestsQueue";
import { appState } from "../../services/appState/appState";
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
  // Check if system is enabled
  if (appState.isDisabled()) {
    logWithContext(
      LogLevel.Warn,
      "Webhook request rejected - system is disabled",
      {
        queueId,
        symbol: data.symbol,
      }
    );
    return;
  }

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
    // Place order
    const placeOrderResult = await placeOrderRequest(orderParams);

    if (!placeOrderResult.success || !placeOrderResult.data?.orderId) {
      logWithContext(LogLevel.Error, "Order placement failed", {
        queueId,
        requestId,
        symbol,
        result: placeOrderResult,
      });

      updateQueueItemStatus(queueId, {
        requestId,
        status: RequestQueueStatus.Failed,
      });
      return;
    }

    const orderId = placeOrderResult.data.orderId;

    logWithContext(LogLevel.Info, "Order placed successfully", {
      queueId,
      requestId,
      orderId,
      symbol,
    });

    // Wait for order to fill
    try {
      const orderFillResult =
        await bybitWebsocketClient.waitForOrderFill(orderId);

      if (orderFillResult.orderStatus === "Filled") {
        updateQueueItemStatus(queueId, {
          requestId,
          status: RequestQueueStatus.Completed,
        });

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
        updateQueueItemStatus(queueId, {
          requestId,
          status: RequestQueueStatus.Failed,
        });

        logWithContext(LogLevel.Warn, "Order cancelled or rejected", {
          queueId,
          requestId,
          orderId,
          symbol,
          orderStatus: orderFillResult.orderStatus,
        });
      }
    } catch (error) {
      // Handle timeout or other errors waiting for fill
      const isTimeout =
        error instanceof Error && error.message.includes("Timeout");

      if (isTimeout) {
        logWithContext(LogLevel.Warn, "Order fill timeout, retrying", {
          queueId,
          requestId,
          orderId,
          symbol,
        });

        try {
          // Cancel the old order
          await cancelOrderRequest(orderId, symbol);

          // Get current market price
          const newPrice = await bybitWebsocketClient.getCurrentPrice(symbol);

          if (!newPrice) {
            logWithContext(
              LogLevel.Error,
              "Failed to get current price for retry",
              {
                queueId,
                requestId,
                symbol,
              }
            );

            updateQueueItemStatus(queueId, {
              requestId,
              status: RequestQueueStatus.Failed,
            });
            return;
          }

          // Retry with new price - create new webhook payload with updated price
          const retryData: WebhookPayload<LimitOrder> = {
            ...data,
            orderType: OrderType.Limit,
            price: newPrice,
          };

          await processWebhookRequest(queueId, retryData);
        } catch (retryError) {
          logWithContext(LogLevel.Error, "Error during order retry", {
            queueId,
            requestId,
            orderId,
            symbol,
            error:
              retryError instanceof Error
                ? retryError.message
                : String(retryError),
          });

          updateQueueItemStatus(queueId, {
            requestId,
            status: RequestQueueStatus.Failed,
          });
        }
      } else {
        // Other error waiting for fill
        logWithContext(LogLevel.Error, "Error waiting for order fill", {
          queueId,
          requestId,
          orderId,
          symbol,
          error: error instanceof Error ? error.message : String(error),
        });

        updateQueueItemStatus(queueId, {
          requestId,
          status: RequestQueueStatus.Failed,
        });
      }
    }
  } catch (error) {
    logWithContext(LogLevel.Error, "Order placement failed", {
      queueId,
      requestId,
      symbol,
      error: error instanceof Error ? error.message : String(error),
    });

    updateQueueItemStatus(queueId, {
      requestId,
      status: RequestQueueStatus.Failed,
    });
  }
}
