import express, { Request, Response } from "express";
import dotenv from "dotenv";
// Using official bybit-api SDK (handles authentication automatically)
import { BybitClientSDK as BybitClient } from "./bybit-client-sdk";
import { validateWebhook } from "./webhook-validator";
import type {
  WebhookPayload,
  VerifyBybitSuccessResponse,
  VerifyBybitErrorResponse,
} from "./types";
import { setupSwagger } from "./swagger";
import { resolve } from "path";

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
  console.warn(
    `Warning: Could not load ${ENV_FILE}: ${envLoaded.error.message}`
  );
} else {
  console.log(`✓ Loaded environment from: ${ENV_FILE}`);
  // Log which environment is active
  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
  const mode = isDemoTrading ? "DEMO_TRADING" : "PRODUCTION";
  console.log(`✓ Environment mode: ${mode}`);
}

const app = express();
app.use(express.json());

// Setup Swagger documentation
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

const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET;
const PORT = parseInt(process.env.PORT || "5000", 10);
const DEBUG = process.env.DEBUG === "true";

// Request queue per symbol to prevent concurrent processing
// This ensures only one webhook for a symbol is processed at a time
interface QueuedRequest {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  handler: () => Promise<unknown>;
}

const symbolQueues: Map<string, QueuedRequest[]> = new Map();
const symbolLocks: Map<string, boolean> = new Map();

/**
 * Process webhook requests for a symbol sequentially to prevent race conditions
 * @param symbol - Trading symbol
 * @param handler - Async function to execute
 * @returns Promise that resolves when the handler completes
 */
async function processSymbolRequest<T>(
  symbol: string,
  handler: () => Promise<T>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const queue = symbolQueues.get(symbol) || [];
    symbolQueues.set(symbol, queue);

    const queuedRequest: QueuedRequest = {
      resolve: resolve as (value: unknown) => void,
      reject,
      handler: handler as () => Promise<unknown>,
    };

    queue.push(queuedRequest);
    processNextInQueue(symbol);
  });
}

/**
 * Process the next request in the queue for a symbol
 * @param symbol - Trading symbol
 */
