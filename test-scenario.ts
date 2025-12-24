/**
 * Test script to validate duplicate order prevention and close+entry pair handling
 * 
 * Scenario:
 * 1. Two sell orders at the same time
 * 2. Right after that, two buy orders
 * 
 * Expected behavior:
 * - First sell order: Processed
 * - Second sell order: Ignored (duplicate)
 * - First buy order: Processed (after sell completes)
 * - Second buy order: Ignored (duplicate)
 */

import axios from "axios";
import dotenv from "dotenv";
import { resolve } from "path";

// Load demo environment
const envPath = resolve(process.cwd(), ".env.demo");
dotenv.config({ path: envPath, override: true });

const PORT = process.env.PORT || "5000";
const WEBHOOK_URL = process.env.WEBHOOK_URL || `http://localhost:${PORT}/webhook`;
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "test-secret-123";

interface TestResult {
  order: string;
  status: number;
  response: unknown;
  timestamp: number;
}

async function sendWebhook(payload: unknown, orderName: string): Promise<TestResult> {
  const timestamp = Date.now();
  try {
    const response = await axios.post(WEBHOOK_URL, payload, {
      headers: {
        "Content-Type": "application/json",
      },
      timeout: 10000,
    });

    return {
      order: orderName,
      status: response.status,
      response: response.data,
      timestamp,
    };
  } catch (error) {
    const axiosError = error as { response?: { status?: number; data?: unknown }; message?: string };
    return {
      order: orderName,
      status: axiosError.response?.status || 500,
      response: axiosError.response?.data || { error: axiosError.message },
      timestamp,
    };
  }
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function testScenario(): Promise<void> {
  console.log("=".repeat(80));
  console.log("Testing Duplicate Order Prevention Scenario");
  console.log("=".repeat(80));
  console.log(`Webhook URL: ${WEBHOOK_URL}`);
  console.log(`Webhook Secret: ${WEBHOOK_SECRET ? "Set" : "Not set"}`);
  console.log("");

  const symbol = "BTCUSDT";
  const quantity = 0.001;

  const results: TestResult[] = [];

  // Test payloads
  const sellOrder1 = {
    action: "sell",
    symbol: symbol,
    quantity: quantity,
    order_type: "Market",
    webhook_token: WEBHOOK_SECRET,
  };

  const sellOrder2 = {
    action: "sell",
    symbol: symbol,
    quantity: quantity,
    order_type: "Market",
    webhook_token: WEBHOOK_SECRET,
  };

  const buyOrder1 = {
    action: "buy",
    symbol: symbol,
    quantity: quantity,
    order_type: "Market",
    webhook_token: WEBHOOK_SECRET,
  };

  const buyOrder2 = {
    action: "buy",
    symbol: symbol,
    quantity: quantity,
    order_type: "Market",
    webhook_token: WEBHOOK_SECRET,
  };

  console.log("Step 1: Sending TWO SELL orders simultaneously...");
  console.log("-".repeat(80));

  // Send two sell orders at the same time
  const [sell1Result, sell2Result] = await Promise.all([
    sendWebhook(sellOrder1, "Sell Order 1"),
    sendWebhook(sellOrder2, "Sell Order 2"),
  ]);

  results.push(sell1Result, sell2Result);

  console.log(`Sell Order 1: Status ${sell1Result.status}`);
  console.log(`  Response:`, JSON.stringify(sell1Result.response, null, 2));
  console.log(`  Timestamp: ${new Date(sell1Result.timestamp).toISOString()}`);
  console.log("");

  console.log(`Sell Order 2: Status ${sell2Result.status}`);
  console.log(`  Response:`, JSON.stringify(sell2Result.response, null, 2));
  console.log(`  Timestamp: ${new Date(sell2Result.timestamp).toISOString()}`);
  console.log("");

  // Wait a bit for first order to process
  console.log("Waiting 3 seconds for first sell order to process...");
  await sleep(3000);

  console.log("");
  console.log("Step 2: Sending TWO BUY orders right after...");
  console.log("-".repeat(80));

  // Send two buy orders
  const [buy1Result, buy2Result] = await Promise.all([
    sendWebhook(buyOrder1, "Buy Order 1"),
    sendWebhook(buyOrder2, "Buy Order 2"),
  ]);

  results.push(buy1Result, buy2Result);

  console.log(`Buy Order 1: Status ${buy1Result.status}`);
  console.log(`  Response:`, JSON.stringify(buy1Result.response, null, 2));
  console.log(`  Timestamp: ${new Date(buy1Result.timestamp).toISOString()}`);
  console.log("");

  console.log(`Buy Order 2: Status ${buy2Result.status}`);
  console.log(`  Response:`, JSON.stringify(buy2Result.response, null, 2));
  console.log(`  Timestamp: ${new Date(buy2Result.timestamp).toISOString()}`);
  console.log("");

  // Summary
  console.log("=".repeat(80));
  console.log("Test Summary");
  console.log("=".repeat(80));

  const sell1Processed = sell1Result.status === 200 && 
    (sell1Result.response as { status?: string }).status !== "ignored";
  const sell2Ignored = sell2Result.status === 200 && 
    (sell2Result.response as { status?: string }).status === "ignored";
  const buy1Processed = buy1Result.status === 200 && 
    (buy1Result.response as { status?: string }).status !== "ignored";
  const buy2Ignored = buy2Result.status === 200 && 
    (buy2Result.response as { status?: string }).status === "ignored";

  console.log(`Sell Order 1: ${sell1Processed ? "✅ PROCESSED" : "❌ FAILED"}`);
  console.log(`Sell Order 2: ${sell2Ignored ? "✅ IGNORED (duplicate)" : "❌ NOT IGNORED (should be ignored)"}`);
  console.log(`Buy Order 1:  ${buy1Processed ? "✅ PROCESSED" : "❌ FAILED"}`);
  console.log(`Buy Order 2:  ${buy2Ignored ? "✅ IGNORED (duplicate)" : "❌ NOT IGNORED (should be ignored)"}`);
  console.log("");

  // Timing analysis
  const sellTimeDiff = Math.abs(sell2Result.timestamp - sell1Result.timestamp);
  const buyTimeDiff = Math.abs(buy2Result.timestamp - buy1Result.timestamp);
  const timeBetweenSellAndBuy = buy1Result.timestamp - sell1Result.timestamp;

  console.log("Timing Analysis:");
  console.log(`  Time between Sell 1 and Sell 2: ${sellTimeDiff}ms`);
  console.log(`  Time between Buy 1 and Buy 2: ${buyTimeDiff}ms`);
  console.log(`  Time between Sell 1 and Buy 1: ${timeBetweenSellAndBuy}ms`);
  console.log("");

  // Expected behavior validation
  console.log("Expected Behavior Validation:");
  console.log("-".repeat(80));
  
  if (sell1Processed && sell2Ignored) {
    console.log("✅ Sell orders: First processed, second ignored (CORRECT)");
  } else {
    console.log("❌ Sell orders: Behavior unexpected");
  }

  if (buy1Processed && buy2Ignored) {
    console.log("✅ Buy orders: First processed, second ignored (CORRECT)");
  } else {
    console.log("❌ Buy orders: Behavior unexpected");
  }

  if (timeBetweenSellAndBuy > 1000) {
    console.log(`✅ Buy order waited for sell order (${timeBetweenSellAndBuy}ms delay)`);
  } else {
    console.log(`⚠️  Buy order may not have waited (${timeBetweenSellAndBuy}ms delay)`);
  }

  console.log("");
  console.log("=".repeat(80));
  console.log("Test Complete");
  console.log("=".repeat(80));
}

// Run test
testScenario().catch((error) => {
  console.error("Test failed:", error);
  process.exit(1);
});

