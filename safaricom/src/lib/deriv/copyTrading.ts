import { DERIV_WS_URL } from "./config";
import { getAccounts, getTradingWsUrl } from "./derivApi.functions";

export interface TokenAccount {
  loginid: string;
  currency: string;
  balance: number;
  is_virtual: boolean;
  email?: string;
  landing_company_name?: string;
}

export interface AuthorizeResult {
  ok: boolean;
  error?: string;
  main?: TokenAccount;
  accounts: TokenAccount[];
  /** true when the token is a Deriv Personal Access Token (pat_…) */
  isPat?: boolean;
}

/** Personal Access and OAuth tokens are Bearer tokens for the Deriv V2 REST API. */
export function isPatToken(token: string): boolean {
  const clean = token.trim();
  const isKnownLegacy =
    /^a1-[A-Za-z0-9_-]+$/i.test(clean) || /^[A-Za-z0-9]{15,32}$/.test(clean);
  return !isKnownLegacy;
}

// ── PAT (V2 REST Bearer) authorization ────────────────────────────────────
async function authorizePat(token: string): Promise<AuthorizeResult> {
  try {
    const res = await getAccounts({ data: { accessToken: token.trim() } });
    if (res.error || !res.accounts.length) {
      return {
        ok: false,
        error: res.error || "PAT token is valid but returned no accounts",
        accounts: [],
        isPat: true,
      };
    }
    const accounts: TokenAccount[] = res.accounts.map((a) => ({
      loginid: a.account_id,
      currency: a.currency,
      balance: Number(a.balance),
      is_virtual: a.account_type === "demo",
    }));
    // Prefer a real account as the copier target, otherwise the first one.
    const main =
      accounts.find((a) => !a.is_virtual) ?? accounts[0];
    return { ok: true, main, accounts, isPat: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "PAT validation failed",
      accounts: [],
      isPat: true,
    };
  }
}

/**
 * Authorize a Deriv token and read the account(s) it belongs to: login id,
 * balance, currency and whether the account is demo (virtual) or real.
 *
 * Supports BOTH token types:
 *  - Personal Access Tokens (pat_…) → validated through the V2 REST API using
 *    the Bearer flow (classic `authorize` rejects them).
 *  - Classic API tokens → validated over the public WebSocket `authorize` call.
 */
export function authorizeToken(token: string, timeoutMs = 12000): Promise<AuthorizeResult> {
  if (isPatToken(token)) {
    return authorizePat(token);
  }
  return new Promise((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;

    const done = (r: AuthorizeResult) => {
      if (settled) return;
      settled = true;
      try {
        ws?.close();
      } catch {
        /* noop */
      }
      resolve(r);
    };

    const timer = setTimeout(
      () => done({ ok: false, error: "Timed out reaching Deriv", accounts: [] }),
      timeoutMs,
    );

    try {
      ws = new WebSocket(DERIV_WS_URL);
    } catch {
      clearTimeout(timer);
      return done({ ok: false, error: "Could not open connection", accounts: [] });
    }

    ws.onopen = () => {
      ws?.send(JSON.stringify({ authorize: token }));
    };

    ws.onmessage = (ev) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.error) {
        clearTimeout(timer);
        const e = msg.error as { message?: string };
        return done({ ok: false, error: e.message || "Invalid token", accounts: [] });
      }
      if (msg.authorize) {
        clearTimeout(timer);
        const a = msg.authorize as {
          loginid: string;
          currency: string;
          balance: number;
          is_virtual: number;
          email?: string;
          landing_company_name?: string;
          account_list?: Array<{
            loginid: string;
            currency: string;
            is_virtual: number;
            landing_company_name?: string;
          }>;
        };
        const main: TokenAccount = {
          loginid: a.loginid,
          currency: a.currency,
          balance: Number(a.balance),
          is_virtual: !!a.is_virtual,
          email: a.email,
          landing_company_name: a.landing_company_name,
        };
        const accounts: TokenAccount[] = (a.account_list || []).map((x) => ({
          loginid: x.loginid,
          currency: x.currency,
          is_virtual: !!x.is_virtual,
          balance: x.loginid === a.loginid ? Number(a.balance) : 0,
          landing_company_name: x.landing_company_name,
        }));
        return done({
          ok: true,
          main,
          accounts: accounts.length ? accounts : [main],
        });
      }
    };

    ws.onerror = () => {
      clearTimeout(timer);
      done({ ok: false, error: "Connection error", accounts: [] });
    };
  });
}

