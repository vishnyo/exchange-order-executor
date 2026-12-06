import swaggerJsdoc from "swagger-jsdoc";
import { TradingMode } from "src/types";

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
      title: "Exchange Order Executor API",
      version: "1.0.0",
      description: `API documentation for the TradingView webhook service that executes orders on Bybit.\n\n**Current Environment: ${environment}**\n\n⚠️ **Warning**: You are currently connected to ${environmentDescription}. All trades will be executed on ${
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
        name: "Webhook",
        description: "TradingView webhook endpoints for trade execution",
      },
      {
        name: "Account",
        description: "Account funding and balance helpers",
      },
    ],
    components: {
      schemas: {
        WebhookPayload: {
          type: "object",
          description:
            "Webhook payload format. The system will create two orders of the same side. First order uses position quantity if exists, otherwise calculates from available balance. Second order is placed after first order fills, using available balance.",
          properties: {
            webhookToken: {
              type: "string",
              description:
                "Webhook authentication token (required if WEBHOOK_SECRET is set in environment). Include this in your TradingView webhook payload for security.",
              example: "your_webhook_secret_here",
            },
            symbol: {
              type: "string",
              description:
                "Trading pair symbol (e.g., BTCUSDT, ETHUSDT). The system will automatically add .P suffix if not present. Default: BTCUSDT.P",
              example: "BTCUSDT",
              default: "BTCUSDT.P",
            },
            side: {
              type: "string",
              enum: ["Buy", "Sell"],
              description:
                "Order side: 'Buy' or 'Sell' (capitalized). Two orders of this side will be created.",
              example: "Buy",
            },
            price: {
              type: "string",
              description:
                "Limit price for the orders (as string). Both orders will use this price. Orders will retry with current market price if they don't fill.",
              example: "50000.00",
            },
          },
          required: ["webhookToken", "symbol", "side", "price"],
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
              example:
                "2 Buy order request(s) received and will be processed sequentially",
            },
            symbol: {
              type: "string",
              example: "BTCUSDT",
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
      },
    },
  };

  const options = {
    definition: swaggerDefinition,
    apis: [
      "./src/api/swagger/**/*.ts", // Swagger documentation files
      "./src/**/*.ts", // Other API files (for backward compatibility)
    ],
  };

  return swaggerJsdoc(options);
}

// Export for backward compatibility (will be called after dotenv loads)
export const swaggerSpec = getSwaggerDefinition();
