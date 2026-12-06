import {
  validateOrderParams,
  getErrorMessage,
  WebhookValidationError,
} from "src/validators/paramsValidations";
import { Order, OrderType } from "src/types";

const validLimitOrder: Order = {
  symbol: "BTCUSDT",
  side: "Buy",
  orderType: OrderType.Limit,
  price: "65000",
  quantity: "0.01",
};

function withOverrides(overrides: Record<string, unknown>): Order {
  return { ...validLimitOrder, ...overrides } as unknown as Order;
}

describe("validateOrderParams", () => {
  it("accepts a valid limit order", () => {
    expect(validateOrderParams(validLimitOrder)).toEqual({ valid: true });
  });

  it("does not require a price for market orders", () => {
    const marketOrder = withOverrides({
      orderType: OrderType.Market,
      price: undefined,
    });

    expect(validateOrderParams(marketOrder)).toEqual({ valid: true });
  });

  it.each([
    [{ side: "long" }, WebhookValidationError.INVALID_SIDE],
    [{ symbol: "B" }, WebhookValidationError.INVALID_SYMBOL],
    [{ quantity: "-1" }, WebhookValidationError.INVALID_QUANTITY],
    [{ orderType: "Stop" }, WebhookValidationError.INVALID_ORDER_TYPE],
    [{ price: undefined }, WebhookValidationError.INVALID_PRICE],
    [{ price: "abc" }, WebhookValidationError.INVALID_PRICE],
  ])("returns the matching error for %p", (overrides, expectedError) => {
    expect(validateOrderParams(withOverrides(overrides))).toEqual({
      valid: false,
      webhookValidationError: expectedError,
    });
  });

  it("reports the side error first when several fields are invalid", () => {
    const result = validateOrderParams(
      withOverrides({ side: "", symbol: "", quantity: "" })
    );

    expect(result.webhookValidationError).toBe(
      WebhookValidationError.INVALID_SIDE
    );
  });

  it("rejects an empty payload", () => {
    expect(validateOrderParams(undefined as unknown as Order).valid).toBe(
      false
    );
  });
});

describe("getErrorMessage", () => {
  it("returns a readable message for every validation error", () => {
    for (const error of Object.values(WebhookValidationError)) {
      expect(getErrorMessage(error)).toEqual(expect.any(String));
      expect(getErrorMessage(error)).not.toBe("Validation error");
    }
  });

  it("explains that limit orders need a price", () => {
    expect(getErrorMessage(WebhookValidationError.MISSING_PRICE)).toBe(
      "price is required for Limit orders"
    );
  });
});
