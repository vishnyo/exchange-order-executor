# Exchange Order Executor

A Node.js/TypeScript webhook service that receives trading signals from TradingView and executes orders on Bybit.

## Features

- 🎯 Receives webhooks from TradingView alerts
- 📈 Executes buy/sell orders on Bybit
- 🔒 Optional webhook signature validation
- 🧪 Supports Bybit demo trading for safe testing
- 📊 Supports Market and Limit orders
- 🛡️ Stop loss and take profit support
- 🔄 Position closing functionality

## Prerequisites

- Node.js 22+ and npm
- Bybit API credentials (API Key and Secret)
- TradingView account with webhook alerts

## Setup

1. **Clone and install dependencies:**

   ```bash
   npm install
   ```

2. **Configure environment variables:**

   ```bash
   # For production (default)
   cp env.example .env
   # Edit .env and add your mainnet API credentials
   # Set BYBIT_DEMO_TRADING=false (or omit it)

   # For demo trading (optional - for testing)
   cp env.demo.example .env.demo
   # Edit .env.demo and add your demo trading API credentials
   # Set BYBIT_DEMO_TRADING=true
   ```

   **Note on Demo Trading:**

   - **Demo Trading**: Integrated within your main Bybit account, easier to set up
   - Safe for testing without risking real funds
   - API keys are generated from Demo Trading mode in your main account

   The service will automatically load:

   - `.env` for production (default)
   - `.env.demo` when `NODE_ENV=demo` or using `--demo` flag

3. **Build the project:**

   ```bash
   npm run build
   ```

4. **Run the service:**

   **For production (default):**

   ```bash
   npm run dev          # Development mode with production (default)
   npm start            # Production mode with production (default)
   ```

   **For demo trading:**

   ```bash
   npm run dev:demo     # Development mode with demo trading
   npm run start:demo   # Production mode with demo trading
   ```

   Or set `NODE_ENV=demo`:

   ```bash
   NODE_ENV=demo npm start
   ```

## TradingView Webhook Setup

1. In TradingView, create an alert
2. Set the webhook URL to your server URL + `/webhook`:
   - Production: `https://your-domain.com/webhook` (or `http://your-server-ip:PORT/webhook`)
   - Make sure to use the actual server URL, not `localhost`
3. **IMPORTANT**: Set `WEBHOOK_SECRET` in your `.env` file to secure your endpoint
4. Use one of the ready-to-use templates from [TRADINGVIEW_TEMPLATES.md](./TRADINGVIEW_TEMPLATES.md) or use the following JSON format in the webhook message

**Tip**: You can use [TradingView alert placeholders](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/) like `{{ticker}}`, `{{close}}`, `{{strategy.order.action}}`, etc. TradingView will automatically replace them with actual values before sending the webhook.

**📋 Quick Start**: See [TRADINGVIEW_TEMPLATES.md](./TRADINGVIEW_TEMPLATES.md) for ready-to-use templates you can copy and paste!

### Buy Order (Market)

```json
{
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "webhook_token": "your_webhook_secret_here"
}
```

Or using standard format:

```json
{
  "action": "buy",
  "symbol": "BTCUSDT",
  "quantity": 0.001,
  "order_type": "Market",
  "webhook_token": "your_webhook_secret_here"
}
```

### Buy Order (Limit)

```json
{
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "price": "{{close}}",
  "webhook_token": "your_webhook_secret_here",
  "limit_order_retry": {
    "enabled": true,
    "check_delay_ms": 5000,
    "price_offset": 0.0001
  }
}
```

Or using standard format:

```json
{
  "action": "buy",
  "symbol": "BTCUSDT",
  "quantity": 0.001,
  "order_type": "Limit",
  "price": 50000,
  "stop_loss": 49000,
  "take_profit": 51000,
  "webhook_token": "your_webhook_secret_here"
}
```

### Sell Order

```json
{
  "action": "sell",
  "symbol": "BTCUSDT",
  "quantity": 0.001,
  "order_type": "Market"
}
```

### Close Position

```json
{
  "action": "close",
  "symbol": "BTCUSDT"
}
```

## Webhook Payload Fields

### Required Fields

- **symbol** (required): Trading pair symbol (e.g., `"BTCUSDT"`, `"ETHUSDT"`)
- **side** or **action** (required): `"buy"`, `"sell"`, or `"close"`
- **qty** or **quantity** (required for buy/sell): Order quantity
- **webhook_token** (required if `WEBHOOK_SECRET` is set): Authentication token matching your `WEBHOOK_SECRET` value

### Optional Trading Fields

