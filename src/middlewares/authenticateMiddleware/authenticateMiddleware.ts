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
 * Compare a request token with WEBHOOK_SECRET
 */
function isValidToken(token: unknown): boolean {
  const WEBHOOK_SECRET = getWebhookSecret();
  if (!WEBHOOK_SECRET) {
    return false;
  }

  if (typeof token !== "string" || !token) {
    return false;
  }

  return safeCompare(token, WEBHOOK_SECRET);
}

/**
 * Build a middleware that checks a token taken from the request against WEBHOOK_SECRET
 */
function createTokenAuthMiddleware(
  getToken: (req: Request) => unknown,
  tokenName: string
) {
  return function tokenAuthMiddleware(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    // In demo mode, allow requests without authentication if no secret is set
    if (getIsDemoTrading() && !getWebhookSecret()) {
      logWithContext(
        LogLevel.Info,
        "Request authenticated (demo mode, no secret)"
      );
      next();
      return;
    }

    // Validate token authentication
    if (getWebhookSecret()) {
      try {
        if (isValidToken(getToken(req))) {
          logWithContext(LogLevel.Info, "Request authenticated");
          next();
          return;
        }
      } catch {
        logWithContext(LogLevel.Error, "Invalid request, can't validate token");
        res
          .status(401)
          .json(createErrorResponse(WebhookValidationError.INVALID_SECRET));
        return;
      }
    }

    // Authentication failed
    if (getWebhookSecret()) {
      logWithContext(LogLevel.Error, `Missing or invalid ${tokenName}`);
      res
        .status(401)
        .json(createErrorResponse(WebhookValidationError.INVALID_SECRET));
      return;
    }

    logWithContext(LogLevel.Error, "No authentication method configured");
    res
      .status(401)
      .json(createErrorResponse(WebhookValidationError.INVALID_SECRET));
  };
}

/**
 * Webhook authentication: token in the JSON body (`webhookToken`)
 */
export const authenticateMiddleware = createTokenAuthMiddleware(
  (req) => req.body?.webhookToken,
  "webhookToken"
);

/**
 * API authentication for non-webhook endpoints: `Authorization: Bearer <WEBHOOK_SECRET>`
 */
export const authenticateBearerMiddleware = createTokenAuthMiddleware((req) => {
  const header = req.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    return undefined;
  }
  return header.slice("Bearer ".length).trim();
}, "Authorization bearer token");
