import { logWithContext } from "../infrastructure/logger/logger";
import { LogLevel } from "../infrastructure/logger/logger.types";

export interface NodeProcessHandlersConfig {
  onShutdown?: () => Promise<void> | void;
}

export function setupNodeProcessHandlers(
  config?: NodeProcessHandlersConfig
): void {
  process.on("unhandledRejection", (reason, promise) => {
    logWithContext(LogLevel.Error, "Unhandled Rejection", {
      reason,
      promise: promise.toString(),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
  });

  process.on("uncaughtException", (error) => {
    logWithContext(LogLevel.Error, "Uncaught Exception", {
      error: error.message,
      stack: error.stack,
    });
    // Give logger time to flush, then exit
    setTimeout(() => {
      process.exit(1);
    }, 1000);
  });

  const shutdown = async (signal: string) => {
    logWithContext(
      LogLevel.Info,
      `${signal} received, shutting down gracefully`
    );
    if (config?.onShutdown) {
      try {
        await config.onShutdown();
      } catch (error) {
        logWithContext(LogLevel.Error, "Error during shutdown", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    process.exit(0);
  };

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
