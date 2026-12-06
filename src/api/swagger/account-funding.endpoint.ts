/**
 * @swagger
 * /account/funding-summary:
 *   get:
 *     summary: Simple funding snapshot (one coin)
 *     description: |
 *       Returns **totalDeposit**, **totalWithdraw**, **totalCurrentMoney**, and **profitOrLoss** in plain form.
 *
 *       By default only the **last ~12 months** of deposits/withdrawals are summed (rate limits).
 *       Use `fullHistory=true` for a full scan from 2018 (slow).
 *       Requires the header `Authorization: Bearer <WEBHOOK_SECRET>`.
 *     tags: [Account]
 *     parameters:
 *       - in: header
 *         name: Authorization
 *         required: true
 *         schema:
 *           type: string
 *           example: Bearer your_webhook_secret
 *         description: Bearer token equal to WEBHOOK_SECRET
 *       - in: query
 *         name: coin
 *         schema:
 *           type: string
 *           default: USDT
 *         description: Asset symbol (e.g. USDT, BTC)
 *       - in: query
 *         name: fullHistory
 *         schema:
 *           type: boolean
 *           default: false
 *         description: If true, scan all history from 2018 (many API calls). Default is last ~12 months only.
 *     responses:
 *       200:
 *         description: Simplified totals for one coin
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: success
 *                 data:
 *                   type: object
 *                   properties:
 *                     coin:
 *                       type: string
 *                       example: USDT
 *                     totalDeposit:
 *                       type: string
 *                       description: Sum of successful deposits in depositWithdrawPeriod
 *                     totalWithdraw:
 *                       type: string
 *                       description: Sum of successful withdrawals in depositWithdrawPeriod
 *                     totalCurrentMoney:
 *                       type: string
 *                       description: Current UNIFIED wallet balance for this coin
 *                     profitOrLoss:
 *                       type: string
 *                       description: totalCurrentMoney − (totalDeposit − totalWithdraw)
 *                     depositWithdrawPeriod:
 *                       type: object
 *                     notes:
 *                       type: string
 *       400:
 *         description: Invalid coin query parameter
 *       401:
 *         description: Missing or invalid bearer token
 *       500:
 *         description: Bybit API or internal error
 */
