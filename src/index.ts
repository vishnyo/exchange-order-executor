import express, { Request, Response } from "express";
import dotenv from "dotenv";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
// Using official bybit-api SDK (handles authentication automatically)
import { BybitClient } from "./clients/bybit-rest/bybit.rest.client";
import { OrderService } from "./services/order/order.service";
import { WebSocketService } from "./clients/bybit-websocket/bybit.websocket.client";
import { LimitOrderExecutor } from "./services/order/limit-order-executor";
import { ReconciliationService } from "./services/order/reconciliation.service";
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
import { validateWebhook } from "./api/webhook/webhook.validator";
import type {
  WebhookPayload,
  SimpleError,
  PlaceOrderParams,
} from "./core/types";
import { OrderType, OrderSide, Action, TradingMode } from "./core/types";
import { LogLevel } from "./infrastructure/logger/logger.types";
import { setupSwagger } from "./api/swagger";
import { resolve } from "path";
import { logger, logWithContext } from "./infrastructure/logger/logger";
import {
  validateSymbol,
  validateQuantity,
  validatePrice,
  validateAction,
} from "./api/validators/validators";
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

// Determine which .env file to load
// Demo mode: .env.demo
// Production (default): .env
const ENV_FILE =
  process.env.NODE_ENV === "demo" || process.argv.includes("--demo")
    ? ".env.demo"
    : ".env";

// Load environment variables
const envPath = resolve(process.cwd(), ENV_FILE);
const envLoaded = dotenv.config({ path: envPath, override: true });

if (envLoaded.error) {
  logger.warn(
    `Warning: Could not load ${ENV_FILE}: ${envLoaded.error.message}`
  );
} else {
  logger.info(`Loaded environment from: ${ENV_FILE}`);
  // Log which environment is active
  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
  const mode = isDemoTrading ? "DEMO_TRADING" : "PRODUCTION";
  logger.info(`Environment mode: ${mode}`);
}

// Global error handlers (must be set up early)
process.on("unhandledRejection", (reason, promise) => {
  logger.error("Unhandled Rejection", {
    reason,
    promise: promise.toString(),
    stack: reason instanceof Error ? reason.stack : undefined,
  });
});

process.on("uncaughtException", (error) => {
  logger.error("Uncaught Exception", {
    error: error.message,
    stack: error.stack,
  });
  // Give logger time to flush, then exit
  setTimeout(() => {
    process.exit(1);
  }, 1000);
});

// Graceful shutdown - disconnect WebSocket
process.on("SIGTERM", async () => {
  logWithContext(
    LogLevel.Info,
    "SIGTERM received, shutting down gracefully",
    {}
  );
  await wsService.disconnect();
  process.exit(0);
});

process.on("SIGINT", async () => {
  logWithContext(
    LogLevel.Info,
    "SIGINT received, shutting down gracefully",
    {}
  );
  await wsService.disconnect();
  process.exit(0);
});

const app = express();

// Security middleware
app.use(helmet());

// Body parsing
app.use(express.json({ limit: EXPRESS_BODY_PARSER_LIMIT }));

