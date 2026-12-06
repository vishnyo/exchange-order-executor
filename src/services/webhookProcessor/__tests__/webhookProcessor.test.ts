import { processWebhookRequest } from "src/services/webhookProcessor/webhookProcessor";
import { bybitWebsocketClient } from "src/index";
import { OrderType, WebhookPayload } from "src/types";

jest.mock("src/index", () => ({
  bybitWebsocketClient: {
    cancelAllOrders: jest.fn(),
    getPosition: jest.fn(),
    getAvailableBalance: jest.fn(),
    submitOrder: jest.fn(),
    cancelOrder: jest.fn(),
    waitForOrderFill: jest.fn(),
    getCurrentPrice: jest.fn(),
  },
}));

jest.mock("src/services/logger/logger", () => ({
  logWithContext: jest.fn(),
}));

const client = jest.mocked(bybitWebsocketClient);

const payload: WebhookPayload = {
  webhookToken: "token",
  symbol: "ETHUSDT.P",
  side: "Buy",
  price: "2000",
};

type MockFn = jest.Mock;

function mockClient(overrides: Partial<Record<keyof typeof client, unknown>>) {
  const defaults = {
    cancelAllOrders: undefined,
    getPosition: null,
    getAvailableBalance: "1000",
    submitOrder: { success: true, data: { orderId: "new-order" } },
    cancelOrder: { success: true },
    getCurrentPrice: null,
  };

  for (const [name, value] of Object.entries({ ...defaults, ...overrides })) {
    (client[name as keyof typeof client] as MockFn).mockResolvedValue(value);
  }
}

describe("processWebhookRequest", () => {
  beforeEach(() => jest.resetAllMocks());

  it("cancels open orders, then opens a position sized from 99% of the balance", async () => {
    mockClient({});

    await processWebhookRequest(payload);

    expect(client.cancelAllOrders).toHaveBeenCalledWith("ETHUSDT");
    expect(client.submitOrder).toHaveBeenCalledTimes(1);
    // 1000 * 0.99 / 2000 = 0.495 -> truncated to 0.49
    expect(client.submitOrder).toHaveBeenCalledWith(
      {
        symbol: "ETHUSDT",
        side: "Buy",
        orderType: OrderType.Limit,
        price: "2000",
        quantity: "0.49",
      },
      false
    );
  });

  it("closes an existing position with a reduce-only order on the opposite side first", async () => {
    mockClient({ getPosition: { size: "0.5", side: "Sell" } });
    client.waitForOrderFill.mockResolvedValue({
      orderStatus: "Filled",
      filledPrice: 2000,
    });

    await processWebhookRequest(payload);

    expect(client.submitOrder).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ side: "Buy", quantity: "0.50" }),
      true
    );
    expect(client.waitForOrderFill).toHaveBeenCalledWith("new-order");
    expect(client.submitOrder).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ side: "Buy", quantity: "0.49" }),
      false
    );
  });

  it("does not place a new order when the balance is unavailable", async () => {
    mockClient({ getAvailableBalance: null });

    await processWebhookRequest(payload);

    expect(client.submitOrder).not.toHaveBeenCalled();
  });

  it("does not place a new order when the price is invalid", async () => {
    mockClient({});

    await processWebhookRequest({ ...payload, price: "0" });

    expect(client.submitOrder).not.toHaveBeenCalled();
  });

  it("re-places a closing order at the current price when the fill times out", async () => {
    mockClient({
      getPosition: { size: "1", side: "Buy" },
      getCurrentPrice: "1990",
    });
    client.waitForOrderFill
      .mockRejectedValueOnce(new Error("Timeout waiting for fill"))
      .mockResolvedValueOnce({ orderStatus: "Filled", filledPrice: 1990 });

    await processWebhookRequest(payload);

    expect(client.cancelOrder).toHaveBeenCalledWith("new-order", "ETHUSDT");
    expect(client.submitOrder).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ side: "Sell", price: "1990" }),
      true
    );
  });

  it("stops retrying when the closing order cannot be placed", async () => {
    mockClient({
      getPosition: { size: "1", side: "Buy" },
      submitOrder: { success: false },
    });

    await processWebhookRequest(payload);

    expect(client.waitForOrderFill).not.toHaveBeenCalled();
    // one failed close attempt + the new position order
    expect(client.submitOrder).toHaveBeenCalledTimes(2);
  });
});
