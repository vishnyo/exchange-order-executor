export function isProduction(): boolean {
  return (
    process.env.NODE_ENV === "production" || process.argv.includes("--prod")
  );
}

export function getWebhookSecret(): string {
  return process.env.WEBHOOK_SECRET || "";
}

export function getIsDemoTrading(): boolean {
  return (
    process.env.BYBIT_DEMO_TRADING === "true" || process.argv.includes("--demo")
  );
}

export function getIsTestnet(): boolean {
  return (
    process.env.BYBIT_TESTNET === "true" || process.argv.includes("--testnet")
  );
}
