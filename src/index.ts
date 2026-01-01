import express, { Request, Response } from "express";
import rateLimit from "express-rate-limit";
import helmet from "helmet";
import {
  BybitWebsocketClient,
  setupSwagger,
  logger,
  logWithContext,
  symbolQueueCoordinator,
} from "src/services";
import { WebhookPayload, LogLevel, TradingMode } from "src/types";
import { loadEnvironment } from "src/utils/envLoader";
import { setupNodeProcessHandlers } from "src/utils/nodeProcessHandlers";
import { ipFilteringMiddleware, authenticateMiddleware } from "src/middlewares";
import { enforceHttps } from "src/utils/httpsEnforcement";
import { corsMiddleware } from "src/utils/cors";
import { getIsDemoTrading, getIsTestnet, isProduction } from "src/utils/env";
import { healthCheckHandler } from "src/utils/healthCheck";
import { createErrorResponse } from "src/utils/responseSanitizer";
import {
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  EXPRESS_BODY_PARSER_LIMIT,
  DEFAULT_PORT,
} from "src/constants";

loadEnvironment();

const app = express();

// Trust proxy - required when behind a reverse proxy (like Render)
// Render.com uses 3 proxies in their infrastructure
// This allows Express to correctly identify the client's IP address
// Reference: https://community.render.com/t/what-number-of-proxies-sit-in-front-of-an-express-app-deployed-on-render/35981
app.set("trust proxy", 3);

app.use(helmet());

// CORS configuration - only for browser-based requests (Swagger UI, etc.)
// Webhooks from TradingView are server-to-server, so CORS doesn't apply to them
app.use(corsMiddleware);

app.use(express.json({ limit: EXPRESS_BODY_PARSER_LIMIT }));

// Rate limiter for health checks - higher limit since they're called frequently
// Health checks should be lightweight and fast
const healthCheckRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 300, // 300 requests per minute (5 per second) - generous for health checks
  message: {
    error: "Too many health check requests",
  },
  standardHeaders: true,
  legacyHeaders: false,
  validate: {
    trustProxy: false,
  },
});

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

// Root path - health check endpoint
app.get("/", healthCheckRateLimiter, healthCheckHandler);

// Enforce HTTPS in production (applies to all routes after this point)
app.use(enforceHttps);

const isDemoTrading = getIsDemoTrading();
const isTestnet = getIsTestnet();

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
  ipFilteringMiddleware,
  webhookRateLimiter,
  authenticateMiddleware,
  async (req: Request, res: Response) => {
    try {
      const body = req.body as WebhookPayload;

      symbolQueueCoordinator.queue(body).catch((error: unknown) => {
        logWithContext(LogLevel.Error, "Error queueing webhook", {
          error,
        });
        return res.status(500).json(createErrorResponse(error));
      });

      return res.status(202).json({
        status: "success",
        message: `2 ${body.side} order request(s) received and will be processed sequentially`,
        symbol: body.symbol,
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
  });
});
