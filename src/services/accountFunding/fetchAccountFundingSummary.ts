import type { RestClientV5 } from "bybit-api";
import { BYBIT_SUCCESS_CODE } from "src/constants";

const PAGE_LIMIT = 50;
/** Bybit requires endTime - startTime to be under 30 days; use 29 days to stay within the limit. */
const MAX_QUERY_RANGE_MS = 29 * 24 * 60 * 60 * 1000;
const HISTORY_START_MS = Date.UTC(2018, 0, 1);

/** Default lookback when `fullHistory` is false — avoids hundreds of API calls and rate limits. */
const DEFAULT_LOOKBACK_MS = 366 * 24 * 60 * 60 * 1000;

const BETWEEN_WINDOWS_MS_DEFAULT = 150;
const BETWEEN_WINDOWS_MS_FULL = 280;

const MAX_RATE_LIMIT_RETRIES = 8;
const INITIAL_RETRY_DELAY_MS = 400;

export interface AccountFundingSummaryOptions {
  /** If true, scan from 2018-01-01 (slow, many API calls). If false, only the last ~12 months. */
  fullHistory?: boolean;
}

export interface AccountFundingSummary {
  /** e.g. USDT — all amounts below are in this coin */
  coin: string;

  /** Sum of successful deposits in the period below */
  totalDeposit: string;

  /** Sum of successful withdrawals in the period below */
  totalWithdraw: string;

  /** How much of this coin is in your account right now (Bybit UNIFIED wallet balance) */
  totalCurrentMoney: string;

  /** totalCurrentMoney − (totalDeposit − totalWithdraw); positive ≈ up, negative ≈ down (approximate). */
  profitOrLoss: string;

  /** Deposit/withdraw totals only count activity between these dates */
  depositWithdrawPeriod: {
    from: string;
    to: string;
    fullHistoryScanned: boolean;
  };

