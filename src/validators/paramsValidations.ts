import { Request } from "express";
import type { WebhookPayload, MarketOrder, LimitOrder } from "src/types";
import {
  validateSide,
  validateSymbol,
  validateQuantity,
  validatePrice,
  validateOrderType,
} from "src/validators/fieldValidations";
import { OrderType } from "src/types";
import { loadEnvironment } from "src/utils/envLoader";

loadEnvironment();

const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "";
const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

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

/**
 * Get error message from webhook validation error
 * @param webhookValidationError - Webhook validation error
 * @returns Error message string
 */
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

export function validateWebhook(req: Request): WebhookValidationResult {
  const data = req.body as WebhookPayload<MarketOrder | LimitOrder>;

  if (!data) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.NO_DATA,
    };
  }

  if (!isDemoTrading) {
    const bodyToken = data?.webhookToken;
    if (!bodyToken || bodyToken !== WEBHOOK_SECRET) {
      return {
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_SECRET,
      };
    }
  }

  const actionValidation = validateSide(data?.side);
  if (!actionValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_SIDE,
    };
  }

  const symbolValidation = validateSymbol(data?.symbol);
  if (!symbolValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_SYMBOL,
    };
  }

  const quantityValidation = validateQuantity(data?.quantity);
  if (!quantityValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_QUANTITY,
    };
  }

  const orderTypeValidation = validateOrderType(data?.orderType);
  if (!orderTypeValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_ORDER_TYPE,
    };
  }

  if (data?.orderType === OrderType.Limit) {
    const priceValidation = validatePrice(data?.price);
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
