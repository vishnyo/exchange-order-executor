/**
 * Unit tests for QueueService (QueueManager)
 */

import { QueueManager } from "./queue.service";
import type { QueuedRequest } from "./queue.types";
import { QueueStatus, OrderSide, OrderType } from "../../core/types";
import type { IOrderStatusChecker, IOrderOperations } from "./queue.interfaces";
import {
  OrderStatusCheckerAdapter,
  OrderOperationsAdapter,
} from "./queue.adapters";

describe("QueueManager", () => {
  let queueManager: QueueManager;
  let mockCheckOrderStatus: jest.Mock;
  let mockCheckOpenOrders: jest.Mock;
  let mockPlaceOrder: jest.Mock;
  let mockCancelOrder: jest.Mock;
  let mockGetCurrentPrice: jest.Mock;
  let mockGetInstrumentInfo: jest.Mock;

  beforeEach(() => {
    queueManager = new QueueManager({
      requestTimeoutMs: 1000,
      queueCleanupIntervalMs: 10000,
      queueMaxAgeMs: 5000,
      orderCompletionCheckIntervalMs: 1000,
      orderCompletionMaxWaitMs: 5000,
      defaultRetryDelayMs: 100,
      defaultPriceOffset: 0.0001,
      maxRetryAttempts: 3,
      successCode: 0,
    });

    mockCheckOrderStatus = jest.fn();
    mockCheckOpenOrders = jest.fn();
    mockPlaceOrder = jest.fn();
    mockCancelOrder = jest.fn();
    mockGetCurrentPrice = jest.fn();
    mockGetInstrumentInfo = jest.fn();

    const orderStatusChecker = new OrderStatusCheckerAdapter(
      mockCheckOrderStatus,
      mockCheckOpenOrders
    );
    queueManager.setOrderStatusChecker(orderStatusChecker);

    const orderOperations = new OrderOperationsAdapter(
      mockPlaceOrder,
      mockCancelOrder,
      mockGetCurrentPrice,
      mockGetInstrumentInfo
    );
    queueManager.setOrderOperations(orderOperations);
  });

  afterEach(() => {
    queueManager.stop();
  });

  describe("queueOrderRequest", () => {
    it("should queue an order request", () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn().mockResolvedValue("result");

      queueManager.queueOrderRequest(symbol, handler, "buy");

      const status = queueManager.getQueueStatus(symbol);
      expect(status.total).toBe(1);
      // Status may change immediately due to async processing, so just check total
    });

    it("should process queued requests", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn().mockResolvedValue("result");

      queueManager.queueOrderRequest(symbol, handler, "buy");
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(handler).toHaveBeenCalled();
    });
  });

  describe("processSymbolRequest", () => {
    it("should process requests and return result", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn().mockResolvedValue("result");

      const promise = queueManager.processSymbolRequest(symbol, handler, "buy");
      const result = await promise;

      expect(result).toBe("result");
      expect(handler).toHaveBeenCalled();
    });

    it("should reject on error", async () => {
      const symbol = "BTCUSDT";
      const error = new Error("Test error");
      const handler = jest.fn().mockRejectedValue(error);

      const promise = queueManager.processSymbolRequest(symbol, handler, "buy");

      await expect(promise).rejects.toThrow("Test error");
    });
  });

  describe("trackOrder", () => {
    it("should track an order in the queue", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn().mockResolvedValue({ orderId: "order1" });

      // Use processSymbolRequest to ensure order is in processing state
      const processPromise = queueManager.processSymbolRequest(
        symbol,
        handler,
        "buy"
      );
      
      // Wait a bit for processing to start
      await new Promise((resolve) => setTimeout(resolve, 50));

      queueManager.trackOrder(
        symbol,
        "buy",
        "order1",
        OrderSide.Buy,
        {
          symbol,
          side: OrderSide.Buy,
          orderType: OrderType.Market,
          quantity: 0.001,
        }
      );

      const status = queueManager.getQueueStatus(symbol);
      expect(status.total).toBeGreaterThanOrEqual(1);
      
      await processPromise;
    });
  });

  describe("markOrderFilled", () => {
    it("should mark an order as filled", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn().mockResolvedValue({ orderId: "order1" });

      // Use processSymbolRequest to ensure order is in processing state when we track it
      const processPromise = queueManager.processSymbolRequest(
        symbol,
        handler,
        "buy"
      );
      
      // Wait a bit for processing to start
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Track order (simulates order placement during processing)
      queueManager.trackOrder(
        symbol,
        "buy",
        "order1",
        OrderSide.Buy,
        {
          symbol,
          side: OrderSide.Buy,
          orderType: OrderType.Market,
          quantity: 0.001,
        }
      );

      // Mark as filled
      queueManager.markOrderFilled(symbol, "order1");
      
      // Verify it's marked as filled
      expect(queueManager.isOrderFilled(symbol, "order1")).toBe(true);
      
      await processPromise;
    });
  });

  describe("markOrderCanceled", () => {
    it("should mark an order as canceled", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn().mockResolvedValue({ orderId: "order1" });

      // Use processSymbolRequest to ensure order is in processing state
      const processPromise = queueManager.processSymbolRequest(
        symbol,
        handler,
        "buy"
      );
      
      // Wait a bit for processing to start
      await new Promise((resolve) => setTimeout(resolve, 50));

      queueManager.trackOrder(
        symbol,
        "buy",
        "order1",
        OrderSide.Buy,
        {
          symbol,
          side: OrderSide.Buy,
          orderType: OrderType.Market,
          quantity: 0.001,
        }
      );

      queueManager.markOrderCanceled(symbol, "order1");

      expect(queueManager.isOrderFilled(symbol, "order1")).toBe(true);
      
      await processPromise;
    });
  });

  describe("isOrderFilled", () => {
    it("should return false for untracked orders", () => {
      expect(queueManager.isOrderFilled("BTCUSDT", "nonexistent")).toBe(false);
    });

    it("should return true for filled orders", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn().mockResolvedValue({ orderId: "order1" });

      // Use processSymbolRequest to ensure order is in processing state
      const processPromise = queueManager.processSymbolRequest(
        symbol,
        handler,
        "buy"
      );
      
      // Wait a bit for processing to start
      await new Promise((resolve) => setTimeout(resolve, 50));

      queueManager.trackOrder(
        symbol,
        "buy",
        "order1",
        OrderSide.Buy,
        {
          symbol,
          side: OrderSide.Buy,
          orderType: OrderType.Market,
          quantity: 0.001,
        }
      );

      queueManager.markOrderFilled(symbol, "order1");
      expect(queueManager.isOrderFilled(symbol, "order1")).toBe(true);
      
      await processPromise;
    });
  });

  describe("hasPendingOrders", () => {
    it("should return false when no pending orders", async () => {
      mockCheckOpenOrders.mockResolvedValue({
        retCode: 0,
        result: { list: [] },
      });

      const hasPending = await queueManager.hasPendingOrders("BTCUSDT");
      expect(hasPending).toBe(false);
    });

    it("should return true when there are open orders from API", async () => {
      mockCheckOpenOrders.mockResolvedValue({
        retCode: 0,
        result: { list: [{ orderId: "order1" }] },
      });

      const hasPending = await queueManager.hasPendingOrders("BTCUSDT");
      expect(hasPending).toBe(true);
    });
  });

  describe("getQueueStatus", () => {
    it("should return queue status for a symbol", () => {
      const symbol = "BTCUSDT";
      queueManager.queueOrderRequest(symbol, jest.fn(), "buy");

      const status = queueManager.getQueueStatus(symbol);

      expect(status.total).toBeGreaterThanOrEqual(1);
      expect(status.pending).toBeGreaterThanOrEqual(0);
    });

    it("should return empty status for unknown symbol", () => {
      const status = queueManager.getQueueStatus("UNKNOWN");

      expect(status.total).toBe(0);
      expect(status.pending).toBe(0);
      expect(status.processing).toBe(0);
      expect(status.completed).toBe(0);
      expect(status.failed).toBe(0);
    });
  });
});

