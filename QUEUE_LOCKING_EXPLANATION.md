# Queue Locking Mechanism Explained

## What is "Symbol Queue Locking"?

**Locking** is a mechanism that ensures **only ONE order handler executes at a time** for each trading symbol (e.g., "BTCUSDT", "ETHUSDT"). This prevents race conditions and ensures sequential processing.

## How It Works

### Data Structure
```typescript
private readonly symbolLocks: Map<string, boolean> = new Map();
```

This Map tracks which symbols are currently "locked" (being processed):
- `symbolLocks.get("BTCUSDT") === true` → BTCUSDT queue is locked
- `symbolLocks.get("BTCUSDT") === false` or `undefined` → BTCUSDT queue is unlocked

### Lock Lifecycle

```
┌─────────────────────────────────────────────────────────────┐
│  1. processNext() called for symbol "BTCUSDT"               │
│     └─> Check: isLocked("BTCUSDT")?                         │
│         ├─> If true AND only 1 pending request: RETURN      │
│         └─> If false OR multiple pending: CONTINUE          │
│                                                              │
│  2. LOCK: symbolLocks.set("BTCUSDT", true)                  │
│                                                              │
│  3. Mark request status: Pending → Processing               │
│                                                              │
│  4. Execute handler() function                              │
│     ├─> Check for pending orders                            │
│     ├─> Wait if needed                                      │
│     └─> Place order                                         │
│                                                              │
│  5. Handler completes (success or error)                    │
│                                                              │
│  6. UNLOCK: symbolLocks.set("BTCUSDT", false)               │
│                                                              │
│  7. Process next item in queue                              │
└─────────────────────────────────────────────────────────────┘
```

## Visual Example

### Scenario: Two Orders Arrive for BTCUSDT

```
Time  │ Queue State                    │ Lock State
──────┼────────────────────────────────┼──────────────────────
T0    │ [Order #1: Pending]           │ Unlocked
      │                                │
      │ processNext() called           │
      │ ├─> Check lock: false ✓        │
      │ ├─> LOCK: true ────────────────┼──> 🔒 LOCKED
      │ └─> Start Order #1 handler     │
      │                                │
T1    │ [Order #1: Processing]        │ 🔒 LOCKED
      │ [Order #2: Pending] ← added   │
      │                                │
      │ processNext() called again     │
      │ ├─> Check lock: true ⚠️        │
      │ ├─> Check pending count: 1     │
      │ └─> RETURN (wait) ─────────────┼──> Still 🔒 LOCKED
      │                                │
T2    │ [Order #1: Processing]        │ 🔒 LOCKED
      │ [Order #2: Pending]            │
      │    └─> Order #1 handler        │
      │        waiting for fill...     │
      │                                │
T3    │ [Order #1: Completed]         │
      │ [Order #2: Pending]            │
      │                                │
      │ Order #1 handler finishes      │
      │ ├─> UNLOCK: false ─────────────┼──> 🔓 UNLOCKED
      │ └─> processNext() called       │
      │                                │
T4    │ [Order #1: Completed]         │ 🔓 UNLOCKED
      │ [Order #2: Processing]        │
      │                                │
      │ processNext() processes #2     │
      │ ├─> Check lock: false ✓        │
      │ ├─> LOCK: true ────────────────┼──> 🔒 LOCKED
      │ └─> Start Order #2 handler     │
```

## Key Code Sections

### 1. Lock Check Before Processing
```typescript:queue-processor.ts
// Line 55-70
const isLocked = this.symbolLocks.get(symbol);
const queue = this.symbolQueues.get(symbol);

if (!queue || queue.length === 0) {
  return;
}

const pendingCount = queue.filter(
  (req) => req.status === QueueStatus.Pending
).length;

// If locked and only one pending request, wait (current handler will process it)
// If locked but multiple pending requests, allow processing (current handler is waiting)
if (isLocked && pendingCount <= 1) {
  return;  // ← EXIT: Queue is locked, don't process
}
```

**Why the `pendingCount <= 1` check?**
- If there's only 1 pending request and queue is locked, that request is already being processed → wait
- If there are multiple pending requests and queue is locked, the current handler is waiting (e.g., waiting for order to fill) → allow next handler to start

### 2. Acquiring the Lock
```typescript:queue-processor.ts
// Line 83-84
// Lock this symbol
this.symbolLocks.set(symbol, true);
```

### 3. Releasing the Lock
```typescript:queue-processor.ts
// Line 129-134
finally {
  // Unlock and process next
  this.symbolLocks.set(symbol, false);  // ← Always unlock, even on error
  if (onComplete) {
    setImmediate(() => onComplete(symbol));
  }
}
```

**Why `finally` block?**
- Ensures the lock is ALWAYS released, even if handler throws an error
- Prevents deadlocks

## Why Locking is Important

### Without Locking ❌
```
Order #1 handler: Check pending orders → None found
Order #2 handler: Check pending orders → None found (Order #1 not placed yet!)
Order #1 handler: Place order
Order #2 handler: Place order  ← RACE CONDITION! Both orders placed at once
```

### With Locking ✅
```
Order #1 handler: LOCK → Check pending → Place order → UNLOCK
Order #2 handler: Wait for lock → LOCK → Check pending (sees Order #1) → Wait for fill → Place order → UNLOCK
```

## Per-Symbol Isolation

**Important:** Locks are **per symbol**. Different symbols can process simultaneously:

```
Symbol "BTCUSDT"  │ Symbol "ETHUSDT"
──────────────────┼──────────────────
🔒 LOCKED         │ 🔒 LOCKED
Processing #1     │ Processing #1
                  │
🔓 UNLOCKED       │ 🔒 LOCKED
Processing #2     │ Processing #2
```

This allows parallel processing across different trading pairs while maintaining sequential processing within each pair.

## Summary

**"Symbol queue locked during processing"** means:
- A boolean flag (`symbolLocks`) tracks if a symbol's queue is currently processing an order
- While locked, other attempts to process the same symbol's queue will exit early (unless multiple pending requests exist)
- The lock is acquired when processing starts and released in a `finally` block to prevent deadlocks
- Each symbol has its own independent lock, allowing parallel processing across different symbols

This ensures **sequential, thread-safe processing** per symbol without race conditions.

