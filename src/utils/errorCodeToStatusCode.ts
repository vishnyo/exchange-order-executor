import { WebhookValidationError } from "../api/webhook/webhook.validator";

/**
 * Maps webhook validation error to HTTP status code
 * @param webhookValidationError - Webhook validation error
 * @returns HTTP status code (401 for authentication errors, 400 for validation errors)
 */
export function errorCodeToStatusCode(
  webhookValidationError?: WebhookValidationError
): number {
  if (webhookValidationError === WebhookValidationError.INVALID_SECRET) {
    return 401;
  }
  return 400;
}

