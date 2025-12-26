/**
 * Swagger documentation for /webhook endpoint
 * This file contains JSDoc comments that swagger-jsdoc will parse
 */

/**
 * @swagger
 * /webhook:
 *   post:
 *     summary: Receive TradingView webhook and execute trades on Bybit
 *     tags: [Webhook]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/WebhookPayload'
 *           examples:
 *             buyMarket:
 *               summary: Buy order (Market)
 *               value:
 *                 action: "Buy"
 *                 symbol: "BTCUSDT"
 *                 quantity: 0.001
 *                 orderType: "Market"
 *             buyLimit:
 *               summary: Buy order (Limit with stop loss and take profit)
 *               value:
 *                 action: "Buy"
 *                 symbol: "BTCUSDT"
 *                 quantity: 0.001
 *                 orderType: "Limit"
 *                 price: 50000
 *                 stopLoss: 49000
 *                 takeProfit: 51000
 *             buyLimitWithRetry:
 *               summary: Buy order (Limit with retry configuration)
 *               value:
 *                 action: "Buy"
 *                 symbol: "ETHUSDT"
 *                 quantity: 0.1
 *                 orderType: "Limit"
 *                 price: 3000
 *                 limitOrderRetry:
 *                   enabled: true
 *                   checkDelayMs: 5000
 *                   priceOffset: 0.0001
 *             buyLimitNoRetry:
 *               summary: Buy order (Limit without retry)
 *               value:
 *                 action: "Buy"
 *                 symbol: "BTCUSDT"
 *                 quantity: 0.001
 *                 orderType: "Limit"
 *                 price: 50000
 *                 limitOrderRetry:
 *                   enabled: false
 *             sell:
 *               summary: Sell order (Market)
 *               value:
 *                 action: "Sell"
 *                 symbol: "ETHUSDT"
 *                 quantity: 0.1
 *                 orderType: "Market"
 *             sellLimitWithRetry:
 *               summary: Sell order (Limit with retry configuration)
 *               value:
 *                 action: "Sell"
 *                 symbol: "ETHUSDT"
 *                 quantity: 0.1
 *                 orderType: "Limit"
 *                 price: 3000
 *                 limitOrderRetry:
 *                   enabled: true
 *                   checkDelayMs: 5000
 *                   priceOffset: 0.0001
 *             close:
 *               summary: Close position
 *               value:
 *                 action: "close"
 *                 symbol: "BTCUSDT"
 *     responses:
 *       200:
 *         description: Trade executed successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SuccessResponse'
 *       400:
 *         description: Bad request - missing or invalid parameters
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         description: Unauthorized - invalid webhook secret
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 error:
 *                   type: string
 *                   example: "Invalid webhook secret"
 *       500:
 *         description: Internal server error or trade execution failed
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */

