/**
 * Bybit API Verification Script
 * 
 * This script makes actual API requests to Bybit to verify:
 * 1. What properties are returned in order responses
 * 2. What status values are used
 * 3. The structure of order objects
 * 
 * Usage:
 *   npm run verify-api
 *   or
 *   npx ts-node verify-bybit-api.ts
 */

import { RestClientV5 } from "bybit-api";
import { loadEnvironment } from "./src/utils/envLoader";
import { BYBIT_CATEGORY_LINEAR, BYBIT_SUCCESS_CODE } from "./src/core/constants";

// Load environment variables
loadEnvironment();

const apiKey = process.env.BYBIT_API_KEY || "";
const apiSecret = process.env.BYBIT_API_SECRET || "";
const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

if (!apiKey || !apiSecret) {
  console.error("❌ Error: BYBIT_API_KEY and BYBIT_API_SECRET must be set in environment");
  process.exit(1);
}

const client = new RestClientV5({
  key: apiKey,
  secret: apiSecret,
  testnet: isDemoTrading,
});

interface OrderData {
  [key: string]: unknown;
}

/**
 * Verify open orders API
 */
async function verifyOpenOrders(symbol: string): Promise<void> {
  console.log("\n" + "=".repeat(80));
  console.log(`📋 Verifying Open Orders API for ${symbol}`);
  console.log("=".repeat(80));

  try {
    const result = await client.getActiveOrders({
      category: BYBIT_CATEGORY_LINEAR,
      symbol: symbol,
    });

    console.log("\n✅ API Response Structure:");
    console.log(JSON.stringify(result, null, 2));

    if (result && result.retCode === BYBIT_SUCCESS_CODE && result.result) {
      const orderList = Array.isArray(result.result.list)
        ? result.result.list
        : [];

      console.log(`\n📊 Found ${orderList.length} open order(s)`);

      if (orderList.length > 0) {
        const firstOrder = orderList[0] as OrderData;

        console.log("\n🔍 First Order - All Properties:");
        console.log(JSON.stringify(firstOrder, null, 2));

        console.log("\n📝 Property Keys:");
        const keys = Object.keys(firstOrder);
        keys.forEach((key) => {
          console.log(`  - ${key}: ${JSON.stringify(firstOrder[key])}`);
        });

        console.log("\n📊 All Orders - Status Values:");
        orderList.forEach((order: unknown, index: number) => {
          const o = order as OrderData;
          console.log(
            `  Order ${index + 1}: status="${o.orderStatus}" | orderId="${o.orderId}" | orderLinkId="${o.orderLinkId || "N/A"}"`
          );
        });

        console.log("\n🔑 Key Properties Analysis:");
        const analysis: Record<string, Set<string | undefined>> = {
          orderStatus: new Set(),
          orderId: new Set(),
          orderLinkId: new Set(),
        };

        orderList.forEach((order: unknown) => {
          const o = order as OrderData;
          if (o.orderStatus) analysis.orderStatus.add(String(o.orderStatus));
          if (o.orderId) analysis.orderId.add(String(o.orderId));
          if (o.orderLinkId) analysis.orderLinkId.add(String(o.orderLinkId));
        });

        console.log("  Unique orderStatus values:", Array.from(analysis.orderStatus));
        console.log("  orderId format:", analysis.orderId.size > 0 ? "Present" : "Missing");
        console.log("  orderLinkId format:", analysis.orderLinkId.size > 0 ? "Present" : "Missing");
      } else {
        console.log("\n⚠️  No open orders found. Try placing an order first.");
      }
    } else {
      console.log("\n❌ API Error:");
      console.log(`  retCode: ${result?.retCode}`);
      console.log(`  retMsg: ${result?.retMsg}`);
    }
  } catch (error) {
    console.error("\n❌ Error fetching open orders:", error);
    if (error instanceof Error) {
      console.error("  Message:", error.message);
      console.error("  Stack:", error.stack);
    }
  }
}

/**
 * Verify order history API
 */
