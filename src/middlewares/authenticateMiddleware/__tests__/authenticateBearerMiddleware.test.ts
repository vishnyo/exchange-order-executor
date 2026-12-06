import type { Request, Response, NextFunction } from "express";
import { authenticateBearerMiddleware } from "src/middlewares/authenticateMiddleware/authenticateMiddleware";

jest.mock("src/services/logger/logger", () => ({
  logWithContext: jest.fn(),
}));

const SECRET = "test-api-secret";

function runMiddleware(authorization?: string) {
  const req = {
    headers: authorization === undefined ? {} : { authorization },
    body: {},
  } as Request;
  const json = jest.fn();
  const status = jest.fn().mockReturnValue({ json });
  const res = { status } as unknown as Response;
  const next = jest.fn() as NextFunction;

  authenticateBearerMiddleware(req, res, next);

  return { next, status };
}

describe("authenticateBearerMiddleware", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.WEBHOOK_SECRET;
    delete process.env.BYBIT_DEMO_TRADING;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("passes a request with the correct bearer token", () => {
    process.env.WEBHOOK_SECRET = SECRET;

    const { next, status } = runMiddleware(`Bearer ${SECRET}`);

    expect(next).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it.each([
    ["no Authorization header", undefined],
    ["a wrong token", "Bearer wrong-token"],
    ["the secret without the Bearer prefix", SECRET],
    ["another auth scheme", `Basic ${SECRET}`],
  ])("rejects %s with 401", (_case, authorization) => {
    process.env.WEBHOOK_SECRET = SECRET;

    const { next, status } = runMiddleware(authorization);

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it("does not accept the token from the request body", () => {
    process.env.WEBHOOK_SECRET = SECRET;
    const req = {
      headers: {},
      body: { webhookToken: SECRET },
    } as Request;
    const status = jest.fn().mockReturnValue({ json: jest.fn() });
    const next = jest.fn();

    authenticateBearerMiddleware(
      req,
      { status } as unknown as Response,
      next as NextFunction
    );

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it("rejects every request outside demo mode when no secret is configured", () => {
    const { next, status } = runMiddleware("Bearer anything");

    expect(next).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledWith(401);
  });

  it("allows requests in demo mode when no secret is set", () => {
    process.env.BYBIT_DEMO_TRADING = "true";

    const { next } = runMiddleware();

    expect(next).toHaveBeenCalledTimes(1);
  });
});
