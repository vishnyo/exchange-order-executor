/**
 * Swagger documentation for /webhook endpoint
 * This file contains JSDoc comments that swagger-jsdoc will parse
 */

/**
 * @swagger
 * /webhook:
 *   post:
 *     summary: Receive TradingView webhook and execute two orders on Bybit
 *     description: |
 *       Creates two orders of the same side sequentially:
 *       1. First order: Uses position quantity if exists, otherwise calculates from 95% of available balance
 *       2. Second order: Placed after first order fills, uses 95% of available balance
 *
 *       Both orders will retry with current market price until they fill successfully.
 *     tags: [Webhook]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/WebhookPayload'
 *           examples:
 *             buyOrder:
 *               summary: Buy order example
 *               value:
 *                 webhookToken: "your_webhook_secret_here"
 *                 symbol: "ETHUSDT"
 *                 side: "Buy"
 *                 price: "3000.00"
 *             sellOrder:
 *               summary: Sell order example
 *               value:
 *                 webhookToken: "your_webhook_secret_here"
 *                 symbol: "ETHUSDT"
 *                 side: "Sell"
 *                 price: "3000.00"
 *     responses:
 *       202:
 *         description: Order request accepted and will be processed sequentially
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "success"
 *                 message:
 *                   type: string
 *                   example: "2 Buy order request(s) received and will be processed sequentially"
 *                 symbol:
 *                   type: string
 *                   example: "ETHUSDT"
 *       400:
 *         description: Bad request - invalid payload (invalid symbol, side, or price)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 *       401:
 *         description: Unauthorized - invalid webhook token
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: "error"
 *                 message:
 *                   type: string
 *                   example: "Authentication failed"
 *       500:
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ErrorResponse'
 */