async function verifyOrderHistory(symbol: string): Promise<void> {
  console.log("\n" + "=".repeat(80));
  console.log(`📜 Verifying Order History API for ${symbol}`);
  console.log("=".repeat(80));

  try {
    const result = await client.getHistoricOrders({
      category: BYBIT_CATEGORY_LINEAR,
      symbol: symbol,
    });

    console.log("\n✅ API Response Structure:");
    console.log(JSON.stringify(result, null, 2));

    if (result && result.retCode === BYBIT_SUCCESS_CODE && result.result) {
      const historyList = Array.isArray(result.result.list)
        ? result.result.list
        : [];

      console.log(`\n📊 Found ${historyList.length} order(s) in history`);

      if (historyList.length > 0) {
        const firstOrder = historyList[0] as OrderData;

        console.log("\n🔍 First Order - All Properties:");
        console.log(JSON.stringify(firstOrder, null, 2));

        console.log("\n📝 Property Keys:");
        const keys = Object.keys(firstOrder);
        keys.forEach((key) => {
          console.log(`  - ${key}: ${JSON.stringify(firstOrder[key])}`);
        });

        console.log("\n📊 All Orders - Status Values:");
        historyList.slice(0, 10).forEach((order: unknown, index: number) => {
          const o = order as OrderData;
          console.log(
            `  Order ${index + 1}: status="${o.orderStatus}" | orderId="${o.orderId}" | orderLinkId="${o.orderLinkId || "N/A"}"`
          );
        });

        if (historyList.length > 10) {
          console.log(`  ... and ${historyList.length - 10} more orders`);
        }

        console.log("\n🔑 Key Properties Analysis:");
        const analysis: Record<string, Set<string | undefined>> = {
          orderStatus: new Set(),
          orderId: new Set(),
          orderLinkId: new Set(),
        };

        historyList.forEach((order: unknown) => {
          const o = order as OrderData;
          if (o.orderStatus) analysis.orderStatus.add(String(o.orderStatus));
          if (o.orderId) analysis.orderId.add(String(o.orderId));
          if (o.orderLinkId) analysis.orderLinkId.add(String(o.orderLinkId));
        });

        console.log("  Unique orderStatus values:", Array.from(analysis.orderStatus));
        console.log("  orderId format:", analysis.orderId.size > 0 ? "Present" : "Missing");
        console.log("  orderLinkId format:", analysis.orderLinkId.size > 0 ? "Present" : "Missing");
      } else {
        console.log("\n⚠️  No orders in history. Try placing an order first.");
      }
    } else {
      console.log("\n❌ API Error:");
      console.log(`  retCode: ${result?.retCode}`);
      console.log(`  retMsg: ${result?.retMsg}`);
    }
  } catch (error) {
    console.error("\n❌ Error fetching order history:", error);
    if (error instanceof Error) {
      console.error("  Message:", error.message);
      console.error("  Stack:", error.stack);
    }
  }
}

/**
 * Verify a specific order by ID
 */
async function verifySpecificOrder(
  orderId: string,
  symbol: string
): Promise<void> {
  console.log("\n" + "=".repeat(80));
  console.log(`🔍 Verifying Specific Order: ${orderId}`);
  console.log("=".repeat(80));

  // Try to find in open orders
  try {
    const openOrdersResult = await client.getActiveOrders({
      category: BYBIT_CATEGORY_LINEAR,
      symbol: symbol,
    });

    if (
      openOrdersResult &&
      openOrdersResult.retCode === BYBIT_SUCCESS_CODE &&
      openOrdersResult.result
    ) {
      const orderList = Array.isArray(openOrdersResult.result.list)
        ? openOrdersResult.result.list
        : [];

      const foundOrder = orderList.find((order: unknown) => {
        const o = order as OrderData;
        return o.orderId === orderId || o.orderLinkId === orderId;
      });

      if (foundOrder) {
        console.log("\n✅ Found in OPEN ORDERS:");
        console.log(JSON.stringify(foundOrder, null, 2));
        return;
      }
    }
  } catch (error) {
    console.log("\n⚠️  Could not check open orders:", error);
  }

  // Try to find in history
  try {
    const historyResult = await client.getHistoricOrders({
      category: BYBIT_CATEGORY_LINEAR,
      symbol: symbol,
    });

    if (
      historyResult &&
      historyResult.retCode === BYBIT_SUCCESS_CODE &&
      historyResult.result
    ) {
      const historyList = Array.isArray(historyResult.result.list)
        ? historyResult.result.list
        : [];

      const foundOrder = historyList.find((order: unknown) => {
        const o = order as OrderData;
        return o.orderId === orderId || o.orderLinkId === orderId;
      });

      if (foundOrder) {
        console.log("\n✅ Found in ORDER HISTORY:");
        console.log(JSON.stringify(foundOrder, null, 2));
        return;
      }
    }
  } catch (error) {
    console.log("\n⚠️  Could not check order history:", error);
  }

  console.log("\n❌ Order not found in open orders or history");
}

/**
 * Main verification function
 */
async function main(): Promise<void> {
  console.log("\n" + "🚀".repeat(40));
  console.log("  BYBIT API VERIFICATION SCRIPT");
  console.log("🚀".repeat(40));
  console.log(`\nMode: ${isDemoTrading ? "DEMO" : "PRODUCTION"}`);
  console.log(`API Key: ${apiKey.substring(0, 8)}...`);

  // Get symbol from command line or use default
  const symbol = process.argv[2] || "BTCUSDT";
  console.log(`\nSymbol: ${symbol}`);

  // Get specific order ID from command line if provided
  const specificOrderId = process.argv[3];

  try {
    // Verify open orders
    await verifyOpenOrders(symbol);

    // Verify order history
    await verifyOrderHistory(symbol);

    // If specific order ID provided, verify it
    if (specificOrderId) {
      await verifySpecificOrder(specificOrderId, symbol);
    }

    console.log("\n" + "=".repeat(80));
    console.log("✅ Verification Complete!");
    console.log("=".repeat(80));
    console.log("\n💡 Tips:");
    console.log("  - Check the property keys to see what's available");
    console.log("  - Check orderStatus values to see what statuses Bybit uses");
    console.log("  - Verify orderId vs orderLinkId formats");
    console.log("\n");
  } catch (error) {
    console.error("\n❌ Verification failed:", error);
    if (error instanceof Error) {
      console.error("  Message:", error.message);
      console.error("  Stack:", error.stack);
    }
    process.exit(1);
  }
}

// Run the verification
main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});

