import express, { Request, Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import { BybitWebsocketClient } from "src/services/bybitWebsocketClient/bybitWebsocketClient";
import {
  validateWebhook,
  getErrorMessage,
} from "src/validators/paramsValidations";
import type { WebhookPayload, MarketOrder, LimitOrder } from "src/types";
import { TradingMode } from "src/types";
import { LogLevel } from "src/services/logger/logger.types";
import { setupSwagger } from "src/services/swagger";
import { logger, logWithContext } from "src/services/logger/logger";
import { loadEnvironment } from "src/utils/envLoader";
import { setupNodeProcessHandlers } from "src/utils/nodeProcessHandlers";
import { errorCodeToStatusCode } from "src/utils/errorCodeToStatusCode";
import { ipFilter } from "src/utils/ipFilter";
import { enforceHttps } from "src/utils/httpsEnforcement";
import { corsMiddleware } from "src/utils/cors";
import { authenticateWebhook } from "src/utils/webhookAuth";
import { isProduction } from "src/utils/env";
import {
  sanitizeResponse,
  createErrorResponse,
} from "src/utils/responseSanitizer";
import {
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  EXPRESS_BODY_PARSER_LIMIT,
  DEFAULT_PORT,
} from "src/constants";
import { symbolQueueCoordinator } from "src/services/requestsQueue/symbolQueueCoordinator";

loadEnvironment();

const app = express();

// Trust proxy - required when behind a reverse proxy (like Render)
// Render.com uses 3 proxies in their infrastructure
// This allows Express to correctly identify the client's IP address
// Reference: https://community.render.com/t/what-number-of-proxies-sit-in-front-of-an-express-app-deployed-on-render/35981
app.set("trust proxy", 3);

app.use(helmet());

// Health check endpoints (bypasses HTTPS enforcement for Render health checks)
// Render may check either "/" or "/health" depending on configuration
// This should be before HTTPS enforcement middleware
app.get("/health", (req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    service: "tradingview-bybit-bot",
    timestamp: new Date().toISOString(),
  });
});

// Root path handler for Render health checks (when health check path is not configured)
app.get("/", (req: Request, res: Response) => {
  // Check if this is likely a health check (from localhost or Render)
  const isHealthCheck =
    req.ip === "::1" ||
    req.ip === "127.0.0.1" ||
    req.get("User-Agent")?.includes("Render") ||
    req.get("User-Agent")?.includes("health");

  if (isHealthCheck) {
    // Return health check response
    res.status(200).json({
      status: "ok",
      service: "tradingview-bybit-bot",
      timestamp: new Date().toISOString(),
    });
  } else {
    // For other requests to root, return 404 (or redirect to API docs if enabled)
    res.status(404).json({
      status: "error",
      message: "Not found",
    });
  }
});

// Enforce HTTPS in production
app.use(enforceHttps);

// CORS configuration - only for browser-based requests (Swagger UI, etc.)
// Webhooks from TradingView are server-to-server, so CORS doesn't apply to them
app.use(corsMiddleware);

app.use(express.json({ limit: EXPRESS_BODY_PARSER_LIMIT }));

const webhookRateLimiter = rateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX_REQUESTS,
  message: {
    error: "Too many requests, please try again later",
  },
  standardHeaders: true,
  legacyHeaders: false,
  // Skip trust proxy validation since we're behind Render's known proxy infrastructure
  validate: {
    trustProxy: false,
  },
});

setupSwagger(app);

const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
const isTestnet = process.env.BYBIT_TESTNET === "true";

const apiKey = process.env.BYBIT_API_KEY || "";
const apiSecret = process.env.BYBIT_API_SECRET || "";

const PORT = parseInt(process.env.PORT || String(DEFAULT_PORT), 10);

export const bybitWebsocketClient = new BybitWebsocketClient({
  apiKey,
  apiSecret,
  demoTrading: isDemoTrading,
  testnet: isTestnet, // WebSocket Trade API supports testnet
});

setupNodeProcessHandlers({
  onShutdown: async () => {
    await bybitWebsocketClient.disconnect();
  },
});

// Connect WebSocket (non-blocking)
bybitWebsocketClient.connect().catch((error: unknown) => {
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
  ipFilter,
  webhookRateLimiter,
  async (req: Request, res: Response) => {
    try {
      // Authenticate webhook request using token authentication
      const authResult = authenticateWebhook(req.body);

      if (!authResult.authenticated) {
        return res.status(401).json({
          status: "error",
          message: "Authentication failed",
        });
      }

      // Validate webhook payload structure
      const validationResult = validateWebhook(req);
      if (!validationResult.valid) {
        const errorMessage = getErrorMessage(
          validationResult.webhookValidationError!
        );

        const toSend = {
          errorMessage,
          webhookValidationError: validationResult.webhookValidationError,
        };

        logWithContext(LogLevel.Error, "Webhook validation failed", toSend);

        const statusCode = errorCodeToStatusCode(
          validationResult.webhookValidationError
        );

        return res.status(statusCode).json(sanitizeResponse(toSend));
      }

      const { symbol, side } = req.body as WebhookPayload<
        MarketOrder | LimitOrder
      >;

      // Queue request (processes one after another per symbol)
      // This is non-blocking - returns immediately
      symbolQueueCoordinator.queue(req.body).catch((error: unknown) => {
        // Log errors but don't fail the response since we already returned 202
        logWithContext(LogLevel.Error, "Error queueing request", {
          symbol,
          side,
          error: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
      });

      return res.status(202).json({
        status: "success",
        message: "Order request received and will be processed",
        symbol,
        side,
      });
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logWithContext(LogLevel.Error, "Error processing webhook", {
        error: err.message,
        stack: err instanceof Error ? err.stack : undefined,
        ip: req.ip,
      });

      return res.status(500).json(createErrorResponse(error));
    }
  }
);

app.listen(PORT, () => {
  const serverUrl =
    process.env.SWAGGER_SERVER_URL ||
    process.env.SERVER_URL ||
    `http://localhost:${PORT}`;

  // Check if Swagger is disabled (hidden by default in production unless ALLOWED_ORIGINS is set)
  const swaggerDisabled =
    isProduction() &&
    (process.env.ALLOWED_ORIGINS === undefined ||
      process.env.ALLOWED_ORIGINS.trim() === "");

  logger.info("TradingView-Bybit Bot started", {
    port: PORT,
    mode: isDemoTrading ? TradingMode.Demo : TradingMode.Production,
    webhookEndpoint: `${serverUrl}/webhook`,
    ...(swaggerDisabled ? {} : { swaggerUI: `${serverUrl}/api-docs` }),
    hasWebhookSecret: !!process.env.WEBHOOK_SECRET,
  });
});
