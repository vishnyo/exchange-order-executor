import { truncateString, normalizeSymbol } from "src/utils/utils";
import { prepareLimitOrderParams } from "src/utils/prepareOrder";
import { calculateQuantityFromBalance } from "src/utils/quantityCalculator";
import { OrderType } from "src/types";

jest.mock("src/services/logger/logger", () => ({
  logWithContext: jest.fn(),
}));

describe("truncateString", () => {
  it("cuts decimals without rounding", () => {
    expect(truncateString("1.239")).toBe("1.23");
    expect(truncateString("0.123456", 4)).toBe("0.1234");
  });

  it("keeps values that are already short enough", () => {
    expect(truncateString("5")).toBe("5");
    expect(truncateString("5.1")).toBe("5.1");
  });
});

describe("normalizeSymbol", () => {
  it("removes the TradingView perpetual suffix", () => {
    expect(normalizeSymbol("BTCUSDT.P")).toBe("BTCUSDT");
  });

  it("leaves plain symbols unchanged", () => {
    expect(normalizeSymbol("ETHUSDT")).toBe("ETHUSDT");
  });
});

describe("prepareLimitOrderParams", () => {
  it("normalizes symbol, truncates quantity and maps side to Bybit format", () => {
    const prepared = prepareLimitOrderParams({
      symbol: "BTCUSDT.P",
      quantity: "0.12999",
      side: "buy" as "Buy",
      orderType: OrderType.Limit,
      price: "65000",
      stopLoss: "64000",
    });

    expect(prepared).toEqual({
      symbol: "BTCUSDT",
      quantity: "0.12",
      side: "Buy",
      orderType: OrderType.Limit,
      price: "65000",
      stopLoss: "64000",
    });
  });

  it("maps any non-buy side to Sell", () => {
    const prepared = prepareLimitOrderParams({
      symbol: "ETHUSDT",
      quantity: "1",
      side: "Sell",
      orderType: OrderType.Limit,
      price: "3000",
    });

    expect(prepared.side).toBe("Sell");
  });
});

describe("calculateQuantityFromBalance", () => {
  it("uses 99% of the balance and truncates to 2 decimals", () => {
    // 1000 * 0.99 / 3 = 330
    expect(calculateQuantityFromBalance("ETHUSDT", "1000", "3")).toBe("330");
    // 100 * 0.99 / 7 = 14.142857...
    expect(calculateQuantityFromBalance("ETHUSDT", "100", "7")).toBe("14.14");
  });

  it.each(["0", "-1", "abc"])("returns null for invalid price %p", (price) => {
    expect(calculateQuantityFromBalance("ETHUSDT", "1000", price)).toBeNull();
  });
});
