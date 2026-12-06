import type { Request, Response, NextFunction } from "express";
import { authenticateMiddleware } from "src/middlewares/authenticateMiddleware/authenticateMiddleware";

jest.mock("src/services/logger/logger", () => ({
  logWithContext: jest.fn(),
}));

const SECRET = "test-webhook-secret";

function runMiddleware(body: unknown) {
  const req = { body } as Request;
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status } as unknown as Response;
  const next = jest.fn() as NextFunction;

  authenticateMiddleware(req, res, next);

  return { next, status, json };
}

describe("authenticateMiddleware", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.WEBHOOK_SECRET;
    delete process.env.BYBIT_DEMO_TRADING;
    delete process.env.NODE_ENV;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("passes a request with the correct webhookToken", () => {
    process.env.WEBHOOK_SECRET = SECRET;

    const { next, status } = runMiddleware({ webhookToken: SECRET });

    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it.each([
    [
      "a wrong token of the same length",
      { webhookToken: "x".repeat(SECRET.length) },
    ],
    ["a token of a different length", { webhookToken: "short" }],
    ["no token", { symbol: "BTCUSDT" }],
    ["an empty body", undefined],
  ])("rejects %s with 401", (_case, body) => {
    process.env.WEBHOOK_SECRET = SECRET;

    const { next, status, json } = runMiddleware(body);

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
    expect(json).toHaveBeenCalledWith(
      expect.objectContaining({ status: "error" })
    );
  });

  it("allows requests without a token in demo mode when no secret is set", () => {
    process.env.BYBIT_DEMO_TRADING = "true";

    const { next } = runMiddleware({});

    expect(next).toHaveBeenCalledTimes(1);
  });

  it("still requires the token in demo mode once a secret is set", () => {
    process.env.BYBIT_DEMO_TRADING = "true";
    process.env.WEBHOOK_SECRET = SECRET;

    const { next, status } = runMiddleware({ webhookToken: "wrong" });

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it("rejects every request outside demo mode when no secret is configured", () => {
    const { next, status } = runMiddleware({ webhookToken: "" });

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it("hides error details in production responses", () => {
    process.env.NODE_ENV = "production";
    process.env.WEBHOOK_SECRET = SECRET;

    const { json } = runMiddleware({ webhookToken: "wrong" });

    expect(json).toHaveBeenCalledWith({
      status: "error",
      message: "Internal server error",
    });
  });
});
