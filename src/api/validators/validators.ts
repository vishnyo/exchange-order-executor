import {
  SYMBOL_PATTERN,
  MAX_SYMBOL_LENGTH,
  MIN_SYMBOL_LENGTH,
  MIN_QUANTITY,
  MAX_QUANTITY,
  MIN_PRICE,
  MAX_PRICE,
} from "../../core/constants";
import type { ValidationResult } from "./validators.types";
import { Action, OrderType } from "../../core/types";

/**
 * Validate and normalize trading symbol
 */
export function validateSymbol(symbol: string | undefined): ValidationResult {
  if (!symbol) {
    return { valid: false, error: "Symbol is required" };
  }

  const normalized = symbol.toUpperCase().replace(/\.P$/, "");

  if (
    normalized.length < MIN_SYMBOL_LENGTH ||
    normalized.length > MAX_SYMBOL_LENGTH
  ) {
    return {
      valid: false,
      error: `Symbol must be between ${MIN_SYMBOL_LENGTH} and ${MAX_SYMBOL_LENGTH} characters`,
    };
  }

  if (!SYMBOL_PATTERN.test(normalized)) {
    return {
      valid: false,
      error:
        "Symbol contains invalid characters. Only alphanumeric characters allowed",
    };
  }

  return { valid: true };
}

/**
 * Validate quantity
 */
export function validateQuantity(
  quantity: number | string | undefined
): ValidationResult {
  if (quantity === undefined || quantity === null) {
    return { valid: false, error: "Quantity is required" };
  }

  const numQuantity =
    typeof quantity === "string" ? parseFloat(quantity) : quantity;

  if (isNaN(numQuantity) || !isFinite(numQuantity)) {
    return { valid: false, error: "Quantity must be a valid number" };
  }

  if (numQuantity <= 0) {
    return { valid: false, error: "Quantity must be greater than 0" };
  }

  if (numQuantity < MIN_QUANTITY) {
    return {
      valid: false,
      error: `Quantity must be at least ${MIN_QUANTITY}`,
    };
  }

  if (numQuantity > MAX_QUANTITY) {
    return {
      valid: false,
      error: `Quantity must not exceed ${MAX_QUANTITY}`,
    };
  }

  return { valid: true };
}

/**
 * Validate price
 */
export function validatePrice(
  price: number | string | undefined
): ValidationResult {
  if (price === undefined || price === null) {
    return { valid: false, error: "Price is required" };
  }

  const numPrice = typeof price === "string" ? parseFloat(price) : price;

  if (isNaN(numPrice) || !isFinite(numPrice)) {
    return { valid: false, error: "Price must be a valid number" };
  }

  if (numPrice <= 0) {
    return { valid: false, error: "Price must be greater than 0" };
  }

  if (numPrice < MIN_PRICE) {
    return { valid: false, error: `Price must be at least ${MIN_PRICE}` };
  }

  if (numPrice > MAX_PRICE) {
    return { valid: false, error: `Price must not exceed ${MAX_PRICE}` };
  }

  return { valid: true };
}

/**
 * Normalize action from lowercase string to Action enum
 * Accepts: "buy", "sell", "close", "Buy", "Sell", "close"
 * Returns: Action.Buy, Action.Sell, Action.Close
 */
export function normalizeAction(action?: string | Action): Action | null {
  if (!action) {
    return null;
  }

  // If already an Action enum value, return as is
  if (
    action === Action.Buy ||
    action === Action.Sell ||
    action === Action.Close
  ) {
    return action;
  }

  // Normalize lowercase input
  const normalized = String(action).toLowerCase();

  switch (normalized) {
    case "buy":
      return Action.Buy;
    case "sell":
      return Action.Sell;
    case "close":
      return Action.Close;
    default:
      return null;
  }
}

/**
 * Validate action/side
 */
export function validateAction(action?: string): ValidationResult {
  if (!action) {
    return { valid: false, error: "Action is required" };
  }

  const normalized = normalizeAction(action);
  if (!normalized) {
    return {
      valid: false,
      error: `Action must be one of: ${Action.Buy}, ${Action.Sell}, ${Action.Close}`,
    };
  }

  return { valid: true };
}

/**
 * Validate order type
 */
export function validateOrderType(
  orderType: string | undefined
): ValidationResult {
  if (!orderType) {
    return { valid: true }; // Optional, defaults to Market
  }

  const validTypes = [OrderType.Market, OrderType.Limit];

  if (!validTypes.includes(orderType as unknown as OrderType)) {
    return {
      valid: false,
      error: `Order type must be one of: ${validTypes.join(", ")}`,
    };
  }

  return { valid: true };
}
