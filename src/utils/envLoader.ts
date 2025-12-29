import dotenv from "dotenv";
import { resolve } from "path";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel, TradingMode } from "src/types";

export function loadEnvironment(): void {
  let envFile = ".env";

  if (
    process.env.NODE_ENV === "testnet" ||
    process.argv.includes("--testnet")
  ) {
    envFile = ".env.testnet";
  } else if (
    process.env.NODE_ENV === "demo" ||
    process.argv.includes("--demo")
  ) {
    envFile = ".env.demo";
  } else if (
    process.env.NODE_ENV === "production" ||
    process.argv.includes("--prod")
  ) {
    envFile = ".env.production";
  }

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
