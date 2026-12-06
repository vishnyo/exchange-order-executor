import {
  placeValidOrder,
  cancelOrderRequest,
} from "src/services/request/request";
import { bybitWebsocketClient } from "src/index";
import { Order, OrderType } from "src/types";

jest.mock("src/index", () => ({
  bybitWebsocketClient: {
    submitOrder: jest.fn(),
    cancelOrder: jest.fn(),
  },
}));

jest.mock("src/services/logger/logger", () => ({
  logWithContext: jest.fn(),
}));

const client = jest.mocked(bybitWebsocketClient);

const order: Order = {
  symbol: "BTCUSDT.P",
  side: "Buy",
  orderType: OrderType.Limit,
  price: "65000",
  quantity: "0.019",
};

describe("placeValidOrder", () => {
  beforeEach(() => jest.clearAllMocks());

  it("does not call the exchange when the order is invalid", async () => {
    const result = await placeValidOrder({ ...order, quantity: "0" });

    expect(result).toEqual({ success: false });
    expect(client.submitOrder).not.toHaveBeenCalled();
  });

  it("submits the prepared order and returns the exchange result", async () => {
    const exchangeResult = {
      success: true,
      data: { orderId: "order-1", orderLinkId: "" },
    };
    client.submitOrder.mockResolvedValue(exchangeResult);

    const result = await placeValidOrder(order, true);

    expect(client.submitOrder).toHaveBeenCalledWith(
      {
        symbol: "BTCUSDT",
        side: "Buy",
        orderType: OrderType.Limit,
        price: "65000",
        quantity: "0.01",
      },
      true
    );
    expect(result).toBe(exchangeResult);
  });

  it("passes a failed exchange result through", async () => {
    client.submitOrder.mockResolvedValue({ success: false });

    await expect(placeValidOrder(order)).resolves.toEqual({ success: false });
  });
});

describe("cancelOrderRequest", () => {
  beforeEach(() => jest.clearAllMocks());

  it("cancels the order on the exchange", async () => {
    client.cancelOrder.mockResolvedValue({ success: true });

    await expect(cancelOrderRequest("order-1", "BTCUSDT")).resolves.toEqual({
      success: true,
    });
    expect(client.cancelOrder).toHaveBeenCalledWith("order-1", "BTCUSDT");
  });

  it("returns success: false instead of throwing when the exchange fails", async () => {
    client.cancelOrder.mockRejectedValue(new Error("network down"));

    await expect(cancelOrderRequest("order-1", "BTCUSDT")).resolves.toEqual({
      success: false,
    });
  });
});