- **price** (optional, required for Limit orders): Limit price
- **order_type** (optional): `"Market"` (default) or `"Limit"` (auto-detected if price is provided)
- **stop_loss** (optional): Stop loss price
- **take_profit** (optional): Take profit price
- **limit_order_retry** (optional): Configuration for limit order retry logic
  - **enabled** (boolean): Enable retry logic (default: true)
  - **check_delay_ms** (number): Delay before checking if order filled (default: 5000ms)
  - **price_offset** (number): Price offset as percentage (default: 0.0001 = 0.01%)

## TradingView Alert Placeholders

The service supports all TradingView alert placeholders. You can use these in your webhook JSON payload. Reference: [TradingView Alert Variables](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/)

### Basic Price & Symbol Data

- `{{ticker}}` - Ticker symbol (AAPL, BTCUSD, etc.) → Maps to `ticker` or `symbol`
- `{{exchange}}` - Exchange name (NASDAQ, NYSE, CME, etc.) → Maps to `exchange`
- `{{close}}` - Close price of the bar → Maps to `close` or `price`
- `{{open}}` - Open price of the bar → Maps to `open`
- `{{high}}` - High price of the bar → Maps to `high`
- `{{low}}` - Low price of the bar → Maps to `low`
- `{{volume}}` - Volume of the bar → Maps to `volume`
- `{{time}}` - Time of the bar in UTC (yyyy-MM-ddTHH:mm:ssZ) → Maps to `time`
- `{{timenow}}` - Current alert fire time (yyyy-MM-ddTHH:mm:ssZ) → Maps to `timenow`
- `{{interval}}` - Chart timeframe/resolution → Maps to `interval`

### Symbol Information

- `{{syminfo.currency}}` - Currency code ("EUR", "USD", etc.) → Maps to `syminfo.currency`
- `{{syminfo.basecurrency}}` - Base currency for currency pairs → Maps to `syminfo.basecurrency`

### Indicator Plot Values

- `{{plot_0}}` through `{{plot_19}}` - Indicator output series (up to 20 plots) → Maps to `plot_0` through `plot_19`

**Example:**
```json
{
  "symbol": "{{ticker}}",
  "action": "buy",
  "quantity": "{{plot_0}}",
  "price": "{{close}}",
  "webhook_token": "your_secret"
}
```

### Strategy Placeholders (Strategy Alerts Only)

These placeholders are only available when creating alerts on TradingView strategies:

- `{{strategy.position_size}}` - Current position size → Maps to `strategy.position_size`
- `{{strategy.order.action}}` - Order action ("buy" or "sell") → Maps to `strategy.order.action` or `side`
- `{{strategy.order.contracts}}` - Number of contracts → Maps to `strategy.order.contracts` or `qty`
- `{{strategy.order.price}}` - Execution price → Maps to `strategy.order.price` or `price`
- `{{strategy.order.id}}` - Order ID → Maps to `strategy.order.id`
- `{{strategy.order.comment}}` - Order comment → Maps to `strategy.order.comment`
- `{{strategy.order.alert_message}}` - Alert message from Pine code → Maps to `strategy.order.alert_message`
- `{{strategy.market_position}}` - Current position ("long", "flat", "short") → Maps to `strategy.market_position`
- `{{strategy.market_position_size}}` - Absolute position size → Maps to `strategy.market_position_size`
- `{{strategy.prev_market_position}}` - Previous position → Maps to `strategy.prev_market_position`
- `{{strategy.prev_market_position_size}}` - Previous absolute position size → Maps to `strategy.prev_market_position_size`

**Example Strategy Alert:**
```json
{
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "price": "{{strategy.order.price}}",
  "webhook_token": "your_secret"
}
```

### Using TradingView Placeholders

All TradingView placeholders are automatically parsed and available in the webhook payload. The service will:

1. **Parse placeholders**: TradingView replaces placeholders with actual values before sending
2. **Map to fields**: Common placeholders are automatically mapped:
   - `{{ticker}}` → `symbol`
   - `{{strategy.order.action}}` → `side` or `action`
   - `{{strategy.order.contracts}}` → `qty` or `quantity`
   - `{{close}}` → `price` (if provided)
3. **Preserve all data**: All placeholder values are preserved in the payload for logging/debugging

**Note**: TradingView placeholders are replaced with actual values by TradingView before the webhook is sent. You'll receive the actual values, not the placeholder strings.

## API Endpoints

### Health Check

```
GET /health
```

Returns server status and configuration.

### Webhook

```
POST /webhook
```

Receives TradingView webhooks and executes trades.

## Security

