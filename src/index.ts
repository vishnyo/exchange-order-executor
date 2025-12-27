import express, { Request, Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { BybitClient } from "./clients/bybit-rest/bybit.rest.client";
import { OrderService } from "./services/order/order.service";
import { WebSocketService } from "./clients/bybit-websocket/bybit.websocket.client";
import { LimitOrderExecutor } from "./services/order/limit-order-executor";
import {
  orderEventBus,
  OrderLifecycleEvent,
} from "./services/order/order-events";
import { orderStateMachine } from "./services/order/order-state-machine";
import {
  placeOrderRequest,
  closePositionRequest,
  checkOrderStatusRequest,
} from "./services/request/request.service";
import {
  validateWebhook,
  getErrorMessage,
} from "./api/webhook/webhook.validator";
import type {
  WebhookPayload,
  SimpleError,
  PlaceOrderParams,
} from "./core/types";
import { OrderType, Action, TradingMode } from "./core/types";
import { LogLevel } from "./infrastructure/logger/logger.types";
import { setupSwagger } from "./api/swagger";
import { logger, logWithContext } from "./infrastructure/logger/logger";
import { loadEnvironment } from "./utils/envLoader";
import { setupNodeProcessHandlers } from "./utils/nodeProcessHandlers";
import { errorCodeToStatusCode } from "./utils/errorCodeToStatusCode";
import {
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_PRICE_OFFSET,
  PENDING_ORDER_CHECK_TIMEOUT_MS,
  WAIT_FOR_ORDER_COMPLETION,
  EXPRESS_BODY_PARSER_LIMIT,
  DEFAULT_PORT,
} from "./core/constants";
import { queueManager } from "./services/queue/queue.service";
import {
  OrderStatusCheckerAdapter,
  OrderOperationsAdapter,
} from "./services/queue/queue.adapters";
import { idempotencyManager } from "./services/order/idempotency-manager";

loadEnvironment();

const app = express();

app.use(helmet());

app.use(express.json({ limit: EXPRESS_BODY_PARSER_LIMIT }));

const webhookRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX_REQUESTS,
  message: {
    error: "Too many requests, please try again later",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

setupSwagger(app);

const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

const apiKey = process.env.BYBIT_API_KEY || "";
const apiSecret = process.env.BYBIT_API_SECRET || "";

const bybitClient = new BybitClient({
  apiKey,
  apiSecret,
  demoTrading: isDemoTrading,
});

const orderService = new OrderService(bybitClient);

// Create request service config
const requestServiceConfig = {
  bybitClient,
  orderService,
};

const PORT = parseInt(process.env.PORT || String(DEFAULT_PORT), 10);

// Configure queue manager with order status checkers (using adapter for function-based API)
const orderStatusChecker = new OrderStatusCheckerAdapter(
  async (orderId: string, symbol: string, orderType?: OrderType) => {
    return await checkOrderStatusRequest(
      requestServiceConfig,
      orderId,
      symbol,
      orderType
    );
  },
  async (symbol: string) => {
    return await bybitClient.getOpenOrders(symbol);
  }
);
queueManager.setOrderStatusChecker(orderStatusChecker);

// Configure queue manager with order operations for retry logic (using adapter for function-based API)
const orderOperations = new OrderOperationsAdapter(
  async (params: PlaceOrderParams) => {
    return await placeOrderRequest(requestServiceConfig, params);
  },
  async (orderId: string, symbol: string) => {
    return await bybitClient.cancelOrder(orderId, symbol);
  },
  async (symbol: string) => {
    return await bybitClient.getCurrentPrice(symbol);
  },
  async (symbol: string) => {
    return await bybitClient.getInstrumentInfo(symbol);
  }
);
queueManager.setOrderOperations(orderOperations);

// Configure bybit client to check queue manager for order fill status
// This prevents unnecessary REST API calls when WebSocket has already confirmed the order is filled
bybitClient.setOrderFilledChecker((symbol: string, orderId: string) => {
  return queueManager.isOrderFilled(symbol, orderId);
});

// Initialize WebSocket service for real-time order updates
const wsService = new WebSocketService({
  apiKey,
  apiSecret,
  demoTrading: isDemoTrading,
});

setupNodeProcessHandlers({
  onShutdown: async () => {
    await wsService.disconnect();
  },
});

// Initialize LimitOrderExecutor (Event-Driven, Single-Writer)
const limitOrderExecutor = new LimitOrderExecutor(bybitClient, orderService);

// Setup event handlers for order lifecycle events
orderEventBus.onAllLifecycleEvents((event, data) => {
  logWithContext(LogLevel.Debug, "Order lifecycle event", {
    event,
    orderId: data.orderId,
    clientOrderId: data.clientOrderId,
    symbol: data.symbol,
    state: data.state,
  });

  // Update queue manager when orders are filled/canceled
  if (event === OrderLifecycleEvent.ORDER_FILLED) {
    queueManager.markOrderFilled(data.symbol, data.orderId, data.filledPrice);
    // Очистить таймаут перед удалением из state machine
    limitOrderExecutor.clearTimeoutForOrder(data.orderId);
    // Очистить ордер из state machine сразу после заполнения
    orderStateMachine.removeOrder(data.orderId);
    if (data.clientOrderId && data.clientOrderId !== data.orderId) {
      orderStateMachine.removeOrder(data.clientOrderId);
    }

    // Log order filled with number for visibility
    logWithContext(LogLevel.Info, "✅ Order filled", {
      symbol: data.symbol,
      orderId: data.orderId,
      filledPrice: data.filledPrice?.toFixed(2),
      note: "Check queue logs for order number",
    });
  } else if (event === OrderLifecycleEvent.ORDER_CANCELED) {
    queueManager.markOrderCanceled(data.symbol, data.orderId);
    // Очистить таймаут перед удалением из state machine
    limitOrderExecutor.clearTimeoutForOrder(data.orderId);
    // Очистить ордер из state machine сразу после отмены
    orderStateMachine.removeOrder(data.orderId);
  } else if (event === OrderLifecycleEvent.ORDER_REJECTED) {
    // Очистить таймаут перед удалением из state machine
    limitOrderExecutor.clearTimeoutForOrder(data.orderId);
    // Очистить ордер из state machine сразу после отклонения
    orderStateMachine.removeOrder(data.orderId);
  } else if (event === OrderLifecycleEvent.ORDER_FAILED) {
    // Очистить таймаут перед удалением из state machine
    limitOrderExecutor.clearTimeoutForOrder(data.orderId);
    // Очистить ордер из state machine сразу после ошибки
    orderStateMachine.removeOrder(data.orderId);
  }
});

// Connect WebSocket (non-blocking)
wsService.connect().catch((error: unknown) => {
  logWithContext(
    LogLevel.Warn,
    "WebSocket connection failed, will use REST API polling",
    {
      error: error instanceof Error ? error.message : String(error),
      note: "System will fall back to REST API polling for order status",
    }
  );
});

app.post(
  "/webhook",
  webhookRateLimiter,
  async (req: Request, res: Response) => {
    try {
      logWithContext(LogLevel.Debug, "Received webhook request");

      const validationResult = validateWebhook(req);
      if (!validationResult.valid) {
        const errorMessage = getErrorMessage(
          validationResult.webhookValidationError!
        );

        const toSend = {
          errorMessage,
          webhookValidationError: validationResult.webhookValidationError,
          ip: req.ip,
        };

        logWithContext(LogLevel.Error, "Webhook validation failed", toSend);

        const statusCode = errorCodeToStatusCode(
          validationResult.webhookValidationError
        );

        return res.status(statusCode).json(toSend);
      }

      // Webhook deduplication: Check if same webhook was already processed
      const crypto = await import("crypto");
      const payloadString = JSON.stringify(req.body);
      const payloadHash = crypto
        .createHash("sha256")
        .update(payloadString)
        .digest("hex");

      // const webhookDedup = idempotencyManager.isDuplicateWebhook(payloadHash);
      // if (webhookDedup.isDuplicate) {
      //   logWithContext(LogLevel.Warn, "Duplicate webhook request rejected", {
      //     payloadHash,
      //     existingClientOrderId: webhookDedup.existingClientOrderId,
      //     ip: req.ip,
      //   });

      //   return res.status(409).json({
      //     status: "duplicate",
      //     message: "This webhook was already processed",
      //     existingClientOrderId: webhookDedup.existingClientOrderId,
      //   });
      // }

      const { action, symbol } = validationResult.normalizedData!;

      queueManager.queueOrderRequest(
        symbol,
        async () => {
          // Wait for pending orders to be filled before placing the next order
          // This ensures orders are placed sequentially: only place next order after previous one is filled
          // Skip API check for faster response when order was just filled (optimization)
          const hasPendingOrders = await queueManager.hasPendingOrders(
            symbol,
            true
          );
          if (hasPendingOrders) {
            logWithContext(
              LogLevel.Info,
              "Pending orders found, waiting for them to be filled before placing new order",
              {
                symbol,
                action,
                note: "Next order will be placed only after previous order is filled",
              }
            );

            // Wait for pending orders to be filled (with timeout)
            // This will block until previous orders are filled, then proceed to place this order
            const pendingCleared =
              await queueManager.waitForPendingOrdersCleared(
                symbol,
                PENDING_ORDER_CHECK_TIMEOUT_MS
              );

            if (!pendingCleared) {
              logWithContext(
                LogLevel.Warn,
                "Timeout waiting for pending orders to be filled",
                {
                  symbol,
                  action,
                  timeout: PENDING_ORDER_CHECK_TIMEOUT_MS,
                  note: "Previous order not filled within timeout, but proceeding to place order anyway",
                }
              );
              // Continue anyway - don't reject, just log warning
            } else {
              logWithContext(
                LogLevel.Info,
                "Pending orders filled, proceeding to place new order",
                {
                  symbol,
                  action,
                }
              );
            }
          }

          // Check for existing positions (important for manual positions or positions from previous orders)
          // This helps prevent unintended position doubling or conflicts
          try {
            const positions = await bybitClient.getPositions(symbol);
            const positionsResult = positions as {
              retCode?: number;
              result?: { list?: Array<{ side?: string; size?: string }> };
            };
            if (
              positionsResult.retCode === 0 &&
              positionsResult.result?.list &&
              positionsResult.result.list.length > 0
            ) {
              const position = positionsResult.result.list[0];
              const positionSize = parseFloat(position.size || "0");
              if (positionSize > 0) {
                const positionSide = position.side || "Unknown";
                logWithContext(
                  LogLevel.Warn,
                  "Existing position detected before placing order",
                  {
                    symbol,
                    webhookAction: action,
                    existingPositionSide: positionSide,
                    existingPositionSize: positionSize.toFixed(8),
                    note:
                      action === Action.Buy && positionSide === "Buy"
                        ? "This will ADD to your LONG position"
                        : action === Action.Sell && positionSide === "Sell"
                          ? "This will ADD to your SHORT position"
                          : action === Action.Buy && positionSide === "Sell"
                            ? "This will REDUCE or CLOSE your SHORT position"
                            : action === Action.Sell && positionSide === "Buy"
                              ? "This will REDUCE or CLOSE your LONG position"
                              : "Position impact depends on order quantity",
                  }
                );
              }
            }
          } catch (error) {
            logWithContext(
              LogLevel.Debug,
              "Could not check existing positions (non-critical)",
              {
                symbol,
                error: error instanceof Error ? error.message : String(error),
                note: "Proceeding with order placement",
              }
            );
            // Non-critical error - continue with order placement
          }

          // Process the webhook request (place the order)
          // All validations are already done, use normalized data
          const webhookResult = await processWebhookRequest(
            req.body as WebhookPayload,
            validationResult.normalizedData!
          );

          // Order tracking is already handled in processWebhookRequest
          // when orders are placed, so no need to update here

          return webhookResult;
        },
        action
      );

      return res.status(202).json({
        status: "queued",
        message:
          "Order request queued and will be placed sequentially after previous orders are filled",
        symbol,
        action,
      });
    } catch (error) {
      const err = error as SimpleError;
      logWithContext(LogLevel.Error, "Error processing webhook", {
        error: err.message,
        stack: err instanceof Error ? err.stack : undefined,
        ip: req.ip,
      });
      return res.status(500).json({
        status: "error",
        message: err.message || "Internal server error",
      });
    }
  }
);

async function processWebhookRequest(
  data: WebhookPayload,
  normalized: {
    action: Action;
    symbol: string;
    quantity?: number;
    price?: number;
    orderType: OrderType;
  }
): Promise<{ status: number; body: unknown }> {
  // All validations are already done in validateWebhook
  // Use normalized values
  const { action, symbol, quantity, price, orderType } = normalized;

  try {
    // Execute trade based on action
    let result;

    if (action === Action.Buy) {
      // Quantity is required for buy/sell actions
      if (quantity === undefined) {
        logWithContext(LogLevel.Warn, "Missing quantity for buy action", {
          symbol,
        });
        return {
          status: 400,
          body: {
            error: "Missing required field: quantity",
            required: ["action", "symbol", "quantity"],
          },
        };
      }
      // Validate price for Limit orders
      if (orderType === "Limit" && price === undefined) {
        return {
          status: 400,
          body: {
            error: "price is required for Limit orders",
            required: ["action", "symbol", "quantity", "price"],
          },
        };
      }
      const limitOrderRetry = data.limitOrderRetry
        ? {
            enabled:
              data.limitOrderRetry.enabled !== undefined
                ? data.limitOrderRetry.enabled
                : true,
            checkDelayMs:
              data.limitOrderRetry.checkDelayMs || DEFAULT_RETRY_DELAY_MS,
            priceOffset:
              data.limitOrderRetry.priceOffset || DEFAULT_PRICE_OFFSET,
          }
        : undefined;

      // For limit orders, get current market price and adjust order price based on it
      let finalPrice = price;
      if (orderType === OrderType.Limit && price !== undefined) {
        try {
          const currentPrice = await bybitClient.getCurrentPrice(symbol);
          if (currentPrice && currentPrice > 0) {
            // Use current market price instead of webhook price
            // This ensures orders are placed at current market conditions
            logWithContext(
              LogLevel.Info,
              "Using current market price for limit order",
              {
                symbol,
                webhookPrice: price,
                currentMarketPrice: currentPrice.toFixed(2),
                note: "Order price adjusted based on current market price",
              }
            );
            finalPrice = currentPrice;
          }
        } catch (error) {
          logWithContext(
            LogLevel.Warn,
            "Failed to get current price, using webhook price",
            {
              symbol,
              error: error instanceof Error ? error.message : String(error),
            }
          );
          // Fallback to webhook price if current price fetch fails
          finalPrice = price;
        }
      }

      result = await placeOrderRequest(requestServiceConfig, {
        symbol,
        action: Action.Buy,
        orderType,
        quantity,
        price: orderType === OrderType.Limit ? finalPrice : undefined,
        stopLoss: data.stopLoss,
        takeProfit: data.takeProfit,
        limitOrderRetry,
      });

      // Track order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        queueManager.trackOrder(symbol, action, result.orderId, Action.Buy, {
          symbol,
          action: Action.Buy,
          orderType,
          quantity,
          price: orderType === OrderType.Limit ? finalPrice : undefined,
          stopLoss: data.stopLoss,
          takeProfit: data.takeProfit,
          limitOrderRetry,
        });

        // For Market orders, wait for them to fill before returning
        // IMPORTANT: Do NOT remove from pending here - let the next order check see it first
        // This ensures the next order in queue will see it as pending and wait
        if (WAIT_FOR_ORDER_COMPLETION && orderType === "Market") {
          // Market orders should fill quickly, check immediately and wait if needed
          let attempts = 0;
          const maxAttempts = 10; // Check up to 10 times (10 seconds max)
          while (attempts < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            const orderStatus = await checkOrderStatusRequest(
              requestServiceConfig,
              result.orderId,
              symbol,
              orderType
            );
            if (orderStatus.filled) {
              // Don't remove from pending yet - let the next order check see it first
              // It will be removed when the next order checks for pending orders
              logWithContext(
                LogLevel.Info,
                "Buy order completed (keeping in pending for next order check)",
                {
                  symbol,
                  orderId: result.orderId,
                  attempts: attempts + 1,
                  note: "Order will be removed when next order checks for pending orders",
                }
              );
              break;
            }
            attempts++;
          }
          if (attempts >= maxAttempts) {
            logWithContext(
              LogLevel.Warn,
              "Market order not filled after multiple checks",
              {
                symbol,
                orderId: result.orderId,
                note: "Order remains tracked as pending",
              }
            );
          }
        } else if (orderType === OrderType.Limit) {
          // Limit orders - track as pending, will be checked by pending order system
          logWithContext(
            LogLevel.Info,
            "Limit buy order placed, tracking as pending",
            {
              symbol,
              orderId: result.orderId,
            }
          );
        }
      }
    } else if (action === Action.Sell) {
      // Quantity is required for buy/sell actions
      if (quantity === undefined) {
        logWithContext(LogLevel.Warn, "Missing quantity for sell action", {
          symbol,
        });
        return {
          status: 400,
          body: {
            error: "Missing required field: quantity",
            required: ["action", "symbol", "quantity"],
          },
        };
      }
      // Validate price for Limit orders
      if (orderType === OrderType.Limit && price === undefined) {
        return {
          status: 400,
          body: {
            error: "price is required for Limit orders",
            required: ["action", "symbol", "quantity", "price"],
          },
        };
      }
      const limitOrderRetry = data.limitOrderRetry
        ? {
            enabled:
              data.limitOrderRetry.enabled !== undefined
                ? data.limitOrderRetry.enabled
                : true,
            checkDelayMs:
              data.limitOrderRetry.checkDelayMs || DEFAULT_RETRY_DELAY_MS,
            priceOffset:
              data.limitOrderRetry.priceOffset || DEFAULT_PRICE_OFFSET,
          }
        : undefined;

      // For limit orders, get current market price and adjust order price based on it
      let finalPrice = price;
      if (orderType === OrderType.Limit && price !== undefined) {
        try {
          const currentPrice = await bybitClient.getCurrentPrice(symbol);
          if (currentPrice && currentPrice > 0) {
            // Use current market price instead of webhook price
            // This ensures orders are placed at current market conditions
            logWithContext(
              LogLevel.Info,
              "Using current market price for limit order",
              {
                symbol,
                webhookPrice: price,
                currentMarketPrice: currentPrice.toFixed(2),
                note: "Order price adjusted based on current market price",
              }
            );
            finalPrice = currentPrice;
          }
        } catch (error) {
          logWithContext(
            LogLevel.Warn,
            "Failed to get current price, using webhook price",
            {
              symbol,
              error: error instanceof Error ? error.message : String(error),
            }
          );
          // Fallback to webhook price if current price fetch fails
          finalPrice = price;
        }
      }

      result = await placeOrderRequest(requestServiceConfig, {
        symbol,
        action: Action.Sell,
        orderType,
        quantity,
        price: orderType === OrderType.Limit ? finalPrice : undefined,
        stopLoss: data.stopLoss,
        takeProfit: data.takeProfit,
        limitOrderRetry,
      });

      // Track order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        queueManager.trackOrder(symbol, action, result.orderId, Action.Sell, {
          symbol,
          action: Action.Sell,
          orderType,
          quantity,
          price: orderType === OrderType.Limit ? finalPrice : undefined,
          stopLoss: data.stopLoss,
          takeProfit: data.takeProfit,
          limitOrderRetry,
        });

        // For Market orders, wait for them to fill before returning
        // IMPORTANT: Do NOT remove from pending here - let the next order check see it first
        // This ensures the next order in queue will see it as pending and wait
        if (WAIT_FOR_ORDER_COMPLETION && orderType === OrderType.Market) {
          // Market orders should fill quickly, check immediately and wait if needed
          let attempts = 0;
          const maxAttempts = 10; // Check up to 10 times (10 seconds max)
          while (attempts < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            const orderStatus = await checkOrderStatusRequest(
              requestServiceConfig,
              result.orderId,
              symbol,
              orderType
            );
            if (orderStatus.filled) {
              // Don't remove from pending yet - let the next order check see it first
              // It will be removed when the next order checks for pending orders
              logWithContext(
                LogLevel.Info,
                "Sell order completed (keeping in pending for next order check)",
                {
                  symbol,
                  orderId: result.orderId,
                  attempts: attempts + 1,
                  note: "Order will be removed when next order checks for pending orders",
                }
              );
              break;
            }
            attempts++;
          }
          if (attempts >= maxAttempts) {
            logWithContext(
              LogLevel.Warn,
              "Market order not filled after multiple checks",
              {
                symbol,
                orderId: result.orderId,
                note: "Order remains tracked as pending",
              }
            );
          }
        } else if (orderType === OrderType.Limit) {
          // Limit orders - track as pending, will be checked by pending order system
          logWithContext(
            LogLevel.Info,
            "Limit sell order placed, tracking as pending",
            {
              symbol,
              orderId: result.orderId,
            }
          );
        }
      }
    } else if (action === Action.Close) {
      result = await closePositionRequest(requestServiceConfig, symbol);

      // Register webhook as processed after successful order placement
      // Extract clientOrderId from result.data if available, otherwise use orderId
      const clientOrderId =
        (result.data as { clientOrderId?: string })?.clientOrderId ||
        result.orderId;
      if (result.success && clientOrderId) {
        const crypto = await import("crypto");
        const payloadString = JSON.stringify(data);
        const payloadHash = crypto
          .createHash("sha256")
          .update(payloadString)
          .digest("hex");
        idempotencyManager.registerWebhook(payloadHash, clientOrderId);
      }

      // Track close order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        // Close orders are always Market orders, so no retry params needed
        queueManager.trackOrder(symbol, action, result.orderId, Action.Sell); // Close uses opposite side

        // Close orders are always Market orders (closePosition() always uses Market order type)
        // Structure matches Buy/Sell Market order handling for consistency
        // Note: No Limit branch needed since closePosition() always executes as Market
        // This is equivalent to: if (WAIT_FOR_ORDER_COMPLETION && orderType === "Market")
        if (WAIT_FOR_ORDER_COMPLETION) {
          // Close orders are always Market orders, so we always wait (like Market buy/sell)
          let attempts = 0;
          const maxAttempts = 10; // Check up to 10 times (10 seconds max)
          while (attempts < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            const orderStatus = await checkOrderStatusRequest(
              requestServiceConfig,
              result.orderId,
              symbol,
              OrderType.Market // Close orders are always Market
            );
            if (orderStatus.filled) {
              // Don't remove from pending yet - let the next order check see it first
              // It will be removed when the next order checks for pending orders
              logWithContext(
                LogLevel.Info,
                "Close order completed (keeping in pending for next order check)",
                {
                  symbol,
                  orderId: result.orderId,
                  attempts: attempts + 1,
                  note: "Order will be removed when next order checks for pending orders",
                }
              );
              break;
            }
            attempts++;
          }
          if (attempts >= maxAttempts) {
            logWithContext(
              LogLevel.Warn,
              "Close order not filled after multiple checks",
              {
                symbol,
                orderId: result.orderId,
                note: "Order remains tracked as pending",
              }
            );
          }
        }
        // Note: No "else if (orderType === 'Limit')" branch needed here because
        // closePosition() always executes as Market order, so this structure is
        // equivalent to Buy/Sell Market order handling
      }
    } else {
      logWithContext(LogLevel.Warn, "Invalid action in webhook", {
        symbol,
        action,
      });
      return {
        status: 400,
        body: {
          error: `Invalid action: ${action}. Must be buy, sell, or close`,
        },
      };
    }

    if (result.success) {
      logWithContext(LogLevel.Info, "Trade executed successfully", {
        symbol,
        action,
        orderId: result.orderId,
      });
      return {
        status: 200,
        body: {
          status: "success",
          message: `${action} order executed`,
          result,
        },
      };
    } else {
      logWithContext(LogLevel.Error, "Trade execution failed", {
        symbol,
        action,
        error: result.error,
      });
      return {
        status: 500,
        body: {
          status: "error",
          message: "Trade execution failed",
          result,
        },
      };
    }
  } catch (error) {
    const err = error as { message?: string };
    logWithContext(LogLevel.Error, "Error processing webhook request", {
      symbol,
      action,
      error: err.message,
      stack: err instanceof Error ? err.stack : undefined,
    });
    return {
      status: 500,
      body: {
        status: "error",
        message: err.message || "Internal server error",
      },
    };
  }
}

// Start server
app.listen(PORT, () => {
  const serverUrl =
    process.env.SWAGGER_SERVER_URL ||
    process.env.SERVER_URL ||
    `http://localhost:${PORT}`;

  logger.info("TradingView-Bybit Bot started", {
    port: PORT,
    mode: bybitClient.isDemoTrading()
      ? TradingMode.Demo
      : TradingMode.Production,
    webhookEndpoint: `${serverUrl}/webhook`,
    swaggerUI: `${serverUrl}/api-docs`,
    hasWebhookSecret: !!process.env.WEBHOOK_SECRET,
  });
});
