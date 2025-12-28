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

// Pending order check timeout
export const PENDING_ORDER_CHECK_TIMEOUT_MS = 30000; // 30 seconds - max time to wait for pending order check

// Duplicate webhook detection
export const DUPLICATE_WEBHOOK_WINDOW_MS = 5000; // 5 seconds - ignore identical webhook payloads within this window

// Order completion tracking
export const WAIT_FOR_ORDER_COMPLETION = true; // Wait for order to be filled before processing next
// When WebSocket is active, this interval is used less frequently (5x longer) since WebSocket handles real-time updates
// When WebSocket is not available, this is the polling interval for checking order status
export const ORDER_COMPLETION_CHECK_INTERVAL_MS = 1000; // Base interval: 1 second (for REST polling)
export const ORDER_COMPLETION_MAX_WAIT_MS = 60000; // Max 60 seconds to wait for order completion

// Import Bybit API types and constants from SDK
import { API_ERROR_CODE } from "bybit-api";
import type { CategoryV5 } from "bybit-api";

// Bybit API constants
// Using "linear" as const to ensure type safety while maintaining compatibility with SDK
export const BYBIT_CATEGORY_LINEAR = "linear" as const satisfies CategoryV5;
export const BYBIT_ACCOUNT_TYPE_UNIFIED = "UNIFIED";

// Re-export commonly used error codes for convenience
export const BYBIT_SUCCESS_CODE = API_ERROR_CODE.SUCCESS; // 0
export const BYBIT_ERROR_CODES = {
  SUCCESS: API_ERROR_CODE.SUCCESS,
  PARAMS_MISSING_OR_WRONG: API_ERROR_CODE.PARAMS_MISSING_OR_WRONG,
  INVALID_API_KEY_OR_PERMISSIONS: API_ERROR_CODE.INVALID_API_KEY_OR_PERMISSIONS,
  SIGNATURE_NOT_VALID: API_ERROR_CODE.SIGNATURE_NOT_VALID,
  INCORRECT_API_KEY_PERMISSIONS: API_ERROR_CODE.INCORRECT_API_KEY_PERMISSIONS,
  V5_ORDER_NOT_FOUND: API_ERROR_CODE.V5_ORDER_NOT_FOUND,
  V5_INSUFFICIENT_BALANCE: API_ERROR_CODE.V5_INSUFFICIENT_BALANCE,
  ORDER_NOT_FOUND_OR_TOO_LATE_LINEAR:
    API_ERROR_CODE.ORDER_NOT_FOUND_OR_TOO_LATE_LINEAR,
  INSUFFICIENT_BALANCE_FOR_ORDER_COST_LINEAR:
    API_ERROR_CODE.INSUFFICIENT_BALANCE_FOR_ORDER_COST_LINEAR,
} as const;

// Express configuration
export const EXPRESS_BODY_PARSER_LIMIT = "10mb";
export const DEFAULT_PORT = 5000;

// Time constants
export const MILLISECONDS_PER_SECOND = 1000;
export const SECONDS_PER_MINUTE = 60;

// Rate limiting multipliers
export const RATE_LIMIT_MULTIPLIER_GENERAL = 2; // General endpoints get 2x the webhook limit

// Error messages
export const DEFAULT_ERROR_MESSAGE = "Unknown error";
export const ORDER_PLACEMENT_ERROR = "Failed to place order";
export const POSITION_CLOSE_ERROR = "Failed to close position";

// Logging configuration
export const DEFAULT_LOG_LEVEL_PRODUCTION = "info";
export const DEFAULT_LOG_LEVEL_DEVELOPMENT = "debug";
