/**
 * Swagger documentation for /webhook endpoint
 * This file contains JSDoc comments that swagger-jsdoc will parse
 */

/**
 * @swagger
 * /webhook:
 *   post:
 *     summary: Receive a TradingView webhook and execute it on Bybit
 *     description: |
 *       Returns 202 and queues the signal per symbol. Processing then:
 *       1. Cancels open orders for the symbol.
 *       2. Closes an open position with a reduce-only limit order; on a 5 s fill timeout
 *          it cancels and re-places the order at the last price.
 *       3. Places a new limit order in the signal direction, sized from 99% of the available balance.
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
