/**
 * Unit tests for Webhook Endpoint
 * Tests real-world scenarios that could potentially happen
 * 
 * These tests mock the webhook handler logic to test various scenarios
 * that could occur in production.
 */

import { WebhookValidationError, getErrorMessage } from "./webhook.validator";
import { errorCodeToStatusCode } from "../../utils/errorCodeToStatusCode";
import { Action, OrderType } from "../../core/types";
import type { WebhookPayload } from "../../core/types";

// Mock dependencies
jest.mock("./webhook.validator");
jest.mock("../../services/queue/queue.service");
jest.mock("../../infrastructure/logger/logger");

import { validateWebhook } from "./webhook.validator";
import { queueManager } from "../../services/queue/queue.service";

describe("Webhook Endpoint Handler Logic", () => {
  const mockValidateWebhook = validateWebhook as jest.MockedFunction<typeof validateWebhook>;
  const mockQueueOrderRequest = queueManager.queueOrderRequest as jest.MockedFunction<
    typeof queueManager.queueOrderRequest
  >;
  const mockHasPendingOrders = queueManager.hasPendingOrders as jest.MockedFunction<
    typeof queueManager.hasPendingOrders
  >;
  const mockWaitForPendingOrdersCleared = queueManager.waitForPendingOrdersCleared as jest.MockedFunction<
    typeof queueManager.waitForPendingOrdersCleared
  >;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.BYBIT_DEMO_TRADING = "true"; // Skip webhook secret validation in tests
  });

  // Helper function to simulate webhook endpoint handler
  async function handleWebhookRequest(payload: WebhookPayload): Promise<{
    status: number;
    body: any;
  }> {
    const mockReq = {
      body: payload,
      ip: "127.0.0.1",
    } as any;

    try {
      const validationResult = mockValidateWebhook(mockReq);

      if (!validationResult.valid) {
        const errorMessage = validationResult.webhookValidationError
          ? getErrorMessage(validationResult.webhookValidationError)
          : "Validation error";

        const statusCode = errorCodeToStatusCode(validationResult.webhookValidationError);

        return {
          status: statusCode,
          body: {
            errorMessage,
            webhookValidationError: validationResult.webhookValidationError,
            ip: mockReq.ip,
          },
        };
      }

      const { action, symbol } = validationResult.normalizedData!;

      // Simulate queueOrderRequest behavior (non-blocking)
      mockQueueOrderRequest(
        symbol,
        async () => {
          const hasPending = await mockHasPendingOrders(symbol, true);
          if (hasPending) {
            await mockWaitForPendingOrdersCleared(symbol, 30000);
          }
          return { status: 200, body: { status: "success" } };
        },
        action
      );

      return {
        status: 202,
        body: {
          status: "queued",
          message:
            "Order request queued and will be placed sequentially after previous orders are filled",
          symbol,
          action,
        },
      };
    } catch (error) {
      const err = error as { message?: string };
      return {
        status: 500,
        body: {
          status: "error",
          message: err.message || "Internal server error",
        },
      };
    }
  }

  describe("Successful Scenarios", () => {
    it("should accept and queue a valid Market Buy order", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT",
          quantity: 0.001,
          orderType: OrderType.Market,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body).toMatchObject({
        status: "queued",
        symbol: "BTCUSDT",
        action: "Buy",
      });
      expect(mockValidateWebhook).toHaveBeenCalled();
      expect(mockQueueOrderRequest).toHaveBeenCalledWith(
        "BTCUSDT",
        expect.any(Function),
        "Buy"
      );
    });

    it("should accept and queue a valid Limit Buy order with price", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Limit",
        price: 50000,
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT",
          quantity: 0.001,
          price: 50000,
          orderType: OrderType.Limit,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body).toMatchObject({
        status: "queued",
        symbol: "BTCUSDT",
        action: "Buy",
      });
    });

    it("should accept Limit Buy order with retry configuration", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "ETHUSDT",
        quantity: 0.1,
        orderType: "Limit",
        price: 3000,
        limitOrderRetry: {
          enabled: true,
          checkDelayMs: 5000,
          priceOffset: 0.0001,
        },
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "ETHUSDT",
          quantity: 0.1,
          price: 3000,
          orderType: OrderType.Limit,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body.status).toBe("queued");
    });

    it("should accept Market Sell order", async () => {
      const payload: WebhookPayload = {
        action: "Sell",
        symbol: "ETHUSDT",
        quantity: 0.1,
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Sell,
          symbol: "ETHUSDT",
          quantity: 0.1,
          orderType: OrderType.Market,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body).toMatchObject({
        status: "queued",
        symbol: "ETHUSDT",
        action: "Sell",
      });
    });

    it("should accept Close position request", async () => {
      const payload: WebhookPayload = {
        action: "close",
        symbol: "BTCUSDT",
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Close,
          symbol: "BTCUSDT",
          orderType: OrderType.Market,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body).toMatchObject({
        status: "queued",
        symbol: "BTCUSDT",
        action: "close",
      });
    });

    it("should handle order with stop loss and take profit", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Limit",
        price: 50000,
        stopLoss: 49000,
        takeProfit: 51000,
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT",
          quantity: 0.001,
          price: 50000,
          orderType: OrderType.Limit,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body.status).toBe("queued");
    });

    it("should wait for pending orders when they exist", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT",
          quantity: 0.001,
          orderType: OrderType.Market,
        },
      });

      // Simulate pending orders exist
      mockHasPendingOrders.mockResolvedValue(true);
      mockWaitForPendingOrdersCleared.mockResolvedValue(true);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body.status).toBe("queued");

      // Verify the handler was called with the waiting logic
      expect(mockQueueOrderRequest).toHaveBeenCalled();
      const handlerCall = mockQueueOrderRequest.mock.calls[0];
      expect(handlerCall[0]).toBe("BTCUSDT");
      expect(handlerCall[1]).toBeInstanceOf(Function);
      expect(handlerCall[2]).toBe("Buy");

      // Execute the handler to verify waiting logic
      const handler = handlerCall[1];
      await handler();
      expect(mockHasPendingOrders).toHaveBeenCalledWith("BTCUSDT", true);
      expect(mockWaitForPendingOrdersCleared).toHaveBeenCalledWith("BTCUSDT", 30000);
    });
  });

  describe("Validation Error Scenarios", () => {
    it("should reject request with missing body", async () => {
      mockValidateWebhook.mockReturnValue({
        valid: false,
        webhookValidationError: WebhookValidationError.NO_DATA,
      });

      const response = await handleWebhookRequest({});

      expect(response.status).toBe(400);
      expect(response.body).toHaveProperty("errorMessage");
      expect(response.body.webhookValidationError).toBe(WebhookValidationError.NO_DATA);
    });

    it("should reject request with invalid action", async () => {
      const payload = {
        action: "InvalidAction",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_ACTION,
      });

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(400);
      expect(response.body.webhookValidationError).toBe(WebhookValidationError.INVALID_ACTION);
      expect(mockQueueOrderRequest).not.toHaveBeenCalled();
    });

    it("should reject request with invalid symbol", async () => {
      const payload = {
        action: "Buy",
        symbol: "INVALID",
        quantity: 0.001,
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_SYMBOL,
      });

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(400);
      expect(response.body.webhookValidationError).toBe(WebhookValidationError.INVALID_SYMBOL);
    });

    it("should reject Limit order without price", async () => {
      const payload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Limit",
        // price is missing
      };

      mockValidateWebhook.mockReturnValue({
        valid: false,
        webhookValidationError: WebhookValidationError.MISSING_PRICE,
      });

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(400);
      expect(response.body.webhookValidationError).toBe(WebhookValidationError.MISSING_PRICE);
    });

    it("should reject request with invalid quantity", async () => {
      const payload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: -1, // Invalid negative quantity
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_QUANTITY,
      });

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(400);
      expect(response.body.webhookValidationError).toBe(WebhookValidationError.INVALID_QUANTITY);
    });

    it("should reject request with invalid order type", async () => {
      const payload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "InvalidType",
      };

      mockValidateWebhook.mockReturnValue({
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_ORDER_TYPE,
      });

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(400);
      expect(response.body.webhookValidationError).toBe(WebhookValidationError.INVALID_ORDER_TYPE);
    });

    it("should return 401 for invalid webhook secret", async () => {
      mockValidateWebhook.mockReturnValue({
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_SECRET,
      });

      const response = await handleWebhookRequest({});

      expect(response.status).toBe(401);
      expect(response.body.webhookValidationError).toBe(WebhookValidationError.INVALID_SECRET);
    });
  });

  describe("Edge Cases and Real-World Scenarios", () => {
    it("should handle rapid sequential orders for same symbol", async () => {
      const payload1: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Market",
      };

      const payload2: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.002,
        orderType: "Market",
      };

      mockValidateWebhook
        .mockReturnValueOnce({
          valid: true,
          normalizedData: {
            action: Action.Buy,
            symbol: "BTCUSDT",
            quantity: 0.001,
            orderType: OrderType.Market,
          },
        })
        .mockReturnValueOnce({
          valid: true,
          normalizedData: {
            action: Action.Buy,
            symbol: "BTCUSDT",
            quantity: 0.002,
            orderType: OrderType.Market,
          },
        });

      mockHasPendingOrders
        .mockResolvedValueOnce(false) // First order has no pending
        .mockResolvedValueOnce(true); // Second order sees first as pending

      mockWaitForPendingOrdersCleared.mockResolvedValue(true);

      const response1 = await handleWebhookRequest(payload1);
      const response2 = await handleWebhookRequest(payload2);

      expect(response1.status).toBe(202);
      expect(response2.status).toBe(202);
      expect(mockQueueOrderRequest).toHaveBeenCalledTimes(2);
    });

    it("should handle orders for different symbols concurrently", async () => {
      const payload1: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Market",
      };

      const payload2: WebhookPayload = {
        action: "Buy",
        symbol: "ETHUSDT",
        quantity: 0.1,
        orderType: "Market",
      };

      mockValidateWebhook
        .mockReturnValueOnce({
          valid: true,
          normalizedData: {
            action: Action.Buy,
            symbol: "BTCUSDT",
            quantity: 0.001,
            orderType: OrderType.Market,
          },
        })
        .mockReturnValueOnce({
          valid: true,
          normalizedData: {
            action: Action.Buy,
            symbol: "ETHUSDT",
            quantity: 0.1,
            orderType: OrderType.Market,
          },
        });

      mockHasPendingOrders.mockResolvedValue(false);

      const [response1, response2] = await Promise.all([
        handleWebhookRequest(payload1),
        handleWebhookRequest(payload2),
      ]);

      expect(response1.status).toBe(202);
      expect(response2.status).toBe(202);
      expect(response1.body.symbol).toBe("BTCUSDT");
      expect(response2.body.symbol).toBe("ETHUSDT");
      expect(mockQueueOrderRequest).toHaveBeenCalledTimes(2);
    });

    it("should handle timeout waiting for pending orders", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT",
          quantity: 0.001,
          orderType: OrderType.Market,
        },
      });

      mockHasPendingOrders.mockResolvedValue(true);
      mockWaitForPendingOrdersCleared.mockResolvedValue(false); // Timeout

      const response = await handleWebhookRequest(payload);

      // Should still queue the order even if timeout occurs
      expect(response.status).toBe(202);
      expect(response.body.status).toBe("queued");

      // Verify wait was attempted
      const handlerCall = mockQueueOrderRequest.mock.calls[0];
      const handler = handlerCall[1];
      await handler();
      expect(mockWaitForPendingOrdersCleared).toHaveBeenCalled();
    });

    it("should handle string quantity and price values", async () => {
      const payload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: "0.001", // String value
        orderType: "Limit",
        price: "50000", // String value
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT",
          quantity: 0.001, // Normalized to number
          price: 50000, // Normalized to number
          orderType: OrderType.Limit,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body.status).toBe("queued");
    });

    it("should handle symbol with .P suffix (perpetual)", async () => {
      const payload = {
        action: "Buy",
        symbol: "BTCUSDT.P", // Perpetual symbol
        quantity: 0.001,
        orderType: "Market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT", // Should be normalized (P suffix removed)
          quantity: 0.001,
          orderType: OrderType.Market,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body.symbol).toBe("BTCUSDT");
    });

    it("should handle server error during processing", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Market",
      };

      mockValidateWebhook.mockImplementation(() => {
        throw new Error("Unexpected server error");
      });

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(500);
      expect(response.body).toHaveProperty("status", "error");
      expect(response.body).toHaveProperty("message");
    });

    it("should handle case-insensitive action values", async () => {
      const payload = {
        action: "BUY", // Uppercase
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "market",
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy, // Normalized to enum
          symbol: "BTCUSDT",
          quantity: 0.001,
          orderType: OrderType.Market,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body.action).toBe("Buy");
    });

    it("should handle limit order with retry disabled", async () => {
      const payload: WebhookPayload = {
        action: "Buy",
        symbol: "BTCUSDT",
        quantity: 0.001,
        orderType: "Limit",
        price: 50000,
        limitOrderRetry: {
          enabled: false,
        },
      };

      mockValidateWebhook.mockReturnValue({
        valid: true,
        normalizedData: {
          action: Action.Buy,
          symbol: "BTCUSDT",
          quantity: 0.001,
          price: 50000,
          orderType: OrderType.Limit,
        },
      });

      mockHasPendingOrders.mockResolvedValue(false);

      const response = await handleWebhookRequest(payload);

      expect(response.status).toBe(202);
      expect(response.body.status).toBe("queued");
    });
  });
});
