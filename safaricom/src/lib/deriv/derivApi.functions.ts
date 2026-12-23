import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { OAUTH_CLIENT_ID, V2_API_BASE } from "@/lib/deriv/config";

// Deriv V2 (Options) REST API. These run server-side to avoid browser CORS and
// to keep the access token within the calling session. The OAuth2 access token
// already carries the app attribution, so only a Bearer header is required
// (per Deriv's OAuth 2.0 docs).

export interface DerivAccount {
  account_id: string;
  balance: number;
  currency: string;
  account_type: "demo" | "real" | string;
  status?: string;
}

const authHeaders = (accessToken: string) => ({
  Authorization: `Bearer ${accessToken}`,
  "Content-Type": "application/json",
  Accept: "application/json",
  // Required for Personal Access Tokens (pat_…); harmless for OAuth access
  // tokens since it matches the app that issued them.
  "Deriv-App-ID": OAUTH_CLIENT_ID,
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * GET the Options accounts endpoint, transparently retrying on 429 (rate limit)
 * with exponential backoff. Deriv throttles bursts of REST calls, so a single
 * 429 should not surface as a hard "Failed to load accounts" error.
 */
async function fetchAccountsWithRetry(
  accessToken: string,
  attempts = 4,
): Promise<Response> {
  let res = await fetch(`${V2_API_BASE}/trading/v1/options/accounts`, {
    method: "GET",
    headers: authHeaders(accessToken),
  });
  let delay = 1000;
  for (let i = 1; i < attempts && res.status === 429; i++) {
    const retryAfter = Number(res.headers.get("retry-after"));
    await sleep(retryAfter > 0 ? retryAfter * 1000 : delay);
    delay *= 2;
    res = await fetch(`${V2_API_BASE}/trading/v1/options/accounts`, {
      method: "GET",
      headers: authHeaders(accessToken),
    });
  }
  return res;
}

/** List the caller's Options trading accounts (demo + real). */
export const getAccounts = createServerFn({ method: "POST" })
  .validator(
    z.object({ accessToken: z.string().min(1).max(4096) }),
  )
  .handler(async ({ data }) => {
    try {
      const res = await fetchAccountsWithRetry(data.accessToken);
      const json = (await res.json().catch(() => null)) as
        | { data?: DerivAccount[]; message?: string; error?: string }
        | null;
      if (!res.ok) {
        return {
          accounts: [] as DerivAccount[],
          error:
            res.status === 429
              ? "Deriv is rate-limiting requests. Please wait a moment and try again."
              : json?.message || json?.error || `Failed to load accounts (${res.status})`,
          rateLimited: res.status === 429,
          // Deriv rejected the token itself (invalid, expired, revoked, wrong
          // format) — retrying with the same token can never succeed.
          unauthorized: res.status === 401 || res.status === 403,
        };
      }
      const accounts = Array.isArray(json?.data) ? json!.data! : [];
      return { accounts, error: null as string | null, rateLimited: false, unauthorized: false };
    } catch (err) {
      console.error("getAccounts failed:", err);
      return {
        accounts: [] as DerivAccount[],
        error: "Could not reach Deriv API",
        rateLimited: false,
        unauthorized: false,
      };
    }
  });

/**
 * REST fallback for a single account's balance. Used when the live balance
 * stream returns a shape without `balance.balance` / `balance.accounts` for the
 * active account, so the header balance can still be refreshed without the
 * socket. Retries on 429 like getAccounts.
 */
export const getBalance = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      accountId: z.string().min(1).max(64),
    }),
  )
  .handler(async ({ data }) => {
    try {
      const res = await fetchAccountsWithRetry(data.accessToken);
      const json = (await res.json().catch(() => null)) as
        | { data?: DerivAccount[]; message?: string }
        | null;
      if (!res.ok) {
        return {
          balance: null as number | null,
          currency: null as string | null,
          error:
            res.status === 429
              ? "Deriv is rate-limiting requests."
              : json?.message || `Failed to load balance (${res.status})`,
        };
      }
      const accounts = Array.isArray(json?.data) ? json!.data! : [];
      const match =
        accounts.find((a) => a.account_id === data.accountId) || accounts[0];
      if (!match) {
        return {
          balance: null as number | null,
          currency: null as string | null,
          error: "Account not found",
        };
      }
      return {
        balance: Number(match.balance),
        currency: match.currency,
        error: null as string | null,
      };
    } catch (err) {
      console.error("getBalance failed:", err);
      return {
        balance: null as number | null,
        currency: null as string | null,
        error: "Could not reach Deriv API",
      };
    }
  });

