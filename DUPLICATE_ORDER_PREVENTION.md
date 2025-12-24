# Duplicate Order Prevention

This document explains how the bot prevents duplicate orders when signals appear on candle close.

## Problem

When TradingView sends alerts on candle close, you may receive:
1. **Duplicate alerts** - Same signal sent multiple times
2. **Close + Entry pairs** - Close position signal + new entry signal (both need to execute)
3. **Rapid signals** - New candle signal arrives before previous orders are filled
4. **Race conditions** - Multiple orders for same symbol arriving simultaneously

**Key Scenario**: On candle close, you might get:
- Signal 1: Close current position
- Signal 2: Open new position (opposite direction or same direction)

Both orders need to execute and complete before the next candle's signals arrive.

## Solution

The bot implements a **multi-layer protection system**:

### 1. Duplicate Detection (5-second window) with Close+Entry Pair Support

**What it does**: Ignores duplicate orders (same symbol + action) within 5 seconds, BUT allows close+entry pairs.

**How it works**:
- Tracks recent orders with timestamp
- If same order (symbol + action) arrives within 5 seconds, it's ignored
- **Exception**: Close + Entry pairs are allowed within 10 seconds
  - Close then Buy/Sell ✅
  - Buy/Sell then Close ✅
- Returns `200 OK` with `"ignored"` status for true duplicates

**Example**:
```
10:00:00.000 - Close order for BTCUSDT arrives → Processed ✅
10:00:00.500 - Buy order for BTCUSDT arrives → ALLOWED (close+entry pair) ✅
10:00:00.600 - Buy order for BTCUSDT arrives → IGNORED (duplicate buy) ⚠️
10:00:06.000 - Buy order for BTCUSDT arrives → Processed (outside window) ✅
```

**Configuration**: 
- `DUPLICATE_ORDER_WINDOW_MS = 5000` (5 seconds)
- `ALLOW_CLOSE_AND_ENTRY_PAIR = true` (enabled)
- `CLOSE_ENTRY_PAIR_WINDOW_MS = 10000` (10 seconds for close+entry pairs)

---

### 2. Pending Order Check (All Orders)

**What it does**: Checks if there are pending orders before placing new ones. Applies to ALL orders, including close orders.

**How it works**:
- Before placing ANY new order (including close), checks Bybit for open orders
- If pending orders exist, waits up to 30 seconds for them to clear
- Actively monitors pending orders and removes them when filled
- Only processes new order after ALL pending orders are filled/cancelled

**Example - Close + Entry Pair**:
```
10:00:00.000 - Close order placed for BTCUSDT (pending) ✅
10:00:00.500 - Buy order signal arrives
10:00:00.500 - System detects pending close order
10:00:00.500 - Waits for close order to fill
10:00:02.000 - Close order filled ✅
10:00:02.000 - Buy order processed ✅
10:01:00.000 - Next candle signal arrives
10:01:00.000 - System checks: No pending orders ✅
10:01:00.000 - New signal processed immediately ✅
```

**Configuration**: 
- `PENDING_ORDER_CHECK_TIMEOUT_MS = 30000` (30 seconds max wait)
- `ORDER_COMPLETION_CHECK_INTERVAL_MS = 1000` (check every 1 second)

---

### 3. Sequential Processing (Queue System)

**What it does**: Processes orders for same symbol one at a time.

**How it works**:
- Orders for same symbol are queued
- Only one order per symbol processes at a time
- Prevents race conditions in code execution

**Example**:
```
Request 1 (BTCUSDT buy) → Queued → Processing → Completed
Request 2 (BTCUSDT buy) → Queued → Waiting → Processing → Completed
Request 3 (BTCUSDT buy) → Queued → Waiting → Processing → Completed
```

---

### 4. Order Completion Tracking (Optional)

**What it does**: Tracks orders and optionally waits for completion.

**How it works**:
- Tracks all placed orders as "pending"
- For Market orders: Waits 2 seconds and checks if filled
- Removes from pending list when filled
- Helps ensure orders complete before next signal

**Configuration**: 
- `WAIT_FOR_ORDER_COMPLETION = true` (enabled by default)
- `ORDER_COMPLETION_MAX_WAIT_MS = 60000` (60 seconds max)

---

## How It All Works Together

### Scenario: Candle Close with Close + Entry Pair

