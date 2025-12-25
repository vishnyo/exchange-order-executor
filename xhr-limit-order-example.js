// Limit Order Functions
// Usage: node xhr-limit-order-example.js <function_name> [options]

const http = require("http");
const https = require("https");

// Configuration
const DEFAULT_URL = "http://localhost:5000/webhook";
const DEFAULT_WEBHOOK_TOKEN =
  process.env.WEBHOOK_SECRET || "your_webhook_secret_here";

/**
 * Function 1: Place Limit Order using Node.js HTTP (Standard Format)
 * @param {Object} options - Order options
 * @param {string} options.url - Server URL (default: http://localhost:5000/webhook)
 * @param {string} options.action - Action: 'buy', 'sell', or 'close'
 * @param {string} options.symbol - Trading pair symbol (e.g., 'BTCUSDT')
 * @param {number} options.quantity - Order quantity
 * @param {number} options.price - Limit price
 * @param {number} [options.stop_loss] - Stop loss price (optional)
 * @param {number} [options.take_profit] - Take profit price (optional)
 * @param {string} [options.webhook_token] - Webhook token (optional)
 * @returns {Promise} Promise that resolves with the response
 */
function placeLimitOrderHTTP(options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(options.url || DEFAULT_URL);
    const webhookToken = options.webhook_token || DEFAULT_WEBHOOK_TOKEN;

    const payload = {
      action: options.action || "buy",
      symbol: options.symbol || "BTCUSDT",
      quantity: options.quantity || 0.001,
      order_type: "Limit",
      price: options.price || 50000,
      webhook_token: webhookToken,
    };

    if (options.stop_loss !== undefined) {
      payload.stop_loss = options.stop_loss;
    }
    if (options.take_profit !== undefined) {
      payload.take_profit = options.take_profit;
    }
    if (options.limit_order_retry) {
      payload.limit_order_retry = options.limit_order_retry;
    }

    const postData = JSON.stringify(payload);
    const isHttps = url.protocol === "https:";
    const httpModule = isHttps ? https : http;

    const req = httpModule.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(postData),
        },
      },
      (res) => {
        let data = "";

        res.on("data", (chunk) => {
          data += chunk;
        });

        res.on("end", () => {
          try {
            const response = JSON.parse(data);
            if (res.statusCode === 200) {
              console.log(
                "✅ Order placed successfully:",
                JSON.stringify(response, null, 2)
              );
              resolve(response);
            } else {
              console.error(
                "❌ Order failed:",
                JSON.stringify(response, null, 2)
              );
              reject(
                new Error(`HTTP ${res.statusCode}: ${JSON.stringify(response)}`)
              );
            }
          } catch (error) {
            console.error("❌ Failed to parse response:", data);
            reject(error);
          }
        });
      }
    );

    req.on("error", (error) => {
      console.error("❌ Network error:", error.message);
      reject(error);
    });

    req.write(postData);
    req.end();
  });
}

/**
 * Function 2: Place Limit Order using TradingView Format
 * @param {Object} options - Order options
 * @param {string} options.url - Server URL (default: http://localhost:5000/webhook)
 * @param {string} options.side - Side: 'buy' or 'sell' (TradingView format)
 * @param {string} options.symbol - Trading pair symbol (e.g., 'BTCUSDT.P')
 * @param {string|number} options.qty - Order quantity (TradingView format)
 * @param {number} options.price - Limit price
 * @param {string} [options.webhook_token] - Webhook token (optional)
 * @returns {Promise} Promise that resolves with the response
 */
function placeLimitOrderTradingViewFormat(options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(options.url || DEFAULT_URL);
    const webhookToken = options.webhook_token || DEFAULT_WEBHOOK_TOKEN;

    const payload = {
      side: options.side || "buy",
      symbol: options.symbol || "BTCUSDT.P",
      qty: String(options.qty || "0.001"),
      order_type: "Limit",
      price: options.price || 50000,
      webhook_token: webhookToken,
    };

    const postData = JSON.stringify(payload);
    const isHttps = url.protocol === "https:";
    const httpModule = isHttps ? https : http;

    const req = httpModule.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname,
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(postData),
        },
      },
      (res) => {
        let data = "";

        res.on("data", (chunk) => {
          data += chunk;
        });

        res.on("end", () => {
          try {
            const response = JSON.parse(data);
            if (res.statusCode === 200) {
              console.log(
                "✅ Order placed successfully (TradingView format):",
                JSON.stringify(response, null, 2)
              );
              resolve(response);
            } else {
              console.error(
                "❌ Order failed:",
                JSON.stringify(response, null, 2)
              );
              reject(
                new Error(`HTTP ${res.statusCode}: ${JSON.stringify(response)}`)
              );
            }
          } catch (error) {
            console.error("❌ Failed to parse response:", data);
            reject(error);
          }
        });
      }
    );

    req.on("error", (error) => {
      console.error("❌ Network error:", error.message);
      reject(error);
    });

    req.write(postData);
    req.end();
  });
}

