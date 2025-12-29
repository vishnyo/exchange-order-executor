/**
 * Swagger documentation for AppState endpoints
 * This file contains JSDoc comments that swagger-jsdoc will parse
 */

/**
 * @swagger
 * tags:
 *   - name: AppState
 *     description: Application state management endpoints
 */

/**
 * @swagger
 * /api/state/enable:
 *   post:
 *     summary: Enable the trading system
 *     description: Enables the trading system, allowing webhook requests to be processed. When enabled, the system will accept and process trading webhooks from TradingView.
 *     tags:
 *       - AppState
 *     responses:
 *       200:
 *         description: System enabled successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AppStateResponse'
 *             example:
 *               success: true
 *               state: enabled
 *               message: System enabled
 */
/**
 * @swagger
 * /api/state/disable:
 *   post:
 *     summary: Disable the trading system
 *     description: Disables the trading system, preventing webhook requests from being processed. When disabled, incoming webhooks will be rejected with a warning message.
 *     tags:
 *       - AppState
 *     responses:
 *       200:
 *         description: System disabled successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/AppStateResponse'
 *             example:
 *               success: true
 *               state: disabled
 *               message: System disabled
 */
