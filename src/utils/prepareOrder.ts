import { LimitOrder } from "src/types";
import { Order } from "src/types";
import { truncateString } from "./utils";
import { OrderSideV5 } from "bybit-api";

function convertSideToOrderSideV5(side: string): OrderSideV5 {
  return side.toLowerCase() === "buy" ? "Buy" : "Sell";
}

export function prepareLimitOrderParams<T extends Order<LimitOrder>>(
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
