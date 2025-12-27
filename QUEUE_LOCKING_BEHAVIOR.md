# Queue Locking Behavior - New Webhook Requests

## Answer: **NO, orders are NOT skipped!**

When a new webhook arrives while the queue is locked, the order is **still added to the queue**, but processing might wait until the lock is released.

## Flow Breakdown

### When Webhook Arrives:

```
1. Webhook POST /webhook
   ↓
2. queueManager.queueOrderRequest(symbol, handler, action)
   ↓
3. processor.enqueue(symbol, queuedRequest)  ← ALWAYS ADDS (no lock check)
   ↓
4. processNextInQueue(symbol)
   ↓
5. processor.processNext(symbol)
   ↓
6. Check lock: isLocked?
   ├─> If locked AND only 1 pending: RETURN (wait, don't process now)
   └─> If unlocked OR multiple pending: Process immediately
```

### Key Code Sections:

#### 1. `enqueue()` - Always Adds to Queue
```typescript:queue-processor.ts
enqueue(symbol: string, request: QueuedRequest): void {
  const queue = this.symbolQueues.get(symbol) || [];
  queue.push(request);  // ← NO lock check here!
  this.symbolQueues.set(symbol, queue);
}
```
**Important:** `enqueue()` does NOT check locks - it always adds the request to the queue.

#### 2. `processNext()` - Checks Lock Before Processing
```typescript:queue-processor.ts
const isLocked = this.symbolLocks.get(symbol);

// If locked and only one pending request, wait (current handler will process it)
if (isLocked && pendingCount <= 1) {
  return;  // ← EXIT: Order is in queue, but processing waits
}
```

## Visual Timeline Example

### Scenario: New webhook arrives while Order #1 is processing

```
Time  │ Event                          │ Queue State          │ Lock State
──────┼────────────────────────────────┼──────────────────────┼─────────────
T0    │ Webhook #1 arrives             │ []                   │ Unlocked
      │ ├─> enqueue(Order #1)          │ [Order #1: Pending] │
      │ └─> processNext()              │                      │
      │     ├─> Lock check: false ✓    │                      │
      │     ├─> LOCK ──────────────────┼──────────────────────┼──> 🔒
      │     └─> Start processing       │ [Order #1: Processing]│
      │                                │                      │
T1    │ Order #1 handler running...    │ [Order #1: Processing]│ 🔒 LOCKED
      │ (waiting for order to fill)    │                      │
      │                                │                      │
T2    │ Webhook #2 arrives             │ [Order #1: Processing]│ 🔒 LOCKED
      │ ├─> enqueue(Order #2)          │ [Order #2: Pending]  │
      │ │   └─> ✅ ADDED TO QUEUE      │                      │
      │ └─> processNext()              │                      │
      │     ├─> Lock check: true ⚠️    │                      │
      │     ├─> Pending count: 2       │                      │
      │     └─> Process? NO (locked &  │                      │
      │         only 1 pending now?)   │                      │
      │         Wait...                │                      │
      │                                │                      │
T3    │ Order #1 handler completes     │ [Order #1: Completed]│ 🔒 LOCKED
      │ ├─> UNLOCK ────────────────────┼──────────────────────┼──> 🔓
      │ └─> processNext() called       │                      │
      │                                │                      │
T4    │ processNext() for Order #2     │ [Order #1: Completed]│ 🔓 UNLOCKED
      │ ├─> Lock check: false ✓        │ [Order #2: Processing]│
      │ ├─> LOCK ──────────────────────┼──────────────────────┼──> 🔒
      │ └─> Start processing Order #2  │                      │
```

## Important Details

### 1. Order is ALWAYS Added to Queue
The `enqueue()` method does not check locks - it always adds the request. This ensures **no orders are lost**.

### 2. Processing Might Wait
The `processNext()` method checks the lock:
- **If locked AND only 1 pending request**: Returns early (waits)
- **If locked BUT multiple pending requests**: Can still process (edge case for when handler is waiting)
- **If unlocked**: Processes immediately

### 3. Smart Lock Logic
```typescript
if (isLocked && pendingCount <= 1) {
  return;  // Wait - current handler will process the single pending request
}
```

**Why this logic?**
- If there's only 1 pending request and queue is locked, that request is already being processed → wait
- If there are multiple pending requests, the current handler might be waiting (e.g., for order fill), so allow next handler to start

### 4. Automatic Processing After Unlock
When the lock is released (in `finally` block), `processNext()` is automatically called again:

```typescript:queue-processor.ts
finally {
  this.symbolLocks.set(symbol, false);  // Unlock
  if (onComplete) {
    setImmediate(() => onComplete(symbol));  // ← Triggers next processing
  }
}
```

## Example: Multiple Webhooks Arrive Rapidly

```
T0: Webhook #1 → Added to queue → Processing starts → 🔒 LOCKED
T1: Webhook #2 → Added to queue → Processing waits (locked)
T2: Webhook #3 → Added to queue → Processing waits (locked)
T3: Order #1 completes → 🔓 UNLOCKED → Order #2 starts → 🔒 LOCKED
T4: Order #2 completes → 🔓 UNLOCKED → Order #3 starts → 🔒 LOCKED
T5: Order #3 completes → 🔓 UNLOCKED
```

**Result:** All 3 orders are processed sequentially. None are skipped.

## Summary

| Question | Answer |
|----------|--------|
| **Will new webhook orders be skipped if queue is locked?** | ❌ **NO** - Orders are always added to the queue |
| **Will new webhook orders be processed immediately if locked?** | ⏳ **Maybe** - They wait until lock is released |
| **What happens when lock is released?** | ✅ Processing automatically continues |
| **Are any orders lost?** | ❌ **NO** - All orders are queued and processed sequentially |

**Key Takeaway:** Locking prevents **concurrent processing**, not **queueing**. All orders are added to the queue, but only one processes at a time per symbol.

