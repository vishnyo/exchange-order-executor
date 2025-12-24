# TradingView Webhook Templates

Ready-to-use templates for TradingView alerts. Copy and paste these into your TradingView alert webhook message field.

## 🔐 Security Note

**IMPORTANT**: Replace `your_webhook_secret_here` with your actual `WEBHOOK_SECRET` value from your `.env` file.

---

## 📊 Strategy Alert Templates (Recommended)

Strategy alerts provide the most reliable data because they include position information and order details.

### Template 1: Market Order (Strategy Alert) ⭐ RECOMMENDED

**Best for**: Most trading strategies, quick execution

```json
{
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "order_type": "Market",
  "webhook_token": "your_webhook_secret_here"
}
```

**What it does**:
- Uses strategy order action (buy/sell)
- Uses strategy order contracts (quantity)
- Executes immediately at market price
- Works with any TradingView strategy

---

### Template 2: Limit Order with Stop Loss & Take Profit (Strategy Alert)

**Best for**: Risk management, precise entry/exit

```json
{
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "order_type": "Limit",
  "price": "{{strategy.order.price}}",
  "stop_loss": "{{close}}",
  "take_profit": "{{close}}",
  "webhook_token": "your_webhook_secret_here",
  "limit_order_retry": {
    "enabled": true,
    "check_delay_ms": 5000,
    "price_offset": 0.0001
  }
}
```

**What it does**:
- Uses strategy order price for limit entry
- Sets stop loss and take profit
- Automatically retries if limit order doesn't fill
- Adjusts price by 0.01% if needed

**Customization**:
- Replace `"{{close}}"` with specific stop loss/take profit prices
- Adjust `price_offset` (0.0001 = 0.01%, 0.001 = 0.1%, etc.)

---

### Template 3: Close Position (Strategy Alert)

**Best for**: Closing all positions for a symbol

```json
{
  "action": "close",
  "symbol": "{{ticker}}",
  "webhook_token": "your_webhook_secret_here"
}
```

**What it does**:
- Closes entire position for the symbol
- Automatically determines position size
- No quantity needed

---

## 📈 Indicator Alert Templates

Use these when creating alerts on indicators (not strategies).

### Template 4: Market Buy Order (Indicator Alert)

**Best for**: Simple buy signals from indicators

```json
{
  "symbol": "{{ticker}}",
  "action": "buy",
  "quantity": 0.001,
  "order_type": "Market",
  "webhook_token": "your_webhook_secret_here"
}
```

**Customization**:
- Change `quantity` to your desired position size
- Use `{{plot_0}}` if your indicator outputs quantity: `"quantity": "{{plot_0}}"`

---

### Template 5: Limit Buy Order with Current Price (Indicator Alert)

**Best for**: Limit orders using current market price

```json
{
  "symbol": "{{ticker}}",
  "action": "buy",
  "quantity": 0.001,
  "order_type": "Limit",
  "price": "{{close}}",
  "webhook_token": "your_webhook_secret_here",
  "limit_order_retry": {
    "enabled": true,
    "check_delay_ms": 5000,
    "price_offset": 0.0001
  }
}
```

**What it does**:
- Uses current close price for limit order
- Automatically retries if order doesn't fill
- Adjusts price slightly if needed

---

### Template 6: Sell Order with Position Size (Indicator Alert)

**Best for**: Selling using indicator signals

```json
{
  "symbol": "{{ticker}}",
  "action": "sell",
  "quantity": 0.001,
  "order_type": "Market",
  "webhook_token": "your_webhook_secret_here"
}
```

**Note**: For selling, consider using the "close" action instead if you want to close your entire position.

---

## 🎯 Advanced Templates

### Template 7: Dynamic Quantity from Indicator

**Best for**: Using indicator values for position sizing

```json
{
  "symbol": "{{ticker}}",
  "action": "buy",
  "quantity": "{{plot_0}}",
  "order_type": "Market",
  "webhook_token": "your_webhook_secret_here"
}
```

**Setup**: Your indicator's first plot (`plot_0`) should output the desired quantity.

---

### Template 8: Limit Order with Multiple Price Levels

**Best for**: Complex entry/exit strategies

```json
{
  "symbol": "{{ticker}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "order_type": "Limit",
  "price": "{{strategy.order.price}}",
  "stop_loss": "{{low}}",
  "take_profit": "{{high}}",
  "webhook_token": "your_webhook_secret_here",
  "limit_order_retry": {
    "enabled": true,
    "check_delay_ms": 10000,
    "price_offset": 0.0005
  }
}
```

