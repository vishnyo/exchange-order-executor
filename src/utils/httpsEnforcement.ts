import { Request, Response, NextFunction } from "express";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel } from "src/services/logger/logger.types";
import { isProduction } from "src/utils/env";

/**
 * Middleware to enforce HTTPS in production
 * Redirects HTTP requests to HTTPS or rejects them
 */
export function enforceHttps(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Skip HTTPS enforcement in development/demo/testnet
  if (!isProduction()) {
    return next();
  }

  // Check if request is secure (HTTPS)
  // req.secure is true when behind a proxy that sets X-Forwarded-Proto
  // req.protocol will be 'https' if secure
  const isSecure =
    req.secure ||
    req.protocol === "https" ||
    req.get("X-Forwarded-Proto") === "https";

  if (!isSecure) {
    // Check if this is a health check request (from Render or internal)
    // Health checks are expected - log at Info level for monitoring (not Warn)
    const isHealthCheck =
      req.path === "/" ||
      req.path === "/health" ||
      req.ip === "::1" ||
      req.ip === "127.0.0.1" ||
      req.get("User-Agent")?.includes("Render") ||
      req.get("User-Agent")?.includes("health");

    if (isHealthCheck) {
      // Log health checks at Info level for monitoring (not warnings)
      // This provides visibility without treating them as security issues
      // Render should use HTTPS for health checks, but internal checks may use HTTP
      logWithContext(
        LogLevel.Info,
        "HTTPS enforcement: Health check request (HTTP)",
        {
          ip: req.ip,
          path: req.path,
          protocol: req.protocol,
          note: "Health check requests are expected. Consider configuring Render to use HTTPS for health checks.",
        }
      );

      res.status(403).json({
        status: "error",
        message: "HTTPS is required. Please use a secure connection.",
      });
      return;
    }

    // Log other HTTP requests as warnings (potential security issue)
    logWithContext(LogLevel.Warn, "HTTPS enforcement: HTTP request rejected", {
      ip: req.ip,
      path: req.path,
      protocol: req.protocol,
      forwardedProto: req.get("X-Forwarded-Proto"),
    });

    res.status(403).json({
      status: "error",
      message: "HTTPS is required. Please use a secure connection.",
    });
    return;
  }

  next();
}