// ── Trade mirroring (copy trading) ─────────────────────────────────────────
export interface Copier {
  token: string;
  accountId: string;
  currency: string;
  kind: "pat" | "legacy";
}

let activeCopiers: Copier[] = [];

/** Register the accounts that should mirror the master account's trades. */
export function setActiveCopiers(copiers: Copier[]) {
  const nextTokens = new Set(copiers.map((c) => c.token));
  // Drop sockets that are no longer copiers.
  for (const [token, ws] of copierSockets) {
    if (!nextTokens.has(token)) {
      try {
        ws.close();
      } catch {
        /* noop */
      }
      copierSockets.delete(token);
    }
  }
  activeCopiers = copiers;
}

export function hasActiveCopiers(): boolean {
  return activeCopiers.length > 0;
}

const copierSockets = new Map<string, WebSocket>();
const authorizedLegacy = new Set<string>();

function waitOpen(ws: WebSocket, timeoutMs = 15000): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) return resolve(ws);
    const timer = setTimeout(() => reject(new Error("socket open timeout")), timeoutMs);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("socket error"));
    });
  });
}

async function getCopierSocket(c: Copier): Promise<WebSocket | null> {
  const existing = copierSockets.get(c.token);
  if (existing && existing.readyState === WebSocket.OPEN) return existing;

  try {
    if (c.kind === "pat") {
      // Mint a one-time, pre-authorized trading socket for this PAT account.
      const res = await getTradingWsUrl({
        data: { accessToken: c.token.trim(), accountId: c.accountId },
      });
      if (!res.wsUrl) {
        console.error("[CopyTrading] Could not mint copier socket:", res.error);
        return null;
      }
      const ws = new WebSocket(res.wsUrl);
      copierSockets.set(c.token, ws);
      await waitOpen(ws);
      return ws;
    }
    // Legacy classic token: open public socket and authorize.
    const ws = new WebSocket(DERIV_WS_URL);
    copierSockets.set(c.token, ws);
    await waitOpen(ws);
    if (!authorizedLegacy.has(c.token)) {
      ws.send(JSON.stringify({ authorize: c.token }));
      authorizedLegacy.add(c.token);
    }
    return ws;
  } catch (err) {
    console.error("[CopyTrading] Copier socket failed:", err);
    copierSockets.delete(c.token);
    return null;
  }
}

/** Open copier sockets ahead of time so the first mirrored trade is instant. */
export function prewarmCopiers() {
  activeCopiers.forEach((c) => void getCopierSocket(c));
}

interface BuyRequest {
  buy: string;
  price: number;
  parameters: Record<string, unknown>;
}

/**
 * Mirror a master buy request to every active copier account. Fire-and-forget:
 * each copier fires on its own socket so a slow/failed copier never blocks the
 * master trade. Single trades and bulk batches both flow through here.
 */
export function mirrorBuy(buyReq: BuyRequest) {
  if (!activeCopiers.length) return;
  for (const c of activeCopiers) {
    void (async () => {
      const ws = await getCopierSocket(c);
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      // Clone the request, re-price in the copier's own currency.
      const params: Record<string, unknown> = {
        ...buyReq.parameters,
        currency: c.currency || buyReq.parameters.currency,
      };
      // Classic sockets expect `symbol`, V2/OTP sockets expect `underlying_symbol`.
      if (c.kind === "legacy" && params.underlying_symbol) {
        params.symbol = params.underlying_symbol;
        delete params.underlying_symbol;
      }
      try {
        ws.send(JSON.stringify({ buy: buyReq.buy, price: buyReq.price, parameters: params }));
      } catch (err) {
        console.error("[CopyTrading] Mirror buy failed for", c.accountId, err);
      }
    })();
  }
}

export function clearCopiers() {
  for (const [, ws] of copierSockets) {
    try {
      ws.close();
    } catch {
      /* noop */
    }
  }
  copierSockets.clear();
  authorizedLegacy.clear();
  activeCopiers = [];
}
