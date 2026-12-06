import { symbolQueueCoordinator } from "src/services/requestsQueue/symbolQueueCoordinator";
import { processWebhookRequest } from "src/services/webhookProcessor/webhookProcessor";
import { WebhookPayload } from "src/types";

jest.mock("src/services/webhookProcessor/webhookProcessor", () => ({
  processWebhookRequest: jest.fn(),
}));

jest.mock("src/services/logger/logger", () => ({
  logWithContext: jest.fn(),
}));

const processMock = jest.mocked(processWebhookRequest);

function signal(symbol: string, side: "Buy" | "Sell" = "Buy"): WebhookPayload {
  return { webhookToken: "token", symbol, side, price: "100" };
}

/** A promise that the test resolves by hand */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

/** Let pending promises and setImmediate callbacks run */
function flush() {
  return new Promise((r) => setImmediate(r));
}

describe("symbolQueueCoordinator", () => {
  beforeEach(() => processMock.mockReset());

  it("puts BTCUSDT.P and BTCUSDT in one queue and processes them one after another", async () => {
    const first = deferred();
    const second = deferred();
    processMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const firstQueued = symbolQueueCoordinator.queue(signal("BTCUSDT.P"));
    const secondQueued = symbolQueueCoordinator.queue(
      signal("BTCUSDT", "Sell")
    );
    await flush();

    // The second signal waits while the first is still running
    expect(processMock).toHaveBeenCalledTimes(1);
    expect(processMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ symbol: "BTCUSDT", side: "Buy" })
    );

    first.resolve();
    await firstQueued;
    await flush();

    expect(processMock).toHaveBeenCalledTimes(2);
    expect(processMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ symbol: "BTCUSDT", side: "Sell" })
    );

    second.resolve();
    await secondQueued;
    await flush();
  });

  it("processes different symbols in parallel", async () => {
    const btc = deferred();
    const eth = deferred();
    processMock
      .mockReturnValueOnce(btc.promise)
      .mockReturnValueOnce(eth.promise);

    const btcQueued = symbolQueueCoordinator.queue(signal("BTCUSDT"));
    const ethQueued = symbolQueueCoordinator.queue(signal("ETHUSDT.P"));
    await flush();

    expect(processMock).toHaveBeenCalledTimes(2);

    btc.resolve();
    eth.resolve();
    await Promise.all([btcQueued, ethQueued]);
    await flush();
  });

  it("keeps processing the queue after a failed signal", async () => {
    processMock
      .mockRejectedValueOnce(new Error("exchange error"))
      .mockResolvedValueOnce(undefined);

    await symbolQueueCoordinator.queue(signal("SOLUSDT"));
    await symbolQueueCoordinator.queue(signal("SOLUSDT", "Sell"));
    await flush();

    expect(processMock).toHaveBeenCalledTimes(2);
  });
});
