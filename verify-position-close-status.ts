/**
 * Script to verify order status when closing a position
 * 
 * This script:
 * 1. Places a buy order to open a position
 * 2. Waits for it to fill
 * 3. Places a sell order to close the position
 * 4. Checks the status of both orders from the API
 */

import { BybitClient } from "./src/clients/bybit-rest/bybit.rest.client";
import { loadEnvironment } from "./src/utils/envLoader";
import { OrderType, Action } from "./src/core/types";
import { logWithContext, logger } from "./src/infrastructure/logger/logger";
import { LogLevel } from "./src/infrastructure/logger/logger.types";

async function verifyPositionCloseStatus() {
  try {
    // Load environment
    loadEnvironment();
    
    const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
    const mode = isDemoTrading ? "DEMO_TRADING" : "PRODUCTION";
    logger.info("Environment loaded", { mode });

    // Initialize Bybit client
    const bybitClient = new BybitClient({
      apiKey: process.env.BYBIT_API_KEY || "",
      apiSecret: process.env.BYBIT_API_SECRET || "",
      demoTrading: isDemoTrading,
    });

    const symbol = "ETHUSDT";
    const quantity = 0.01; // Small quantity for testing

    logWithContext(LogLevel.Info, "Starting position close status verification", {
      symbol,
      quantity,
    });

    // Step 1: Place a buy order to open a position
    logWithContext(LogLevel.Info, "Step 1: Placing buy order to open position", {
      symbol,
      quantity,
    });

    const buyResult = await bybitClient.placeOrder({
      symbol,
      action: Action.Buy,
      orderType: OrderType.Market,
      quantity,
    });

    if (!buyResult.success || !buyResult.orderId) {
      logWithContext(LogLevel.Error, "Failed to place buy order", {
        error: buyResult.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Buy order placed", {
      orderId: buyResult.orderId,
    });

    // Step 2: Wait for buy order to fill and check status
    logWithContext(LogLevel.Info, "Step 2: Waiting for buy order to fill...", {
      orderId: buyResult.orderId,
    });

    let buyOrderFilled = false;
    let attempts = 0;
    const maxAttempts = 30; // Wait up to 30 seconds

    while (!buyOrderFilled && attempts < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      attempts++;

      const buyOrderStatus = await bybitClient.getOrderStatus(
        buyResult.orderId,
        symbol
      );

      logWithContext(LogLevel.Info, "Buy order status check", {
        attempt: attempts,
        orderId: buyResult.orderId,
        orderStatus: buyOrderStatus.orderStatus,
        filled: buyOrderStatus.filled,
        filledPrice: buyOrderStatus.filledPrice,
        data: buyOrderStatus.data,
      });

      if (buyOrderStatus.filled) {
        buyOrderFilled = true;
        logWithContext(LogLevel.Info, "Buy order filled", {
          orderId: buyResult.orderId,
          filledPrice: buyOrderStatus.filledPrice,
          orderStatus: buyOrderStatus.orderStatus,
          data: buyOrderStatus.data,
        });
      }
    }

    if (!buyOrderFilled) {
      logWithContext(LogLevel.Warn, "Buy order not filled within timeout", {
        orderId: buyResult.orderId,
      });
      return;
    }

    // Step 3: Get position to verify it exists
    logWithContext(LogLevel.Info, "Step 3: Checking position", {
      symbol,
    });

    const positions = await bybitClient.getPositions(symbol);
    const positionsResult = positions as {
      retCode: number;
      result?: { list?: Array<{ side: string; size: string; avgPrice: string }> };
    };

    if (positionsResult.retCode === 0 && positionsResult.result?.list) {
      const position = positionsResult.result.list[0];
      logWithContext(LogLevel.Info, "Position found", {
        side: position.side,
        size: position.size,
        avgPrice: position.avgPrice,
      });
    }

    // Step 4: Place a sell order to close the position
    logWithContext(LogLevel.Info, "Step 4: Placing sell order to close position", {
      symbol,
      quantity,
    });

    const sellResult = await bybitClient.placeOrder({
      symbol,
      action: Action.Sell,
      orderType: OrderType.Market,
      quantity,
    });

    if (!sellResult.success || !sellResult.orderId) {
      logWithContext(LogLevel.Error, "Failed to place sell order", {
        error: sellResult.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Sell order placed", {
      orderId: sellResult.orderId,
    });

    // Step 5: Wait for sell order to fill and check status
    logWithContext(LogLevel.Info, "Step 5: Waiting for sell order to fill...", {
      orderId: sellResult.orderId,
    });

    let sellOrderFilled = false;
    attempts = 0;

    while (!sellOrderFilled && attempts < maxAttempts) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      attempts++;

      const sellOrderStatus = await bybitClient.getOrderStatus(
        sellResult.orderId,
        symbol
      );

      logWithContext(LogLevel.Info, "Sell order status check (CLOSING POSITION)", {
        attempt: attempts,
        orderId: sellResult.orderId,
        orderStatus: sellOrderStatus.orderStatus,
        filled: sellOrderStatus.filled,
        filledPrice: sellOrderStatus.filledPrice,
        data: sellOrderStatus.data,
        // Log all available properties from data
        dataKeys: sellOrderStatus.data ? Object.keys(sellOrderStatus.data) : [],
      });

      if (sellOrderStatus.filled) {
        sellOrderFilled = true;
        logWithContext(LogLevel.Info, "Sell order filled (POSITION CLOSED)", {
          orderId: sellResult.orderId,
          filledPrice: sellOrderStatus.filledPrice,
          orderStatus: sellOrderStatus.orderStatus,
          data: sellOrderStatus.data,
        });
      }
    }

    // Step 6: Final status comparison
    logWithContext(LogLevel.Info, "Step 6: Final status comparison", {
      buyOrderId: buyResult.orderId,
      sellOrderId: sellResult.orderId,
    });

    const finalBuyStatus = await bybitClient.getOrderStatus(
      buyResult.orderId,
      symbol
    );
    const finalSellStatus = await bybitClient.getOrderStatus(
      sellResult.orderId,
      symbol
    );

    logWithContext(LogLevel.Info, "=== FINAL STATUS COMPARISON ===", {
      buyOrder: {
        orderId: buyResult.orderId,
        orderStatus: finalBuyStatus.orderStatus,
        filled: finalBuyStatus.filled,
        filledPrice: finalBuyStatus.filledPrice,
        data: finalBuyStatus.data,
      },
      sellOrder: {
        orderId: sellResult.orderId,
        orderStatus: finalSellStatus.orderStatus,
        filled: finalSellStatus.filled,
        filledPrice: finalSellStatus.filledPrice,
        data: finalSellStatus.data,
        note: "This order closed the position",
      },
    });

    // Step 7: Check position again to verify it's closed
    const finalPositions = await bybitClient.getPositions(symbol);
    const finalPositionsResult = finalPositions as {
      retCode: number;
      result?: { list?: Array<{ side: string; size: string }> };
    };

    if (finalPositionsResult.retCode === 0 && finalPositionsResult.result?.list) {
      const finalPosition = finalPositionsResult.result.list[0];
      const positionSize = parseFloat(finalPosition.size || "0");
      
      if (positionSize === 0) {
        logWithContext(LogLevel.Info, "Position successfully closed", {
          symbol,
        });
      } else {
        logWithContext(LogLevel.Warn, "Position still open", {
          symbol,
          size: finalPosition.size,
        });
      }
    }

    logWithContext(LogLevel.Info, "Verification complete", {
      symbol,
    });

  } catch (error) {
    logWithContext(LogLevel.Error, "Error during verification", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }
}

// Run the verification
verifyPositionCloseStatus()
  .then(() => {
    logWithContext(LogLevel.Info, "Script completed");
    process.exit(0);
  })
  .catch((error) => {
    logWithContext(LogLevel.Error, "Script failed", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    process.exit(1);
  });

