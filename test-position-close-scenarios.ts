/**
 * Test script to verify order tracking when:
 * 1. There's an existing position and a new order closes it
 * 2. Orders are placed with delays after previous ones are filled
 */

import { BybitClient } from "./src/clients/bybit-rest/bybit.rest.client";
import { loadEnvironment } from "./src/utils/envLoader";
import { OrderType, Action } from "./src/core/types";
import { logWithContext, logger } from "./src/infrastructure/logger/logger";
import { LogLevel } from "./src/infrastructure/logger/logger.types";

async function testPositionCloseScenarios() {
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
    const quantity = 0.01;

    logWithContext(LogLevel.Info, "=== TEST SCENARIO 1: Existing Position + Order Closes It ===", {
      symbol,
      quantity,
    });

    // Step 1: Place a buy order to create a position
    logWithContext(LogLevel.Info, "Step 1: Placing buy order to create position", {
      symbol,
      quantity,
    });

    const buyResult1 = await bybitClient.placeOrder({
      symbol,
      action: Action.Buy,
      orderType: OrderType.Market,
      quantity,
    });

    if (!buyResult1.success || !buyResult1.orderId) {
      logWithContext(LogLevel.Error, "Failed to place buy order", {
        error: buyResult1.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Buy order #1 placed", {
      orderId: buyResult1.orderId,
    });

    // Wait for it to fill
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Check position exists
    const positions1 = await bybitClient.getPositions(symbol);
    const positionsResult1 = positions1 as {
      retCode: number;
      result?: { list?: Array<{ side: string; size: string }> };
    };

    if (positionsResult1.retCode === 0 && positionsResult1.result?.list) {
      const position1 = positionsResult1.result.list[0];
      const positionSize1 = parseFloat(position1.size || "0");
      logWithContext(LogLevel.Info, "Position exists", {
        side: position1.side,
        size: position1.size,
        positionSize: positionSize1,
      });

      if (positionSize1 === 0) {
        logWithContext(LogLevel.Warn, "Position size is 0, cannot test scenario 1");
        return;
      }
    }

    // Step 2: Place a sell order that closes the position
    logWithContext(LogLevel.Info, "Step 2: Placing sell order to CLOSE existing position", {
      symbol,
      quantity,
      note: "This order should close the existing position",
    });

    const sellResult1 = await bybitClient.placeOrder({
      symbol,
      action: Action.Sell,
      orderType: OrderType.Market,
      quantity,
    });

    if (!sellResult1.success || !sellResult1.orderId) {
      logWithContext(LogLevel.Error, "Failed to place sell order", {
        error: sellResult1.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Sell order #1 placed (should close position)", {
      orderId: sellResult1.orderId,
    });

    // Check order status immediately
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const sellOrderStatus1 = await bybitClient.getOrderStatus(
      sellResult1.orderId,
      symbol,
      OrderType.Market
    );

    logWithContext(LogLevel.Info, "Sell order #1 status (CLOSES POSITION)", {
      orderId: sellResult1.orderId,
      orderStatus: sellOrderStatus1.orderStatus,
      filled: sellOrderStatus1.filled,
      filledPrice: sellOrderStatus1.filledPrice,
    });

    // Check position after sell
    const positions2 = await bybitClient.getPositions(symbol);
    const positionsResult2 = positions2 as {
      retCode: number;
      result?: { list?: Array<{ side: string; size: string }> };
    };

    if (positionsResult2.retCode === 0 && positionsResult2.result?.list) {
      const position2 = positionsResult2.result.list[0];
      const positionSize2 = parseFloat(position2.size || "0");
      logWithContext(LogLevel.Info, "Position after sell order", {
        side: position2.side,
        size: position2.size,
        positionSize: positionSize2,
        closed: positionSize2 === 0,
      });
    }

    logWithContext(LogLevel.Info, "=== TEST SCENARIO 2: Delayed Third Order ===", {
      symbol,
      quantity,
    });

    // Step 3: Place second buy order
    logWithContext(LogLevel.Info, "Step 3: Placing buy order #2", {
      symbol,
      quantity,
    });

    const buyResult2 = await bybitClient.placeOrder({
      symbol,
      action: Action.Buy,
      orderType: OrderType.Market,
      quantity,
    });

    if (!buyResult2.success || !buyResult2.orderId) {
      logWithContext(LogLevel.Error, "Failed to place buy order #2", {
        error: buyResult2.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Buy order #2 placed", {
      orderId: buyResult2.orderId,
    });

    // Wait for it to fill
    await new Promise((resolve) => setTimeout(resolve, 2000));

    const buyOrderStatus2 = await bybitClient.getOrderStatus(
      buyResult2.orderId,
      symbol,
      OrderType.Market
    );

    logWithContext(LogLevel.Info, "Buy order #2 status", {
      orderId: buyResult2.orderId,
      orderStatus: buyOrderStatus2.orderStatus,
      filled: buyOrderStatus2.filled,
    });

    // Step 4: Place third buy order (with delay)
    logWithContext(LogLevel.Info, "Step 4: Waiting 3 seconds before placing buy order #3", {
      symbol,
      quantity,
      delay: "3 seconds",
    });

    await new Promise((resolve) => setTimeout(resolve, 3000));

    logWithContext(LogLevel.Info, "Step 5: Placing buy order #3 (after delay)", {
      symbol,
      quantity,
      note: "This order should be placed after previous orders are filled",
    });

    const buyResult3 = await bybitClient.placeOrder({
      symbol,
      action: Action.Buy,
      orderType: OrderType.Market,
      quantity,
    });

    if (!buyResult3.success || !buyResult3.orderId) {
      logWithContext(LogLevel.Error, "Failed to place buy order #3", {
        error: buyResult3.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Buy order #3 placed", {
      orderId: buyResult3.orderId,
    });

    // Wait and check status
    await new Promise((resolve) => setTimeout(resolve, 2000));

    const buyOrderStatus3 = await bybitClient.getOrderStatus(
      buyResult3.orderId,
      symbol,
      OrderType.Market
    );

    logWithContext(LogLevel.Info, "Buy order #3 status", {
      orderId: buyResult3.orderId,
      orderStatus: buyOrderStatus3.orderStatus,
      filled: buyOrderStatus3.filled,
    });

    // Summary
    logWithContext(LogLevel.Info, "=== SUMMARY ===", {
      ordersPlaced: 4,
      orders: [
        {
          order: "Buy #1",
          orderId: buyResult1.orderId,
          purpose: "Create position",
        },
        {
          order: "Sell #1",
          orderId: sellResult1.orderId,
          purpose: "Close position (SCENARIO 1)",
          status: sellOrderStatus1.orderStatus,
          filled: sellOrderStatus1.filled,
        },
        {
          order: "Buy #2",
          orderId: buyResult2.orderId,
          purpose: "First order in sequence",
          status: buyOrderStatus2.orderStatus,
          filled: buyOrderStatus2.filled,
        },
        {
          order: "Buy #3",
          orderId: buyResult3.orderId,
          purpose: "Delayed order (SCENARIO 2)",
          status: buyOrderStatus3.orderStatus,
          filled: buyOrderStatus3.filled,
        },
      ],
    });

    logWithContext(LogLevel.Info, "Test scenarios complete", {
      symbol,
    });

  } catch (error) {
    logWithContext(LogLevel.Error, "Error during test scenarios", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }
}

// Run the test
testPositionCloseScenarios()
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

