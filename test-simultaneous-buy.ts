/**
 * Test script to send two simultaneous BUY orders
 *
 * Usage: npx ts-node test-simultaneous-buy.ts
 */

import axios from "axios";
import dotenv from "dotenv";
import { resolve } from "path";

// Load demo environment
const envPath = resolve(process.cwd(), ".env.demo");
dotenv.config({ path: envPath, override: true });

const PORT = process.env.PORT || "5000";
const WEBHOOK_URL = `http://localhost:${PORT}/webhook`;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "test-secret-123";

const SYMBOL = "BTCUSDT";
const QUANTITY = 0.001; // Smaller quantity to avoid balance issues

interface TestResult {
  order: string;
  status: number;
  response: unknown;
  timestamp: number;
}

async function sendWebhook(
  payload: unknown,
  orderName: string
): Promise<TestResult> {
  const timestamp = Date.now();
  try {
    const response = await axios.post(WEBHOOK_URL, payload, {
      headers: {
        "Content-Type": "application/json",
      },
      timeout: 15000,
    });

    return {
      order: orderName,
      status: response.status,
      response: response.data,
      timestamp,
    };
  } catch (error) {
    const axiosError = error as {
      response?: { status?: number; data?: unknown };
      message?: string;
    };
    return {
      order: orderName,
      status: axiosError.response?.status || 500,
      response: axiosError.response?.data || { error: axiosError.message },
      timestamp,
    };
  }
}

async function testSimultaneousBuy(): Promise<void> {
  console.log("=".repeat(80));
  console.log("Testing Simultaneous BUY Orders");
  console.log("=".repeat(80));
  console.log(`Webhook URL: ${WEBHOOK_URL}`);
  console.log(`Symbol: ${SYMBOL}`);
  console.log(`Quantity: ${QUANTITY}`);
  console.log(`Order Type: Market (current price)`);
  console.log("");

  const buyOrder1 = {
    action: "buy",
    symbol: SYMBOL,
    quantity: QUANTITY,
    order_type: "Market",
    webhook_token: WEBHOOK_SECRET,
  };

  const buyOrder2 = {
    action: "buy",
    symbol: SYMBOL,
    quantity: QUANTITY,
    order_type: "Market",
    webhook_token: WEBHOOK_SECRET,
  };

  console.log("Sending TWO BUY orders simultaneously...");
  console.log("-".repeat(80));

  // Send both orders at the exact same time
  const [order1Result, order2Result] = await Promise.all([
    sendWebhook(buyOrder1, "BUY Order 1"),
    sendWebhook(buyOrder2, "BUY Order 2"),
  ]);

  console.log(`BUY Order 1: Status ${order1Result.status}`);
  console.log(`  Response:`, JSON.stringify(order1Result.response, null, 2));
  console.log(`  Timestamp: ${new Date(order1Result.timestamp).toISOString()}`);
  console.log("");

  console.log(`BUY Order 2: Status ${order2Result.status}`);
  console.log(`  Response:`, JSON.stringify(order2Result.response, null, 2));
  console.log(`  Timestamp: ${new Date(order2Result.timestamp).toISOString()}`);
  console.log("");

  // Timing analysis
  const timeDiff = Math.abs(order2Result.timestamp - order1Result.timestamp);
  console.log("=".repeat(80));
  console.log("Test Results");
  console.log("=".repeat(80));
  console.log(`Time difference between orders: ${timeDiff}ms`);
  console.log("");

  const order1Success =
    order1Result.status === 200 &&
    (order1Result.response as { status?: string }).status === "success";
  const order2Success =
    order2Result.status === 200 &&
    (order2Result.response as { status?: string }).status === "success";

  console.log(
    `Order 1: ${order1Success ? "✅ PROCESSED" : "❌ FAILED/REJECTED"}`
  );
  console.log(
    `Order 2: ${order2Success ? "✅ PROCESSED" : "❌ FAILED/REJECTED"}`
  );
  console.log("");

  if (order1Success && order2Success) {
    const order1Id = (
      order1Result.response as { result?: { orderId?: string } }
    )?.result?.orderId;
    const order2Id = (
      order2Result.response as { result?: { orderId?: string } }
    )?.result?.orderId;

    console.log("⚠️  Both orders were processed!");
    console.log(`   Order 1 ID: ${order1Id || "N/A"}`);
    console.log(`   Order 2 ID: ${order2Id || "N/A"}`);
    console.log("");
    console.log(
      "Note: Since duplicate prevention was removed, both orders execute."
    );
    console.log(
      "This means you will have 2x the position size (0.38 total instead of 0.19)."
    );
  } else if (order1Success && !order2Success) {
    console.log(
      "✅ Only first order processed (expected with sequential processing)"
    );
  } else if (!order1Success && order2Success) {
    console.log("⚠️  Only second order processed (unexpected)");
  } else {
    console.log("❌ Both orders failed");
  }

  console.log("");
  console.log("=".repeat(80));
}

// Run test
testSimultaneousBuy().catch((error) => {
  console.error("Test failed:", error);
  process.exit(1);
});