  /** Short caveats (period limits, other coins, internal transfers, etc.) */
  notes: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRateLimited(retCode: number, retMsg: string): boolean {
  if (retCode === 10006) {
    return true;
  }
  const m = retMsg.toLowerCase();
  return m.includes("rate limit") || m.includes("too many visits");
}

function isRateLimitMessage(msg: string): boolean {
  return /rate limit|too many visits|10006/i.test(msg);
}

async function callWithRateLimitRetry<T>(
  label: string,
  fn: () => Promise<{ retCode: number; retMsg: string; result: T }>
): Promise<T> {
  let delay = INITIAL_RETRY_DELAY_MS;

  for (let attempt = 0; attempt < MAX_RATE_LIMIT_RETRIES; attempt++) {
    try {
      const res = await fn();

      if (res.retCode === BYBIT_SUCCESS_CODE && res.result != null) {
        return res.result;
      }

      if (isRateLimited(res.retCode, res.retMsg) && attempt < MAX_RATE_LIMIT_RETRIES - 1) {
        await sleep(delay);
        delay = Math.min(delay * 2, 12_000);
        continue;
      }

      throw new Error(res.retMsg || `${label} failed (${res.retCode})`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (attempt < MAX_RATE_LIMIT_RETRIES - 1 && isRateLimitMessage(msg)) {
        await sleep(delay);
        delay = Math.min(delay * 2, 12_000);
        continue;
      }
      throw e instanceof Error ? e : new Error(msg);
    }
  }

  throw new Error(`${label}: rate limit retries exhausted`);
}

function sumStrings(a: string, b: string): string {
  const x = parseFloat(a);
  const y = parseFloat(b);
  const sx = Number.isFinite(x) ? x : 0;
  const sy = Number.isFinite(y) ? y : 0;
  const s = (sx + sy).toFixed(12).replace(/\.?0+$/, "");
  return s === "" ? "0" : s;
}

function subtractStrings(a: string, b: string): string {
  const x = parseFloat(a);
  const y = parseFloat(b);
  const sx = Number.isFinite(x) ? x : 0;
  const sy = Number.isFinite(y) ? y : 0;
  const s = (sx - sy).toFixed(12).replace(/\.?0+$/, "");
  return s === "" ? "0" : s;
}

async function sumSuccessfulDepositsInRange(
  client: RestClientV5,
  coin: string,
  startTime: number,
  endTime: number
): Promise<{ total: string; count: number }> {
  let total = "0";
  let count = 0;
  let cursor: string | undefined;

  for (;;) {
    const result = await callWithRateLimitRetry("getDepositRecords", () =>
      client.getDepositRecords({
        coin,
        startTime,
        endTime,
        limit: PAGE_LIMIT,
        cursor,
      })
    );

    const rows = result.rows ?? [];
    for (const row of rows) {
      if (row.status === 3) {
        total = sumStrings(total, row.amount);
        count += 1;
      }
    }

    const next = result.nextPageCursor?.trim();
    if (!next) {
      break;
    }
    cursor = next;
  }

  return { total, count };
}

async function sumSuccessfulWithdrawalsInRange(
  client: RestClientV5,
  coin: string,
  startTime: number,
  endTime: number
): Promise<{ total: string; count: number }> {
  let total = "0";
  let count = 0;
  let cursor: string | undefined;

  for (;;) {
    const result = await callWithRateLimitRetry("getWithdrawalRecords", () =>
      client.getWithdrawalRecords({
        coin,
        startTime,
        endTime,
        limit: PAGE_LIMIT,
        cursor,
        withdrawType: 2,
      })
    );

    const rows = result.rows ?? [];
    for (const row of rows) {
      if (String(row.status).toLowerCase() === "success") {
        total = sumStrings(total, row.amount);
        count += 1;
      }
    }

    const next = result.nextPageCursor?.trim();
    if (!next) {
      break;
    }
    cursor = next;
  }

  return { total, count };
}

async function aggregateHistory(
  client: RestClientV5,
  coin: string,
  historyStartMs: number,
  historyEndMs: number,
  betweenWindowsMs: number
): Promise<{
  depositedTotal: string;
  withdrawnTotal: string;
  successfulDepositCount: number;
  successfulWithdrawalCount: number;
}> {
  let depositedTotal = "0";
  let withdrawnTotal = "0";
  let successfulDepositCount = 0;
  let successfulWithdrawalCount = 0;

  let rangeEnd = historyEndMs;

  while (rangeEnd > historyStartMs) {
    const rangeStart = Math.max(rangeEnd - MAX_QUERY_RANGE_MS, historyStartMs);

    const dep = await sumSuccessfulDepositsInRange(client, coin, rangeStart, rangeEnd);
    const wit = await sumSuccessfulWithdrawalsInRange(client, coin, rangeStart, rangeEnd);

    depositedTotal = sumStrings(depositedTotal, dep.total);
    withdrawnTotal = sumStrings(withdrawnTotal, wit.total);
    successfulDepositCount += dep.count;
    successfulWithdrawalCount += wit.count;

    rangeEnd = rangeStart - 1;

    if (rangeEnd > historyStartMs) {
      await sleep(betweenWindowsMs);
    }
  }

  return {
    depositedTotal,
    withdrawnTotal,
    successfulDepositCount,
    successfulWithdrawalCount,
  };
}

export async function fetchAccountFundingSummary(
  restClient: RestClientV5,
  coin: string = "USDT",
  options?: AccountFundingSummaryOptions
): Promise<AccountFundingSummary> {
  const upperCoin = coin.trim().toUpperCase() || "USDT";
  const fullHistory = options?.fullHistory === true;
  const historyEndMs = Date.now();
  const historyStartMs = fullHistory
    ? HISTORY_START_MS
    : Math.max(HISTORY_START_MS, historyEndMs - DEFAULT_LOOKBACK_MS);
  const betweenWindowsMs = fullHistory ? BETWEEN_WINDOWS_MS_FULL : BETWEEN_WINDOWS_MS_DEFAULT;

  const { depositedTotal, withdrawnTotal } = await aggregateHistory(
    restClient,
    upperCoin,
    historyStartMs,
    historyEndMs,
    betweenWindowsMs
  );

  const walletResponse = await callWithRateLimitRetry("getWalletBalance", () =>
    restClient.getWalletBalance({
      accountType: "UNIFIED",
    })
  );

  let walletBalance = "0";
  const list = walletResponse.list;
  if (list?.length) {
    const account = list[0];
    const coinRow =
      account.coin?.find((c) => c.coin === upperCoin) ||
      account.coin?.find((c) => c.coin === "USDT") ||
      account.coin?.[0];

    if (coinRow) {
      walletBalance = coinRow.walletBalance ?? "0";
    }
  }

  const netIn = subtractStrings(depositedTotal, withdrawnTotal);
  const profitOrLoss = subtractStrings(walletBalance, netIn);

  const periodFrom = new Date(historyStartMs).toISOString();
  const periodTo = new Date(historyEndMs).toISOString();

  const notes = fullHistory
    ? `Figures are for ${upperCoin} only. Deposits/withdrawals are successful on-chain (and included off-chain) records from Bybit. Internal transfers, bonuses, or activity outside what the API returns can skew the picture. Not tax advice.`
    : `Same as full history, but deposit/withdraw totals include only about the last 12 months (add fullHistory=true for a full scan; slower). Only ${upperCoin}. Not tax advice.`;

  return {
    coin: upperCoin,
    totalDeposit: depositedTotal,
    totalWithdraw: withdrawnTotal,
    totalCurrentMoney: walletBalance,
    profitOrLoss,
    depositWithdrawPeriod: {
      from: periodFrom,
      to: periodTo,
      fullHistoryScanned: fullHistory,
    },
    notes,
  };
}
