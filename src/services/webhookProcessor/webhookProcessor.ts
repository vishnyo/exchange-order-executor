import { logWithContext } from "src/services/logger/logger";
import {
  cancelOrderRequest,
  placeValidOrder as validateAndPlaceOrder,
} from "src/services/request/request";
import {
  Order,
  LogLevel,
  LimitOrder,
  PlaceOrderParams,
  OrderType,
  WebhookPayload,
} from "src/types";
import { bybitWebsocketClient } from "src/index";
import { calculateQuantityFromBalance } from "src/utils/quantityCalculator";
import { normalizeSymbol } from "src/utils/utils";

async function closeOpenPosition(orderParams: PlaceOrderParams) {
  const position = await bybitWebsocketClient.getPosition(orderParams.symbol);

  if (position && parseFloat(position.size) > 0) {
    // There's an open position - use position size to close it
    const orderQuantity = Math.abs(parseFloat(position.size)).toFixed(8);

    const closePositionOrderParams: Order<LimitOrder> = {
      ...orderParams,
      quantity: orderQuantity,
      side: position.side === "Buy" ? "Sell" : "Buy",
    };

    await placeOrderWithRetry(closePositionOrderParams, true);
    return;
  }
  logWithContext(LogLevel.Info, "No open position found", {
    symbol: orderParams.symbol,
  });
  return;
}

async function placeNewPositionOrder(orderParams: PlaceOrderParams) {
  const availableBalance = await bybitWebsocketClient.getAvailableBalance();

  if (!availableBalance) {
    logWithContext(LogLevel.Error, "Could not get available balance", {
      symbol: orderParams.symbol,
    });
    return;
  }

  const currentPrice = await bybitWebsocketClient.getCurrentPrice(
    orderParams.symbol
  );
  if (!currentPrice) {
    logWithContext(
      LogLevel.Error,
      "Could not get current price for calculating quantity",
      {
        symbol: orderParams.symbol,
      }
    );
    return;
  }

  // Based on the available balance
  const balanceForOrder = availableBalance * 1;

  const calculatedQuantity = calculateQuantityFromBalance(
    orderParams.symbol,
    balanceForOrder,
    currentPrice
  );

  if (!calculatedQuantity) {
    // Not enough equity to place order
    return;
  }

  const newOrderParams: Order<LimitOrder> = {
    ...orderParams,
    quantity: calculatedQuantity,
  };

  await validateAndPlaceOrder(newOrderParams, false);
}

async function cancelAllOrders(orderParams: PlaceOrderParams) {
  await bybitWebsocketClient.cancelAllOrders(orderParams.symbol);
}

async function placeOrderWithRetry(
  orderParams: Order<LimitOrder>,
  reduceOnly: boolean
) {
  // Place order
  const placeOrderResult = await validateAndPlaceOrder(orderParams, reduceOnly);

  if (!placeOrderResult.success || !placeOrderResult.data?.orderId) {
    logWithContext(LogLevel.Error, "Retrying order placement failed", {
      symbol: orderParams.symbol,
    });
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

      // Create a new order with the new price
      const retryOrderParams: Order<LimitOrder> = {
        ...orderParams,
        price: newPrice,
      };

      await placeOrderWithRetry(retryOrderParams, reduceOnly);
    }
  }
}

export async function processWebhookRequest(data: WebhookPayload) {
  const orderParams: PlaceOrderParams = {
    symbol: normalizeSymbol(data.symbol),
    side: data.side,
    orderType: OrderType.Limit,
    price: data.price,
  };

  await cancelAllOrders(orderParams);

  await closeOpenPosition(orderParams);

  await placeNewPositionOrder(orderParams);
}