⚠️ **CRITICAL**: Without `WEBHOOK_SECRET` configured, anyone who knows your server URL can trigger trades!

### Security Model & Token Interception Risk

**Your concern is valid**: If someone intercepts your TradingView webhook request, they could see the token. However, here's the security model:

#### Protection Layers:

1. **HTTPS Encryption (MOST IMPORTANT)** 🔒
   - **Always use HTTPS in production** - this encrypts the entire request in transit
   - Without HTTPS, anyone on the network can intercept and read your token
   - Use a reverse proxy (nginx, Cloudflare, etc.) with SSL/TLS certificates
   - **This is the primary protection against token interception**

2. **Webhook Token Authentication** 🔑
   - Prevents unauthorized access if someone discovers your webhook URL
   - Protects against random attackers who don't have the token
   - **Set `WEBHOOK_SECRET` in your `.env` file**:
     ```
     # Example only: generate your own secret, e.g. openssl rand -hex 32
     WEBHOOK_SECRET=your_webhook_secret
     ```

3. **Network Security** 🌐
   - Use a firewall to restrict access to your server
   - Consider using a VPN or private network
   - Monitor webhook logs for suspicious activity

### Webhook Authentication Setup

1. **Set `WEBHOOK_SECRET` in your `.env` file**:
   ```
   # Example only: generate your own secret, e.g. openssl rand -hex 32
   WEBHOOK_SECRET=your_webhook_secret
   ```

2. **Include the token in your TradingView webhook payload**:
   ```json
   {
     "symbol": "{{ticker}}",
     "side": "{{strategy.order.action}}",
     "qty": "{{strategy.order.contracts}}",
     "price": "{{close}}",
     "webhook_token": "your_webhook_secret",
     "limit_order_retry": {
       "enabled": true,
       "check_delay_ms": 5000,
       "price_offset": 0.0001
     }
   }
   ```

3. **The server will validate the token** and reject requests without a valid token.

### Security Best Practices Summary

✅ **DO:**
- Use HTTPS in production (SSL/TLS encryption)
- Set `WEBHOOK_SECRET` and include it in webhook payloads
- Test with `BYBIT_DEMO_TRADING=true` before live trading
- Monitor webhook logs for suspicious activity
- Use a firewall to restrict server access
- Never commit your `.env` file to version control

❌ **DON'T:**
- Don't use HTTP in production (requests are unencrypted)
- Don't expose your webhook URL publicly
- Don't share your `WEBHOOK_SECRET` with anyone
- Don't use the same token for multiple services
- Don't skip HTTPS - this is your primary protection

### Understanding the Risk

**If someone intercepts your request:**
- **With HTTPS**: They can't read the token (encrypted in transit) ✅
- **Without HTTPS**: They can see the token in plain text ❌

**Bottom line**: Always use HTTPS in production. The token provides protection against URL discovery attacks, but HTTPS protects against network interception.

## Environment Modes

The service supports two modes:

1. **Production** (default): Uses `https://api.bybit.com`

   - Set `BYBIT_DEMO_TRADING=false` (or omit it)
   - Uses your mainnet API keys

2. **Demo Trading** (recommended for testing): Uses `https://api-demo.bybit.com`
   - Set `BYBIT_DEMO_TRADING=true`
   - Uses demo trading API keys from your main account
   - Integrated within your main Bybit account
   - Safe for testing without risking real funds

## Development

```bash
# Watch mode (auto-rebuild on changes)
npm run watch

# Development mode (auto-reload on changes)
npm run dev
```

### Tests

Unit tests use Jest. The Bybit client is mocked, so tests make no network calls and need no API keys.

```bash
npm test                # run all tests
npm run test:coverage   # run with a coverage report
npm run check           # lint + typecheck + tests
```

The tests cover:

- webhook payload validation (symbol, side, quantity, price, order type)
- webhook secret check in `authenticateMiddleware`, including demo mode without a secret
- order preparation: symbol normalization, quantity truncation, side mapping
- position sizing from the available balance
- order placement and cancellation, including exchange errors
- the webhook flow: cancel open orders, close the current position, open a new one, and re-place the closing order at the current price after a fill timeout

CI (`.github/workflows/ci.yml`) runs typecheck, lint, build and tests on every push to `main` and on pull requests.

## Important Notes

⚠️ **Risk Warning**: Trading cryptocurrencies involves substantial risk. This service executes trades automatically based on webhook signals. Always:

- Test thoroughly with demo trading first
- Start with small position sizes
- Monitor the service closely
- Use proper risk management (stop losses, position sizing)
- Never risk more than you can afford to lose

## License

MIT, see [LICENSE](LICENSE).
