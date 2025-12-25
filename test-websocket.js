#!/usr/bin/env node

/**
 * Simple script to test WebSocket connection status
 * Usage: node test-websocket.js
 */

const BASE_URL = process.env.SERVER_URL || "http://localhost:5000";

async function testWebSocket() {
  console.log("🔌 Testing WebSocket Connection...\n");
  console.log(`Server: ${BASE_URL}\n`);

  try {
    // Check WebSocket status
    console.log("1️⃣  Checking WebSocket status...");
    const statusResponse = await fetch(`${BASE_URL}/websocket/status`);
    const status = await statusResponse.json();

    console.log("📊 WebSocket Status:");
    console.log(`   Connected: ${status.connected ? "✅" : "❌"}`);
    console.log(`   Connecting: ${status.connecting ? "🔄" : "⏸️"}`);
    console.log(`   Reconnect Attempts: ${status.reconnectAttempts}`);
    console.log(`   Subscribed Orders: ${status.subscribedOrders}`);
    console.log(`   Subscribed Symbols: ${status.subscribedSymbols}`);
    console.log(`   Mode: ${status.mode}`);
    console.log(`   Demo Trading: ${status.demoTrading ? "Yes" : "No"}\n`);

    if (!status.connected && !status.connecting) {
      console.log("⚠️  WebSocket is not connected. Attempting to reconnect...\n");
      
      const reconnectResponse = await fetch(`${BASE_URL}/websocket/reconnect`, {
        method: "POST",
      });
      const reconnectResult = await reconnectResponse.json();
      
      console.log(`   ${reconnectResult.status === "reconnecting" ? "✅" : "❌"} ${reconnectResult.message}\n`);
      
      // Wait a bit and check again
      console.log("⏳ Waiting 3 seconds for connection...\n");
      await new Promise((resolve) => setTimeout(resolve, 3000));
      
      const statusResponse2 = await fetch(`${BASE_URL}/websocket/status`);
      const status2 = await statusResponse2.json();
      
      console.log("📊 Updated WebSocket Status:");
      console.log(`   Connected: ${status2.connected ? "✅" : "❌"}`);
      console.log(`   Connecting: ${status2.connecting ? "🔄" : "⏸️"}`);
    }

    // Check general health
    console.log("\n2️⃣  Checking general health...");
    const healthResponse = await fetch(`${BASE_URL}/health`);
    const health = await healthResponse.json();
    console.log(`   Status: ${health.status}`);
    console.log(`   Service: ${health.service}\n`);

    // Check Bybit connection
    console.log("3️⃣  Checking Bybit API connection...");
    const bybitResponse = await fetch(`${BASE_URL}/verify/bybit`);
    const bybit = await bybitResponse.json();
    console.log(`   Connected: ${bybit.connected ? "✅" : "❌"}`);
    console.log(`   Authenticated: ${bybit.authenticated ? "✅" : "❌"}`);
    if (bybit.error) {
      console.log(`   Error: ${bybit.error}`);
    }
    console.log("");

    // Summary
    console.log("📋 Summary:");
    console.log(`   WebSocket: ${status.connected ? "✅ Connected" : "❌ Not Connected"}`);
    console.log(`   Bybit API: ${bybit.connected ? "✅ Connected" : "❌ Not Connected"}`);
    console.log(`   Bybit Auth: ${bybit.authenticated ? "✅ Authenticated" : "❌ Not Authenticated"}`);

    if (status.connected && bybit.connected && bybit.authenticated) {
      console.log("\n✅ All systems operational!");
    } else {
      console.log("\n⚠️  Some systems are not operational. Check the errors above.");
    }

  } catch (error) {
    console.error("❌ Error testing WebSocket:", error.message);
    console.error("\nMake sure the server is running:");
    console.error("   npm run dev");
    process.exit(1);
  }
}

testWebSocket();

