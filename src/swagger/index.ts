import { Express } from "express";
import swaggerUi from "swagger-ui-express";
import { getSwaggerDefinition } from "./swagger.config";

export function setupSwagger(app: Express): void {
  const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";
  const environment = isDemoTrading ? "DEMO_TRADING" : "PRODUCTION";
  
  // Get swagger spec with current environment
  const swaggerSpec = getSwaggerDefinition();
  
  // Swagger JSON endpoint
  app.get("/api-docs.json", (req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.send(swaggerSpec);
  });

  // Swagger UI endpoint with environment-aware styling
  app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec, {
    customCss: `
      .swagger-ui .topbar { display: none }
      .swagger-ui .info .title::after {
        content: " (${environment})";
        color: ${isDemoTrading ? "#ff9800" : "#4caf50"};
        font-weight: bold;
        margin-left: 10px;
      }
    `,
    customSiteTitle: `TradingView-Bybit Bot API - ${environment}`,
    swaggerOptions: {
      persistAuthorization: true,
      displayRequestDuration: true,
      filter: true,
      tryItOutEnabled: true,
    },
  }));

  console.log(`Swagger UI available at http://localhost:${process.env.PORT || 5000}/api-docs`);
  console.log(`Environment: ${environment}`);
}