/**
 * Function 3: Place Limit Order using Fetch API (requires Node.js 18+ or node-fetch)
 * @param {Object} options - Order options
 * @param {string} options.url - Server URL (default: http://localhost:5000/webhook)
 * @param {string} options.action - Action: 'buy', 'sell', or 'close'
 * @param {string} options.symbol - Trading pair symbol (e.g., 'BTCUSDT')
 * @param {number} options.quantity - Order quantity
 * @param {number} options.price - Limit price
 * @param {number} [options.stop_loss] - Stop loss price (optional)
 * @param {number} [options.take_profit] - Take profit price (optional)
 * @param {string} [options.webhook_token] - Webhook token (optional)
 * @returns {Promise} Promise that resolves with the response
 */
async function placeLimitOrderFetch(options = {}) {
  try {
    const url = options.url || DEFAULT_URL;
    const webhookToken = options.webhook_token || DEFAULT_WEBHOOK_TOKEN;

    const payload = {
      action: options.action || "buy",
      symbol: options.symbol || "BTCUSDT",
      quantity: options.quantity || 0.001,
      order_type: "Limit",
      price: options.price || 50000,
      webhook_token: webhookToken,
    };

    if (options.stop_loss !== undefined) {
      payload.stop_loss = options.stop_loss;
    }
    if (options.take_profit !== undefined) {
      payload.take_profit = options.take_profit;
    }
    if (options.limit_order_retry) {
      payload.limit_order_retry = options.limit_order_retry;
    }

    // Use native fetch if available (Node.js 18+), otherwise use node-fetch
    let fetchFn;
    if (typeof fetch !== "undefined") {
      fetchFn = fetch;
    } else {
      try {
        fetchFn = require("node-fetch");
      } catch (error) {
        throw new Error(
          "Fetch API not available. Use Node.js 18+ or install node-fetch: npm install node-fetch"
        );
      }
    }

    const response = await fetchFn(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    const result = await response.json();

    if (response.ok) {
      console.log(
        "✅ Order placed successfully (Fetch API):",
        JSON.stringify(result, null, 2)
      );
      return result;
    } else {
      console.error("❌ Order failed:", JSON.stringify(result, null, 2));
      throw new Error(`HTTP ${response.status}: ${JSON.stringify(result)}`);
    }
  } catch (error) {
    console.error("❌ Network error:", error.message);
    throw error;
  }
}

// Command-line interface
if (require.main === module) {
  const functionName = process.argv[2];
  const args = process.argv.slice(3);

  // Parse command-line arguments
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i]?.replace(/^--/, "");
    const value = args[i + 1];
    if (key && value) {
      // Convert numeric strings to numbers
      if (
        [
          "quantity",
          "price",
          "stop_loss",
          "take_profit",
          "check_delay_ms",
          "price_offset",
        ].includes(key)
      ) {
        options[key] = parseFloat(value);
      } else if (key === "enabled" && typeof value === "string") {
        options[key] = value.toLowerCase() === "true";
      } else {
        options[key] = value;
      }
    }
  }

  // Execute the requested function
  if (functionName === "http" || functionName === "1") {
    placeLimitOrderHTTP(options)
      .then(() => process.exit(0))
      .catch((error) => {
        console.error(error);
        process.exit(1);
      });
  } else if (
    functionName === "tradingview" ||
    functionName === "tv" ||
    functionName === "2"
  ) {
    placeLimitOrderTradingViewFormat(options)
      .then(() => process.exit(0))
      .catch((error) => {
        console.error(error);
        process.exit(1);
      });
  } else if (functionName === "fetch" || functionName === "3") {
    placeLimitOrderFetch(options)
      .then(() => process.exit(0))
      .catch((error) => {
        console.error(error);
        process.exit(1);
      });
  } else {
    console.log(`
Usage: node xhr-limit-order-example.js <function> [options]

Functions:
  1. http          - Place limit order using Node.js HTTP (Standard Format)
  2. tradingview   - Place limit order using TradingView Format
  3. fetch         - Place limit order using Fetch API (requires Node.js 18+)

Options:
  --url <url>                    Server URL (default: http://localhost:5000/webhook)
  --action <action>              Action: 'buy', 'sell', or 'close' (for http/fetch)
  --side <side>                  Side: 'buy' or 'sell' (for tradingview format)
  --symbol <symbol>              Trading pair symbol (e.g., BTCUSDT)
  --quantity <quantity>          Order quantity (for http/fetch)
  --qty <qty>                    Order quantity (for tradingview, as string)
  --price <price>                Limit price (required)
  --stop_loss <price>            Stop loss price (optional)
  --take_profit <price>          Take profit price (optional)
  --webhook_token <token>        Webhook token (default: from WEBHOOK_SECRET env var)

Examples:
  # Standard format with HTTP
  node xhr-limit-order-example.js http --action buy --symbol BTCUSDT --quantity 0.001 --price 50000

  # TradingView format
  node xhr-limit-order-example.js tradingview --side buy --symbol BTCUSDT.P --qty 0.001 --price 50000

  # Fetch API with all options
  node xhr-limit-order-example.js fetch --action buy --symbol BTCUSDT --quantity 0.001 --price 50000 --stop_loss 49000 --take_profit 51000

  # Using environment variable for webhook token
  WEBHOOK_SECRET=my_secret node xhr-limit-order-example.js http --action buy --symbol BTCUSDT --quantity 0.001 --price 50000
    `);
    process.exit(1);
  }
}

// Export functions for use as a module
module.exports = {
  placeLimitOrderHTTP,
  placeLimitOrderTradingViewFormat,
  placeLimitOrderFetch,
};
