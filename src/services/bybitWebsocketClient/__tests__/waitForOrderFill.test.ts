import {
  BybitWebsocketClient,
  OrderFillTimeoutError,
} from "src/services/bybitWebsocketClient/bybitWebsocketClient";

jest.mock("src/services/logger/logger", () => ({
  logWithContext: jest.fn(),
}));

// Only the REST client is created in the constructor; no network calls are made
function createClient() {
  return new BybitWebsocketClient({
    apiKey: "key",
    apiSecret: "secret",
    demoTrading: false,
    testnet: true,
  });
}

/** Simulate an "order" event from the private WebSocket stream */
function emitOrderEvent(
  client: BybitWebsocketClient,
  order: { orderId: string; orderStatus: string; avgPrice?: string }
) {
  (
    client as unknown as { handleOrderUpdate: (event: unknown) => void }
  ).handleOrderUpdate({
    wsKey: "v5Private",
    topic: "order",
    data: [order],
  });
}

describe("BybitWebsocketClient.waitForOrderFill", () => {
  it("resolves when the fill event arrives while waiting", async () => {
    const client = createClient();

    const wait = client.waitForOrderFill("order-1", { timeoutMs: 1000 });
    emitOrderEvent(client, {
      orderId: "order-1",
      orderStatus: "Filled",
      avgPrice: "2000",
    });

    await expect(wait).resolves.toMatchObject({
      orderStatus: "Filled",
      filledPrice: 2000,
    });
  });

  it("resolves when the fill event arrived before the wait started", async () => {
    const client = createClient();

    // The private stream can deliver the fill before order.create responds
    emitOrderEvent(client, {
      orderId: "order-2",
      orderStatus: "Filled",
      avgPrice: "1990",
    });

    await expect(
      client.waitForOrderFill("order-2", { timeoutMs: 50 })
    ).resolves.toMatchObject({ orderStatus: "Filled", filledPrice: 1990 });
  });

  it("keeps an early Cancelled status too", async () => {
    const client = createClient();

    emitOrderEvent(client, { orderId: "order-3", orderStatus: "Cancelled" });

    await expect(
      client.waitForOrderFill("order-3", { timeoutMs: 50 })
    ).resolves.toMatchObject({ orderStatus: "Cancelled", filled: false });
  });

  it("ignores non-final statuses and times out with OrderFillTimeoutError", async () => {
    const client = createClient();

    emitOrderEvent(client, { orderId: "order-4", orderStatus: "New" });

    await expect(
      client.waitForOrderFill("order-4", { timeoutMs: 20 })
    ).rejects.toBeInstanceOf(OrderFillTimeoutError);
  });

  it("uses an early event only once", async () => {
    const client = createClient();

    emitOrderEvent(client, { orderId: "order-5", orderStatus: "Filled" });
    await client.waitForOrderFill("order-5", { timeoutMs: 20 });

    await expect(
      client.waitForOrderFill("order-5", { timeoutMs: 20 })
    ).rejects.toBeInstanceOf(OrderFillTimeoutError);
  });
});
