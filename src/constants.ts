/**
 * Application constants
 */

// Rate limiting configuration
export const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute
export const RATE_LIMIT_MAX_REQUESTS = 100; // Max requests per window

// Symbol validation
export const MAX_SYMBOL_LENGTH = 20;
export const MIN_SYMBOL_LENGTH = 3;

// Quantity validation
export const MIN_QUANTITY = 0.00000001;
export const MAX_QUANTITY = 1000000;

// Price validation
export const MIN_PRICE = 0.00000001;
export const MAX_PRICE = 1000000000;

// Import Bybit API types and constants from SDK
import { API_ERROR_CODE } from "bybit-api";
import type { CategoryV5 } from "bybit-api";

// Bybit API constants
// Using "linear" as const to ensure type safety while maintaining compatibility with SDK
export const BYBIT_CATEGORY_LINEAR = "linear" as const satisfies CategoryV5;

// Re-export commonly used error codes for convenience
export const BYBIT_SUCCESS_CODE = API_ERROR_CODE.SUCCESS; // 0

// Express configuration
export const EXPRESS_BODY_PARSER_LIMIT = "10mb";
export const DEFAULT_PORT = 5000;

// Error messages
export const DEFAULT_ERROR_MESSAGE = "Unknown error";

// Logging configuration
export const DEFAULT_LOG_LEVEL_PRODUCTION = "info";
export const DEFAULT_LOG_LEVEL_DEVELOPMENT = "debug";
