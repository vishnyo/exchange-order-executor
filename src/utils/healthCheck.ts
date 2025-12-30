import { Request, Response } from "express";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel } from "src/types";

/**
 * Health check endpoint handler
 * Returns service status for Render health checks
 * This endpoint bypasses HTTPS enforcement to work with Render's health check system
 */
export function healthCheckHandler(req: Request, res: Response): void {
  logWithContext(LogLevel.Info, "Health check request");
  res.status(200).json({
    status: "ok",
    service: "tradingview-bybit-bot",
    timestamp: new Date().toISOString(),
  });
}
