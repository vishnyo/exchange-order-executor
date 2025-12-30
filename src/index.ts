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
import {
  RATE_LIMIT_WINDOW_MS,
  RATE_LIMIT_MAX_REQUESTS,
  EXPRESS_BODY_PARSER_LIMIT,
  DEFAULT_PORT,
} from "src/constants";
import { appState } from "src/services/appState/appState";
import { symbolQueueCoordinator } from "src/services/requestsQueue/symbolQueueCoordinator";

loadEnvironment();

const app = express();

// Trust proxy - required when behind a reverse proxy (like Render)
// Render.com uses 3 proxies in their infrastructure
// This allows Express to correctly identify the client's IP address
// Reference: https://community.render.com/t/what-number-of-proxies-sit-in-front-of-an-express-app-deployed-on-render/35981
app.set("trust proxy", 3);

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

      // Check if system is enabled before processing
      if (appState.isDisabled()) {
        logWithContext(
          LogLevel.Warn,
          "Webhook request rejected - system is disabled",
          {
            ip: req.ip,
            body: req.body,
          }
        );
        return res.status(403).json({
          status: "error",
          message:
            "System is currently disabled. Please enable the system to process orders.",
        });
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
      return res.status(500).json({
        status: "error",
        message: err.message || "Internal server error",
      });
    }
  }
);

app.post("/api/state/enable", (req: Request, res: Response) => {
  appState.enable();
  return res.json({
    success: true,
    state: appState.getState(),
    message: "System enabled",
  });
});

app.post("/api/state/disable", (req: Request, res: Response) => {
  appState.disable();
  return res.json({
    success: true,
    state: appState.getState(),
    message: "System disabled",
  });
});

app.listen(PORT, () => {
  const serverUrl =
    process.env.SWAGGER_SERVER_URL ||
    process.env.SERVER_URL ||
    `http://localhost:${PORT}`;

  logger.info("TradingView-Bybit Bot started", {
    port: PORT,
    mode: isDemoTrading ? TradingMode.Demo : TradingMode.Production,
    webhookEndpoint: `${serverUrl}/webhook`,
    swaggerUI: `${serverUrl}/api-docs`,
    hasWebhookSecret: !!process.env.WEBHOOK_SECRET,
  });
});
