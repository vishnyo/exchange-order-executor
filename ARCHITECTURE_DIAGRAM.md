# Trading Bot Architecture - QueueManager Flow Diagram

## Service Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                           EXTERNAL INPUT                                     │
│                         (Webhook Requests)                                   │
└───────────────────────────────┬─────────────────────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                            index.ts                                          │
│                    (Webhook Handler - Line 201-342)                         │
│                                                                              │
│  1. Validate webhook payload                                                │
│  2. Call: queueManager.queueOrderRequest(symbol, handler, action)          │
│     └─> Creates QueuedRequest with handler function                         │
└───────────────────────────────┬─────────────────────────────────────────────┘
                                │
                                ▼
┌─────────────────────────────────────────────────────────────────────────────┐
│                        QueueManager (queue.service.ts)                       │
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────┐    │
│  │  Internal Components:                                              │    │
│  │                                                                    │    │
│  │  ┌──────────────────┐    ┌──────────────────┐                    │    │
│  │  │ QueueProcessor   │    │ OrderRetryManager│                    │    │
│  │  │                  │    │                  │                    │    │
│  │  │ - Manages queues │    │ - Retry logic    │                    │    │
│  │  │   per symbol     │    │ - Price adjust   │                    │    │
│  │  │ - Sequential     │    │ - Cancellation   │                    │    │
│  │  │   processing     │    │                  │                    │    │
│  │  └────────┬─────────┘    └────────┬─────────┘                    │    │
│  │           │                       │                                │    │
│  │           └───────────┬───────────┘                                │    │
│  │                       │                                             │    │
│  │           ┌───────────▼───────────┐                                │    │
│  │           │  QueueManager         │                                │    │
│  │           │  (Orchestrator)       │                                │    │
│  │           └───────────────────────┘                                │    │
│  └────────────────────────────────────────────────────────────────────┘    │
│                                                                              │
│  Key Methods:                                                                │
│  • queueOrderRequest() - Add order to queue (non-blocking)                  │
│  • processSymbolRequest() - Add order to queue (blocking)                   │
│  • trackOrder() - Track order after placement                               │
│  • markOrderFilled() - Mark order as filled                                 │
│  • hasPendingOrders() - Check if orders are pending                         │
│  • waitForPendingOrdersCleared() - Wait for pending orders                  │
│  • processNextInQueue() - Process next request in queue                     │
└───────────────────────────────┬─────────────────────────────────────────────┘
                                │
                    ┌───────────┴───────────┐
                    │                       │
                    ▼                       ▼
        ┌───────────────────┐   ┌──────────────────────┐
        │ QueueProcessor    │   │ OrderRetryManager    │
        │                   │   │                      │
        │ - symbolQueues    │   │ - canRetryOrder()    │
        │ - symbolLocks     │   │ - retryOrder()       │
        │ - enqueue()       │   │ - calculatePrice...  │
        │ - processNext()   │   │                      │
        └───────────────────┘   └──────────────────────┘
```

## Order Processing Flow

### 1. New Order Arrives (Webhook)

```
Webhook POST /webhook
    │
    ├─> Validate payload
    │
    └─> queueManager.queueOrderRequest(symbol, handler, action)
            │
            ├─> Create QueuedRequest {
            │     status: Pending
            │     handler: async () => {
            │       // Check for pending orders
            │       // Wait if needed
            │       // Place order
            │     }
            │   }
            │
            └─> QueueProcessor.enqueue(symbol, queuedRequest)
                    │
                    └─> processNextInQueue(symbol)
                            │
                            └─> QueueProcessor.processNext(symbol)
                                    │
                                    ├─> Lock symbol queue
                                    ├─> Mark request as Processing
                                    ├─> Execute handler() function
                                    │   │
                                    │   ├─> Check hasPendingOrders()
                                    │   │   │
                                    │   │   └─> If pending orders exist:
                                    │   │       └─> waitForPendingOrdersCleared()
                                    │   │           │
                                    │   │           ├─> Poll for order status
                                    │   │           ├─> Retry logic if needed
                                    │   │           └─> Wait until filled
                                    │   │
                                    │   └─> processWebhookRequest()
                                    │       │
                                    │       └─> placeOrderRequest()
                                    │           │
                                    │           └─> Order placed on exchange
                                    │
                                    ├─> trackOrder(symbol, action, orderId, ...)
                                    │   │
                                    │   └─> Update QueuedRequest {
                                    │         orderId: "xxx"
                                    │         orderParams: {...}
                                    │         orderFilled: false
                                    │       }
                                    │
                                    ├─> Mark request as Completed
                                    ├─> Unlock symbol queue
                                    └─> processNextInQueue() [recursive]
