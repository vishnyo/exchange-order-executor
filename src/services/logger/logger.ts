import winston from "winston";
import { LogLevel } from "./logger.types";
import {
  DEFAULT_LOG_LEVEL_PRODUCTION,
  DEFAULT_LOG_LEVEL_DEVELOPMENT,
} from "src/constants";

/**
 * Sanitize sensitive data from objects before logging
 */
function sanitizeData(obj: unknown): unknown {
  if (typeof obj !== "object" || obj === null) {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map(sanitizeData);
  }

  const sanitized: Record<string, unknown> = {};
  const sensitiveKeys = [
    "apiKey",
    "apiSecret",
    "api_key",
    "api_secret",
    "webhookToken",
    "webhook_secret",
    "secret",
    "token",
    "password",
    "authorization",
    "allowedIps",
  ];

  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase();
    if (
      sensitiveKeys.some((sensitive) =>
        lowerKey.includes(sensitive.toLowerCase())
      )
    ) {
      sanitized[key] = "***REDACTED***";
    } else if (typeof value === "object" && value !== null) {
      sanitized[key] = sanitizeData(value);
    } else {
      sanitized[key] = value;
    }
  }

  return sanitized;
}

export const logger = winston.createLogger({
  level:
    process.env.LOG_LEVEL ||
    (process.env.NODE_ENV === "production"
      ? DEFAULT_LOG_LEVEL_PRODUCTION
      : DEFAULT_LOG_LEVEL_DEVELOPMENT),
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: "tradingview-bybit-bot" },
  transports: [
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, ...meta }) => {
          const sanitizedMeta = sanitizeData(meta);
          const hasMeta =
            sanitizedMeta &&
            typeof sanitizedMeta === "object" &&
            !Array.isArray(sanitizedMeta) &&
            Object.keys(sanitizedMeta).length > 0;
          return `${timestamp} [${level}]: ${message} ${
            hasMeta ? JSON.stringify(sanitizedMeta, null, 2) : ""
          }`;
        })
      ),
    }),
  ],
});

/**
 * Log helper that automatically sanitizes sensitive data
 */
export function logWithContext(
  level: LogLevel,
  message: string,
  meta?: Record<string, unknown>
): void {
  if (!meta) {
    logger[level](message);
    return;
  }

  // Sanitize sensitive data (secrets, tokens, etc.)
  const sanitizedMeta = sanitizeData(meta);

  logger[level](message, sanitizedMeta);
}
