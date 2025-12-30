import { Request, Response, NextFunction } from "express";
import { isProduction } from "src/utils/env";

/**
 * Get allowed origins from environment variable
 * Production: requires explicit configuration (empty array if not set)
 * Development: allows all origins for convenience
 */
function getAllowedOrigins(): string[] {
  const allowedOriginsEnv = process.env.ALLOWED_ORIGINS;

  // If explicitly set (even if empty string), use it
  if (allowedOriginsEnv !== undefined) {
    // Handle empty string - treat as no origins allowed
    if (allowedOriginsEnv.trim() === "") {
      return [];
    }
    return allowedOriginsEnv.split(",").map((origin) => origin.trim());
  }

  // Production: require explicit configuration (more secure)
  if (isProduction()) {
    return [];
  }

  // Development: allow all for convenience
  return ["*"];
}

/**
 * CORS middleware - only for browser-based requests (Swagger UI, etc.)
 * Webhooks from TradingView are server-to-server, so CORS doesn't apply to them
 */
export function corsMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const origin = req.headers.origin;
  const allowedOrigins = getAllowedOrigins();

  // If there's an origin header (cross-origin request)
  if (origin) {
    // Check if origin is allowed
    const isAllowed =
      allowedOrigins.includes("*") || allowedOrigins.includes(origin);

    if (!isAllowed) {
      // Block the request if origin is not allowed
      res.status(403).json({
        status: "error",
        message: "CORS policy: Origin not allowed",
      });
      return;
    }

    // Set CORS headers for allowed origins
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "POST, GET, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Max-Age", "86400"); // 24 hours
  }

  // Handle preflight requests
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }

  next();
}
