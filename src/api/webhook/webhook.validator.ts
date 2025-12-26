import { Request } from "express";
import type { WebhookPayload } from "../../core/types";
import {
  validateAction,
  normalizeAction,
  validateSymbol,
  validateQuantity,
  validatePrice,
  validateOrderType,
} from "../validators/validators";
import { Action, OrderType } from "../../core/types";
import { loadEnvironment } from "../../utils/envLoader";

loadEnvironment();

const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || "";
const isDemoTrading = process.env.BYBIT_DEMO_TRADING === "true";

export enum WebhookValidationError {
  NO_DATA = "NO_DATA",
  INVALID_SECRET = "INVALID_SECRET",
  INVALID_ACTION = "INVALID_ACTION",
  INVALID_SYMBOL = "INVALID_SYMBOL",
  INVALID_QUANTITY = "INVALID_QUANTITY",
  INVALID_ORDER_TYPE = "INVALID_ORDER_TYPE",
  MISSING_PRICE = "MISSING_PRICE",
  INVALID_PRICE = "INVALID_PRICE",
}

export interface WebhookValidationResult {
  valid: boolean;
  webhookValidationError?: WebhookValidationError;
  normalizedData?: {
    action: Action;
    symbol: string;
    quantity?: number;
    price?: number;
    orderType: OrderType;
  };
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
    [WebhookValidationError.INVALID_ACTION]: "Invalid action",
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
  // 1. Check if request body exists
  const data = req.body as WebhookPayload;
  if (!data) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.NO_DATA,
    };
  }

  // 2. Validate authentication
  if (!isDemoTrading) {
    const bodyToken = req.body?.webhookToken;
    if (!bodyToken || bodyToken !== WEBHOOK_SECRET) {
      return {
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_SECRET,
      };
    }
  }

  // 3. Validate and normalize action
  const normalizedAction = normalizeAction(data?.action);
  if (!normalizedAction) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_ACTION,
    };
  }

  // 4. Validate and normalize symbol
  let symbol = (data.symbol || "").toUpperCase();
  if (symbol.endsWith(".P")) {
    symbol = symbol.replace(/\.P$/, "");
  }
  const symbolValidation = validateSymbol(symbol);
  if (!symbolValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_SYMBOL,
    };
  }

  // 5. Validate quantity (required for buy/sell, not for close)
  let quantity: number | undefined;
  if (normalizedAction === Action.Buy || normalizedAction === Action.Sell) {
    const rawQuantity =
      data.quantity !== undefined
        ? typeof data.quantity === "string"
          ? parseFloat(data.quantity)
          : data.quantity
        : undefined;

    const quantityValidation = validateQuantity(rawQuantity);
    if (!quantityValidation.valid) {
      return {
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_QUANTITY,
      };
    }
    quantity = rawQuantity;
  }

  // 6. Validate and normalize order type
  const orderTypeValidation = validateOrderType(data.orderType);
  if (!orderTypeValidation.valid) {
    return {
      valid: false,
      webhookValidationError: WebhookValidationError.INVALID_ORDER_TYPE,
    };
  }

  // Normalize orderType to OrderType enum
  const normalizedOrderType =
    data.orderType?.toLowerCase() === "limit"
      ? OrderType.Limit
      : OrderType.Market;

  // 7. Validate price (required for Limit orders)
  let price: number | undefined;
  if (normalizedOrderType === OrderType.Limit) {
    const rawPrice =
      data.price !== undefined
        ? typeof data.price === "string"
          ? parseFloat(data.price)
          : data.price
        : undefined;

    if (rawPrice === undefined) {
      return {
        valid: false,
        webhookValidationError: WebhookValidationError.MISSING_PRICE,
      };
    }

    const priceValidation = validatePrice(rawPrice);
    if (!priceValidation.valid) {
      return {
        valid: false,
        webhookValidationError: WebhookValidationError.INVALID_PRICE,
      };
    }
    price = rawPrice;
  }

  return {
    valid: true,
    normalizedData: {
      action: normalizedAction,
      symbol,
      quantity,
      price,
      orderType: normalizedOrderType,
    },
  };
}
