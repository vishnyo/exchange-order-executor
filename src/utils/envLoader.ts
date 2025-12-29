import dotenv from "dotenv";
import { resolve } from "path";
import { logWithContext } from "src/services/logger/logger";
import { LogLevel, TradingMode } from "src/types";

export function loadEnvironment(): void {
  let envFile: string | null = null;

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

  // Only load env file if a specific environment is specified
  if (envFile) {
    const envPath = resolve(process.cwd(), envFile);
    const envLoaded = dotenv.config({ path: envPath, override: true });

    if (envLoaded.error) {
      // Only warn in development, exit in production
      const isProduction =
        process.env.NODE_ENV === "production" ||
        process.argv.includes("--prod");

      if (isProduction) {
        logWithContext(
          LogLevel.Error,
          `Error: Could not load ${envFile}: ${envLoaded.error.message}`
        );
        process.exit(1);
      } else {
        logWithContext(
          LogLevel.Warn,
          `Warning: Could not load ${envFile}: ${envLoaded.error.message}. Continuing with environment variables...`
        );
      }
    } else {
      logWithContext(LogLevel.Info, `Loaded environment file: ${envFile}`);
    }
  } else {
    // No specific environment file, use system environment variables only
    logWithContext(
      LogLevel.Info,
      "No environment file specified. Using system environment variables only."
    );
  }

  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
  const isProduction =
    process.env.NODE_ENV === "production" || process.argv.includes("--prod");

  // Determine mode: if no explicit production flag and not demo trading, default to demo for safety
  const mode =
    isDemoTrading || (!isProduction && !process.env.BYBIT_DEMO_TRADING)
      ? TradingMode.Demo
      : TradingMode.Production;

  if (!isDemoTrading && !process.env.WEBHOOK_SECRET) {
    if (isProduction) {
      logWithContext(
        LogLevel.Error,
        `Production environment detected, WEBHOOK_SECRET is not set!`
      );
      process.exit(1);
    } else {
      logWithContext(
        LogLevel.Warn,
        `Warning: WEBHOOK_SECRET is not set. Webhook validation will be skipped in demo mode.`
      );
    }
  }

  logWithContext(LogLevel.Info, `Environment configuration`, {
    envFile: envFile || "none (using system env vars)",
    mode,
  });
}
