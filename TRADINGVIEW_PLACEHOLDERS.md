# TradingView Alert Placeholders Support

This document lists all TradingView alert placeholders supported by the bot.

**Reference**: [TradingView Alert Variables Documentation](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/)

## Basic Price & Symbol Data

| Placeholder | Type | Description | Example |
|------------|------|-------------|---------|
| `{{ticker}}` | string | Ticker symbol (AAPL, BTCUSD, etc.) | `"BTCUSDT"` |
| `{{exchange}}` | string | Exchange name (NASDAQ, NYSE, CME, etc.) | `"BYBIT"` |
| `{{close}}` | number | Close price of the bar | `50000.5` |
| `{{open}}` | number | Open price of the bar | `49900.0` |
| `{{high}}` | number | High price of the bar | `50100.0` |
| `{{low}}` | number | Low price of the bar | `49800.0` |
| `{{volume}}` | number | Volume of the bar | `1234.56` |
| `{{time}}` | string | Time of the bar in UTC (yyyy-MM-ddTHH:mm:ssZ) | `"2024-01-15T10:30:00Z"` |
| `{{timenow}}` | string | Current alert fire time in UTC | `"2024-01-15T10:30:00Z"` |
| `{{interval}}` | string | Chart timeframe/resolution | `"15"` |

## Symbol Information

| Placeholder | Type | Description | Example |
|------------|------|-------------|---------|
| `{{syminfo.currency}}` | string | Currency code | `"USD"` |
| `{{syminfo.basecurrency}}` | string | Base currency for currency pairs | `"BTC"` |

## Indicator Plot Values

| Placeholder | Type | Description | Example |
|------------|------|-------------|---------|
| `{{plot_0}}` | number | First output series of indicator | `0.001` |
| `{{plot_1}}` | number | Second output series of indicator | `0.002` |
| `{{plot_2}}` through `{{plot_19}}` | number | Additional indicator plots (up to 20 total) | Various |

**Note**: You can also use named plots with `{{plot("Name")}}` syntax for built-in indicators.

## Strategy Placeholders

**⚠️ Important**: These placeholders are only available when creating alerts on TradingView **strategies**, not regular indicators.

| Placeholder | Type | Description | Example |
|------------|------|-------------|---------|
| `{{strategy.position_size}}` | number | Size of current position | `0.1` |
| `{{strategy.order.action}}` | string | Order action: "buy" or "sell" | `"buy"` |
| `{{strategy.order.contracts}}` | number | Number of contracts | `0.001` |
| `{{strategy.order.price}}` | number | Execution price | `50000` |
| `{{strategy.order.id}}` | string | Order ID | `"entry_1"` |
| `{{strategy.order.comment}}` | string | Order comment | `"Long entry"` |
| `{{strategy.order.alert_message}}` | string | Alert message from Pine code | `"Custom message"` |
| `{{strategy.market_position}}` | string | Current position: "long", "flat", or "short" | `"long"` |
| `{{strategy.market_position_size}}` | number | Absolute position size | `0.1` |
| `{{strategy.prev_market_position}}` | string | Previous position | `"flat"` |
| `{{strategy.prev_market_position_size}}` | number | Previous absolute position size | `0.05` |

## Usage Examples

### Basic Alert with Price Data

```json
{
  "symbol": "{{ticker}}",
  "action": "buy",
  "quantity": 0.001,
  "price": "{{close}}",
  "webhook_token": "your_secret"
}
```

### Strategy Alert (Recommended)

```json
{
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "price": "{{strategy.order.price}}",
  "webhook_token": "your_secret"
}
```

### Using Indicator Values

```json
{
  "symbol": "{{ticker}}",
  "action": "buy",
  "quantity": "{{plot_0}}",
  "price": "{{close}}",
  "webhook_token": "your_secret"
}
```

### Using Position Size

```json
{
  "symbol": "{{ticker}}",
  "action": "sell",
  "quantity": "{{strategy.position_size}}",
  "webhook_token": "your_secret"
}
```

## Automatic Field Mapping

The bot automatically maps common TradingView placeholders to standard fields:

- `{{ticker}}` → `symbol`
- `{{strategy.order.action}}` → `side` or `action`
- `{{strategy.order.contracts}}` → `qty` or `quantity`
- `{{close}}` → `price` (if provided)
- `{{strategy.order.price}}` → `price`

## Important Notes

1. **Placeholder Replacement**: TradingView replaces placeholders with actual values **before** sending the webhook. You'll receive actual values, not placeholder strings.

2. **Strategy vs Indicator Alerts**: 
   - Strategy placeholders (`{{strategy.*}}`) only work with strategy alerts
   - Regular indicator alerts can use basic placeholders (`{{ticker}}`, `{{close}}`, etc.)

3. **Data Types**: TradingView sends all numeric values as strings. The bot automatically converts them to numbers where needed.

4. **All Placeholders Preserved**: Even if a placeholder isn't automatically mapped, its value is preserved in the webhook payload and available for logging/debugging.

## TypeScript Support

All TradingView placeholders are typed in `src/types.ts`:

```typescript
interface TradingViewPlaceholders {
  ticker?: string;
  exchange?: string;
  close?: string | number;
  // ... and all other placeholders
}

interface WebhookPayload extends Partial<TradingViewPlaceholders> {
  // Standard fields
  action?: string;
  symbol?: string;
  // ...
}
```

This ensures full type safety when working with TradingView webhook payloads.

