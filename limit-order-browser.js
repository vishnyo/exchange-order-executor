// Browser-compatible version of limit order functions
// This file works in the browser (no Node.js dependencies)

/**
 * Function 1: Place Limit Order using XMLHttpRequest (Standard Format)
 * @param {Object} options - Order options
 * @param {string} options.url - Server URL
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
    const url = options.url || "http://localhost:5000/webhook";
    const webhookToken = options.webhook_token || "your_webhook_secret_here";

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

    const xhr = new XMLHttpRequest();
    xhr.timeout = 30000; // 30 second timeout

    xhr.onerror = function () {
      reject(
        new Error(
          "Network error: Failed to connect to server. Check if server is running on " +
            url +
            " and CORS is enabled."
        )
      );
    };

    xhr.ontimeout = function () {
      reject(new Error("Request timeout: Server did not respond in time (30s)."));
    };

    xhr.open("POST", url, true);
    xhr.setRequestHeader("Content-Type", "application/json");

    xhr.onreadystatechange = function () {
      if (xhr.readyState === 4) {
        try {
          // Handle empty response
          if (!xhr.responseText || xhr.responseText.trim() === "") {
            if (xhr.status === 200) {
              resolve({ status: "success", message: "Order placed (empty response)" });
            } else {
              reject(
                new Error(
                  `HTTP ${xhr.status}: Empty response from server. Status: ${xhr.status}, StatusText: ${xhr.statusText}`
                )
              );
            }
            return;
          }

          let response;
          try {
            response = JSON.parse(xhr.responseText);
          } catch (parseError) {
            // If not JSON, return the raw text
            reject(
              new Error(
                `HTTP ${xhr.status}: Server returned non-JSON response: ${xhr.responseText.substring(0, 200)}`
              )
            );
            return;
          }

          if (xhr.status === 200) {
            resolve(response);
          } else {
            reject(
              new Error(`HTTP ${xhr.status}: ${JSON.stringify(response)}`)
            );
          }
        } catch (error) {
          reject(
            new Error(
              `Error processing response: ${error.message}. Response: ${xhr.responseText.substring(0, 200)}`
            )
          );
        }
      }
    };

    xhr.send(JSON.stringify(payload));
  });
}

/**
 * Function 2: Place Limit Order using TradingView Format
 * @param {Object} options - Order options
 * @param {string} options.url - Server URL
 * @param {string} options.side - Side: 'buy' or 'sell' (TradingView format)
 * @param {string} options.symbol - Trading pair symbol (e.g., 'BTCUSDT.P')
 * @param {string|number} options.qty - Order quantity (TradingView format)
 * @param {number} options.price - Limit price
 * @param {string} [options.webhook_token] - Webhook token (optional)
 * @returns {Promise} Promise that resolves with the response
 */
function placeLimitOrderTradingViewFormat(options = {}) {
  return new Promise((resolve, reject) => {
    const url = options.url || "http://localhost:5000/webhook";
    const webhookToken = options.webhook_token || "your_webhook_secret_here";

    const payload = {
      side: options.side || "buy",
      symbol: options.symbol || "BTCUSDT.P",
      qty: String(options.qty || "0.001"),
      order_type: "Limit",
      price: options.price || 50000,
      webhook_token: webhookToken,
    };

    const xhr = new XMLHttpRequest();
    xhr.timeout = 30000; // 30 second timeout

    xhr.onerror = function () {
      reject(
        new Error(
          "Network error: Failed to connect to server. Check if server is running on " +
            url +
            " and CORS is enabled."
        )
      );
    };

    xhr.ontimeout = function () {
      reject(new Error("Request timeout: Server did not respond in time (30s)."));
    };

    xhr.open("POST", url, true);
    xhr.setRequestHeader("Content-Type", "application/json");

    xhr.onreadystatechange = function () {
      if (xhr.readyState === 4) {
        try {
          // Handle empty response
          if (!xhr.responseText || xhr.responseText.trim() === "") {
            if (xhr.status === 200) {
              resolve({ status: "success", message: "Order placed (empty response)" });
            } else {
              reject(
                new Error(
                  `HTTP ${xhr.status}: Empty response from server. Status: ${xhr.status}, StatusText: ${xhr.statusText}`
                )
              );
            }
            return;
          }

          let response;
          try {
            response = JSON.parse(xhr.responseText);
          } catch (parseError) {
            // If not JSON, return the raw text
            reject(
              new Error(
                `HTTP ${xhr.status}: Server returned non-JSON response: ${xhr.responseText.substring(0, 200)}`
              )
            );
            return;
          }

          if (xhr.status === 200) {
            resolve(response);
          } else {
            reject(
              new Error(`HTTP ${xhr.status}: ${JSON.stringify(response)}`)
            );
          }
        } catch (error) {
          reject(
            new Error(
              `Error processing response: ${error.message}. Response: ${xhr.responseText.substring(0, 200)}`
            )
          );
        }
      }
    };

    xhr.send(JSON.stringify(payload));
  });
}

/**
 * Function 3: Place Limit Order using Fetch API
 * @param {Object} options - Order options
 * @param {string} options.url - Server URL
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
    const url = options.url || "http://localhost:5000/webhook";
    const webhookToken = options.webhook_token || "your_webhook_secret_here";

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

    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    // Get response text first to handle empty responses
    const responseText = await response.text();

    let result;
    if (responseText && responseText.trim() !== "") {
      try {
        result = JSON.parse(responseText);
      } catch (parseError) {
        throw new Error(
          `HTTP ${response.status}: Server returned non-JSON response: ${responseText.substring(0, 200)}`
        );
      }
    } else {
      if (response.ok) {
        result = { status: "success", message: "Order placed (empty response)" };
      } else {
        throw new Error(`HTTP ${response.status}: Empty response from server`);
      }
    }

    if (response.ok) {
      return result;
    } else {
      throw new Error(`HTTP ${response.status}: ${JSON.stringify(result)}`);
    }
  } catch (error) {
    // If it's already our formatted error, re-throw it
    if (error.message.includes("HTTP") || error.message.includes("Network")) {
      throw error;
    }
    throw new Error(`Network error: ${error.message}`);
  }
}