async function processNextInQueue(symbol: string): Promise<void> {
  // If already processing, wait
  if (symbolLocks.get(symbol)) {
    return;
  }

  const queue = symbolQueues.get(symbol);
  if (!queue || queue.length === 0) {
    return;
  }

  // Lock this symbol
  symbolLocks.set(symbol, true);
  const request = queue.shift()!;

  try {
    const result = await request.handler();
    request.resolve(result);
  } catch (error) {
    request.reject(error);
  } finally {
    // Unlock and process next
    symbolLocks.set(symbol, false);
    // Process next request in queue
    setImmediate(() => processNextInQueue(symbol));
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
app.get("/health", (req: Request, res: Response) => {
  res.json({
    status: "healthy",
    service: "tradingview-bybit-bot",
    mode: bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION",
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
app.get("/verify/bybit", async (req: Request, res: Response) => {
  try {
    // Check if API keys are configured
    if (!apiKey || !apiSecret) {
      const response: VerifyBybitErrorResponse = {
        success: false,
        message: "Bybit API credentials not configured",
        connected: false,
        authenticated: false,
        mode: isDemoTrading ? "DEMO_TRADING" : "PRODUCTION",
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
        mode: bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION",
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
        mode: bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION",
        demoTrading: bybitClient.isDemoTrading(),
        serverTime: serverTime.result as {
          timeSecond: string;
          timeNano: string;
        },
        balance: balance.result as { list: Array<Record<string, unknown>> },
      };
      return res.json(response);
    } else {
      const response: VerifyBybitErrorResponse = {
        success: false,
        message: "Bybit authentication failed",
        connected: true,
        authenticated: false,
        mode: bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION",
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
    const err = error as { message?: string; response?: { data?: unknown } };
    const response: VerifyBybitErrorResponse = {
      success: false,
      message: "Failed to verify Bybit connection",
      connected: false,
      authenticated: false,
      mode: bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION",
      demoTrading: bybitClient.isDemoTrading(),
      error: err.message || "Unknown error",
      details: err.response?.data || error,
    };
    return res.status(500).json(response);
  }
});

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
app.post("/trade/buy", async (req: Request, res: Response) => {
  try {
    const { symbol, quantity, order_type, price, stop_loss, take_profit } =
      req.body;

    if (!symbol || quantity === undefined) {
      return res.status(400).json({
        status: "error",
        message: "Missing required fields",
        error: "symbol and quantity are required",
      });
    }

    const orderType = order_type || "Market";

    // Validate price for Limit orders
    if (orderType === "Limit" && price === undefined) {
      return res.status(400).json({
        status: "error",
        message: "Missing required field",
        error: "price is required for Limit orders",
      });
    }

    // Map limit_order_retry from snake_case to camelCase if provided
    const limitOrderRetry = req.body.limit_order_retry
      ? {
          enabled:
            req.body.limit_order_retry.enabled !== undefined
              ? req.body.limit_order_retry.enabled
              : true,
          checkDelayMs: req.body.limit_order_retry.check_delay_ms,
          priceOffset: req.body.limit_order_retry.price_offset,
        }
      : undefined;

    const result = await bybitClient.placeOrder({
      symbol: symbol.toUpperCase(),
      side: "Buy",
      orderType,
      quantity,
      price: orderType === "Limit" ? price : undefined,
      stopLoss: stop_loss,
      takeProfit: take_profit,
      limitOrderRetry,
    });

    if (result.success) {
      return res.json({
        status: "success",
        message: "buy order executed",
        result,
      });
    } else {
      return res.status(500).json({
        status: "error",
        message: "Trade execution failed",
        error: result.error,
        result,
      });
    }
  } catch (error) {
    const err = error as { message?: string };
    return res.status(500).json({
      status: "error",
      message: err.message || "Internal server error",
    });
  }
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
app.post("/trade/sell", async (req: Request, res: Response) => {
  try {
    const { symbol, quantity, order_type, price, stop_loss, take_profit } =
      req.body;

    if (!symbol || quantity === undefined) {
      return res.status(400).json({
        status: "error",
        message: "Missing required fields",
        error: "symbol and quantity are required",
      });
    }

    const orderType = order_type || "Market";

    // Validate price for Limit orders
    if (orderType === "Limit" && price === undefined) {
      return res.status(400).json({
        status: "error",
        message: "Missing required field",
        error: "price is required for Limit orders",
      });
    }

    // Map limit_order_retry from snake_case to camelCase if provided
    const limitOrderRetry = req.body.limit_order_retry
      ? {
          enabled:
            req.body.limit_order_retry.enabled !== undefined
              ? req.body.limit_order_retry.enabled
              : true,
          checkDelayMs: req.body.limit_order_retry.check_delay_ms,
          priceOffset: req.body.limit_order_retry.price_offset,
        }
      : undefined;

    const result = await bybitClient.placeOrder({
      symbol: symbol.toUpperCase(),
      side: "Sell",
      orderType,
      quantity,
      price: orderType === "Limit" ? price : undefined,
      stopLoss: stop_loss,
      takeProfit: take_profit,
      limitOrderRetry,
    });

    if (result.success) {
      return res.json({
        status: "success",
        message: "sell order executed",
        result,
      });
    } else {
      return res.status(500).json({
        status: "error",
        message: "Trade execution failed",
        error: result.error,
        result,
      });
    }
  } catch (error) {
    const err = error as { message?: string };
    return res.status(500).json({
      status: "error",
      message: err.message || "Internal server error",
    });
  }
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
app.post("/trade/close", async (req: Request, res: Response) => {
  try {
    const { symbol } = req.body;

    if (!symbol) {
      return res.status(400).json({
        status: "error",
        message: "Missing required field",
        error: "symbol is required",
      });
    }

    const result = await bybitClient.closePosition(symbol.toUpperCase());

    if (result.success) {
      return res.json({
        status: "success",
        message: "close order executed",
        result,
      });
    } else {
      return res.status(500).json({
        status: "error",
        message: "Failed to close position",
        error: result.error,
        result,
      });
    }
  } catch (error) {
    const err = error as { message?: string };
    return res.status(500).json({
      status: "error",
      message: err.message || "Internal server error",
    });
  }
});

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
 *                 trigger_time: "2024-01-01T00:00:00Z"
 *                 strategy_id: "cc5b9148-0321-4200-8df7-99f48d95b390"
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
app.post("/webhook", async (req: Request, res: Response) => {
  try {
    const data = req.body as WebhookPayload;

    if (!data) {
      console.warn("Received empty webhook payload");
      return res.status(400).json({ error: "No data received" });
    }

    if (DEBUG) {
      console.log("Received webhook:", JSON.stringify(data, null, 2));
    }

    // Optional: Validate webhook secret
    if (WEBHOOK_SECRET) {
      if (!validateWebhook(req, WEBHOOK_SECRET)) {
        console.warn("Webhook validation failed - invalid secret");
        return res.status(401).json({ error: "Invalid webhook secret" });
      }
    }

    // Support both formats: standard format and TradingView format
    // TradingView format: {side: "buy"/"sell", qty: "0.001", symbol: "BTCUSDT.P", price: "50000"}
    // Standard format: {action: "buy", quantity: 0.001, symbol: "BTCUSDT", price: 50000}
    const action = (data.action || data.side || "").toLowerCase();
    // Normalize symbol: TradingView sends "ETHUSDT.P" for perpetual, Bybit expects "ETHUSDT"
    let symbol = (data.symbol || "").toUpperCase();
    // Remove .P suffix if present (TradingView perpetual contract notation)
    if (symbol.endsWith(".P")) {
      symbol = symbol.replace(/\.P$/, "");
    }

    // Process webhook requests for the same symbol sequentially to prevent race conditions
    // This ensures that if two sell events arrive together, they are processed one at a time
    const result = await processSymbolRequest(symbol, async () => {
      return await processWebhookRequest(data, action, symbol);
    });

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
    const err = error as { message?: string };
    console.error("Error processing webhook:", err);
    return res.status(500).json({
      status: "error",
      message: err.message || "Internal server error",
    });
  }
});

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
    const orderType =
      data.price !== undefined ? "Limit" : data.order_type || "Market";
    const price =
      data.price !== undefined
        ? typeof data.price === "string"
          ? parseFloat(data.price)
          : data.price
        : undefined;

    if (!action || !symbol) {
      console.error(
        `Missing required fields: action=${action}, symbol=${symbol}`
      );
      return {
        status: 400,
        body: {
          error: "Missing required fields",
          required:
            action === "close"
              ? ["action", "symbol"]
              : ["action", "symbol", "quantity"],
        },
      };
    }

    // Execute trade based on action
    let result;

    if (action === "buy") {
      // Quantity is required for buy/sell actions
      if (quantity === undefined) {
        console.error(`Missing required field: quantity for action=${action}`);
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
            checkDelayMs: data.limit_order_retry.check_delay_ms,
            priceOffset: data.limit_order_retry.price_offset,
          }
        : undefined;

      result = await bybitClient.placeOrder({
        symbol,
        side: "Buy",
        orderType,
        quantity,
        price: orderType === "Limit" ? price : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
        limitOrderRetry,
      });
    } else if (action === "sell") {
      // Quantity is required for buy/sell actions
      if (quantity === undefined) {
        console.error(`Missing required field: quantity for action=${action}`);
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
            checkDelayMs: data.limit_order_retry.check_delay_ms,
            priceOffset: data.limit_order_retry.price_offset,
          }
        : undefined;

      result = await bybitClient.placeOrder({
        symbol,
        side: "Sell",
        orderType,
        quantity,
        price: orderType === "Limit" ? price : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
        limitOrderRetry,
      });
    } else if (action === "close") {
      result = await bybitClient.closePosition(symbol);
    } else {
      console.error(`Invalid action: ${action}`);
      return {
        status: 400,
        body: {
          error: `Invalid action: ${action}. Must be buy, sell, or close`,
        },
      };
    }

    if (result.success) {
      if (DEBUG) {
        console.log(
          "Trade executed successfully:",
          JSON.stringify(result, null, 2)
        );
      }
      return {
        status: 200,
        body: {
          status: "success",
          message: `${action} order executed`,
          result,
        },
      };
    } else {
      console.error("Trade execution failed:", result);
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
    console.error("Error processing webhook:", err);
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

  console.log(`TradingView-Bybit Bot running on port ${PORT}`);
  console.log(
    `Bybit Mode: ${bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION"}`
  );
  console.log(`Webhook endpoint: ${serverUrl}/webhook`);
  console.log(`Swagger UI: ${serverUrl}/api-docs`);
});
