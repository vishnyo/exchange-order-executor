import type { Order } from "src/types";
import {
  validateSide,
  validateSymbol,
  validateQuantity,
  validatePrice,
  validateOrderType,
} from "src/validators/fieldValidations";
import { OrderType } from "src/types";

export enum WebhookValidationError {
  NO_DATA = "NO_DATA",
  INVALID_SECRET = "INVALID_SECRET",
  INVALID_SIDE = "INVALID_SIDE",
  INVALID_SYMBOL = "INVALID_SYMBOL",
  INVALID_QUANTITY = "INVALID_QUANTITY",
  INVALID_ORDER_TYPE = "INVALID_ORDER_TYPE",
  MISSING_PRICE = "MISSING_PRICE",
  INVALID_PRICE = "INVALID_PRICE",
}

export interface WebhookValidationResult {
  valid: boolean;
  webhookValidationError?: WebhookValidationError;
}

export function getErrorMessage(
  webhookValidationError: WebhookValidationError
): string {
  const errorMessages: Record<WebhookValidationError, string> = {
    [WebhookValidationError.NO_DATA]: "No data received",
    [WebhookValidationError.INVALID_SECRET]: "Invalid webhook secret",
    [WebhookValidationError.INVALID_SIDE]: "Invalid side",
    [WebhookValidationError.INVALID_SYMBOL]: "Invalid symbol",
    [WebhookValidationError.INVALID_QUANTITY]: "Invalid quantity",
    [WebhookValidationError.INVALID_ORDER_TYPE]: "Invalid order type",
    [WebhookValidationError.MISSING_PRICE]:
      "price is required for Limit orders",
    [WebhookValidationError.INVALID_PRICE]: "Invalid price",
  };

  return errorMessages[webhookValidationError] || "Validation error";
}

/**
 * Validate webhook payload structure (data validation only)
 */
export function validateOrderParams(
  orderParams: Order
): WebhookValidationResult {
  const actionValidation = validateSide(orderParams?.side);
  if (!actionValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_SIDE,
    };
  }

  const symbolValidation = validateSymbol(orderParams?.symbol);
  if (!symbolValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_SYMBOL,
    };
  }

  const quantityValidation = validateQuantity(orderParams?.quantity);
  if (!quantityValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_QUANTITY,
    };
  }

  const orderTypeValidation = validateOrderType(orderParams?.orderType);
  if (!orderTypeValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_ORDER_TYPE,
    };
  }

  if (orderParams?.orderType === OrderType.Limit) {
    const priceValidation = validatePrice(orderParams?.price);
    if (!priceValidation.valid) {
      return {
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_PRICE,
      };
    }
  }

  return {
    valid: true,
  };
}
