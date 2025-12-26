import dotenv from "dotenv";
import { resolve } from "path";
import { logWithContext } from "../infrastructure/logger/logger";
import { LogLevel, TradingMode } from "../core/types";

export function loadEnvironment(): void {
  const envFile =
    process.env.NODE_ENV === "demo" || process.argv.includes("--demo")
      ? ".env.demo"
      : ".env";
  const envPath = resolve(process.cwd(), envFile);
  const envLoaded = dotenv.config({ path: envPath, override: true });

  if (envLoaded.error) {
    logWithContext(
      LogLevel.Error,
      `Warning: Could not load ${envFile}: ${envLoaded.error.message}`
    );
    process.exit(1);
  }

  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

  if (!isDemoTrading && !process.env.WEBHOOK_SECRET) {
    logWithContext(
      LogLevel.Error,
      `Production environment detected, WEBHOOK_SECRET is not set!`
    );
    process.exit(1);
  }

  const mode = isDemoTrading ? TradingMode.Demo : TradingMode.Production;

  logWithContext(LogLevel.Info, `Loaded environment`, {
    envFile,
    mode,
  });
}
