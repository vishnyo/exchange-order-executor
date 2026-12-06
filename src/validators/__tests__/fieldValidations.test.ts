import {
  validateSymbol,
  validateQuantity,
  validatePrice,
  validateSide,
  validateOrderType,
} from "src/validators/fieldValidations";

describe("validateSymbol", () => {
  it("accepts a regular symbol", () => {
    expect(validateSymbol("BTCUSDT")).toEqual({ valid: true });
  });

  it.each([undefined, null, 123, {}])("rejects non-string %p", (value) => {
    expect(validateSymbol(value).valid).toBe(false);
  });

  it("rejects symbols that are too short or too long", () => {
    expect(validateSymbol("BT").valid).toBe(false);
    expect(validateSymbol("X".repeat(21)).valid).toBe(false);
  });
});

describe("validateQuantity", () => {
  it("accepts a positive numeric string", () => {
    expect(validateQuantity("0.5")).toEqual({ valid: true });
  });

  it("rejects a number that is not a string", () => {
    expect(validateQuantity(1)).toEqual({
      valid: false,
      error: "Quantity must be a string",
    });
  });

  it.each(["abc", "Infinity", ""])("rejects non-numeric %p", (value) => {
    expect(validateQuantity(value).valid).toBe(false);
  });

  it("rejects zero and negative values", () => {
    expect(validateQuantity("0").error).toBe("Quantity must be greater than 0");
    expect(validateQuantity("-1").valid).toBe(false);
  });

  it("rejects values outside the allowed range", () => {
    expect(validateQuantity("0.000000001").valid).toBe(false);
    expect(validateQuantity("1000001").valid).toBe(false);
  });
});

describe("validatePrice", () => {
  it("accepts a positive numeric string", () => {
    expect(validatePrice("65000.5")).toEqual({ valid: true });
  });

  it("rejects non-string, non-numeric and non-positive prices", () => {
    expect(validatePrice(100).valid).toBe(false);
    expect(validatePrice("abc").valid).toBe(false);
    expect(validatePrice("0").valid).toBe(false);
    expect(validatePrice("-5").valid).toBe(false);
  });

  it("rejects prices above the maximum", () => {
    expect(validatePrice("1000000001").valid).toBe(false);
  });
});

describe("validateSide", () => {
  it.each(["Buy", "Sell", "buy", "sell", "BUY"])("accepts %p", (side) => {
    expect(validateSide(side)).toEqual({ valid: true });
  });

  it.each(["long", "", 1, undefined])("rejects %p", (side) => {
    expect(validateSide(side).valid).toBe(false);
  });
});

describe("validateOrderType", () => {
  it.each(["Market", "Limit"])("accepts %p", (orderType) => {
    expect(validateOrderType(orderType)).toEqual({ valid: true });
  });

  it.each(["limit", "Stop", 1])("rejects %p", (orderType) => {
    expect(validateOrderType(orderType).valid).toBe(false);
  });
});
