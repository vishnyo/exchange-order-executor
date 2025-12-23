# TradingView-Bybit Bot

A Node.js/TypeScript webhook bot that receives trading signals from TradingView and executes trades on Bybit.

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

   The bot will automatically load:

   - `.env` for production (default)
   - `.env.demo` when `NODE_ENV=demo` or using `--demo` flag

3. **Build the project:**

   ```bash
   npm run build
   ```

4. **Run the bot:**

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
3. Use the following JSON format in the webhook message:

### Buy Order (Market)

```json
{
  "action": "buy",
  "symbol": "BTCUSDT",
  "quantity": 0.001,
  "order_type": "Market"
}
```

### Buy Order (Limit)

```json
{
  "action": "buy",
  "symbol": "BTCUSDT",
  "quantity": 0.001,
  "order_type": "Limit",
  "price": 50000,
  "stop_loss": 49000,
  "take_profit": 51000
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

- **action** (required): `"buy"`, `"sell"`, or `"close"`
- **symbol** (required): Trading pair symbol (e.g., `"BTCUSDT"`, `"ETHUSDT"`)
- **quantity** (required for buy/sell): Order quantity
- **order_type** (optional): `"Market"` (default) or `"Limit"`
- **price** (required for Limit orders): Limit price
- **stop_loss** (optional): Stop loss price
- **take_profit** (optional): Take profit price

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

- **Testing**: Always test with `BYBIT_DEMO_TRADING=true` before live trading
- **Webhook Secret**: Set `WEBHOOK_SECRET` in `.env` and configure it in TradingView for additional security
- **API Keys**: Never commit your `.env` file to version control

## Environment Modes

The bot supports two modes:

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

## Important Notes

⚠️ **Risk Warning**: Trading cryptocurrencies involves substantial risk. This bot executes trades automatically based on webhook signals. Always:

- Test thoroughly with demo trading first
- Start with small position sizes
- Monitor your bot closely
- Use proper risk management (stop losses, position sizing)
- Never risk more than you can afford to lose

## License

MIT
