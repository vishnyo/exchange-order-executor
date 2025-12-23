import { Request } from "express";
import crypto from "crypto";

/**
 * Validates webhook requests using HMAC signature
 * This is optional but recommended for security
 * @param req - Express request object
 * @param secret - Optional webhook secret. If not provided, validation is skipped
 * @returns true if validation passes or secret is not provided, false otherwise
 */
export function validateWebhook(req: Request, secret?: string): boolean {
  // If no secret is configured, skip validation
  if (!secret) {
    return true;
  }

  // Get signature from headers (TradingView can send custom headers)
  const signature =
    req.headers["x-signature"] || req.headers["x-webhook-signature"];

  if (!signature) {
    // If no signature header, you might want to validate based on other criteria
    // For now, we'll allow it if secret is set but no signature is provided
    // You can modify this logic based on your TradingView webhook setup
    return false;
  }

  // Create HMAC signature from request body
  const bodyString = JSON.stringify(req.body);
  const expectedSignature = crypto
    .createHmac("sha256", secret)
    .update(bodyString)
    .digest("hex");

  // Compare signatures (use timing-safe comparison)
  return crypto.timingSafeEqual(
    Buffer.from(signature as string),
    Buffer.from(expectedSignature)
  );
}
