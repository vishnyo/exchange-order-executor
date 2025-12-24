/**
 * Application constants
 */

// Default values for limit order retry
export const DEFAULT_RETRY_DELAY_MS = 5000;
export const DEFAULT_PRICE_OFFSET = 0.0001; // 0.01%

// Rate limiting configuration
export const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const RATE_LIMIT_MAX_REQUESTS = 100; // Max requests per window

// Request timeout configuration
export const REQUEST_TIMEOUT_MS = 30000; // 30 seconds
export const API_TIMEOUT_MS = 10000; // 10 seconds for API calls

// Retry configuration
export const MAX_RETRY_ATTEMPTS = 3;
export const RETRY_BACKOFF_MS = 1000;

// Symbol validation
export const SYMBOL_PATTERN = /^[A-Z0-9]+$/;
export const MAX_SYMBOL_LENGTH = 20;
export const MIN_SYMBOL_LENGTH = 3;

// Quantity validation
export const MIN_QUANTITY = 0.00000001;
export const MAX_QUANTITY = 1000000;

// Price validation
export const MIN_PRICE = 0.00000001;
export const MAX_PRICE = 1000000000;

// Queue cleanup
export const QUEUE_CLEANUP_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const QUEUE_MAX_AGE_MS = 10 * 60 * 1000; // 10 minutes

// Duplicate order prevention
export const DUPLICATE_ORDER_WINDOW_MS = 5000; // 5 seconds - ignore duplicate orders within this window
export const PENDING_ORDER_CHECK_TIMEOUT_MS = 30000; // 30 seconds - max time to wait for pending order check

// Order completion tracking
export const WAIT_FOR_ORDER_COMPLETION = true; // Wait for order to be filled before processing next
export const ORDER_COMPLETION_CHECK_INTERVAL_MS = 1000; // Check every 1 second
export const ORDER_COMPLETION_MAX_WAIT_MS = 60000; // Max 60 seconds to wait for order completion

// Close + Entry order pair handling
export const ALLOW_CLOSE_AND_ENTRY_PAIR = true; // Allow close order + new entry order pair within window
export const CLOSE_ENTRY_PAIR_WINDOW_MS = 10000; // 10 seconds - window for close+entry pair

