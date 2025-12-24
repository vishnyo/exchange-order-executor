import { Request } from "express";
import { validateWebhook } from "../webhook-validator";

// Mock Express Request
const createMockRequest = (body: unknown, headers: Record<string, string> = {}): Request => {
  return {
    body,
    headers,
    ip: "127.0.0.1",
  } as unknown as Request;
};

describe("validateWebhook", () => {
  const secret = "test-secret-123";

  describe("Token validation", () => {
    it("should validate token in request body", () => {
      const req = createMockRequest({ webhook_token: secret });
      expect(validateWebhook(req, secret, false)).toBe(true);
    });

    it("should reject invalid token", () => {
      const req = createMockRequest({ webhook_token: "wrong-token" });
      expect(validateWebhook(req, secret, false)).toBe(false);
    });

    it("should reject missing token when secret is required", () => {
      const req = createMockRequest({});
      expect(validateWebhook(req, secret, false)).toBe(false);
    });
  });

  describe("HMAC signature validation", () => {
    it("should validate HMAC signature in headers", () => {
      const body = { action: "buy", symbol: "BTCUSDT" };
      const bodyString = JSON.stringify(body);
      const crypto = require("crypto");
      const signature = crypto
        .createHmac("sha256", secret)
        .update(bodyString)
        .digest("hex");

      const req = createMockRequest(body, { "x-signature": signature });
      expect(validateWebhook(req, secret, false)).toBe(true);
    });

    it("should reject invalid HMAC signature", () => {
      const req = createMockRequest(
        { action: "buy" },
        { "x-signature": "invalid-signature" }
      );
      expect(validateWebhook(req, secret, false)).toBe(false);
    });
  });

  describe("Production mode", () => {
    const originalEnv = process.env.NODE_ENV;

    afterEach(() => {
      process.env.NODE_ENV = originalEnv;
    });

    it("should reject requests without secret in production", () => {
      process.env.NODE_ENV = "production";
      const req = createMockRequest({});
      expect(validateWebhook(req, undefined, false)).toBe(false);
    });

    it("should allow requests without secret in demo mode if explicitly allowed", () => {
      process.env.NODE_ENV = "demo";
      const req = createMockRequest({});
      expect(validateWebhook(req, undefined, true)).toBe(true);
    });
  });
});

