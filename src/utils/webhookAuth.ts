import { timingSafeEqual } from "crypto";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel } from "src/services/logger/logger.types";

function getWebhookSecret(): string {
  return process.env.WEBHOOK_SECRET || "";
}

/**
 * Constant-time string comparison to prevent timing attacks
 */
function safeCompare(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }

  try {
    const aBuffer = Buffer.from(a, "utf8");
    const bBuffer = Buffer.from(b, "utf8");
    return timingSafeEqual(aBuffer, bBuffer);
  } catch {
    return false;
  }
}

export enum WebhookAuthMethod {
  TOKEN = "TOKEN", // Token in body (webhookToken)
  NONE = "NONE", // No authentication (demo mode only)
}

export interface WebhookAuthResult {
  authenticated: boolean;
  method?: WebhookAuthMethod;
}

/**
 * Validate webhook using token authentication (webhookToken in body)
 */
function validateTokenAuth(data: { webhookToken?: string }): boolean {
  const WEBHOOK_SECRET = getWebhookSecret();
  if (!WEBHOOK_SECRET) {
    return false;
  }

  const bodyToken = data?.webhookToken;
  if (!bodyToken) {
    return false;
  }

  return safeCompare(bodyToken, WEBHOOK_SECRET);
}

/**
 * Authenticate webhook request using token authentication
 * Token must be included in webhook payload as webhookToken
 */
export function authenticateWebhook(body: string | object): WebhookAuthResult {
  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

  // In demo mode, allow requests without authentication if no secret is set
  if (isDemoTrading && !getWebhookSecret()) {
    return {
      authenticated: true,
      method: WebhookAuthMethod.NONE,
    };
  }

  // Validate token authentication
  if (getWebhookSecret()) {
    try {
      const data = typeof body === "object" ? body : JSON.parse(body as string);
      if (validateTokenAuth(data)) {
        logWithContext(LogLevel.Info, "Webhook authenticated");
        return {
          authenticated: true,
          method: WebhookAuthMethod.TOKEN,
        };
      }
    } catch {
      logWithContext(LogLevel.Error, "Invalid JSON body, can't validate token");
      return {
        authenticated: false,
        method: WebhookAuthMethod.TOKEN,
      };
    }
  }

  // Authentication failed
  if (getWebhookSecret()) {
    logWithContext(LogLevel.Error, "Missing or invalid webhookToken");
    return {
      authenticated: false,
      method: WebhookAuthMethod.TOKEN,
    };
  }

  logWithContext(LogLevel.Error, "No authentication method configured");
  return {
    authenticated: false,
    method: WebhookAuthMethod.NONE,
  };
}
