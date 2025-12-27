/**
 * Test script to verify webhook flow when:
 * 1. There's an existing position (from previous order or manual trade)
 * 2. A webhook arrives with an order in opposite direction that will close the position
 * 3. Verify the order is properly tracked and detected as filled
 */

import { BybitClient } from "./src/clients/bybit-rest/bybit.rest.client";
import { loadEnvironment } from "./src/utils/envLoader";
import { OrderType, Action } from "./src/core/types";
import { logWithContext, logger } from "./src/infrastructure/logger/logger";
import { LogLevel } from "./src/infrastructure/logger/logger.types";

async function testWebhookPositionClose() {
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

    logWithContext(LogLevel.Info, "=== TEST: Webhook with Order that Closes Existing Position ===", {
      symbol,
      quantity,
    });

    // Step 1: Create an existing position (simulating a previous order or manual trade)
    logWithContext(LogLevel.Info, "Step 1: Creating existing position (simulating previous order)", {
      symbol,
      quantity,
      action: "Buy",
    });

    const existingBuyResult = await bybitClient.placeOrder({
      symbol,
      action: Action.Buy,
      orderType: OrderType.Market,
      quantity,
    });

    if (!existingBuyResult.success || !existingBuyResult.orderId) {
      logWithContext(LogLevel.Error, "Failed to create existing position", {
        error: existingBuyResult.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Existing position created", {
      orderId: existingBuyResult.orderId,
    });

    // Wait for position to be created
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Verify position exists
    const positionsBefore = await bybitClient.getPositions(symbol);
    const positionsResultBefore = positionsBefore as {
      retCode: number;
      result?: { list?: Array<{ side: string; size: string; avgPrice: string }> };
    };

    if (positionsResultBefore.retCode === 0 && positionsResultBefore.result?.list) {
      const positionBefore = positionsResultBefore.result.list[0];
      const positionSizeBefore = parseFloat(positionBefore.size || "0");
      logWithContext(LogLevel.Info, "Existing position verified", {
        side: positionBefore.side,
        size: positionBefore.size,
        avgPrice: positionBefore.avgPrice,
        positionSize: positionSizeBefore,
      });

      if (positionSizeBefore === 0) {
        logWithContext(LogLevel.Warn, "Position size is 0, cannot test scenario");
        return;
      }
    }

    // Step 2: Simulate webhook arriving with sell order that will close the position
    // This simulates what happens when a webhook arrives and there's an existing position
    logWithContext(LogLevel.Info, "Step 2: Simulating webhook with SELL order (will close existing position)", {
      symbol,
      quantity,
      action: "Sell",
      note: "This simulates a webhook arriving when there's an existing position",
    });

    // This is what the webhook handler would do:
    // 1. Check hasPendingOrders() - should return false (no tracked orders)
    // 2. Place the sell order
    // 3. Track the order
    // 4. Order fills instantly (closes position)
    // 5. Order should be detected as filled

    const sellOrderResult = await bybitClient.placeOrder({
      symbol,
      action: Action.Sell,
      orderType: OrderType.Market,
      quantity,
    });

    if (!sellOrderResult.success || !sellOrderResult.orderId) {
      logWithContext(LogLevel.Error, "Failed to place sell order (webhook simulation)", {
        error: sellOrderResult.error,
      });
      return;
    }

    logWithContext(LogLevel.Info, "Sell order placed (webhook simulation)", {
      orderId: sellOrderResult.orderId,
      note: "This order should close the existing position",
    });

    // Step 3: Check order status immediately (simulating what the system does)
    logWithContext(LogLevel.Info, "Step 3: Checking order status (simulating system check)", {
      orderId: sellOrderResult.orderId,
    });

    await new Promise((resolve) => setTimeout(resolve, 1000));

    const orderStatusCheck = await bybitClient.getOrderStatus(
      sellOrderResult.orderId,
      symbol,
      OrderType.Market
    );

    logWithContext(LogLevel.Info, "Order status check result (CLOSES POSITION)", {
      orderId: sellOrderResult.orderId,
      orderStatus: orderStatusCheck.orderStatus,
      filled: orderStatusCheck.filled,
      filledPrice: orderStatusCheck.filledPrice,
      note: "This order closed the existing position",
    });

    // Step 4: Verify position is closed
    const positionsAfter = await bybitClient.getPositions(symbol);
    const positionsResultAfter = positionsAfter as {
      retCode: number;
      result?: { list?: Array<{ side: string; size: string }> };
    };

    if (positionsResultAfter.retCode === 0 && positionsResultAfter.result?.list) {
      const positionAfter = positionsResultAfter.result.list[0];
      const positionSizeAfter = parseFloat(positionAfter.size || "0");
      logWithContext(LogLevel.Info, "Position after sell order", {
        side: positionAfter.side,
        size: positionAfter.size,
        positionSize: positionSizeAfter,
        closed: positionSizeAfter === 0,
        note: positionSizeAfter === 0 ? "Position successfully closed" : "Position partially closed",
      });
    }

    // Step 5: Check order status again after delay (simulating delayed check)
    logWithContext(LogLevel.Info, "Step 4: Checking order status again after delay (simulating delayed check)", {
      orderId: sellOrderResult.orderId,
      delay: "3 seconds",
    });

    await new Promise((resolve) => setTimeout(resolve, 3000));

    const orderStatusCheckDelayed = await bybitClient.getOrderStatus(
      sellOrderResult.orderId,
      symbol,
      OrderType.Market
    );

    logWithContext(LogLevel.Info, "Order status check result (DELAYED - after 3 seconds)", {
      orderId: sellOrderResult.orderId,
      orderStatus: orderStatusCheckDelayed.orderStatus,
      filled: orderStatusCheckDelayed.filled,
      filledPrice: orderStatusCheckDelayed.filledPrice,
      note: "This simulates what happens when the system checks order status later",
    });

    // Summary
    logWithContext(LogLevel.Info, "=== SUMMARY ===", {
      scenario: "Webhook with order that closes existing position",
      existingPosition: {
        orderId: existingBuyResult.orderId,
        action: "Buy",
        purpose: "Create existing position",
      },
      webhookOrder: {
        orderId: sellOrderResult.orderId,
        action: "Sell",
        purpose: "Close existing position (webhook simulation)",
        immediateStatus: {
          orderStatus: orderStatusCheck.orderStatus,
          filled: orderStatusCheck.filled,
        },
        delayedStatus: {
          orderStatus: orderStatusCheckDelayed.orderStatus,
          filled: orderStatusCheckDelayed.filled,
        },
      },
      verification: {
        positionClosed: positionsResultAfter.retCode === 0 && 
          positionsResultAfter.result?.list?.[0] && 
          parseFloat(positionsResultAfter.result.list[0].size || "0") === 0,
        orderDetectedAsFilled: orderStatusCheck.filled && orderStatusCheckDelayed.filled,
      },
    });

    logWithContext(LogLevel.Info, "Test complete", {
      symbol,
    });

  } catch (error) {
    logWithContext(LogLevel.Error, "Error during test", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
  }
}

// Run the test
testWebhookPositionClose()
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

