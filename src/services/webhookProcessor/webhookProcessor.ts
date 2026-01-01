import { OrderSideV5 } from "bybit-api";
import { logWithContext } from "src/services/logger/logger";
import {
  cancelOrderRequest,
  placeOrderRequest,
} from "src/services/request/request";
import {
  Order,
  LogLevel,
  LimitOrder,
  PlaceOrderParams,
  OrderType,
  WebhookPayload,
} from "src/types";
import { truncateString } from "src/utils/utils";
import { bybitWebsocketClient } from "src/index";
import { calculateQuantityFromBalance } from "src/utils/quantityCalculator";
import {
  getErrorMessage,
  validateOrderParams,
} from "src/validators/paramsValidations";

function convertSideToOrderSideV5(side: string): OrderSideV5 {
  return side.toLowerCase() === "buy" ? "Buy" : "Sell";
}

function prepareLimitOrderParams<T extends Order<LimitOrder>>(
  params: T
): Order<LimitOrder> {
  const { symbol, quantity, side, ...rest } = params;
  const symbolWithoutSuffix = symbol.replace(".P", "");

  return {
    symbol: symbolWithoutSuffix,
    quantity: truncateString(quantity, 2),
    side: convertSideToOrderSideV5(side),
    ...rest,
  };
}

async function placeClosePositionOrder(orderParams: PlaceOrderParams) {
  const position = await bybitWebsocketClient.getPosition(orderParams.symbol);

  if (position && parseFloat(position.size) > 0) {
    // There's an open position - use position size to close it
    const orderQuantity = Math.abs(parseFloat(position.size)).toFixed(8);

    const closePositionOrderParams: Order<LimitOrder> = {
      ...orderParams,
      quantity: orderQuantity,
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

  // Use 95% of available balance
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
    price: currentPrice,
    orderType: OrderType.Limit,
  };

  await placeOrderWithRetry(newOrderParams, false);
}

async function placeOrderWithRetry(
  orderParams: Order<LimitOrder>,
  reduceOnly: boolean
) {
  const validationResult = validateOrderParams(orderParams);
  if (!validationResult.valid) {
    logWithContext(LogLevel.Error, "Order params validation failed", {
      error: getErrorMessage(validationResult.webhookValidationError!),
    });
    return;
  }

  const preparedOrderParams = prepareLimitOrderParams(orderParams);
  // Place order
  const placeOrderResult = await placeOrderRequest(
    preparedOrderParams,
    reduceOnly
  );

  if (!placeOrderResult.success || !placeOrderResult.data?.orderId) {
    logWithContext(LogLevel.Error, "Order placement failed", {
      symbol: preparedOrderParams.symbol,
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
        symbol: preparedOrderParams.symbol,
        filledPrice: orderFillResult.filledPrice,
      });
    } else if (
      orderFillResult.orderStatus === "Cancelled" ||
      orderFillResult.orderStatus === "Rejected"
    ) {
      logWithContext(LogLevel.Warn, "Order cancelled or rejected", {
        orderId,
        symbol: preparedOrderParams.symbol,
        orderStatus: orderFillResult.orderStatus,
      });
    }
  } catch (error) {
    const isTimeout =
      error instanceof Error && error.message.includes("Timeout");

    if (isTimeout) {
      await cancelOrderRequest(orderId, preparedOrderParams.symbol);

      const newPrice = await bybitWebsocketClient.getCurrentPrice(
        preparedOrderParams.symbol
      );

      if (!newPrice) {
        return;
      }

      // Create a new order with the new price
      const retryOrderParams: Order<LimitOrder> = {
        ...preparedOrderParams,
        price: newPrice,
      };

      const retryOrder = prepareLimitOrderParams(retryOrderParams);
      await placeOrderWithRetry(retryOrder, reduceOnly);
    }
  }
}

export async function processWebhookRequest(data: WebhookPayload) {
  const orderParams: PlaceOrderParams = {
    symbol: data.symbol.replace(".P", ""),
    side: data.side,
    orderType: OrderType.Limit,
    price: data.price,
  };

  await placeClosePositionOrder(orderParams);

  await placeNewPositionOrder(orderParams);
}
