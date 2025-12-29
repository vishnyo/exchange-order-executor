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
 *             buyLimit:
 *               summary: Buy order (Limit)
 *               value:
 *                 side: "sell"
 *                 symbol: "ETHUSDT.P"
 *                 quantity: "0.01"
 *                 orderType: "Limit"
 *                 price: "2900"
 *                 webhookToken: "123"
 *             buyMarket:
 *               summary: Buy order (Market)
 *               value:
 *                 side: "buy"
 *                 symbol: "ETHUSDT.P"
 *                 quantity: "0.01"
 *                 orderType: "Market"
 *                 webhookToken: "123"
 *             sellLimit:
 *               summary: Sell order (Limit)
 *               value:
 *                 side: "sell"
 *                 symbol: "ETHUSDT.P"
 *                 quantity: "0.01"
 *                 orderType: "Limit"
 *                 price: "2900"
 *                 webhookToken: "123"
 *             sellMarket:
 *               summary: Sell order (Market)
 *               value:
 *                 side: "sell"
 *                 symbol: "ETHUSDT.P"
 *                 quantity: "0.01"
 *                 orderType: "Market"
 *                 webhookToken: "123"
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
