import express, { Request, Response } from "express";
import dotenv from "dotenv";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
// Using official bybit-api SDK (handles authentication automatically)
import { ByBitClient } from "./bybit-client/bybit-client";
import { OrderService } from "./order-service/order-service";
import {
  placeOrderRequest,
  closePositionRequest,
  checkOrderStatusRequest,
} from "./request-service/request-service";
import { validateWebhook } from "./webhook-validator";
import type {
  WebhookPayload,
  VerifyBybitSuccessResponse,
  VerifyBybitErrorResponse,
  PendingOrder,
  ServerTimeResponse,
  GenericError,
  SimpleError,
} from "./types";
import {
  OrderType,
  OrderSide,
  Action,
  TradingMode,
  OrderStatus,
} from "./types";
import { LogLevel } from "./logger/types";
import { setupSwagger } from "./swagger";
import { resolve } from "path";
import { logger, logWithContext } from "./logger/logger";
import {
  validateSymbol,
  validateQuantity,
  validatePrice,
  validateAction,
  validateOrderType,
} from "./validators/validators";
import {
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  QUEUE_CLEANUP_INTERVAL_MS,
  DEFAULT_RETRY_DELAY_MS,
  DEFAULT_PRICE_OFFSET,
  PENDING_ORDER_CHECK_TIMEOUT_MS,
  WAIT_FOR_ORDER_COMPLETION,
  ORDER_COMPLETION_CHECK_INTERVAL_MS,
  ORDER_COMPLETION_MAX_WAIT_MS,
  EXPRESS_BODY_PARSER_LIMIT,
  DEFAULT_PORT,
  RATE_LIMIT_MULTIPLIER_GENERAL,
  DEFAULT_ERROR_MESSAGE,
  POSITION_CLOSE_ERROR,
} from "./constants";
import { queueManager } from "./queue-manager/queue-manager";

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

// General rate limiting for other endpoints
const generalRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX_REQUESTS * RATE_LIMIT_MULTIPLIER_GENERAL, // More lenient for non-webhook endpoints
  standardHeaders: true,
  legacyHeaders: false,
});

// Setup Swagger documentation
setupSwagger(app);

// Determine environment mode
const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

// Use API keys from the loaded .env file
const apiKey = process.env.BYBIT_API_KEY || "";
const apiSecret = process.env.BYBIT_API_SECRET || "";