```

### 2. Sequential Processing per Symbol

```
Queue Structure (per symbol, e.g., "BTCUSDT"):
┌─────────────────────────────────────────────────────────┐
│ Queue for "BTCUSDT"                                     │
├─────────────────────────────────────────────────────────┤
│ [1] Order #1 - Status: Processing                       │
│     ├─ orderId: "order-123"                            │
│     ├─ orderFilled: false                              │
│     └─ orderParams: { ... }                            │
│                                                         │
│ [2] Order #2 - Status: Pending                         │
│     ├─ Waiting for Order #1 to fill                    │
│     └─ handler blocked in waitForPendingOrdersCleared()│
│                                                         │
│ [3] Order #3 - Status: Pending                         │
│     └─ Waiting for Orders #1 and #2                    │
└─────────────────────────────────────────────────────────┘

Processing Rules:
• Only ONE order per symbol processes at a time
• Orders are processed FIFO (First In, First Out)
• Next order waits until previous order is filled
```

### 3. Order Retry Flow (When Order Not Filled)

```
Order #1 placed with orderId: "order-123"
    │
    ├─> Order placed on exchange
    │
    ├─> trackOrder() called → QueuedRequest updated
    │
    └─> Order status: Pending (not filled)
            │
            ├─> Periodic Check (retryAllUnfilledOrders)
            │   │
            │   └─> OrderRetryManager.retryOrder()
            │       │
            │       ├─> Check if order is filled
            │       │   └─> If filled: markOrderFilled() → Done
            │       │
            │       ├─> If not filled:
            │       │   ├─> Cancel order "order-123"
            │       │   ├─> Get current market price
            │       │   ├─> Calculate new price (with offset)
            │       │   ├─> Place new order with orderId: "order-456"
            │       │   │
            │       │   └─> updateRequestCallback(newOrderId)
            │       │       │
            │       │       └─> QueueProcessor.updateRequest()
            │       │           │
            │       │           └─> Update QueuedRequest {
            │       │                 orderId: "order-456"  // NEW ID
            │       │                 orderIds: ["order-123", "order-456"]
            │       │                 // Same queue entry, different orderId
            │       │               }
            │       │
            │       └─> Repeat until filled or max retries
            │
            └─> Wait Check (waitForPendingOrdersCleared)
                │
                └─> Same retry logic as above

IMPORTANT: 
• Retried orders do NOT create new queue entries
• Same QueuedRequest is updated with new orderId
• Queue position is preserved
• Order #2 still waits for Order #1 (even if retried)
```

### 4. Dependency Injection Flow

```
index.ts (Lines 92-118)
    │
    ├─> Create OrderStatusCheckerAdapter
    │   │
    │   └─> Wraps:
    │       ├─ checkOrderStatusRequest()
    │       └─ bybitClient.getOpenOrders()
    │
    ├─> Create OrderOperationsAdapter
    │   │
    │   └─> Wraps:
    │       ├─ placeOrderRequest()
    │       ├─ bybitClient.cancelOrder()
    │       ├─ bybitClient.getCurrentPrice()
    │       └─ bybitClient.getInstrumentInfo()
    │
    └─> Inject into QueueManager:
            │
            ├─> queueManager.setOrderStatusChecker(adapter)
            │   │
            │   └─> Used by:
            │       ├─ hasPendingOrders()
            │       ├─ waitForPendingOrdersCleared()
            │       └─ OrderRetryManager
            │
            └─> queueManager.setOrderOperations(adapter)
                │
                └─> Used by:
                    └─ OrderRetryManager.retryOrder()
```

## Key Services and Relationships

```
┌──────────────────────────────────────────────────────────────────┐
│                     QueueManager                                  │
│                                                                   │
│  Dependencies (via DI):                                          │
│  ┌─────────────────────────┐  ┌──────────────────────────┐     │
│  │ IOrderStatusChecker     │  │ IOrderOperations         │     │
│  │                         │  │                          │     │
│  │ • checkOrderStatus()    │  │ • placeOrder()           │     │
│  │ • checkOpenOrders()     │  │ • cancelOrder()          │     │
│  └───────────┬─────────────┘  │ • getCurrentPrice()      │     │
│              │                 │ • getInstrumentInfo()    │     │
│              │                 └──────────┬───────────────┘     │
│              │                            │                      │
│              └────────────┬───────────────┘                      │
│                           │                                       │
│  Internal Components:     │                                       │
│  ┌────────────────────┐   │   ┌──────────────────────┐          │
│  │ QueueProcessor     │   │   │ OrderRetryManager    │          │
│  │                    │   │   │                      │          │
│  │ • Manages queues   │   │   │ • Manages retries    │          │
│  │ • Sequential exec  │   │   │ • Price adjustment   │          │
│  │ • Symbol locks     │   │   │ • Cancellation       │          │
│  └────────────────────┘   │   └──────────────────────┘          │
│                           │                                       │
│  Events/Callbacks:        │                                       │
│  • markOrderFilled()      │                                       │
│  • markOrderCanceled()    │                                       │
│  • trackOrder()           │                                       │
│  • wakePendingOrderWaiters()                                      │
└───────────────────────────┼───────────────────────────────────────┘
                            │
                            ▼
                ┌───────────────────────┐
                │  Request Service      │
                │  (request.service.ts) │
                │                       │
                │ • placeOrderRequest() │
                │ • checkOrderStatus... │
                └───────────┬───────────┘
                            │
                            ▼
                ┌───────────────────────┐
                │  BybitClient          │
                │  (REST API Client)    │
                │                       │
                │ • Actual API calls    │
                │ • Exchange interaction│
                └───────────────────────┘
