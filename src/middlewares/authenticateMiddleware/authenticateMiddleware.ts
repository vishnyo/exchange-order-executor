import { Request, Response, NextFunction } from "express";
import { timingSafeEqual } from "crypto";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel } from "src/services/logger/logger.types";
import { createErrorResponse } from "src/utils/responseSanitizer";
import { WebhookValidationError } from "src/validators/paramsValidations";
import { getWebhookSecret, getIsDemoTrading } from "src/utils/env";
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

export function authenticateMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // In demo mode, allow requests without authentication if no secret is set
  if (getIsDemoTrading() && !getWebhookSecret()) {
    logWithContext(
      LogLevel.Info,
      "Webhook authenticated (demo mode, no secret)"
    );
    next();
    return;
  }

  // Validate token authentication
  if (getWebhookSecret()) {
    try {
      const body = req.body;
      if (validateTokenAuth(body)) {
        logWithContext(LogLevel.Info, "Webhook authenticated");
        next();
        return;
      }
    } catch {
      logWithContext(LogLevel.Error, "Invalid JSON body, can't validate token");
      res
        .status(401)
        .json(createErrorResponse(WebhookValidationError.INVALID_SECRET));
      return;
    }
  }

  // Authentication failed
  if (getWebhookSecret()) {
    logWithContext(LogLevel.Error, "Missing or invalid webhookToken");
    res
      .status(401)
      .json(createErrorResponse(WebhookValidationError.INVALID_SECRET));
    return;
  }

  logWithContext(LogLevel.Error, "No authentication method configured");
  res
    .status(401)
    .json(createErrorResponse(WebhookValidationError.INVALID_SECRET));
}
