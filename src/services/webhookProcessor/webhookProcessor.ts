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
import { OrderFillTimeoutError } from "src/services/bybitWebsocketClient/bybitWebsocketClient";

/**
 * Close the open position, if any.
 * Returns true when there is no position or the closing order filled.
 */
async function closeOpenedPosition(
  orderParams: PlaceOrderParams
): Promise<boolean> {
  const position = await bybitWebsocketClient.getPosition(orderParams.symbol);

  if (position && parseFloat(position.size) > 0) {
    // There's an open position - use position size to close it
    const orderQuantity = Math.abs(parseFloat(position.size)).toFixed(8);

    const closePositionOrderParams: Order<LimitOrder> = {
      ...orderParams,
      quantity: orderQuantity,
      side: position.side === "Buy" ? "Sell" : "Buy",
    };

    return placeOrderWithRetry(closePositionOrderParams, true);
  }
  logWithContext(LogLevel.Info, "No open position found", {
    symbol: orderParams.symbol,
  });
  return true;
}

async function placeNewPositionOrder(orderParams: PlaceOrderParams) {
  const availableBalance = await bybitWebsocketClient.getAvailableBalance();

  if (!availableBalance) {
    logWithContext(LogLevel.Error, "Could not get available balance", {
      symbol: orderParams.symbol,
    });
    return;
  }

  const calculatedQuantity = calculateQuantityFromBalance(
    orderParams.symbol,
    availableBalance,
    orderParams.price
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

/**
 * Place an order and wait for it to fill, re-pricing on fill timeout.
 * Returns true only when the order filled.
 */
async function placeOrderWithRetry(
  orderParams: Order<LimitOrder>,
  reduceOnly: boolean
): Promise<boolean> {
  // Place order
  const placeOrderResult = await validateAndPlaceOrder(orderParams, reduceOnly);

  if (!placeOrderResult.success || !placeOrderResult.data?.orderId) {
    logWithContext(LogLevel.Error, "Order placement failed", {
      symbol: orderParams.symbol,
      reduceOnly,
    });
    return false;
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
      return true;
    }

    logWithContext(LogLevel.Warn, "Order cancelled or rejected", {
      orderId,
      symbol: orderParams.symbol,
      orderStatus: orderFillResult.orderStatus,
    });
    return false;
  } catch (error) {
    if (!(error instanceof OrderFillTimeoutError)) {
      logWithContext(LogLevel.Error, "Error while waiting for order fill", {
        orderId,
        symbol: orderParams.symbol,
        reduceOnly,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }

    await cancelOrderRequest(orderId, orderParams.symbol);

    const newPrice = await bybitWebsocketClient.getCurrentPrice(
      orderParams.symbol
    );

    if (!newPrice) {
      logWithContext(LogLevel.Error, "No current price, stopping re-pricing", {
        orderId,
        symbol: orderParams.symbol,
      });
      return false;
    }

    const retryWithNewPrice: Order<LimitOrder> = {
      ...orderParams,
      price: newPrice,
    };

    return placeOrderWithRetry(retryWithNewPrice, reduceOnly);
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

  const positionClosed = await closeOpenedPosition(orderParams);

  if (!positionClosed) {
    logWithContext(
      LogLevel.Error,
      "Position was not closed, not opening a new position",
      { symbol: orderParams.symbol, side: orderParams.side }
    );
    return;
  }

  await placeNewPositionOrder(orderParams);
}