// Rate limiting for webhook endpoint
const webhookRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX_REQUESTS,
  message: {
    error: "Too many requests, please try again later",
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Setup Swagger documentation (only shows /webhook endpoint now)
setupSwagger(app);

// Determine environment mode
const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

// Use API keys from the loaded .env file
const apiKey = process.env.BYBIT_API_KEY || "";
const apiSecret = process.env.BYBIT_API_SECRET || "";

// Initialize Bybit client
const bybitClient = new BybitClient({
  apiKey,
  apiSecret,
  demoTrading: isDemoTrading,
});

// Initialize order service
const orderService = new OrderService(bybitClient);

// Create request service config
const requestServiceConfig = {
  bybitClient,
  orderService,
};

const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET;
const PORT = parseInt(process.env.PORT || String(DEFAULT_PORT), 10);

// Security warning: Check if webhook secret is set in production
const isProduction = process.env.NODE_ENV === "production";
if (isProduction && !WEBHOOK_SECRET) {
  logger.error(
    "CRITICAL: WEBHOOK_SECRET is not set in production! Webhook endpoint is OPEN to anyone!"
  );
  logger.error(
    "Set WEBHOOK_SECRET in your .env file and include it in your TradingView webhook payload as 'webhook_token'"
  );
}

// Configure queue manager with order status checkers (using adapter for function-based API)
const orderStatusChecker = new OrderStatusCheckerAdapter(
  async (orderId: string, symbol: string) => {
    return await checkOrderStatusRequest(requestServiceConfig, orderId, symbol);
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

// WebSocket updates are handled via Event Bus - no adapter needed

// Initialize LimitOrderExecutor (Event-Driven, Single-Writer)
// Это единственный executor для обработки ордеров согласно best practices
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

// Reconciliation on startup (after WebSocket connection attempt)
// This syncs state machine with exchange state
const reconciliationService = new ReconciliationService(orderStatusChecker);
// Run reconciliation in background after a short delay to allow WebSocket to connect
// Note: Reconciliation will run for symbols that have active orders
// For now, we'll skip automatic reconciliation on startup to avoid unnecessary API calls
// It can be triggered manually if needed
// setTimeout(async () => {
//   try {
//     // Get all symbols that have active orders in state machine
//     const activeOrders = orderStateMachine.getActiveOrders();
//     const activeSymbols = Array.from(new Set(activeOrders.map(o => o.symbol)));
//
//     if (activeSymbols.length > 0) {
//       logWithContext(LogLevel.Info, "Starting reconciliation with exchange", {
//         symbolsCount: activeSymbols.length,
//       });
//       await reconciliationService.reconcileAllSymbols(activeSymbols);
//     }
//   } catch (error) {
//     logWithContext(LogLevel.Error, "Reconciliation failed", {
//       error: error instanceof Error ? error.message : String(error),
//     });
//   }
// }, 5000); // Wait 5 seconds for WebSocket to connect

// All endpoints disabled except /webhook
// Health, WebSocket status, verify, and trade endpoints removed for security

/**
 * @swagger
 * /webhook:
 *   post:
 *     summary: Receive TradingView webhook and execute trades on Bybit
 *     tags: [Webhook]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/WebhookPayload'
 *           examples:
 *             buyMarket:
 *               summary: Buy order (Market)
 *               value:
 *                 action: "buy"
 *                 symbol: "BTCUSDT"
 *                 quantity: 0.001
 *                 order_type: "Market"
 *             buyLimit:
 *               summary: Buy order (Limit with stop loss and take profit)
 *               value:
 *                 action: "buy"
 *                 symbol: "BTCUSDT"
 *                 quantity: 0.001
 *                 order_type: "Limit"
 *                 price: 50000
 *                 stop_loss: 49000
 *                 take_profit: 51000
 *             buyLimitWithRetry:
 *               summary: Buy order (Limit with retry configuration)
 *               value:
 *                 action: "buy"
 *                 symbol: "ETHUSDT"
 *                 quantity: 0.1
 *                 order_type: "Limit"
 *                 price: 3000
 *                 limit_order_retry:
 *                   enabled: true
 *                   check_delay_ms: 5000
 *                   price_offset: 0.0001
 *             buyLimitNoRetry:
 *               summary: Buy order (Limit without retry)
 *               value:
 *                 action: "buy"
 *                 symbol: "BTCUSDT"
 *                 quantity: 0.001
 *                 order_type: "Limit"
 *                 price: 50000
 *                 limit_order_retry:
 *                   enabled: false
 *             tradingViewFormat:
 *               summary: TradingView format (also supported)
 *               value:
 *                 side: "buy"
 *                 symbol: "BTCUSDT"
 *                 qty: "0.001"
 *                 price: "50000"
 *             tradingViewFormatWithRetry:
 *               summary: TradingView format with limit order retry
 *               value:
 *                 side: "sell"
 *                 symbol: "ETHUSDT.P"
 *                 qty: "0.1"
 *                 price: "3000"
 *                 limit_order_retry:
 *                   enabled: true
 *                   check_delay_ms: 10000
 *                   price_offset: 0.0005
 *             sell:
 *               summary: Sell order (Market)
 *               value:
 *                 action: "sell"
 *                 symbol: "ETHUSDT"
 *                 quantity: 0.1
 *                 order_type: "Market"
 *             sellLimitWithRetry:
 *               summary: Sell order (Limit with retry configuration)
 *               value:
 *                 action: "sell"
 *                 symbol: "ETHUSDT"
 *                 quantity: 0.1
 *                 order_type: "Limit"
 *                 price: 3000
 *                 limit_order_retry:
 *                   enabled: true
 *                   check_delay_ms: 5000
 *                   price_offset: 0.0001
 *             close:
 *               summary: Close position
 *               value:
 *                 action: "close"
 *                 symbol: "BTCUSDT"
 *     responses:
 *       200:
 *         description: Trade executed successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SuccessResponse'
 *       400:
 *         description: Bad request - missing or invalid parameters
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         description: Unauthorized - invalid webhook secret
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid webhook secret"
 *       500:
 *         description: Internal server error or trade execution failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
app.post(
  "/webhook",
  webhookRateLimiter,
  async (req: Request, res: Response) => {
    try {
      const data = req.body as WebhookPayload;

      if (!data) {
        logWithContext(LogLevel.Warn, "Received empty webhook payload", {
          ip: req.ip,
        });
        return res.status(400).json({ error: "No data received" });
      }

      logWithContext(LogLevel.Debug, "Received webhook request", {
        hasData: !!data,
        ip: req.ip,
      });

      // Validate webhook secret (required for security)
      // Supports two methods:
      // 1. Token in body: Include "webhook_token": "your_secret" in the JSON payload (TradingView compatible)
      // 2. HMAC signature: Include X-Signature or X-Webhook-Signature header (for other webhook sources)
      const allowMissingSecret = !isProduction && isDemoTrading;
      if (!validateWebhook(req, WEBHOOK_SECRET, allowMissingSecret)) {
        logWithContext(LogLevel.Warn, "Webhook validation failed", {
          ip: req.ip,
          hasSecret: !!WEBHOOK_SECRET,
        });
        return res.status(401).json({
          error: "Invalid webhook secret",
          hint: "Include 'webhook_token' in your request body or provide HMAC signature in headers",
        });
      }

      if (!WEBHOOK_SECRET && !isProduction) {
        logWithContext(
          LogLevel.Warn,
          "Webhook called without WEBHOOK_SECRET configured",
          {
            ip: req.ip,
            note: "This is insecure and only allowed in non-production environments",
          }
        );
      }

      // Support both formats: standard format and TradingView format
      // TradingView format: {side: "buy"/"sell", qty: "0.001", symbol: "BTCUSDT.P", price: "50000", limit_order_retry: {...}}
      // Standard format: {action: "buy", quantity: 0.001, symbol: "BTCUSDT", price: 50000, limit_order_retry: {...}}
      const action = (data.action || data.side || "").toLowerCase();

      // Validate action
      const actionValidation = validateAction(action);
      if (!actionValidation.valid) {
        return res.status(400).json({
          error: actionValidation.error,
        });
      }

      // Normalize and validate symbol
      let symbol = (data.symbol || "").toUpperCase();
      // Remove .P suffix if present (TradingView perpetual contract notation)
      if (symbol.endsWith(".P")) {
        symbol = symbol.replace(/\.P$/, "");
      }
      const symbolValidation = validateSymbol(symbol);
      if (!symbolValidation.valid) {
        return res.status(400).json({
          error: symbolValidation.error,
        });
      }

      // Queue the order request and return immediately
      // Orders will be placed sequentially in the background, waiting for previous orders to fill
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

          // Process the webhook request (place the order)
          const webhookResult = await processWebhookRequest(
            data,
            action,
            symbol
          );

          // Order tracking is already handled in processWebhookRequest
          // when orders are placed, so no need to update here

          return webhookResult;
        },
        action
      );

      // Return immediately - order is queued and will be processed in background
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

/**
 * Process the actual webhook request logic
 * This is separated so it can be queued per symbol
 */
async function processWebhookRequest(
  data: WebhookPayload,
  action: string,
  symbol: string
): Promise<{ status: number; body: unknown }> {
  try {
    // Support both 'quantity' and 'qty' (TradingView uses 'qty' as string)
    const quantity =
      data.quantity !== undefined
        ? typeof data.quantity === "string"
          ? parseFloat(data.quantity)
          : data.quantity
        : data.qty !== undefined
          ? typeof data.qty === "string"
            ? parseFloat(data.qty)
            : data.qty
          : undefined;

    // If price is provided, it's a Limit order, otherwise Market
    // Normalize order_type to ensure consistent capitalization
    const rawOrderType = data.order_type || OrderType.Market;
    const normalizedOrderType =
      rawOrderType.toLowerCase() === "limit"
        ? OrderType.Limit
        : OrderType.Market;
    const orderType =
      data.price !== undefined ? OrderType.Limit : normalizedOrderType;
    const price =
      data.price !== undefined
        ? typeof data.price === "string"
          ? parseFloat(data.price)
          : data.price
        : undefined;

    // Validate quantity for buy/sell actions
    if (action !== Action.Close && quantity !== undefined) {
      const quantityValidation = validateQuantity(quantity);
      if (!quantityValidation.valid) {
        logWithContext(LogLevel.Warn, "Invalid quantity in webhook", {
          symbol,
          action,
          quantity,
          error: quantityValidation.error,
        });
        return {
          status: 400,
          body: {
            error: quantityValidation.error,
          },
        };
      }
    }

    // Validate price if provided
    if (price !== undefined) {
      const priceValidation = validatePrice(price);
      if (!priceValidation.valid) {
        logWithContext(LogLevel.Warn, "Invalid price in webhook", {
          symbol,
          action,
          price,
          error: priceValidation.error,
        });
        return {
          status: 400,
          body: {
            error: priceValidation.error,
          },
        };
      }
    }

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
      // Map limit_order_retry from snake_case to camelCase if provided
      const limitOrderRetry = data.limit_order_retry
        ? {
            enabled:
              data.limit_order_retry.enabled !== undefined
                ? data.limit_order_retry.enabled
                : true,
            checkDelayMs:
              data.limit_order_retry.check_delay_ms || DEFAULT_RETRY_DELAY_MS,
            priceOffset:
              data.limit_order_retry.price_offset || DEFAULT_PRICE_OFFSET,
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
        side: OrderSide.Buy,
        orderType,
        quantity,
        price: orderType === OrderType.Limit ? finalPrice : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
        limitOrderRetry,
      });

      // Track order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        queueManager.trackOrder(symbol, action, result.orderId, OrderSide.Buy, {
          symbol,
          side: OrderSide.Buy,
          orderType,
          quantity,
          price: orderType === OrderType.Limit ? finalPrice : undefined,
          stopLoss: data.stop_loss,
          takeProfit: data.take_profit,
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
              symbol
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
      // Map limit_order_retry from snake_case to camelCase if provided
      const limitOrderRetry = data.limit_order_retry
        ? {
            enabled:
              data.limit_order_retry.enabled !== undefined
                ? data.limit_order_retry.enabled
                : true,
            checkDelayMs:
              data.limit_order_retry.check_delay_ms || DEFAULT_RETRY_DELAY_MS,
            priceOffset:
              data.limit_order_retry.price_offset || DEFAULT_PRICE_OFFSET,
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
        side: OrderSide.Sell,
        orderType,
        quantity,
        price: orderType === OrderType.Limit ? finalPrice : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
        limitOrderRetry,
      });

      // Track order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        queueManager.trackOrder(
          symbol,
          action,
          result.orderId,
          OrderSide.Sell,
          {
            symbol,
            side: OrderSide.Sell,
            orderType,
            quantity,
            price: orderType === OrderType.Limit ? finalPrice : undefined,
            stopLoss: data.stop_loss,
            takeProfit: data.take_profit,
            limitOrderRetry,
          }
        );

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
              symbol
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
    } else if (action === "close") {
      result = await closePositionRequest(requestServiceConfig, symbol);

      // Track close order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        // Close orders are always Market orders, so no retry params needed
        queueManager.trackOrder(symbol, action, result.orderId, OrderSide.Sell); // Close uses opposite side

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
              symbol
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
    hasWebhookSecret: !!WEBHOOK_SECRET,
  });
});
