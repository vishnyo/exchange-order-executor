/**
 * Unit tests for QueueProcessor
 */

import { QueueProcessor } from "./queue-processor";
import type { QueuedRequest } from "./queue.types";
import { QueueStatus } from "../../core/types";

describe("QueueProcessor", () => {
  let processor: QueueProcessor;
  const config = {
    requestTimeoutMs: 1000,
    queueMaxAgeMs: 5000,
  };

  beforeEach(() => {
    processor = new QueueProcessor(config);
  });

  describe("enqueue", () => {
    it("should add a request to the queue", () => {
      const symbol = "BTCUSDT";
      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn().mockResolvedValue("result"),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };

      processor.enqueue(symbol, request);
      const queue = processor.getQueue(symbol);

      expect(queue).toHaveLength(1);
      expect(queue[0]).toBe(request);
    });

    it("should add multiple requests to the same symbol queue", () => {
      const symbol = "BTCUSDT";
      const request1: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn().mockResolvedValue("result1"),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };
      const request2: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn().mockResolvedValue("result2"),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };

      processor.enqueue(symbol, request1);
      processor.enqueue(symbol, request2);
      const queue = processor.getQueue(symbol);

      expect(queue).toHaveLength(2);
    });
  });

  describe("processNext", () => {
    it("should process pending requests in order", async () => {
      const symbol = "BTCUSDT";
      const handler1 = jest.fn().mockResolvedValue("result1");
      const handler2 = jest.fn().mockResolvedValue("result2");
      const resolve1 = jest.fn();
      const resolve2 = jest.fn();

      const request1: QueuedRequest = {
        resolve: resolve1,
        reject: jest.fn(),
        handler: handler1,
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };
      const request2: QueuedRequest = {
        resolve: resolve2,
        reject: jest.fn(),
        handler: handler2,
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };

      processor.enqueue(symbol, request1);
      processor.enqueue(symbol, request2);

      await processor.processNext(symbol);
      await new Promise((resolve) => setTimeout(resolve, 100)); // Wait for async processing

      expect(handler1).toHaveBeenCalled();
      expect(request1.status).toBe(QueueStatus.Completed);
      expect(resolve1).toHaveBeenCalledWith("result1");
    });

    it("should not process if already processing", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn(
        () => new Promise((resolve) => setTimeout(resolve, 100))
      );

      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler,
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };

      processor.enqueue(symbol, request);

      // Start processing
      const promise1 = processor.processNext(symbol);
      // Try to process again (should be ignored)
      const promise2 = processor.processNext(symbol);

      await Promise.all([promise1, promise2]);

      // Handler should only be called once
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it("should mark request as failed on error", async () => {
      const symbol = "BTCUSDT";
      const error = new Error("Test error");
      const handler = jest.fn().mockRejectedValue(error);
      const reject = jest.fn();

      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject,
        handler,
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };

      processor.enqueue(symbol, request);

      await processor.processNext(symbol);
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(request.status).toBe(QueueStatus.Failed);
      expect(reject).toHaveBeenCalledWith(error);
    });

    it("should handle timeout", async () => {
      const symbol = "BTCUSDT";
      const handler = jest.fn(
        () => new Promise((resolve) => setTimeout(resolve, 2000))
      );
      const reject = jest.fn();

      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject,
        handler,
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };

      processor.enqueue(symbol, request);

      await processor.processNext(symbol);
      await new Promise((resolve) => setTimeout(resolve, 1100)); // Wait for timeout

      expect(request.status).toBe(QueueStatus.Failed);
      expect(reject).toHaveBeenCalled();
    });
  });

  describe("findRequest", () => {
    it("should find a request by predicate", () => {
      const symbol = "BTCUSDT";
      const request1: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
        orderId: "order1",
      };
      const request2: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
        orderId: "order2",
      };

      processor.enqueue(symbol, request1);
      processor.enqueue(symbol, request2);

      const found = processor.findRequest(
        symbol,
        (req) => req.orderId === "order2"
      );

      expect(found).toBe(request2);
    });

    it("should return undefined if not found", () => {
      const symbol = "BTCUSDT";
      const found = processor.findRequest(
        symbol,
        (req) => req.orderId === "nonexistent"
      );

      expect(found).toBeUndefined();
    });
  });

  describe("updateRequest", () => {
    it("should update a request", () => {
      const symbol = "BTCUSDT";
      const request: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      };

      processor.enqueue(symbol, request);

      const updated = processor.updateRequest(
        symbol,
        (req) => req.status === QueueStatus.Pending,
        (req) => {
          req.orderId = "newOrderId";
        }
      );

      expect(updated).toBe(true);
      expect(request.orderId).toBe("newOrderId");
    });

    it("should return false if request not found", () => {
      const symbol = "BTCUSDT";
      const updated = processor.updateRequest(
        symbol,
        (req) => req.orderId === "nonexistent",
        (req) => {
          req.orderId = "newOrderId";
        }
      );

      expect(updated).toBe(false);
    });
  });

  describe("cleanupOldRequests", () => {
    it("should remove old completed requests", () => {
      const symbol = "BTCUSDT";
      const oldRequest: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now() - 10000, // 10 seconds ago
        status: QueueStatus.Completed,
      };
      const recentRequest: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Completed,
      };

      processor.enqueue(symbol, oldRequest);
      processor.enqueue(symbol, recentRequest);

      processor.cleanupOldRequests(symbol);
      const queue = processor.getQueue(symbol);

      expect(queue).toHaveLength(1);
      expect(queue[0]).toBe(recentRequest);
    });

    it("should keep pending and processing requests", () => {
      const symbol = "BTCUSDT";
      const pendingRequest: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now() - 10000,
        status: QueueStatus.Pending,
      };
      const processingRequest: QueuedRequest = {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now() - 10000,
        status: QueueStatus.Processing,
      };

      processor.enqueue(symbol, pendingRequest);
      processor.enqueue(symbol, processingRequest);

      processor.cleanupOldRequests(symbol);
      const queue = processor.getQueue(symbol);

      expect(queue).toHaveLength(2);
    });
  });

  describe("getQueueStatus", () => {
    it("should return correct queue status", () => {
      const symbol = "BTCUSDT";
      processor.enqueue(symbol, {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      });
      processor.enqueue(symbol, {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Completed,
      });
      processor.enqueue(symbol, {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Failed,
      });

      const status = processor.getQueueStatus(symbol);

      expect(status.total).toBe(3);
      expect(status.pending).toBe(1);
      expect(status.completed).toBe(1);
      expect(status.failed).toBe(1);
      expect(status.processing).toBe(0);
    });
  });

  describe("getAllSymbols", () => {
    it("should return all symbols with queues", () => {
      processor.enqueue("BTCUSDT", {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      });
      processor.enqueue("ETHUSDT", {
        resolve: jest.fn(),
        reject: jest.fn(),
        handler: jest.fn(),
        timestamp: Date.now(),
        status: QueueStatus.Pending,
      });

      const symbols = processor.getAllSymbols();

      expect(symbols).toHaveLength(2);
      expect(symbols).toContain("BTCUSDT");
      expect(symbols).toContain("ETHUSDT");
    });
  });
});
