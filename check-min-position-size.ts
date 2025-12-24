/**
 * Script to check minimum position size for a trading symbol
 *
 * Usage: npx ts-node check-min-position-size.ts BTCUSDT
 */

import axios from "axios";
import dotenv from "dotenv";
import { resolve } from "path";

// Load demo environment
const envPath = resolve(process.cwd(), ".env.demo");
dotenv.config({ path: envPath, override: true });

const PORT = process.env.PORT || "5000";
const BASE_URL = `http://localhost:${PORT}`;

async function checkMinPositionSize(symbol: string): Promise<void> {
  console.log("=".repeat(80));
  console.log(`Checking Minimum Position Size for ${symbol}`);
  console.log("=".repeat(80));
  console.log("");

  try {
    // First, check if server is running
    const healthCheck = await axios.get(`${BASE_URL}/health`);
    console.log(`✅ Server is running (Mode: ${healthCheck.data.mode})`);
    console.log("");

    console.log("Minimum Position Size Validation:");
    console.log("-".repeat(80));
    console.log("");
    console.log("The system validates minimum position size in TWO layers:");
    console.log("");
    console.log("1. Basic Validation (validators.ts):");
    console.log("   - MIN_QUANTITY = 0.00000001 (hardcoded constant)");
    console.log("   - This is a basic sanity check");
    console.log("");
    console.log("2. Bybit Instrument Info (bybit-client-sdk.ts):");
    console.log("   - Fetches minOrderQty from Bybit API");
    console.log("   - Fetches qtyStep (quantity step/increment)");
    console.log("   - Validates: quantity >= minOrderQty");
    console.log("   - Rounds quantity to qtyStep if needed");
    console.log("");

    // Test with a very small quantity to see the actual error
    console.log("Testing with very small quantity to see actual minimum:");
    console.log("-".repeat(80));

    const testQuantities = [
      0.00000001, // MIN_QUANTITY constant
      0.0000001,
      0.000001,
      0.00001,
      0.0001,
      0.001, // Common minimum for BTC
    ];

    let foundMinimum = false;

    for (const qty of testQuantities) {
      try {
        const response = await axios.post(
          `${BASE_URL}/webhook`,
          {
            action: "buy",
            symbol: symbol,
            quantity: qty,
            order_type: "Market",
            webhook_token: process.env.WEBHOOK_SECRET || "test-secret-123",
          },
          {
            timeout: 5000,
            validateStatus: () => true, // Don't throw on any status
          }
        );

        if (response.status === 200) {
          const data = response.data as {
            status?: string;
            error?: string;
            result?: unknown;
          };
          if (data.status === "success") {
            console.log(`✅ Quantity ${qty}: ACCEPTED`);
            if (!foundMinimum) {
              console.log(
                `   → Minimum position size appears to be ${qty} or smaller`
              );
              foundMinimum = true;
            }
          } else if (data.status === "ignored") {
            console.log(
              `⚠️  Quantity ${qty}: IGNORED (duplicate detection - try again)`
            );
          } else if (data.error) {
            console.log(`❌ Quantity ${qty}: REJECTED`);
            console.log(`   Error: ${data.error}`);
            if (
              data.error.includes("minimum") ||
              data.error.includes("min") ||
              data.error.includes("too small") ||
              data.error.includes("invalid")
            ) {
              console.log(`   ⚠️  This quantity is below the minimum!`);
              if (!foundMinimum) {
                console.log(
                  `   → Minimum position size is likely GREATER than ${qty}`
                );
              }
            }
          }
        } else {
          const errorData = response.data as { error?: string };
          console.log(`❌ Quantity ${qty}: HTTP ${response.status}`);
          if (errorData.error) {
            console.log(`   Error: ${errorData.error}`);
          }
        }
      } catch (error) {
        const axiosError = error as {
          response?: { status?: number; data?: unknown };
          message?: string;
        };
        if (axiosError.response?.status === 400) {
          const errorData = axiosError.response.data as { error?: string };
          console.log(`❌ Quantity ${qty}: REJECTED`);
          console.log(`   Error: ${errorData.error || "Bad Request"}`);
          if (
            errorData.error?.includes("minimum") ||
            errorData.error?.includes("min") ||
            errorData.error?.includes("too small") ||
            errorData.error?.includes("invalid")
          ) {
            console.log(`   ⚠️  This quantity is below the minimum!`);
            if (!foundMinimum) {
              console.log(
                `   → Minimum position size is likely GREATER than ${qty}`
              );
            }
          }
        } else {
          console.log(`❌ Quantity ${qty}: ERROR - ${axiosError.message}`);
        }
      }

      // Small delay between requests
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }

    console.log("");
    console.log("=".repeat(80));
    console.log("Summary:");
    console.log("-".repeat(80));
    console.log("• Basic validation: MIN_QUANTITY = 0.00000001");
    console.log(
      "• Bybit validation: minOrderQty (fetched from API per symbol)"
    );
    console.log("• Quantity step: qtyStep (rounds to valid increment)");
    console.log("");
    console.log("To get exact minimum for a symbol:");
    console.log("1. Check Bybit API documentation");
    console.log("2. Query instrument info via Bybit API");
    console.log("3. Check the error message when placing a too-small order");
    console.log("=".repeat(80));
  } catch (error) {
    console.error("Error:", error);
    process.exit(1);
  }
}

// Get symbol from command line or use default
const symbol = process.argv[2] || "BTCUSDT";

checkMinPositionSize(symbol.toUpperCase()).catch((error) => {
  console.error("Failed:", error);
  process.exit(1);
});