/** Create an Options trading account (used when the caller has none yet). */
export const createAccount = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      accountType: z.enum(["demo", "real"]).default("demo"),
    }),
  )
  .handler(async ({ data }) => {
    try {
      const res = await fetch(`${V2_API_BASE}/trading/v1/options/accounts`, {
        method: "POST",
        headers: authHeaders(data.accessToken),
        body: JSON.stringify({
          currency: "USD",
          group: "row",
          account_type: data.accountType,
        }),
      });
      const json = (await res.json().catch(() => null)) as
        | { data?: DerivAccount | DerivAccount[]; message?: string }
        | null;
      if (!res.ok) {
        return {
          account: null as DerivAccount | null,
          error: json?.message || `Could not create account (${res.status})`,
        };
      }
      const d = json?.data;
      const account = Array.isArray(d) ? d[0] ?? null : d ?? null;
      return { account, error: null as string | null };
    } catch (err) {
      console.error("createAccount failed:", err);
      return { account: null as DerivAccount | null, error: "Could not reach Deriv API" };
    }
  });

/**
 * Mint a one-time WebSocket URL for live ticks + trading on a given account.
 * The returned URL already embeds the OTP — connect to it directly.
 */
export const getTradingWsUrl = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      accountId: z.string().min(1).max(64),
    }),
  )
  .handler(async ({ data }) => {
    try {
      const res = await fetch(
        `${V2_API_BASE}/trading/v1/options/accounts/${encodeURIComponent(data.accountId)}/otp`,
        { method: "POST", headers: authHeaders(data.accessToken) },
      );
      const json = (await res.json().catch(() => null)) as
        | { data?: { url?: string }; message?: string }
        | null;
      const url = json?.data?.url || null;
      if (!res.ok || !url) {
        return {
          wsUrl: null as string | null,
          error: json?.message || `Could not start trading session (${res.status})`,
        };
      }
      return { wsUrl: url, error: null as string | null };
    } catch (err) {
      console.error("getTradingWsUrl failed:", err);
      return { wsUrl: null as string | null, error: "Could not reach Deriv API" };
    }
  });

/**
 * Reset a demo (DOT) account's balance back to the default 10,000 USD.
 * Only works for demo accounts — real accounts cannot be reset via API.
 */
export const resetDemoBalance = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      accountId: z.string().min(1).max(64),
    }),
  )
  .handler(async ({ data }) => {
    try {
      const res = await fetch(
        `${V2_API_BASE}/trading/v1/options/accounts/${encodeURIComponent(
          data.accountId,
        )}/reset-demo-balance`,
        { method: "POST", headers: authHeaders(data.accessToken) },
      );
      const json = (await res.json().catch(() => null)) as
        | {
            data?: { balance?: number; currency?: string };
            errors?: { message?: string }[];
            message?: string;
          }
        | null;
      if (!res.ok) {
        return {
          balance: null as number | null,
          currency: null as string | null,
          error:
            json?.errors?.[0]?.message ||
            json?.message ||
            `Could not reset demo balance (${res.status})`,
        };
      }
      return {
        balance:
          typeof json?.data?.balance === "number" ? json.data.balance : 10000,
        currency: json?.data?.currency ?? "USD",
        error: null as string | null,
      };
    } catch (err) {
      console.error("resetDemoBalance failed:", err);
      return {
        balance: null as number | null,
        currency: null as string | null,
        error: "Could not reach Deriv API",
      };
    }
  });