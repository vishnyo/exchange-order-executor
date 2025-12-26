/**
 * Unit tests for OrderRetryManager
 */

import { OrderRetryManager } from "./order-retry.manager";
import type { IOrderOperations, IOrderStatusChecker } from "./queue.interfaces";
import type { QueuedRequest } from "./queue.types";
import { QueueStatus, OrderType, Action } from "../../core/types";

describe("OrderRetryManager", () => {
  let retryManager: OrderRetryManager;
  let mockOrderOperations: jest.Mocked<IOrderOperations>;
  let mockOrderStatusChecker: jest.Mocked<IOrderStatusChecker>;

  const config = {
    defaultRetryDelayMs: 100,
    defaultPriceOffset: 0.0001,
    successCode: 0,
  };

  beforeEach(() => {
    retryManager = new OrderRetryManager(config);

    mockOrderOperations = {
      placeOrder: jest.fn(),
      cancelOrder: jest.fn(),
      getCurrentPrice: jest.fn(),
      getInstrumentInfo: jest.fn(),
    };

    mockOrderStatusChecker = {
      checkOrderStatus: jest.fn(),
      checkOpenOrders: jest.fn(),
    };

    retryManager.setOrderOperations(mockOrderOperations);
    retryManager.setOrderStatusChecker(mockOrderStatusChecker);
  });

  describe("canRetryOrder", () => {
    it("should return true for limit orders with price and retry enabled", () => {
      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Completed,
        orderParams: {
          symbol: "BTCUSDT",
          action: Action.Buy,
          orderType: OrderType.Limit,
          quantity: 0.001,
          price: 50000,
          limitOrderRetry: { enabled: true },
        },
      };

      expect(retryManager.canRetryOrder(request)).toBe(true);
    });

    it("should return false for market orders", () => {
      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Completed,
        orderParams: {
          symbol: "BTCUSDT",
          action: Action.Buy,
          orderType: OrderType.Market,
          quantity: 0.001,
        },
      };

      expect(retryManager.canRetryOrder(request)).toBe(false);
    });

    it("should return false when retry is disabled", () => {
      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Completed,
        orderParams: {
          symbol: "BTCUSDT",
          action: Action.Buy,
          orderType: OrderType.Limit,
          quantity: 0.001,
          price: 50000,
          limitOrderRetry: { enabled: false },
        },
      };

      expect(retryManager.canRetryOrder(request)).toBe(false);
    });

    it("should return false when orderId is missing", () => {
      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Completed,
      };

      expect(retryManager.canRetryOrder(request)).toBe(false);
    });
  });

  describe("canRetryNow", () => {
    it("should return true if enough time has passed", () => {
      const orderId = "order1";
      // Simulate last retry was 200ms ago
      retryManager["lastRetryTime"].set(orderId, Date.now() - 200);

      expect(retryManager.canRetryNow(orderId, 100)).toBe(true);
    });

    it("should return false if not enough time has passed", () => {
      const orderId = "order1";
      // Simulate last retry was 50ms ago
      retryManager["lastRetryTime"].set(orderId, Date.now() - 50);

      expect(retryManager.canRetryNow(orderId, 100)).toBe(false);
    });

    it("should return true if never retried before", () => {
      const orderId = "order1";

      expect(retryManager.canRetryNow(orderId, 100)).toBe(true);
    });
  });

  describe("retryOrder", () => {
    const symbol = "BTCUSDT";
    const orderId = "order1";
    const orderParams = {
      symbol,
      action: Action.Buy,
      orderType: OrderType.Limit,
      quantity: 0.001,
      price: 50000,
      limitOrderRetry: { enabled: true, priceOffset: 0.0001 },
    };

    it("should retry order when not filled", async () => {
      mockOrderStatusChecker.checkOrderStatus.mockResolvedValue({
        success: true,
        filled: false,
      });
      mockOrderOperations.cancelOrder.mockResolvedValue({ success: true });
      mockOrderOperations.getCurrentPrice.mockResolvedValue(51000);
      mockOrderOperations.getInstrumentInfo.mockResolvedValue({
        tickSize: "1",
      });
      mockOrderOperations.placeOrder.mockResolvedValue({
        success: true,
        orderId: "order2",
      });

      const updateRequestCallback = jest.fn();
      const markFilledCallback = jest.fn();
      const markCanceledCallback = jest.fn();

      const result = await retryManager.retryOrder(
        symbol,
        orderId,
        orderParams,
        updateRequestCallback,
        markFilledCallback,
        markCanceledCallback
      );

      expect(result).toBe(false); // Not filled yet, but retry successful
      expect(mockOrderOperations.cancelOrder).toHaveBeenCalledWith(
        orderId,
        symbol
      );
      expect(mockOrderOperations.placeOrder).toHaveBeenCalled();
      expect(updateRequestCallback).toHaveBeenCalledWith("order2");
    });

    it("should not retry if order is already filled", async () => {
      mockOrderStatusChecker.checkOrderStatus.mockResolvedValue({
        success: true,
        filled: true,
      });

      const markFilledCallback = jest.fn();

      await retryManager.retryOrder(
        symbol,
        orderId,
        orderParams,
        jest.fn(),
        markFilledCallback,
        jest.fn()
      );

      expect(markFilledCallback).toHaveBeenCalledWith(symbol, orderId);
      expect(mockOrderOperations.placeOrder).not.toHaveBeenCalled();
    });

    it("should handle cancel failure gracefully", async () => {
      mockOrderStatusChecker.checkOrderStatus.mockResolvedValue({
        success: true,
        filled: false,
      });
      mockOrderOperations.cancelOrder.mockResolvedValue({
        success: false,
        error: "Cancel failed",
      });
      mockOrderOperations.getCurrentPrice.mockResolvedValue(51000);
      mockOrderOperations.getInstrumentInfo.mockResolvedValue({
        tickSize: "1",
      });
      mockOrderOperations.placeOrder.mockResolvedValue({
        success: true,
        orderId: "order2",
      });

      const result = await retryManager.retryOrder(
        symbol,
        orderId,
        orderParams,
        jest.fn(),
        jest.fn(),
        jest.fn()
      );

      // Should continue even if cancel fails
      expect(mockOrderOperations.placeOrder).toHaveBeenCalled();
      expect(result).toBe(false);
    });

    it("should return false if getCurrentPrice fails", async () => {
      mockOrderStatusChecker.checkOrderStatus.mockResolvedValue({
        success: true,
        filled: false,
      });
      mockOrderOperations.cancelOrder.mockResolvedValue({ success: true });
      mockOrderOperations.getCurrentPrice.mockResolvedValue(null);

      const result = await retryManager.retryOrder(
        symbol,
        orderId,
        orderParams,
        jest.fn(),
        jest.fn(),
        jest.fn()
      );

      expect(result).toBe(false);
      expect(mockOrderOperations.placeOrder).not.toHaveBeenCalled();
    });

    it("should prevent duplicate concurrent retries", async () => {
      mockOrderStatusChecker.checkOrderStatus.mockResolvedValue({
        success: true,
        filled: false,
      });
      mockOrderOperations.cancelOrder.mockResolvedValue({ success: true });
      mockOrderOperations.getCurrentPrice.mockResolvedValue(51000);
      mockOrderOperations.getInstrumentInfo.mockResolvedValue({
        tickSize: "1",
      });
      mockOrderOperations.placeOrder.mockImplementation(
        () =>
          new Promise<import("../../core/types").OrderResult>((resolve) =>
            setTimeout(() => resolve({ success: true, orderId: "order2" }), 100)
          )
      );

      // Start two concurrent retries
      const promise1 = retryManager.retryOrder(
        symbol,
        orderId,
        orderParams,
        jest.fn(),
        jest.fn(),
        jest.fn()
      );
      const promise2 = retryManager.retryOrder(
        symbol,
        orderId,
        orderParams,
        jest.fn(),
        jest.fn(),
        jest.fn()
      );

      await Promise.all([promise1, promise2]);

      // Cancel should only be called once (second retry should be skipped)
      expect(mockOrderOperations.cancelOrder).toHaveBeenCalledTimes(1);
    });
  });

  describe("clearRetryTracking", () => {
    it("should clear retry tracking for an order", () => {
      const orderId = "order1";
      retryManager["lastRetryTime"].set(orderId, Date.now());

      retryManager.clearRetryTracking(orderId);

      expect(retryManager["lastRetryTime"].has(orderId)).toBe(false);
    });
  });
});
