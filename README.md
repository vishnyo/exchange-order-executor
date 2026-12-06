# Exchange Order Executor

A Node.js/TypeScript webhook service that receives trading signals from TradingView and executes orders on Bybit (USDT perpetuals, `linear` category).

Written Dec 2025 – Jan 2026 for my own trading; tests, CI and docs added in Dec 2026 before publishing.

## Features

- 🎯 Receives TradingView alert webhooks on `POST /webhook`
- 🔒 Shared-token authentication: the `webhookToken` field is compared with `WEBHOOK_SECRET` in constant time (`crypto.timingSafeEqual`)
- 🌐 Optional IP allow-list (`ALLOWED_IPS`, exact IPs or CIDR ranges) and per-IP rate limiting
- 🔁 Processes signals one at a time per symbol
- 📈 Closes the current position and opens a new one sized from the available balance
- ⏱️ Waits for the closing order to fill over the private WebSocket and re-prices it on timeout
- 🧪 Bybit testnet support

## How it works

1. `POST /webhook` passes the IP filter, rate limiter and token check, then answers `202 Accepted` right away.
2. The signal goes into an in-memory queue per symbol, so signals for one symbol run one after another. The symbol is normalized first, so `BTCUSDT.P` and `BTCUSDT` share one queue.
3. All open orders for the symbol are cancelled (REST).
4. If a position is open, a reduce-only limit order on the opposite side closes it at the signal price.
5. The service waits up to 5 seconds for that order to fill, using the private WebSocket `order` stream. A final status that arrives before the wait starts is kept and used. On timeout it cancels the order and places it again at the last traded price, until it fills.
6. If the closing order is cancelled, rejected or cannot be placed, processing stops and no new position is opened.
7. A new GTC limit order is placed in the signal direction at the signal price, sized at 99% of the available USDT balance divided by the price. The service does not wait for this order to fill.

Orders are sent through the Bybit WebSocket Trade API (`order.create`). Cancels, prices, balance and positions use the REST API.

## Prerequisites

- Node.js 22+ and npm
- Bybit API key and secret (testnet or mainnet)
- TradingView account with webhook alerts

## Setup

1. **Install dependencies:**

   ```bash
   npm ci
   ```

2. **Create an env file** from one of the examples:

   | Mode | Example file | Copy to | Start command |
   |---|---|---|---|
   | Production (mainnet) | `env.production.example` | `.env.production` | `npm run start:prod` |
   | Testnet | `env.testnet.example` | `.env.testnet` | `npm run start:testnet` |
   | Demo trading | `env.demo.example` | `.env.demo` | `npm run start:demo` |

   ```bash
   cp env.testnet.example .env.testnet
   # then fill in BYBIT_API_KEY, BYBIT_API_SECRET and WEBHOOK_SECRET
   ```

   The file is chosen by `NODE_ENV` (`production`, `testnet`, `demo`). Without `NODE_ENV`, no file is loaded and only system environment variables are used.

   In production the service exits on startup if `WEBHOOK_SECRET` is not set.

3. **Build and run:**

   ```bash
   npm run build
   npm run start:testnet
   ```

   For development with auto-reload: `npm run dev:testnet` (also `dev:demo`, `dev:prod`).

   `npm run build` installs dependencies from `package-lock.json` itself (`npm ci --include=dev`), so a host such as Render can use `npm run build` as its build command. CI and local builds use `npm run build:dev`, which only compiles.

## TradingView Webhook Setup

1. In TradingView, create an alert on your strategy or indicator.
2. Set the webhook URL to your server URL + `/webhook`, for example `https://your-domain.com/webhook`.
3. Put this JSON in the alert message:

```json
{
  "webhookToken": "your_webhook_secret",
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "price": "{{close}}"
}
```

TradingView replaces the [alert placeholders](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/) (`{{ticker}}`, `{{close}}`, `{{strategy.order.action}}` and others) with real values before it sends the request.

## Webhook Payload Fields

| Field | Required | Description |
|---|---|---|
| `webhookToken` | yes, if `WEBHOOK_SECRET` is set | Must match `WEBHOOK_SECRET` |
| `symbol` | yes | Bybit linear symbol, e.g. `BTCUSDT`. The TradingView perpetual suffix `.P` (`BTCUSDT.P`) is removed |
| `side` | yes | `Buy` / `Sell` (case-insensitive) |
| `price` | yes | Limit price for the orders and the price used for position sizing |

Other fields are ignored. Order quantity is always calculated from the balance; the webhook does not set quantity, order type, stop loss or take profit.

## API Endpoints

| Method | Path | Description |
|---|---|---|
| `GET` | `/` | Health check, returns `{ "status": "ok", ... }` |
| `POST` | `/webhook` | TradingView webhook (see above) |
| `GET` | `/account/funding-summary?coin=USDT&fullHistory=false` | Deposits, withdrawals and balance summary for a coin, read from Bybit. Requires `Authorization: Bearer <WEBHOOK_SECRET>` |
| `GET` | `/api-docs` | Swagger UI. Hidden (404) in production unless `ALLOWED_ORIGINS` is set |