**What it does**:
- Uses bar low for stop loss
- Uses bar high for take profit
- Longer retry delay (10 seconds)
- Larger price offset (0.05%)

---

### Template 9: Market Order with All Market Data

**Best for**: Logging and analysis

```json
{
  "symbol": "{{ticker}}",
  "exchange": "{{exchange}}",
  "side": "{{strategy.order.action}}",
  "qty": "{{strategy.order.contracts}}",
  "order_type": "Market",
  "price": "{{close}}",
  "webhook_token": "your_webhook_secret_here",
  "ticker": "{{ticker}}",
  "close": "{{close}}",
  "open": "{{open}}",
  "high": "{{high}}",
  "low": "{{low}}",
  "volume": "{{volume}}",
  "time": "{{time}}"
}
```

**What it does**:
- Includes all market data for logging
- Useful for debugging and analysis
- All data preserved in webhook payload

---

## 🔧 Template Customization Guide

### Adjusting Position Size

**Fixed Size**:
```json
"quantity": 0.001
```

**From Strategy**:
```json
"qty": "{{strategy.order.contracts}}"
```

**From Indicator**:
```json
"quantity": "{{plot_0}}"
```

**From Position Size**:
```json
"quantity": "{{strategy.position_size}}"
```

---

### Adjusting Price

**Market Order** (no price needed):
```json
"order_type": "Market"
```

**Limit Order - Strategy Price**:
```json
"order_type": "Limit",
"price": "{{strategy.order.price}}"
```

**Limit Order - Current Price**:
```json
"order_type": "Limit",
"price": "{{close}}"
```

**Limit Order - Custom Calculation**:
Use TradingView Pine Script to calculate price, then:
```json
"price": "{{plot_1}}"
```

---

### Stop Loss & Take Profit

**Fixed Prices**:
```json
"stop_loss": 49000,
"take_profit": 51000
```

**Relative to Current Price** (use Pine Script):
```json
"stop_loss": "{{plot_2}}",
"take_profit": "{{plot_3}}"
```

**Bar-Based**:
```json
"stop_loss": "{{low}}",
"take_profit": "{{high}}"
```

---

### Limit Order Retry Configuration

**Default (Recommended)**:
```json
"limit_order_retry": {
  "enabled": true,
  "check_delay_ms": 5000,
  "price_offset": 0.0001
}
```

**Aggressive (Faster fills)**:
```json
"limit_order_retry": {
  "enabled": true,
  "check_delay_ms": 3000,
  "price_offset": 0.0005
}
```

**Conservative (Better prices)**:
```json
"limit_order_retry": {
  "enabled": true,
  "check_delay_ms": 10000,
  "price_offset": 0.00005
}
```

**Disabled**:
```json
"limit_order_retry": {
  "enabled": false
}
```

---

## 📝 Quick Reference

### Required Fields

| Field | Strategy Alert | Indicator Alert |
|-------|---------------|----------------|
| Symbol | `{{ticker}}` | `{{ticker}}` or hardcoded |
| Action | `{{strategy.order.action}}` | `"buy"` or `"sell"` |
| Quantity | `{{strategy.order.contracts}}` | Fixed number or `{{plot_0}}` |
| Webhook Token | Always required | Always required |

### Optional Fields

- `price` - For Limit orders
- `stop_loss` - Risk management
- `take_profit` - Profit target
- `limit_order_retry` - Auto-retry configuration

---

## 🚀 Recommended Setup

### For Most Users (Strategy Alerts)

**Use Template 1** for market orders or **Template 2** for limit orders with risk management.

### For Advanced Users

**Use Template 8** for complex strategies with multiple price levels.

### For Testing

**Use Template 9** to capture all market data for analysis.

---

## ⚠️ Important Notes

1. **Always include `webhook_token`** if `WEBHOOK_SECRET` is set in your `.env` file
2. **Test in demo mode first** using `BYBIT_DEMO_TRADING=true`
3. **Start with small quantities** to verify everything works
4. **Monitor logs** to ensure orders are executing correctly
5. **Strategy alerts are preferred** over indicator alerts for reliability

---

## 🔗 Related Documentation

- [TradingView Placeholders Reference](./TRADINGVIEW_PLACEHOLDERS.md)
- [Main README](./README.md)
- [TradingView Official Docs](https://www.tradingview.com/support/solutions/43000531021-how-to-use-a-variable-value-in-alert/)

