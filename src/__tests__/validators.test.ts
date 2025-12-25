import {
  validateSymbol,
  validateQuantity,
  validatePrice,
  validateAction,
  validateOrderType,
} from "../validators/validators";

describe("Validators", () => {
  describe("validateSymbol", () => {
    it("should validate correct symbols", () => {
      expect(validateSymbol("BTCUSDT").valid).toBe(true);
      expect(validateSymbol("ETHUSDT").valid).toBe(true);
      expect(validateSymbol("BTCUSDT.P").valid).toBe(true); // Will be normalized
    });

    it("should reject invalid symbols", () => {
      expect(validateSymbol("").valid).toBe(false);
      expect(validateSymbol(undefined).valid).toBe(false);
      expect(validateSymbol("BT").valid).toBe(false); // Too short
      expect(validateSymbol("BTC-USDT").valid).toBe(false); // Invalid character
    });
  });

  describe("validateQuantity", () => {
    it("should validate correct quantities", () => {
      expect(validateQuantity(0.001).valid).toBe(true);
      expect(validateQuantity("0.001").valid).toBe(true);
      expect(validateQuantity(100).valid).toBe(true);
    });

    it("should reject invalid quantities", () => {
      expect(validateQuantity(undefined).valid).toBe(false);
      expect(validateQuantity(0).valid).toBe(false);
      expect(validateQuantity(-1).valid).toBe(false);
      expect(validateQuantity("invalid").valid).toBe(false);
    });
  });

  describe("validatePrice", () => {
    it("should validate correct prices", () => {
      expect(validatePrice(50000).valid).toBe(true);
      expect(validatePrice("50000").valid).toBe(true);
    });

    it("should reject invalid prices", () => {
      expect(validatePrice(undefined).valid).toBe(false);
      expect(validatePrice(0).valid).toBe(false);
      expect(validatePrice(-1).valid).toBe(false);
    });
  });

  describe("validateAction", () => {
    it("should validate correct actions", () => {
      expect(validateAction("buy").valid).toBe(true);
      expect(validateAction("sell").valid).toBe(true);
      expect(validateAction("close").valid).toBe(true);
    });

    it("should reject invalid actions", () => {
      expect(validateAction("").valid).toBe(false);
      expect(validateAction(undefined).valid).toBe(false);
      expect(validateAction("invalid").valid).toBe(false);
    });
  });

  describe("validateOrderType", () => {
    it("should validate correct order types", () => {
      expect(validateOrderType("Market").valid).toBe(true);
      expect(validateOrderType("Limit").valid).toBe(true);
      expect(validateOrderType(undefined).valid).toBe(true); // Optional
    });

    it("should reject invalid order types", () => {
      expect(validateOrderType("invalid").valid).toBe(false);
    });
  });
});