// Initialize Bybit client
const bybitClient = new ByBitClient({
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

// Request queue per symbol to prevent concurrent processing
// This ensures only one webhook for a symbol is processed at a time

// Track pending orders per symbol (orders that are placed but not yet filled)
// Type imported from types.ts

const pendingOrders: Map<string, PendingOrder[]> = new Map();

// Cleanup old pending orders periodically
setInterval(() => {
  const now = Date.now();
  for (const [symbol, pending] of pendingOrders.entries()) {
    const filtered = pending.filter(
      (order) => now - order.timestamp < ORDER_COMPLETION_MAX_WAIT_MS
    );
    if (filtered.length === 0) {
      pendingOrders.delete(symbol);
    } else {
      pendingOrders.set(symbol, filtered);
    }
  }
}, QUEUE_CLEANUP_INTERVAL_MS);

/**
 * Check if there are pending orders for a symbol
 * @param symbol - Trading symbol
 * @param action - Order action (buy/sell)
 * @returns true if there are pending orders, false otherwise
 */
async function checkPendingOrders(
  symbol: string,
  _action: string
): Promise<boolean> {
  const pending = pendingOrders.get(symbol) || [];
  if (pending.length === 0) {
    return false;
  }

  // Check if we have any pending orders
  // Note: We don't remove filled orders here - that happens in waitForPendingOrdersCleared
  // This ensures the next order in queue will see the previous order as pending
  if (pending.length > 0) {
    return true;
  }

  // Also check for open orders via Bybit API (in case we missed tracking some)
  try {
    const openOrdersResult = await bybitClient.getOpenOrders(symbol);
    if (openOrdersResult && openOrdersResult.retCode === 0) {
      const orderList =
        (openOrdersResult.result as { list?: unknown[] })?.list || [];
      return orderList.length > 0;
    }
  } catch (error) {
    logWithContext(LogLevel.Warn, "Failed to check open orders", {
      symbol,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  return false;
}

/**
 * Wait for pending orders to be cleared (filled or cancelled)
 * @param symbol - Trading symbol
 * @param timeoutMs - Maximum time to wait
 * @returns true if pending orders cleared, false if timeout
 */
async function waitForPendingOrdersCleared(
  symbol: string,
  timeoutMs: number
): Promise<boolean> {
  const startTime = Date.now();

  while (Date.now() - startTime < timeoutMs) {
    const hasPending = await checkPendingOrders(symbol, "");
    if (!hasPending) {
      logWithContext(LogLevel.Info, "All pending orders cleared", {
        symbol,
        waitTime: Date.now() - startTime,
      });
      return true;
    }

    // Check individual pending orders and remove filled ones
    const pending = pendingOrders.get(symbol) || [];
    for (const pendingOrder of pending) {
      try {
        const orderStatus = await checkOrderStatusRequest(
          requestServiceConfig,
          pendingOrder.orderId,
          symbol
        );
        if (orderStatus.filled) {
          removePendingOrder(symbol, pendingOrder.orderId);
          logWithContext(LogLevel.Info, "Pending order filled and removed", {
            symbol,
            orderId: pendingOrder.orderId,
            side: pendingOrder.side,
          });
        }
      } catch (error) {
        // If we can't check, continue
        logWithContext(LogLevel.Debug, "Could not check pending order status", {
          symbol,
          orderId: pendingOrder.orderId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // Wait before checking again
    await new Promise((resolve) =>
      setTimeout(resolve, ORDER_COMPLETION_CHECK_INTERVAL_MS)
    );
  }

  logWithContext(LogLevel.Warn, "Timeout waiting for pending orders to clear", {
    symbol,
    timeout: timeoutMs,
    remainingPending: pendingOrders.get(symbol)?.length || 0,
  });
  return false;
}

/**
 * Track an order as pending
 * @param symbol - Trading symbol
 * @param orderId - Order ID
 * @param side - Order side (Buy/Sell)
 */
function trackPendingOrder(
  symbol: string,
  orderId: string,
  side: OrderSide
): void {
  const pending = pendingOrders.get(symbol) || [];
  pending.push({
    symbol,
    orderId,
    side,
    timestamp: Date.now(),
  });
  pendingOrders.set(symbol, pending);
}

/**
 * Remove a pending order (when filled or cancelled)
 * @param symbol - Trading symbol
 * @param orderId - Order ID to remove
 */
function removePendingOrder(symbol: string, orderId: string): void {
  const pending = pendingOrders.get(symbol) || [];
  const filtered = pending.filter((order) => order.orderId !== orderId);
  if (filtered.length === 0) {
    pendingOrders.delete(symbol);
  } else {
    pendingOrders.set(symbol, filtered);
  }
}

/**
 * @swagger
 * /health:
 *   get:
 *     summary: Health check endpoint
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Service is healthy
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/HealthResponse'
 */
app.get("/health", generalRateLimiter, (req: Request, res: Response) => {
  res.json({
    status: "healthy",
    service: "tradingview-bybit-bot",
    mode: bybitClient.isDemoTrading()
      ? TradingMode.Demo
      : TradingMode.Production,
    demoTrading: bybitClient.isDemoTrading(),
  });
});

/**
 * @swagger
 * /verify/bybit:
 *   get:
 *     summary: Verify Bybit API connection
 *     tags: [Health]
 *     description: Simple endpoint to verify Bybit API connection and authentication status
 *     responses:
 *       200:
 *         description: Bybit connection verified successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/VerifyBybitResponse'
 *       401:
 *         description: Authentication failed or API keys not configured
 *       500:
 *         description: Connection failed
 */
app.get(
  "/verify/bybit",
  generalRateLimiter,
  async (req: Request, res: Response) => {
    try {
      // Check if API keys are configured
      if (!apiKey || !apiSecret) {
        const response: VerifyBybitErrorResponse = {
          success: false,
          message: "Bybit API credentials not configured",
          connected: false,
          authenticated: false,
          mode: isDemoTrading ? TradingMode.Demo : TradingMode.Production,
          demoTrading: isDemoTrading,
          error: `Please set BYBIT_API_KEY and BYBIT_API_SECRET in your ${ENV_FILE} file`,
          envFile: ENV_FILE,
        };
        return res.status(401).json(response);
      }

      // Test public endpoint (server time)
      const serverTime = await bybitClient.getServerTime();
      const connected = serverTime.retCode === 0;

      if (!connected) {
        const response: VerifyBybitErrorResponse = {
          success: false,
          message: "Failed to connect to Bybit API",
          connected: false,
          authenticated: false,
          mode: bybitClient.isDemoTrading()
            ? TradingMode.Demo
            : TradingMode.Production,
          demoTrading: bybitClient.isDemoTrading(),
          error: serverTime.retMsg || "Connection failed",
        };
        return res.status(500).json(response);
      }

      // Test authenticated endpoint (account balance)
      const balance = await bybitClient.getAccountBalance();
      const authenticated = balance.retCode === 0;

      if (authenticated) {
        const response: VerifyBybitSuccessResponse = {
          success: true,
          message: "Bybit connection verified",
          connected: true,
          authenticated: true,
          mode: bybitClient.isDemoTrading()
            ? TradingMode.Demo
            : TradingMode.Production,
          demoTrading: bybitClient.isDemoTrading(),
          serverTime: serverTime.result as ServerTimeResponse,
          balance: balance.result as { list: Array<Record<string, unknown>> },
        };
        return res.json(response);
      } else {
        const response: VerifyBybitErrorResponse = {
          success: false,
          message: "Bybit authentication failed",
          connected: true,
          authenticated: false,
          mode: bybitClient.isDemoTrading()
            ? TradingMode.Demo
            : TradingMode.Production,
          demoTrading: bybitClient.isDemoTrading(),
          error: balance.retMsg || "Authentication failed",
          troubleshooting: {
            checkApiKeys: "Verify your API keys are correct",
            checkPermissions: "Ensure API key has Read-Write permissions",
            checkMode: `Currently using ${
              bybitClient.isDemoTrading() ? "demo trading" : "production"
            } - ensure keys match`,
            checkIP:
              "If IP restriction is enabled, ensure your IP is whitelisted",
          },
        };
        return res.status(401).json(response);
      }
    } catch (error) {
      const err = error as GenericError;
      const response: VerifyBybitErrorResponse = {
        success: false,
        message: "Failed to verify Bybit connection",
        connected: false,
        authenticated: false,
        mode: bybitClient.isDemoTrading()
          ? TradingMode.Demo
          : TradingMode.Production,
        demoTrading: bybitClient.isDemoTrading(),
        error: err.message || DEFAULT_ERROR_MESSAGE,
        details: err.response?.data || error,
      };
      return res.status(500).json(response);
    }
  }
);

/**
 * Shared function to execute a trade order (buy or sell)
 * Validates input and executes the order
 */
async function executeTradeOrder(
  side: OrderSide,
  req: Request,
  res: Response
): Promise<Response> {
  try {
    const { symbol, quantity, order_type, price, stop_loss, take_profit } =
      req.body;

    // Validate symbol
    const normalizedSymbol = (symbol || "").toUpperCase();
    const symbolValidation = validateSymbol(normalizedSymbol);
    if (!symbolValidation.valid) {
      return res.status(400).json({
        status: "error",
        message: "Invalid symbol",
        error: symbolValidation.error,
      });
    }

    // Validate quantity
    const quantityValidation = validateQuantity(quantity);
    if (!quantityValidation.valid) {
      return res.status(400).json({
        status: "error",
        message: "Invalid quantity",
        error: quantityValidation.error,
      });
    }

    const numQuantity =
      typeof quantity === "string" ? parseFloat(quantity) : quantity;

    // Validate order type
    const rawOrderType = order_type || OrderType.Market;
    const orderTypeValidation = validateOrderType(rawOrderType);
    if (!orderTypeValidation.valid) {
      return res.status(400).json({
        status: "error",
        message: "Invalid order type",
        error: orderTypeValidation.error,
      });
    }

    // Normalize order type to ensure consistent capitalization
    // Validator accepts lowercase, but we need capitalized for comparisons
    const orderType =
      rawOrderType.toLowerCase() === "limit"
        ? OrderType.Limit
        : OrderType.Market;

    // Validate price for Limit orders
    if (orderType === OrderType.Limit) {
      const priceValidation = validatePrice(price);
      if (!priceValidation.valid) {
        return res.status(400).json({
          status: "error",
          message: "Invalid price for Limit order",
          error: priceValidation.error,
        });
      }
    }

    // Map limit_order_retry from snake_case to camelCase if provided
    const limitOrderRetry = req.body.limit_order_retry
      ? {
          enabled:
            req.body.limit_order_retry.enabled !== undefined
              ? req.body.limit_order_retry.enabled
              : true,
          checkDelayMs:
            req.body.limit_order_retry.check_delay_ms || DEFAULT_RETRY_DELAY_MS,
          priceOffset:
            req.body.limit_order_retry.price_offset || DEFAULT_PRICE_OFFSET,
        }
      : undefined;

    const numPrice = price
      ? typeof price === "string"
        ? parseFloat(price)
        : price
      : undefined;

    logWithContext(LogLevel.Info, `Executing ${side.toLowerCase()} order`, {
      symbol: normalizedSymbol,
      quantity: numQuantity,
      orderType,
      price: numPrice,
    });

    const result = await placeOrderRequest(requestServiceConfig, {
      symbol: normalizedSymbol,
      side,
      orderType,
      quantity: numQuantity,
      price: orderType === OrderType.Limit ? numPrice : undefined,
      stopLoss: stop_loss,
      takeProfit: take_profit,
      limitOrderRetry,
    });

    if (result.success) {
      logWithContext(LogLevel.Info, `${side} order executed successfully`, {
        symbol: normalizedSymbol,
        orderId: result.orderId,
      });
      return res.json({
        status: "success",
        message: `${side.toLowerCase()} order executed`,
        result,
      });
    } else {
      logWithContext(LogLevel.Error, `${side} order execution failed`, {
        symbol: normalizedSymbol,
        error: result.error,
      });
      return res.status(500).json({
        status: "error",
        message: "Trade execution failed",
        error: result.error,
        result,
      });
    }
  } catch (error) {
    const err = error as { message?: string };
    logWithContext(
      LogLevel.Error,
      `Error executing ${side.toLowerCase()} order`,
      {
        error: err.message,
        stack: err instanceof Error ? err.stack : undefined,
      }
    );
    return res.status(500).json({
      status: "error",
      message: err.message || "Internal server error",
    });
  }
}

/**
 * @swagger
 * /trade/buy:
 *   post:
 *     summary: Open a buy position
 *     tags: [Trade]
 *     description: Execute a buy order on Bybit. Perfect for testing directly from Swagger UI.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TradeBuyRequest'
 *     responses:
 *       200:
 *         description: Buy order executed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "buy order executed"
 *                 result:
 *                   type: object
 *                   properties:
 *                     success:
 *                       type: boolean
 *                       example: true
 *                     orderId:
 *                       type: string
 *                       example: "12345678"
 *       400:
 *         description: Bad request - missing or invalid parameters
 *       500:
 *         description: Trade execution failed
 */
app.post("/trade/buy", generalRateLimiter, (req: Request, res: Response) => {
  return executeTradeOrder(OrderSide.Buy, req, res);
});

/**
 * @swagger
 * /trade/sell:
 *   post:
 *     summary: Open a sell position
 *     tags: [Trade]
 *     description: Execute a sell order on Bybit. Perfect for testing directly from Swagger UI.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TradeSellRequest'
 *     responses:
 *       200:
 *         description: Sell order executed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "sell order executed"
 *                 result:
 *                   type: object
 *                   properties:
 *                     success:
 *                       type: boolean
 *                       example: true
 *                     orderId:
 *                       type: string
 *                       example: "12345678"
 *       400:
 *         description: Bad request - missing or invalid parameters
 *       500:
 *         description: Trade execution failed
 */
app.post("/trade/sell", generalRateLimiter, (req: Request, res: Response) => {
  return executeTradeOrder(OrderSide.Sell, req, res);
});

/**
 * @swagger
 * /trade/close:
 *   post:
 *     summary: Close an open position
 *     tags: [Trade]
 *     description: Close an existing position for a symbol. Perfect for testing directly from Swagger UI.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/TradeCloseRequest'
 *     responses:
 *       200:
 *         description: Position closed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "close order executed"
 *                 result:
 *                   type: object
 *                   properties:
 *                     success:
 *                       type: boolean
 *                       example: true
 *                     orderId:
 *                       type: string
 *                       example: "12345678"
 *       400:
 *         description: Bad request - missing symbol
 *       500:
 *         description: Failed to close position
 */
app.post(
  "/trade/close",
  generalRateLimiter,
  async (req: Request, res: Response) => {
    try {
      const { symbol } = req.body;

      if (!symbol) {
        return res.status(400).json({
          status: "error",
          message: "Missing required field",
          error: "symbol is required",
        });
      }

      const normalizedSymbol = symbol.toUpperCase();
      const symbolValidation = validateSymbol(normalizedSymbol);
      if (!symbolValidation.valid) {
        return res.status(400).json({
          status: "error",
          message: "Invalid symbol",
          error: symbolValidation.error,
        });
      }

      logWithContext(LogLevel.Info, "Closing position", {
        symbol: normalizedSymbol,
      });

      const result = await closePositionRequest(
        requestServiceConfig,
        normalizedSymbol
      );

      if (result.success) {
        logWithContext(LogLevel.Info, "Position closed successfully", {
          symbol: normalizedSymbol,
          orderId: result.orderId,
        });
        return res.json({
          status: "success",
          message: "close order executed",
          result,
        });
      } else {
        logWithContext(LogLevel.Error, POSITION_CLOSE_ERROR, {
          symbol: normalizedSymbol,
          error: result.error,
        });
        return res.status(500).json({
          status: "error",
          message: POSITION_CLOSE_ERROR,
          error: result.error,
          result,
        });
      }
    } catch (error) {
      const err = error as SimpleError;
      logWithContext(LogLevel.Error, "Error closing position", {
        error: err.message,
        stack: err instanceof Error ? err.stack : undefined,
      });
      return res.status(500).json({
        status: "error",
        message: err.message || "Internal server error",
      });
    }
  }
);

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

      // Process webhook requests for the same symbol sequentially to prevent race conditions
      // This ensures that if two sell events arrive together, they are processed one at a time
      // The queue system updates status before and after execution
      const result = await queueManager.processSymbolRequest(
        symbol,
        async () => {
          // Check for pending orders BEFORE processing this order
          // This ensures the second order only executes if the first one was filled
          const hasPendingOrders = await checkPendingOrders(symbol, action);
          if (hasPendingOrders) {
            logWithContext(
              LogLevel.Info,
              "Pending orders found, waiting for them to be filled before processing new order",
              {
                symbol,
                action,
                note: "Second order will only execute if first order is filled",
              }
            );

            // Wait for pending orders to be filled (with timeout)
            const pendingCleared = await waitForPendingOrdersCleared(
              symbol,
              PENDING_ORDER_CHECK_TIMEOUT_MS
            );

            if (!pendingCleared) {
              logWithContext(
                LogLevel.Warn,
                "Timeout waiting for pending orders to be filled, rejecting new order",
                {
                  symbol,
                  action,
                  timeout: PENDING_ORDER_CHECK_TIMEOUT_MS,
                  note: "Previous order not filled within timeout, rejecting new order to prevent duplicate positions",
                }
              );
              return {
                status: 409,
                body: {
                  status: "rejected",
                  message: "Previous order not filled",
                  reason: `Previous order for ${symbol} has not been filled within ${PENDING_ORDER_CHECK_TIMEOUT_MS}ms. New order rejected to prevent duplicate positions.`,
                },
              };
            } else {
              logWithContext(
                LogLevel.Info,
                "Pending orders filled, proceeding with new order",
                {
                  symbol,
                  action,
                }
              );
            }
          }

          // Process the webhook request
          const webhookResult = await processWebhookRequest(
            data,
            action,
            symbol
          );

          // Update queue with order ID if order was placed successfully
          if (webhookResult.body && typeof webhookResult.body === "object") {
            const body = webhookResult.body as {
              result?: { orderId?: string };
            };
            if (body.result?.orderId) {
              queueManager.updateOrderId(symbol, action, body.result.orderId);
            }
          }

          return webhookResult;
        },
        action
      );

      // Send response
      if (result && typeof result === "object" && "status" in result) {
        const response = result as { status: number; body: unknown };
        return res.status(response.status).json(response.body);
      }

      return res.status(500).json({
        status: "error",
        message: "Unexpected response format",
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

      result = await placeOrderRequest(requestServiceConfig, {
        symbol,
        side: OrderSide.Buy,
        orderType,
        quantity,
        price: orderType === OrderType.Limit ? price : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
        limitOrderRetry,
      });

      // Track order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        trackPendingOrder(symbol, result.orderId, OrderSide.Buy);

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

      result = await placeOrderRequest(requestServiceConfig, {
        symbol,
        side: OrderSide.Sell,
        orderType,
        quantity,
        price: orderType === OrderType.Limit ? price : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
        limitOrderRetry,
      });

      // Track order IMMEDIATELY after placement (before checking if filled)
      // This ensures the next order in queue will see it as pending
      if (result.success && result.orderId) {
        trackPendingOrder(symbol, result.orderId, OrderSide.Sell);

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
        trackPendingOrder(symbol, result.orderId, OrderSide.Sell); // Close uses opposite side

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
