import { Express, Request, Response } from "express";
import swaggerUi from "swagger-ui-express";
import { getSwaggerDefinition } from "./swagger.config";
import { TradingMode } from "src/types";
import { isProduction } from "src/utils/env";

/**
 * Check if Swagger should be disabled
 * In production: Swagger is hidden by default, only enabled if ALLOWED_ORIGINS is set and not empty
 * In development: Swagger is always enabled for convenience
 */
function isSwaggerDisabled(): boolean {
  // In production: Swagger is hidden by default
  if (isProduction()) {
    const allowedOriginsEnv = process.env.ALLOWED_ORIGINS;
    
    // Only enable if ALLOWED_ORIGINS is explicitly set and not empty
    if (allowedOriginsEnv === undefined || allowedOriginsEnv.trim() === "") {
      return true; // Hidden by default in production
    }
    
    // Enabled if ALLOWED_ORIGINS has a value
    return false;
  }
  
  // In development: always enabled for convenience
  return false;
}

export function setupSwagger(app: Express): void {
  // Check if Swagger should be disabled
  if (isSwaggerDisabled()) {
    // Hide Swagger endpoints (return 404 to make it less obvious)
    app.get("/api-docs.json", (_req: Request, res: Response) => {
      res.status(404).json({
        status: "error",
        message: "Not found",
      });
    });

    app.use("/api-docs", (_req: Request, res: Response) => {
      res.status(404).json({
        status: "error",
        message: "Not found",
      });
    });

    // Don't log in production to keep it hidden
    if (!isProduction()) {
      console.log("Swagger UI is disabled");
    }
    return;
  }

  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
  const environment = isDemoTrading ? TradingMode.Demo : TradingMode.Production;

  // Get swagger spec with current environment
  const swaggerSpec = getSwaggerDefinition();

  // Swagger JSON endpoint
  app.get("/api-docs.json", (_req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.send(swaggerSpec);
  });

  // Swagger UI endpoint with environment-aware styling
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      customCss: `
      .swagger-ui .topbar { display: none }
      .swagger-ui .info .title::after {
        content: " (${environment})";
        color: ${isDemoTrading ? "#ff9800" : "#4caf50"};
        font-weight: bold;
        margin-left: 10px;
      }
    `,
      customSiteTitle: `Exchange Order Executor API - ${environment}`,
      swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        filter: true,
        tryItOutEnabled: true,
      },
    })
  );

  const serverUrl =
    process.env.SWAGGER_SERVER_URL ||
    process.env.SERVER_URL ||
    `http://localhost:${process.env.PORT || 5000}`;

  console.log(`Swagger UI available at ${serverUrl}/api-docs`);
  console.log(`Environment: ${environment}`);
  console.log(`Swagger Server URL: ${serverUrl}`);
}
