import {
  MAX_SYMBOL_LENGTH,
  MIN_SYMBOL_LENGTH,
  MIN_QUANTITY,
  MAX_QUANTITY,
  MIN_PRICE,
  MAX_PRICE,
} from "src/constants";
import { Action, OrderType } from "src/types";

interface ValidationResult {
  valid: boolean;
  error?: string;
}

export function validateSymbol(symbol: unknown) {
  if (typeof symbol !== "string") {
    return { valid: false, error: "Symbol must be a string" };
  }

  if (symbol.length < MIN_SYMBOL_LENGTH || symbol.length > MAX_SYMBOL_LENGTH) {
    return {
      valid: false,
      error: `Symbol must be between ${MIN_SYMBOL_LENGTH} and ${MAX_SYMBOL_LENGTH} characters`,
    };
  }

  return { valid: true };
}

export function validateQuantity(quantity: unknown): ValidationResult {
  if (typeof quantity !== "string") {
    return { valid: false, error: "Quantity must be a string" };
  }

  const numQuantity = parseFloat(quantity);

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

export function validatePrice(price: unknown): ValidationResult {
  if (typeof price !== "string") {
    return { valid: false, error: "Price must be a string" };
  }

  const numPrice = parseFloat(price);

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

export function validateSide(side: unknown): ValidationResult {
  if (typeof side !== "string") {
    return { valid: false, error: "Side must be a string" };
  }

  // Accept both "Buy"/"Sell" (capitalized) and "buy"/"sell" (lowercase)
  const normalizedSide = side.toLowerCase();
  const validActions = [Action.Buy, Action.Sell];
  if (!validActions.includes(normalizedSide as unknown as Action)) {
    return {
      valid: false,
      error: `Side must be one of: Buy, Sell (or buy, sell)`,
    };
  }

  return { valid: true };
}

export function validateOrderType(orderType: unknown): ValidationResult {
  if (typeof orderType !== "string") {
    return { valid: false, error: "Order type must be a string" };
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