Rate limits per IP: 100 requests/min for `/webhook`, 6/min for `/account/funding-summary`, 300/min for `/`.

## Security

⚠️ **Without `WEBHOOK_SECRET`, anyone who knows your server URL can trigger trades.** Only demo mode runs without it.

- **Token:** TradingView cannot sign requests, so the secret travels inside the request body. Anyone who intercepts the webhook request can read the token, so the endpoint must be served over HTTPS. The service itself does not enforce HTTPS; put it behind a platform or reverse proxy that terminates TLS (Render, nginx, Cloudflare).
- **Generating a secret:**

  ```
  # Example only: generate your own secret, e.g. openssl rand -hex 32
  WEBHOOK_SECRET=your_webhook_secret
  ```

- **Account endpoint:** `/account/funding-summary` uses the same secret, sent as a header: `Authorization: Bearer <WEBHOOK_SECRET>`. As with the webhook, demo mode without a secret lets requests through.
- **IP allow-list:** set `ALLOWED_IPS` to TradingView's webhook IP addresses (comma-separated IPs or CIDR ranges). Filtering applies in production only; it is skipped in demo and testnet mode.
- **Logs:** fields such as `apiKey`, `apiSecret`, `webhookToken`, `secret` and `token` are replaced with `***REDACTED***` before logging.
- **Production errors:** error responses return a generic message without internal details.
- Never commit `.env*` files (they are in `.gitignore`).

## Environment Modes

1. **Production** (`NODE_ENV=production`): Bybit mainnet.
2. **Testnet** (`NODE_ENV=testnet`, `BYBIT_TESTNET=true`): Bybit testnet, keys from [testnet.bybit.com](https://testnet.bybit.com/app/user/api-management). Recommended for testing.
3. **Demo trading** (`NODE_ENV=demo`, `BYBIT_DEMO_TRADING=true`): Bybit demo trading. REST calls go to the demo environment, but order placement is refused, because the Bybit WebSocket Trade API does not support demo trading. Use testnet to test the full flow.

## Development

```bash
npm run watch        # rebuild on changes
npm run dev:testnet  # run with auto-reload
npm run lint
npm run typecheck
```

### Tests

Unit tests use Jest. The Bybit client is mocked, so tests make no network calls and need no API keys.

```bash
npm test                # run all tests
npm run test:coverage   # run with a coverage report
npm run check           # lint + typecheck + tests
```

The tests cover:

- webhook field validation (symbol, side, quantity, price, order type)
- the webhook token check in `authenticateMiddleware` and the bearer token check for `/account/funding-summary`, including demo mode without a secret
- order preparation: symbol normalization, quantity truncation, side mapping
- position sizing from the available balance
- order placement and cancellation, including exchange errors
- the processing flow: cancel open orders, close the current position, open a new one, and re-place the closing order at the current price after a fill timeout
- no new position when the closing order is cancelled, rejected or not placed, and logging of non-timeout errors while waiting for a fill
- `waitForOrderFill`: a fill that arrives before the wait starts, early `Cancelled`, timeout with `OrderFillTimeoutError`
- the per-symbol queue: `BTCUSDT.P` and `BTCUSDT` run one after another in one queue, different symbols run in parallel, and a failed signal does not block the queue

Not covered yet: the WebSocket connection, reconnection and order submission (only `waitForOrderFill` is tested), the IP filter and the HTTP routes.

CI (`.github/workflows/ci.yml`) runs typecheck, lint, build and tests on every push to `main` and on pull requests.

## Known Limitations

- **In-memory queue.** Pending signals live in process memory and are lost on restart or crash.
- **No idempotency.** Orders are sent without an `orderLinkId` and there is no deduplication key, so a duplicated webhook places duplicate orders.
- **Validation after `202`.** The webhook answers `202` before the payload is validated. An invalid payload, or an error while queueing, is only reported in the logs, and open orders for the symbol may already be cancelled by then.
- **No REST fallback for orders.** Orders go through the WebSocket Trade API only. If the WebSocket is down, orders fail. Reconnection gives up after 5 attempts.
- **Unbounded re-pricing.** The closing order is re-placed at the last price until it fills, with no attempt limit and the original quantity.
- **A failed close stops the signal.** If the position cannot be closed, the signal ends there; the position stays open and nothing retries it later.
- **New position order is not tracked.** It stays open as a GTC limit order until it fills or the next signal for the symbol cancels it.
- **Fixed sizing.** Every new position uses 99% of the available USDT balance; there is no per-signal size, stop loss or take profit.
- **Demo trading cannot place orders** (see Environment Modes).
- **No metrics or alerts.** Observability is limited to console logs.
- **HTTPS is not enforced by the service itself.**

## Important Notes

⚠️ **Risk Warning**: Trading cryptocurrencies involves substantial risk. This service executes trades automatically based on webhook signals. Always:

- Test thoroughly on testnet first
- Start with a small balance
- Monitor the service closely
- Never risk more than you can afford to lose

## License

MIT, see [LICENSE](LICENSE).