```
10:00:00.000 - Candle closes
10:00:00.100 - Signal 1 arrives (Close BTCUSDT) → Processed ✅
10:00:00.200 - Signal 2 arrives (Buy BTCUSDT) → ALLOWED (close+entry pair) ✅
10:00:00.300 - Signal 3 arrives (Buy BTCUSDT) → IGNORED (duplicate buy) ⚠️

Processing:
1. Signal 1 (Close) → Passes duplicate check → Queued → Processing
2. Signal 1 → Close order placed → Tracked as pending
3. Signal 2 (Buy) → Detected as close+entry pair → ALLOWED → Queued
4. Signal 2 → Detects pending close order → Waits for close to fill
5. Signal 1 → Close order filled → Removed from pending
6. Signal 2 → Buy order processed → Tracked as pending
7. Signal 2 → Buy order filled → Removed from pending
8. Signal 3 → Detected as duplicate → IGNORED
```

### Scenario: Next Candle - Both Orders Completed

```
10:00:00 - Candle 1 closes
10:00:00.100 - Close order placed (pending) ✅
10:00:00.200 - Buy order placed (pending) ✅
10:00:02.000 - Close order filled ✅
10:00:02.100 - Buy order filled ✅
10:01:00 - Candle 2 closes → New signal arrives
10:01:00 - System checks: No pending orders ✅
10:01:00 - New signal processed immediately ✅
```

### Scenario: Rapid Signals (Next Candle Before Completion)

```
10:00:00 - Candle 1 closes → Close order placed (pending)
10:00:00.500 - Buy order placed (pending)
10:01:00 - Candle 2 closes → New signal arrives
10:01:00 - System detects 2 pending orders
10:01:00 - Waits for both orders to fill (max 30 seconds)
10:01:02 - Close order filled ✅
10:01:02.100 - Buy order filled ✅
10:01:02.100 - New signal processed ✅
```

---

## Configuration

All settings are in `src/constants.ts`:

```typescript
// Duplicate detection window (5 seconds)
export const DUPLICATE_ORDER_WINDOW_MS = 5000;

// Pending order check timeout (30 seconds)
export const PENDING_ORDER_CHECK_TIMEOUT_MS = 30000;

// Order completion check interval (1 second)
export const ORDER_COMPLETION_CHECK_INTERVAL_MS = 1000;

// Max wait for order completion (60 seconds)
export const ORDER_COMPLETION_MAX_WAIT_MS = 60000;

// Wait for order completion (enabled by default)
export const WAIT_FOR_ORDER_COMPLETION = true;
```

---

## Response Codes

### Duplicate Order Ignored

**Status**: `200 OK`

**Response**:
```json
{
  "status": "ignored",
  "message": "Duplicate order ignored",
  "reason": "Same order (BTCUSDT buy) received within 5000ms. This prevents duplicate orders from candle close signals."
}
```

### Normal Order Processing

**Status**: `200 OK` or `500 Error` (depending on order result)

**Response**: Standard order response

---

## Best Practices

1. **Use Strategy Alerts**: Strategy alerts are more reliable than indicator alerts
2. **Set Appropriate Timeframes**: Use timeframes that match your strategy (avoid too frequent signals)
3. **Monitor Logs**: Check logs to see duplicate detection in action
4. **Adjust Window**: If you need faster signals, reduce `DUPLICATE_ORDER_WINDOW_MS` (but be careful!)

---

## Troubleshooting

### Orders Still Duplicating

**Check**:
1. Are signals arriving more than 5 seconds apart? (Increase `DUPLICATE_ORDER_WINDOW_MS`)
2. Are signals for different symbols? (Duplicate detection is per symbol)
3. Are signals different actions? (Buy vs Sell are treated separately)

### Orders Taking Too Long

**Check**:
1. Pending order check timeout (30 seconds default)
2. Order completion wait time (60 seconds max)
3. Bybit API response times

### Too Many Ignored Orders

**Solution**: Reduce `DUPLICATE_ORDER_WINDOW_MS` if you need faster processing, but ensure your TradingView alerts aren't sending duplicates.

---

## Technical Details

### Data Structures

```typescript
// Recent orders (for duplicate detection)
interface RecentOrder {
  symbol: string;
  action: string;
  timestamp: number;
  orderId?: string;
}

// Pending orders (for completion tracking)
interface PendingOrder {
  symbol: string;
  orderId: string;
  side: "Buy" | "Sell";
  timestamp: number;
}
```

### Cleanup

- Recent orders: Cleaned up every 5 minutes (removes orders older than 10 seconds)
- Pending orders: Cleaned up every 5 minutes (removes orders older than 60 seconds)
- Queues: Cleaned up every 5 minutes (removes requests older than 10 minutes)

---

## Summary

The bot now has **4 layers of protection** against duplicate orders:

1. ✅ **Duplicate Detection** - Ignores same orders within 5 seconds
2. ✅ **Pending Order Check** - Waits for pending orders before new ones
3. ✅ **Sequential Processing** - Queues orders per symbol
4. ✅ **Order Tracking** - Tracks and monitors order completion

This ensures that even if TradingView sends duplicate signals on candle close, only one order will be processed, and new signals will wait for previous orders to complete.

