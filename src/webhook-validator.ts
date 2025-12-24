import { Request } from "express";
import crypto from "crypto";

/**
 * Validates webhook requests using multiple methods:
 * 1. Token in request body (works with TradingView) - checks `webhook_token` field
 * 2. HMAC signature in headers (for other webhook sources)
 * 
 * @param req - Express request object
 * @param secret - Webhook secret/token. Required in production!
 * @param allowMissingSecret - If true, allows requests when secret is not configured (INSECURE - only for development)
 * @returns true if validation passes, false otherwise
 */
export function validateWebhook(
  req: Request,
  secret?: string,
  allowMissingSecret = false
): boolean {
  // In production, require secret. In development/demo, allow missing secret if explicitly allowed
  const isProduction = process.env.NODE_ENV === "production";
  const isDemo = process.env.NODE_ENV === "demo";

  if (!secret) {
    // In production, always require secret
    if (isProduction) {
      return false;
    }
    // In demo/development, only allow if explicitly permitted
    return allowMissingSecret;
  }

  // Method 1: Token in request body (TradingView compatible)
  // TradingView can include a token in the JSON body
  const bodyToken = (req.body as { webhook_token?: string })?.webhook_token;
  if (bodyToken && bodyToken === secret) {
    return true;
  }

  // Method 2: HMAC signature in headers (for other webhook sources)
  const signature =
    req.headers["x-signature"] || req.headers["x-webhook-signature"];

  if (signature) {
    // Create HMAC signature from request body
    const bodyString = JSON.stringify(req.body);
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(bodyString)
      .digest("hex");

    // Compare signatures (use timing-safe comparison)
    try {
      return crypto.timingSafeEqual(
        Buffer.from(signature as string),
        Buffer.from(expectedSignature)
      );
    } catch {
      return false;
    }
  }

  // If neither method provided a valid token/signature, reject
  return false;
}
