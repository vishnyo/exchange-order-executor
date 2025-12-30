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

  // Allow /health endpoint to bypass HTTPS enforcement
  // According to Render docs: Render sends HTTP GET requests to health check endpoint
  // The endpoint must return 2xx/3xx status code to be considered healthy
  // Blocking it with 403 would cause Render to think the service is unhealthy
  if (req.path === "/health") {
    logWithContext(LogLevel.Info, "Health check request");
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
