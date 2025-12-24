# Close + Entry Order Pair Handling

This guide explains how the bot handles the scenario where you need to **close a position** and **enter a new position** on the same candle close, ensuring both orders complete before the next candle's signals arrive.

## The Scenario

On candle close, TradingView might send:
1. **Close signal** - Close your current position
2. **Entry signal** - Open a new position (opposite direction or same direction)

**Goal**: Both orders must execute and complete before the next candle's signals are processed.

---

## How It Works

### 1. Close + Entry Pair Detection

The bot **allows** close+entry pairs within a 10-second window:

- ✅ **Close then Buy/Sell** - Allowed
- ✅ **Buy/Sell then Close** - Allowed  
- ❌ **Duplicate Buy** - Blocked (if within 5 seconds)
- ❌ **Duplicate Sell** - Blocked (if within 5 seconds)
- ❌ **Duplicate Close** - Blocked (if within 5 seconds)

### 2. Sequential Processing

Both orders are processed **one at a time** (queued per symbol):

```
Order 1 (Close) → Queued → Processing → Placed → Tracked as Pending
Order 2 (Buy)   → Queued → Waiting → Processing → Placed → Tracked as Pending
```

### 3. Pending Order Tracking

Both orders are tracked as "pending" until filled:

- Close order → Tracked as pending
- Entry order → Tracked as pending
- System actively checks if orders are filled
- Removes from pending list when filled

### 4. Next Candle Protection

Before processing next candle's signals:

- System checks for ANY pending orders
- Waits up to 30 seconds for all pending orders to fill
- Only processes new signal after ALL pending orders are cleared

---

## Example Flow

### Candle 1 Close (10:00:00)

```
10:00:00.000 - Close signal arrives
10:00:00.000 - Close order queued
10:00:00.100 - Close order processing
10:00:00.200 - Close order placed → Tracked as pending ✅

10:00:00.500 - Buy signal arrives
10:00:00.500 - Detected as close+entry pair → ALLOWED ✅
10:00:00.500 - Buy order queued
10:00:00.600 - Detects pending close order
10:00:00.600 - Waits for close order to fill
10:00:02.000 - Close order filled → Removed from pending ✅
10:00:02.000 - Buy order processing
10:00:02.100 - Buy order placed → Tracked as pending ✅
10:00:02.200 - Buy order filled → Removed from pending ✅

Result: Both orders completed ✅
```

### Candle 2 Close (10:01:00)

```
10:01:00.000 - New signal arrives
10:01:00.000 - System checks: No pending orders ✅
10:01:00.000 - Signal processed immediately ✅
```

### Candle 2 Close - If Orders Still Pending

```
10:00:00 - Close order placed (pending)
10:00:00.500 - Buy order placed (pending)
10:01:00 - New signal arrives
10:01:00 - System detects 2 pending orders
10:01:00 - Waits for both to fill (max 30 seconds)
10:01:02 - Close order filled ✅
10:01:02.100 - Buy order filled ✅
10:01:02.100 - New signal processed ✅
```

---

## Configuration

Settings in `src/constants.ts`:

```typescript
// Allow close+entry pairs
export const ALLOW_CLOSE_AND_ENTRY_PAIR = true;

// Window for close+entry pairs (10 seconds)
export const CLOSE_ENTRY_PAIR_WINDOW_MS = 10000;

// Duplicate detection window (5 seconds)
export const DUPLICATE_ORDER_WINDOW_MS = 5000;

// Pending order check timeout (30 seconds)
export const PENDING_ORDER_CHECK_TIMEOUT_MS = 30000;

// Wait for order completion
export const WAIT_FOR_ORDER_COMPLETION = true;
```

---

## TradingView Setup

### Option 1: Two Separate Alerts

**Alert 1 - Close Position:**
```json
{
  "action": "close",
  "symbol": "{{ticker}}",
  "webhook_token": "your_secret"
}
```

**Alert 2 - Enter New Position:**
```json
{
  "action": "buy",
  "symbol": "{{ticker}}",
  "quantity": "{{strategy.order.contracts}}",
  "webhook_token": "your_secret"
}
```

### Option 2: Single Alert with Strategy Logic

Use Pine Script to send both signals in sequence, or use two alerts with the same condition.

---

## What Gets Tracked

### Pending Orders

Both orders are tracked:
- Close order → `pendingOrders` map
- Entry order → `pendingOrders` map

### Recent Orders

Both orders are recorded:
- Close order → `recentOrders` array (prevents duplicate close)
- Entry order → `recentOrders` array (prevents duplicate entry)

---

## Monitoring

Check logs to see:

```
[INFO] Close order placed, tracking as pending
[INFO] Buy order placed, tracking as pending
[INFO] Pending order filled and removed (close)
[INFO] Pending order filled and removed (buy)
[INFO] All pending orders cleared
```

---

## Important Notes

1. **Market Orders**: Fill quickly (usually < 2 seconds)
2. **Limit Orders**: May take longer, system waits up to 30 seconds
3. **Timeout**: If orders don't fill within 30 seconds, next signal proceeds anyway
4. **Order Status**: System actively checks Bybit API for order status

---

## Troubleshooting

### Orders Not Completing

**Check**:
- Are orders actually placed? (check Bybit dashboard)
- Are orders filled but not detected? (check logs)
- Is timeout too short? (increase `PENDING_ORDER_CHECK_TIMEOUT_MS`)

### Next Candle Signal Blocked

**This is expected!** The system waits for pending orders to complete. If you need faster processing:
- Use Market orders instead of Limit orders
- Reduce `PENDING_ORDER_CHECK_TIMEOUT_MS` (but risk incomplete orders)

### Both Orders Not Executing

**Check**:
- Are both signals arriving? (check TradingView alert logs)
- Is duplicate detection blocking one? (check if same action)
- Are they within the 10-second window? (check `CLOSE_ENTRY_PAIR_WINDOW_MS`)

---

## Summary

✅ **Close + Entry pairs are allowed** within 10 seconds  
✅ **Both orders are tracked** as pending  
✅ **System waits** for both to complete  
✅ **Next candle signals** wait until all pending orders are filled  
✅ **Active monitoring** checks order status every second  

This ensures your close+entry pair completes before the next candle's signals are processed!