```

## Complete Flow Example: Two Orders Arriving Sequentially

```
Time  │  Order #1 (Webhook arrives)          │  Order #2 (Webhook arrives)
──────┼──────────────────────────────────────┼─────────────────────────────
T0    │ POST /webhook (Order #1)             │
      │   └─> queueOrderRequest()            │
      │       └─> Enqueue to "BTCUSDT"       │
      │           └─> [1] Order #1: Pending  │
      │               └─> processNext()      │
      │                   └─> handler() runs │
      │                       └─> hasPendingOrders() = false
      │                           └─> placeOrder()
      │                               └─> orderId: "abc123"
      │                                   └─> trackOrder()
      │                                       └─> [1] Order #1: Processing
      │                                           └─> orderFilled: false
      │
T1    │ Order #1 on exchange (unfilled)      │ POST /webhook (Order #2)
      │                                      │   └─> queueOrderRequest()
      │                                      │       └─> Enqueue to "BTCUSDT"
      │                                      │           └─> [2] Order #2: Pending
      │                                      │               └─> processNext()
      │                                      │                   └─> Queue locked
      │                                      │                       └─> Wait...
      │
T2    │ Order #1 still unfilled              │ Order #2 handler starts
      │ └─> retryAllUnfilledOrders() runs    │   └─> hasPendingOrders() = true
      │     └─> retryOrder()                 │       └─> waitForPendingOrdersCleared()
      │         └─> Cancel "abc123"          │           └─> BLOCKED waiting...
      │             └─> Place new order      │
      │                 └─> orderId: "def456"│
      │                     └─> updateRequest()
      │                         └─> [1] Order #1: orderId = "def456"
      │
T3    │ Order #1 retry still unfilled        │ Order #2 still waiting
      │ └─> Another retry...                 │   └─> Blocked in waitForPendingOrdersCleared()
      │
T4    │ Order #1 filled! ("def456")          │ Order #2 detects pending cleared
      │ └─> markOrderFilled()                │   └─> waitForPendingOrdersCleared() returns
      │     └─> [1] Order #1: orderFilled=true│       └─> placeOrder()
      │         └─> wakePendingOrderWaiters()│           └─> orderId: "xyz789"
      │             └─> Order #2 wakes up    │               └─> trackOrder()
      │                 └─> processNext()    │                   └─> [2] Order #2: Processing
      │
T5    │ [1] Order #1: Completed              │ Order #2 on exchange
      │                                      │   └─> [2] Order #2: Processing
```

## Important Concepts

### 1. Queue Entry vs Order ID
- **Queue Entry**: Created once when webhook arrives
- **Order ID**: Can change when order is retried (same entry, new ID)
- **orderIds Array**: Tracks all order IDs for the same queue entry

### 2. Sequential Processing Guarantee
- **Per Symbol**: Each symbol has its own queue
- **FIFO**: Orders processed in arrival order
- **Blocking**: Next order waits for previous to fill
- **Locking**: Symbol queue locked during processing

### 3. Retry Mechanism
- **In-Place Update**: Same queue entry, different order ID
- **No New Entry**: Retried orders don't create new queue entries
- **Position Preserved**: Queue position remains the same
- **Multiple Retries**: Can retry multiple times until filled

### 4. State Management
```
QueuedRequest Status Flow:
Pending → Processing → Completed/Failed

orderFilled flag:
false → true (when order is filled)

orderId:
"order-123" → "order-456" → "order-789" (on retries)
```

### 5. Event-Driven Components
- **WebSocket**: Updates order status via Event Bus
- **markOrderFilled()**: Called when order fills (via WebSocket or REST)
- **wakePendingOrderWaiters()**: Notifies waiting handlers instantly

