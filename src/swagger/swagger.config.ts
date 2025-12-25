import swaggerJsdoc from "swagger-jsdoc";
import { TradingMode } from "../types";

// Function to get swagger definition with current environment
export function getSwaggerDefinition() {
  // Determine current environment (read after dotenv.config() has run)
  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
  const environment = isDemoTrading ? TradingMode.Demo : TradingMode.Production;

  const environmentDescription =
    environment === TradingMode.Demo ? "Bybit Demo Trading" : "Bybit Mainnet";

  const swaggerDefinition = {
    openapi: "3.0.0",
    info: {
      title: "TradingView-Bybit Bot API",
      version: "1.0.0",
      description: `API documentation for TradingView webhook bot that executes trades on Bybit.\n\n**Current Environment: ${environment}**\n\n⚠️ **Warning**: You are currently connected to ${environmentDescription}. All trades will be executed on ${
        environment === "PRODUCTION" ? "mainnet" : environment.toLowerCase()
      }.`,
      contact: {
        name: "API Support",
      },
    },
    servers: [
      {
        url: (() => {
          const serverUrl =
            process.env.SWAGGER_SERVER_URL ||
            process.env.SERVER_URL ||
            `http://localhost:${process.env.PORT || 5000}`;

          // Debug logging
          if (process.env.DEBUG === "true") {
            console.log("Swagger Server URL Configuration:", {
              SWAGGER_SERVER_URL: process.env.SWAGGER_SERVER_URL,
              SERVER_URL: process.env.SERVER_URL,
              PORT: process.env.PORT,
              finalUrl: serverUrl,
            });
          }

          return serverUrl;
        })(),
        description: `${environment} Server - ${
          environment === TradingMode.Demo
            ? "Demo Trading Mode"
            : "Production Mode"
        }`,
      },
    ],
    tags: [
      {
        name: "Health",
        description: "Health check endpoints",
      },
      {
        name: "Trade",
        description:
          "Direct trade execution endpoints - perfect for testing from Swagger UI",
      },
      {
        name: "Webhook",
        description: "TradingView webhook endpoints for trade execution",
      },
    ],
    components: {
      schemas: {
        WebhookPayload: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["buy", "sell", "close"],
              description:
                "Trading action to execute (or use 'side' for TradingView format)",
              example: "buy",
            },
            side: {
              type: "string",
              enum: ["buy", "sell"],
              description:
                "TradingView format: side of the order (maps to 'action')",
              example: "buy",
            },
            symbol: {
              type: "string",
              description: "Trading pair symbol (e.g., BTCUSDT, ETHUSDT)",
              example: "BTCUSDT",
            },
            quantity: {
              type: "number",
              description:
                "Order quantity (or use 'qty' for TradingView format)",
              example: 0.001,
            },
            qty: {
              type: "string",
              description:
                "TradingView format: order quantity as string (maps to 'quantity')",
              example: "0.001",
            },
            order_type: {
              type: "string",
              enum: ["Market", "Limit"],
              description:
                "Order type (select from dropdown). If 'price' is provided, defaults to Limit",
              default: "Market",
              example: "Market",
            },
            price: {
              type: "number",
              description:
                "Limit price (if provided, order type becomes Limit)",
              example: 50000,
            },
            stop_loss: {
              type: "number",
              description: "Stop loss price (optional)",
              example: 49000,
            },
            take_profit: {
              type: "number",
              description: "Take profit price (optional)",
              example: 51000,
            },
            webhook_token: {
              type: "string",
              description:
                "Webhook authentication token (required if WEBHOOK_SECRET is set in environment). Include this in your TradingView webhook payload for security.",
              example: "your_webhook_secret_here",
            },
            // TradingView placeholders (all optional, automatically parsed from TradingView alerts)
            // Reference: https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/
            ticker: {
              type: "string",
              description: "{{ticker}} - Ticker symbol from TradingView alert",
              example: "BTCUSDT",
            },
            exchange: {
              type: "string",
              description:
                "{{exchange}} - Exchange name from TradingView alert",
              example: "BYBIT",
            },
            close: {
              type: "number",
              description: "{{close}} - Close price from TradingView alert",
              example: 50000,
            },
            open: {
              type: "number",
              description: "{{open}} - Open price from TradingView alert",
              example: 49900,
            },
            high: {
              type: "number",
              description: "{{high}} - High price from TradingView alert",
              example: 50100,
            },
            low: {
              type: "number",
              description: "{{low}} - Low price from TradingView alert",
              example: 49800,
            },
            volume: {
              type: "number",
              description: "{{volume}} - Volume from TradingView alert",
              example: 1234.56,
            },
            time: {
              type: "string",
              description: "{{time}} - Bar time in UTC (yyyy-MM-ddTHH:mm:ssZ)",
              example: "2024-01-15T10:30:00Z",
            },
            timenow: {
              type: "string",
              description:
                "{{timenow}} - Alert fire time in UTC (yyyy-MM-ddTHH:mm:ssZ)",
              example: "2024-01-15T10:30:00Z",
            },
            interval: {
              type: "string",
              description: "{{interval}} - Chart timeframe/resolution",
              example: "15",
            },
            "syminfo.currency": {
              type: "string",
              description: "{{syminfo.currency}} - Currency code",
              example: "USD",
            },
            "syminfo.basecurrency": {
              type: "string",
              description:
                "{{syminfo.basecurrency}} - Base currency for currency pairs",
              example: "BTC",
            },
            // Strategy placeholders (only available in strategy alerts)
            "strategy.order.action": {
              type: "string",
              description:
                "{{strategy.order.action}} - Order action ('buy' or 'sell')",
              example: "buy",
            },
            "strategy.order.contracts": {
              type: "string",
              description: "{{strategy.order.contracts}} - Number of contracts",
              example: "0.001",
            },
            "strategy.order.price": {
              type: "number",
              description: "{{strategy.order.price}} - Execution price",
              example: 50000,
            },
            "strategy.position_size": {
              type: "number",
              description: "{{strategy.position_size}} - Current position size",
              example: 0.1,
            },
            limit_order_retry: {
              type: "object",
              description:
                "Limit order retry configuration (only applies to Limit orders). If order is not filled after delay, it will be cancelled and replaced with a new order at current market price + percentage offset.",
              properties: {
                enabled: {
                  type: "boolean",
                  description:
                    "Enable limit order retry logic (default: true for Limit orders)",
                  example: true,
                  default: true,
                },
                check_delay_ms: {
                  type: "number",
                  description:
                    "Delay in milliseconds before checking if order was filled (default: 5000ms)",
                  example: 5000,
                  default: 5000,
                },
                price_offset: {
                  type: "number",
                  description:
                    "Price offset as percentage (e.g., 0.0001 = 0.01%, 0.01 = 1%) to add when retrying. For Buy orders: current_price + (current_price * offset). For Sell orders: current_price - (current_price * offset). Default: 0.0001 (0.01%)",
                  example: 0.0001,
                  default: 0.0001,
                },
              },
            },
          },
          required: ["symbol"],
        },
        HealthResponse: {
          type: "object",
          properties: {
            status: {
              type: "string",
              example: "healthy",
            },
            service: {
              type: "string",
              example: "tradingview-bybit-bot",
            },
            demoTrading: {
              type: "boolean",
              example: false,
            },
          },
        },
        SuccessResponse: {
          type: "object",
          properties: {
            status: {
              type: "string",
              example: "success",
            },
            message: {
              type: "string",
              example: "buy order executed",
            },
            result: {
              type: "object",
              properties: {
                success: {
                  type: "boolean",
                  example: true,
                },
                orderId: {
                  type: "string",
                  example: "12345678",
                },
                data: {
                  type: "object",
                },
              },
            },
          },
        },
        ErrorResponse: {
          type: "object",
          properties: {
            status: {
              type: "string",
              example: "error",
            },
            message: {
              type: "string",
              example: "Trade execution failed",
            },
            error: {
              type: "string",
              example: "Invalid action",
            },
          },
        },
        TradeBuyRequest: {
          type: "object",
          required: ["symbol", "quantity"],
          properties: {
            symbol: {
              type: "string",
              example: "BTCUSDT",
              description: "Trading pair symbol",
            },
            quantity: {
              type: "number",
              example: 0.001,
              description: "Order quantity",
            },
            order_type: {
              type: "string",
              enum: ["Market", "Limit"],
              default: "Market",
              example: "Market",
              description: "Order type (select from dropdown)",
            },
            price: {
              type: "number",
              example: 50000,
              description:
                "Limit price (required for Limit orders, not used for Market orders)",
            },
            stop_loss: {
              type: "number",
              example: 49000,
              description: "Stop loss price (optional)",
            },
            take_profit: {
              type: "number",
              example: 51000,
              description: "Take profit price (optional)",
            },
            limit_order_retry: {
              type: "object",
              description:
                "Limit order retry configuration (only applies to Limit orders). If order is not filled after delay, it will be cancelled and replaced with a new order at current market price + percentage offset.",
              properties: {
                enabled: {
                  type: "boolean",
                  description:
                    "Enable limit order retry logic (default: true for Limit orders)",
                  example: true,
                  default: true,
                },
                check_delay_ms: {
                  type: "number",
                  description:
                    "Delay in milliseconds before checking if order was filled (default: 5000ms)",
                  example: 5000,
                  default: 5000,
                },
                price_offset: {
                  type: "number",
                  description:
                    "Price offset as percentage (e.g., 0.0001 = 0.01%, 0.01 = 1%) to add when retrying. For Buy orders: current_price + (current_price * offset). For Sell orders: current_price - (current_price * offset). Default: 0.0001 (0.01%)",
                  example: 0.0001,
                  default: 0.0001,
                },
              },
            },
          },
        },
        TradeSellRequest: {
          type: "object",
          required: ["symbol", "quantity"],
          properties: {
            symbol: {
              type: "string",
              example: "BTCUSDT",
              description: "Trading pair symbol",
            },
            quantity: {
              type: "number",
              example: 0.001,
              description: "Order quantity",
            },
            order_type: {
              type: "string",
              enum: ["Market", "Limit"],
              default: "Market",
              example: "Market",
              description: "Order type (select from dropdown)",
            },
            price: {
              type: "number",
              example: 50000,
              description:
                "Limit price (required for Limit orders, not used for Market orders)",
            },
            stop_loss: {
              type: "number",
              example: 51000,
              description: "Stop loss price (optional)",
            },
            take_profit: {
              type: "number",
              example: 49000,
              description: "Take profit price (optional)",
            },
            limit_order_retry: {
              type: "object",
              description:
                "Limit order retry configuration (only applies to Limit orders). If order is not filled after delay, it will be cancelled and replaced with a new order at current market price + percentage offset.",
              properties: {
                enabled: {
                  type: "boolean",
                  description:
                    "Enable limit order retry logic (default: true for Limit orders)",
                  example: true,
                  default: true,
                },
                check_delay_ms: {
                  type: "number",
                  description:
                    "Delay in milliseconds before checking if order was filled (default: 5000ms)",
                  example: 5000,
                  default: 5000,
                },
                price_offset: {
                  type: "number",
                  description:
                    "Price offset as percentage (e.g., 0.0001 = 0.01%, 0.01 = 1%) to add when retrying. For Buy orders: current_price + (current_price * offset). For Sell orders: current_price - (current_price * offset). Default: 0.0001 (0.01%)",
                  example: 0.0001,
                  default: 0.0001,
                },
              },
            },
          },
        },
        TradeCloseRequest: {
          type: "object",
          required: ["symbol"],
          properties: {
            symbol: {
              type: "string",
              example: "BTCUSDT",
              description: "Trading pair symbol to close position for",
            },
          },
        },
        VerifyBybitResponse: {
          type: "object",
          properties: {
            success: {
              type: "boolean",
              example: true,
            },
            message: {
              type: "string",
              example: "Bybit connection verified",
            },
            connected: {
              type: "boolean",
              example: true,
            },
            authenticated: {
              type: "boolean",
              example: true,
            },
            mode: {
              type: "string",
              enum: [TradingMode.Demo, TradingMode.Production],
              example: "DEMO_TRADING",
            },
            demoTrading: {
              type: "boolean",
              example: true,
            },
            serverTime: {
              type: "object",
              properties: {
                timeSecond: {
                  type: "string",
                  example: "1766511596",
                },
                timeNano: {
                  type: "string",
                  example: "1766511596669211991",
                },
              },
            },
            balance: {
              type: "object",
              properties: {
                list: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      accountType: {
                        type: "string",
                        example: "UNIFIED",
                      },
                      totalEquity: {
                        type: "string",
                        example: "192314.51536084",
                      },
                      totalWalletBalance: {
                        type: "string",
                        example: "192314.51536084",
                      },
                      totalPerpUPL: {
                        type: "string",
                        example: "0",
                      },
                      coin: {
                        type: "array",
                        items: {
                          type: "object",
                          properties: {
                            coin: {
                              type: "string",
                              example: "USDC",
                            },
                            walletBalance: {
                              type: "string",
                              example: "50000",
                            },
                            equity: {
                              type: "string",
                              example: "50000",
                            },
                            usdValue: {
                              type: "string",
                              example: "49987.6",
                            },
                            unrealisedPnl: {
                              type: "string",
                              example: "0",
                            },
                            locked: {
                              type: "string",
                              example: "0",
                            },
                            marginCollateral: {
                              type: "boolean",
                              example: true,
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  };

  const options = {
    definition: swaggerDefinition,
    apis: ["./src/**/*.ts"], // Path to the API files
  };

  return swaggerJsdoc(options);
}

// Export for backward compatibility (will be called after dotenv loads)
export const swaggerSpec = getSwaggerDefinition();
