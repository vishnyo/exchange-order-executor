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
// Priority: NODE_ENV > command line arg > default to production
const ENV_FILE =
  process.env.NODE_ENV === "demo"
    ? ".env.demo"
    : process.argv.includes("--demo")
    ? ".env.demo"
    : ".env.production";

// Load environment variables
// First load .env if it exists (for backward compatibility, provides defaults)
const defaultEnvPath = resolve(process.cwd(), ".env");
dotenv.config({ path: defaultEnvPath, override: false });

// Then load the specific environment file (this will override .env values)
const envPath = resolve(process.cwd(), ENV_FILE);
const envLoaded = dotenv.config({ path: envPath, override: true });

if (envLoaded.error) {
  console.warn(
    `Warning: Could not load ${ENV_FILE}: ${envLoaded.error.message}`
  );
  console.warn(`Falling back to .env file if it exists`);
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
 * /test/bybit:
 *   get:
 *     summary: Test Bybit API connection
 *     tags: [Health]
 *     description: Verifies that API keys are correctly configured and can access Bybit API
 *     responses:
 *       200:
 *         description: Bybit API connection successful
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 message:
 *                   type: string
 *                   example: "Bybit API connection successful"
 *                 mode:
 *                   type: string
 *                   example: "DEMO_TRADING" or "PRODUCTION"
 *                 demoTrading:
 *                   type: boolean
 *                 balance:
 *                   type: object
 *       401:
 *         description: API credentials invalid or missing
 *       500:
 *         description: Failed to connect to Bybit API
 */
app.get("/test/bybit", async (req: Request, res: Response) => {
  try {
    // First test: Public endpoint (no auth required)
    console.log("Testing public endpoint (server time)...");
    const serverTime = await bybitClient.getServerTime();

    if (serverTime.retCode !== 0) {
      return res.status(500).json({
        success: false,
        message: "Failed to connect to Bybit API",
        error: serverTime.retMsg || "Unknown error",
        retCode: serverTime.retCode,
        test: "Public endpoint test failed",
      });
    }

    // Second test: Check if API keys are configured
    if (!apiKey || !apiSecret) {
      return res.status(401).json({
        success: false,
        message: "Bybit API credentials not configured",
        error: `Please set BYBIT_API_KEY and BYBIT_API_SECRET in your ${ENV_FILE} file`,
        currentMode: isDemoTrading ? "demo" : "production",
        envFile: ENV_FILE,
        publicEndpointTest: {
          success: true,
          serverTime: serverTime.result,
        },
      });
    }

    // Third test: Authenticated endpoint
    console.log("Testing authenticated endpoint (account balance)...");
    const balance = await bybitClient.getAccountBalance();

    if (balance.retCode === 0) {
      return res.json({
        success: true,
        message: "Bybit API connection successful",
        mode: bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION",
        demoTrading: bybitClient.isDemoTrading(),
        tests: {
          publicEndpoint: {
            success: true,
            serverTime: serverTime.result,
            message: "✓ Connection to Bybit API is working",
          },
          authenticatedEndpoint: {
            success: true,
            balance: balance.result,
            message: "✓ Authentication successful",
          },
        },
        retCode: balance.retCode,
        retMsg: balance.retMsg,
      });
    } else {
      return res.status(401).json({
        success: false,
        message: "Bybit API authentication failed",
        error: balance.retMsg || "Unknown error",
        retCode: balance.retCode,
        tests: {
          publicEndpoint: {
            success: true,
            serverTime: serverTime.result,
            message: "✓ Public endpoint works - connection is OK",
          },
          authenticatedEndpoint: {
            success: false,
            error: balance.retMsg,
            retCode: balance.retCode,
            message: "✗ Authentication failed",
          },
        },
        details: balance,
        troubleshooting: {
          checkApiKeys: "Verify your API keys are correct in .env file",
          checkPermissions: "Ensure API key has Read-Write permissions",
          checkMode: `Currently using ${
            bybitClient.isDemoTrading() ? "demo trading" : "production"
          } - ensure keys match`,
          checkIP:
            "If IP restriction is enabled, ensure your IP is whitelisted",
          note: "Public endpoint test passed, so connection is working. Issue is with authentication.",
        },
      });
    }
  } catch (error) {
    const err = error as { message?: string; response?: { data?: unknown } };
    return res.status(500).json({
      success: false,
      message: "Failed to connect to Bybit API",
      error: err.message || "Unknown error",
    });
  }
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
        serverTime: serverTime.result as { timeSecond: string; timeNano: string },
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

    const result = await bybitClient.placeOrder({
      symbol: symbol.toUpperCase(),
      side: "Buy",
      orderType,
      quantity,
      price: orderType === "Limit" ? price : undefined,
      stopLoss: stop_loss,
      takeProfit: take_profit,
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

    const result = await bybitClient.placeOrder({
      symbol: symbol.toUpperCase(),
      side: "Sell",
      orderType,
      quantity,
      price: orderType === "Limit" ? price : undefined,
      stopLoss: stop_loss,
      takeProfit: take_profit,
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
 *             sell:
 *               summary: Sell order
 *               value:
 *                 action: "sell"
 *                 symbol: "ETHUSDT"
 *                 quantity: 0.1
 *                 order_type: "Market"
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

    // Validate required fields
    const action = (data.action || "").toLowerCase();
    const symbol = (data.symbol || "").toUpperCase();
    const quantity = data.quantity;

    if (!action || !symbol) {
      console.error(
        `Missing required fields: action=${action}, symbol=${symbol}`
      );
      return res.status(400).json({
        error: "Missing required fields",
        required:
          action === "close"
            ? ["action", "symbol"]
            : ["action", "symbol", "quantity"],
      });
    }

    // Execute trade based on action
    let result;

    if (action === "buy") {
      // Quantity is required for buy/sell actions
      if (quantity === undefined) {
        console.error(`Missing required field: quantity for action=${action}`);
        return res.status(400).json({
          error: "Missing required field: quantity",
          required: ["action", "symbol", "quantity"],
        });
      }
      const orderType = data.order_type || "Market";
      // Validate price for Limit orders
      if (orderType === "Limit" && data.price === undefined) {
        return res.status(400).json({
          error: "price is required for Limit orders",
          required: ["action", "symbol", "quantity", "price"],
        });
      }
      result = await bybitClient.placeOrder({
        symbol,
        side: "Buy",
        orderType,
        quantity,
        price: orderType === "Limit" ? data.price : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
      });
    } else if (action === "sell") {
      // Quantity is required for buy/sell actions
      if (quantity === undefined) {
        console.error(`Missing required field: quantity for action=${action}`);
        return res.status(400).json({
          error: "Missing required field: quantity",
          required: ["action", "symbol", "quantity"],
        });
      }
      const orderType = data.order_type || "Market";
      // Validate price for Limit orders
      if (orderType === "Limit" && data.price === undefined) {
        return res.status(400).json({
          error: "price is required for Limit orders",
          required: ["action", "symbol", "quantity", "price"],
        });
      }
      result = await bybitClient.placeOrder({
        symbol,
        side: "Sell",
        orderType,
        quantity,
        price: orderType === "Limit" ? data.price : undefined,
        stopLoss: data.stop_loss,
        takeProfit: data.take_profit,
      });
    } else if (action === "close") {
      result = await bybitClient.closePosition(symbol);
    } else {
      console.error(`Invalid action: ${action}`);
      return res.status(400).json({
        error: `Invalid action: ${action}. Must be buy, sell, or close`,
      });
    }

    if (result.success) {
      if (DEBUG) {
        console.log(
          "Trade executed successfully:",
          JSON.stringify(result, null, 2)
        );
      }
      return res.json({
        status: "success",
        message: `${action} order executed`,
        result,
      });
    } else {
      console.error("Trade execution failed:", result);
      return res.status(500).json({
        status: "error",
        message: "Trade execution failed",
        result,
      });
    }
  } catch (error) {
    const err = error as { message?: string };
    console.error("Error processing webhook:", err);
    return res.status(500).json({
      status: "error",
      message: err.message || "Internal server error",
    });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`TradingView-Bybit Bot running on port ${PORT}`);
  console.log(
    `Bybit Mode: ${bybitClient.isDemoTrading() ? "DEMO_TRADING" : "PRODUCTION"}`
  );
  console.log(`Webhook endpoint: http://localhost:${PORT}/webhook`);
});
