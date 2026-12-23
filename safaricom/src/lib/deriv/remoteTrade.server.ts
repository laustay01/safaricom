/**
 * Server-side Deriv trade execution on behalf of a tracked client account.
 * Used only by the master ROT admin panel.
 *
 * Two auth paths exist, because clients sign in with OAuth 2.0:
 *  - OAuth access token (`ory_at_…`): the classic WebSocket `authorize` call
 *    rejects it ("Input validation failed: authorize"). Instead we mint a
 *    one-time trading socket for the account via the V2 REST OTP endpoint and
 *    connect to that already-authorized URL.
 *  - Classic API token (`a1-…` and older formats): plain `authorize` works.
 *    Personal Access Tokens (`pat_…`) use the V2 OTP path above.
 */

import { OAUTH_CLIENT_ID, V2_API_BASE } from "@/lib/deriv/config";

interface UpgradeWebSocketLike {
  accept: () => void;
  send: (s: string) => void;
  close: () => void;
  addEventListener: (t: string, l: (ev: { data?: unknown }) => void) => void;
}

interface SocketBridge {
  send: (s: string) => void;
  onMessage: (fn: (data: string) => void) => void;
  onError: (fn: (e: unknown) => void) => void;
  close: () => void;
}

const FALLBACK_WS = "wss://api.derivws.com/trading/v1/options/ws/public";

/**
 * Only known legacy API-token shapes may use WebSocket `authorize`.
 * OAuth token formats can change and are commonly much longer, so unknown
 * tokens safely use V2 REST + an OTP-authorized socket instead of ever being
 * submitted to the incompatible `authorize` field.
 */
const isLegacyToken = (t: string) => {
  const token = t.trim();
  return /^a1-[A-Za-z0-9_-]+$/i.test(token) || /^[A-Za-z0-9]{15,32}$/.test(token);
};

function bridgeFromUpgrade(ws: UpgradeWebSocketLike): SocketBridge {
  ws.accept();
  return {
    send: (s) => ws.send(s),
    onMessage: (fn) =>
      ws.addEventListener("message", (ev) => fn(String(ev.data || ""))),
    onError: (fn) => ws.addEventListener("error", (ev) => fn(ev)),
    close: () => {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    },
  };
}

/** Edge-runtime handshake: fetch with an Upgrade header returns resp.webSocket. */
async function tryUpgrade(wsUrl: string): Promise<{ ws?: UpgradeWebSocketLike; detail: string }> {
  const httpUrl = wsUrl.replace(/^wss:/, "https:").replace(/^ws:/, "http:");
  try {
    const resp = await fetch(httpUrl, {
      headers: { Upgrade: "websocket", Connection: "Upgrade" },
    });
    const ws = (resp as unknown as { webSocket?: UpgradeWebSocketLike }).webSocket;
    if (ws) return { ws, detail: "ok" };
    return { detail: `handshake status ${resp.status}` };
  } catch (error) {
    return { detail: error instanceof Error ? error.message : "handshake failed" };
  }
}

/** Node/dev-runtime handshake with an explicit timeout. */
async function tryStandard(wsUrl: string): Promise<{ ws?: WebSocket; detail: string }> {
  try {
    const std = new WebSocket(wsUrl);
    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 10_000);
      std.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve(true);
        },
        { once: true },
      );
      std.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          resolve(false);
        },
        { once: true },
      );
      std.addEventListener(
        "close",
        () => {
          clearTimeout(timer);
          resolve(false);
        },
        { once: true },
      );
    });
    if (!opened) {
      try {
        std.close();
      } catch {
        /* ignore */
      }
      return { detail: "socket closed before it was ready" };
    }
    return { ws: std, detail: "ok" };
  } catch (error) {
    return { detail: error instanceof Error ? error.message : "socket unavailable" };
  }
}

async function openSocket(wsUrl: string): Promise<SocketBridge> {
  const details: string[] = [];
  // Two attempts per transport: the first handshake can fail transiently.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const upgraded = await tryUpgrade(wsUrl);
    if (upgraded.ws) return bridgeFromUpgrade(upgraded.ws);
    details.push(`upgrade: ${upgraded.detail}`);

    const standard = await tryStandard(wsUrl);
    const std = standard.ws;
    if (std) {
      return {
        send: (s) => std.send(s),
        onMessage: (fn) =>
          std.addEventListener("message", (ev) => fn(String((ev as MessageEvent).data))),
        onError: (fn) => std.addEventListener("error", (ev) => fn(ev)),
        close: () => {
          try {
            std.close();
          } catch {
            /* ignore */
          }
        },
      };
    }
    details.push(`direct: ${standard.detail}`);
    if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
  }
  // Always throw a serializable Error: raw socket events cannot cross the
  // server-function boundary and surface as an opaque serialization failure.
  throw new Error(
    `Could not open a trading connection to Deriv (${Array.from(new Set(details)).join("; ")}).`,
  );
}


/** Mint a pre-authorized trading socket URL for an OAuth access token. */
async function mintTradingWsUrl(accessToken: string, accountId: string) {
  const res = await fetch(
    `${V2_API_BASE}/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        "Deriv-App-ID": OAUTH_CLIENT_ID,
      },
    },
  );
  const json = (await res.json().catch(() => null)) as
    | { data?: { url?: string }; message?: string; errors?: { message?: string }[] }
    | null;
  const url = json?.data?.url;
  if (!res.ok || !url) {
    throw new Error(
      json?.errors?.[0]?.message ||
        json?.message ||
        `Could not start a trading session for ${accountId} (${res.status})`,
    );
  }
  return url;
}

export interface RemoteTradeParams {
  token: string;
  /** Deriv login id of the client account (needed for the OAuth OTP path). */
  loginid?: string;
  symbol: string;
  contractType: string;
  barrier?: string;
  stake: number;
  duration: number;
  durationUnit: string;
  currency?: string;
  count: number;
  /** Last known available account balance, used to avoid unfundable orders. */
  availableBalance?: number;
}

export interface RemoteTradeResult {
  requested: number;
  placed: number;
  failed: number;
  settled: number;
  wins: number;
  losses: number;
  netProfit: number;
  endingBalance?: number;
  stopReason?: string;
  contractIds: string[];
  errors: string[];
  results: Array<{
    contractId: string;
    status: "won" | "lost";
    profit: number;
  }>;
  loginid?: string;
  currency?: string;
}

/** Open an authorized socket for the client account and fire `count` contracts. */
export async function placeRemoteTrades(
  p: RemoteTradeParams,
): Promise<RemoteTradeResult> {
  const out: RemoteTradeResult = {
    requested: p.count,
    placed: 0,
    failed: 0,
    settled: 0,
    wins: 0,
    losses: 0,
    netProfit: 0,
    contractIds: [],
    errors: [],
    results: [],
  };

  const token = p.token.trim();
  const classic = isLegacyToken(token);
  let wsUrl = FALLBACK_WS;
  if (!classic) {
    if (!p.loginid) throw new Error("Missing account id for this client session.");
    wsUrl = await mintTradingWsUrl(token, p.loginid);
  }

  const listeners = new Set<(m: Record<string, unknown>) => void>();
  const attach = (bridge: SocketBridge) => {
    bridge.onMessage((data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      for (const l of Array.from(listeners)) l(msg);
    });
    return bridge;
  };

  let conn = attach(await openSocket(wsUrl));

  /**
   * Deriv drops a trading socket after a while (and an OTP url is single use),
   * which is what surfaced as "connection issue" part-way through a batch.
   * Mint a fresh authorized socket and carry on from the same contract.
   */
  const reconnect = async () => {
    try {
      conn.close();
    } catch {
      /* ignore */
    }
    if (!classic) {
      if (!p.loginid) throw new Error("Missing account id for this client session.");
      wsUrl = await mintTradingWsUrl(token, p.loginid);
    }
    conn = attach(await openSocket(wsUrl));
    if (classic) conn.send(JSON.stringify({ authorize: token }));
    conn.send(JSON.stringify({ balance: 1, subscribe: 1 }));
    await new Promise((r) => setTimeout(r, 200));
  };


  const waitFor = (predicate: (m: Record<string, unknown>) => boolean, ms = 8_000) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const listener = (msg: Record<string, unknown>) => {
        if (!predicate(msg)) return;
        clearTimeout(timer);
        listeners.delete(listener);
        resolve(msg);
      };
      const timer = setTimeout(() => {
        listeners.delete(listener);
        reject(new Error("Deriv timed out"));
      }, ms);
      listeners.add(listener);
    });

  try {
    out.currency = (p.currency || "USD").toUpperCase();
    out.loginid = p.loginid;

    if (classic) {
      conn.send(JSON.stringify({ authorize: token }));
      const auth = await waitFor((m) => !!m.authorize || !!m.error);
      if (auth.error) {
        const e = auth.error as { message?: string };
        throw new Error(e.message || "Could not authorize the client account");
      }
      const a = auth.authorize as { loginid?: string; currency?: string };
      out.loginid = a?.loginid || p.loginid;
      out.currency = p.currency || a?.currency || "USD";
    }

    // The stored balance can be stale, which is what produced spurious
    // "insufficient balance" rejections. Read the real spendable balance from
    // the authorized socket and keep it live for the whole run.
    let liveBalance = p.availableBalance;
    const balanceListener = (m: Record<string, unknown>) => {
      const b = m.balance as { balance?: number | string } | undefined;
      if (b?.balance !== undefined) liveBalance = Number(b.balance);
    };
    listeners.add(balanceListener);
    const firstBalance = waitFor((m) => !!m.balance || !!m.error, 6_000).catch(() => null);
    conn.send(JSON.stringify({ balance: 1, subscribe: 1 }));
    await firstBalance;

    // One account may have only one minimum stake available. Execute and settle
    // each contract before the next buy so the same funds can be reused instead
    // of being reserved by a simultaneous batch and rejected as insufficient.
    let reconnects = 0;
    for (let i = 0; i < p.count; i += 1) {
      // Never send an order the account cannot fund: clamp to the live balance
      // (rounded down to cents) and stop cleanly below the 0.35 minimum.
      const spendable =
        liveBalance === undefined ? p.stake : Math.floor(liveBalance * 100) / 100;
      const stake = Math.min(p.stake, spendable);
      if (stake + 1e-9 < 0.35) {
        out.stopReason = `Balance ${spendable.toFixed(2)} is below the 0.35 minimum stake.`;
        break;
      }
      const parameters: Record<string, unknown> = {
        amount: stake,
        basis: "stake",
        contract_type: p.contractType,
        currency: out.currency,
        duration: p.duration,
        duration_unit: p.durationUnit,
        // OTP/V2 sockets require `underlying_symbol`; classic authorized
        // sockets use `symbol`. Sending the classic field to an OTP socket is
        // rejected as an invalid buy payload.
        ...(classic
          ? { symbol: p.symbol }
          : { underlying_symbol: p.symbol }),
      };
      if (p.barrier !== undefined && p.barrier !== "") parameters.barrier = p.barrier;
      const reqId = 1000 + i * 10 + reconnects;
      const responsePromise = waitFor(
        (m) => m.req_id === reqId && (!!m.buy || !!m.error),
        4_000,
      );
      let response: Record<string, unknown>;
      try {
        conn.send(JSON.stringify({ buy: "1", price: stake, parameters, req_id: reqId }));
        response = await responsePromise;
      } catch (error) {
        // A silent socket is a dropped connection, not a rejected trade:
        // rebuild the connection and re-send this same contract.
        if (reconnects < 3) {
          reconnects += 1;
          try {
            await reconnect();
            i -= 1;
            continue;
          } catch (reconnectError) {
            const detail =
              reconnectError instanceof Error
                ? reconnectError.message
                : "Could not reopen the trading connection";
            out.stopReason = detail;
            if (!out.errors.includes(detail)) out.errors.push(detail);
            break;
          }
        }
        out.failed += 1;
        const message = error instanceof Error ? error.message : "Trade timed out";
        if (!out.errors.includes(message)) out.errors.push(message);
        break;
      }
      if (response.error) {
        const e = response.error as { message?: string; code?: string };
        const message = e.message || "Trade rejected";
        // An insufficient-balance rejection means our balance view was stale:
        // refresh it once and retry this same contract instead of failing.
        if (/insufficient/i.test(message) && i >= 0) {
          const refreshed = waitFor((m) => !!m.balance || !!m.error, 5_000).catch(() => null);
          conn.send(JSON.stringify({ balance: 1 }));
          await refreshed;
          const nowSpendable =
            liveBalance === undefined ? 0 : Math.floor(liveBalance * 100) / 100;
          if (nowSpendable + 1e-9 >= 0.35 && nowSpendable + 1e-9 < stake) {
            i -= 1; // retry with the smaller, funded stake
            continue;
          }
          out.stopReason = `Balance ${nowSpendable.toFixed(2)} cannot fund another 0.35 contract.`;
          break;
        }
        out.failed += 1;
        if (!out.errors.includes(message)) out.errors.push(message);
        break;
      }
      const buy = response.buy as { contract_id?: number | string; balance_after?: number };
      const contractId = String(buy?.contract_id ?? "");
      if (buy?.balance_after !== undefined) liveBalance = Number(buy.balance_after);
      if (!contractId) {
        out.failed += 1;
        if (!out.errors.includes("Deriv did not return a contract id.")) {
          out.errors.push("Deriv did not return a contract id.");
        }
        break;
      }
      out.placed += 1;
      out.contractIds.push(contractId);

      // A one-tick contract settles in about a second. Never hold the run
      // longer than two seconds per contract: if settlement is late we keep
      // going and reconcile from the live balance stream instead of stalling.
      const settled = new Promise<{ profit: number; status: "won" | "lost" } | null>((resolve) => {
        const timer = setTimeout(() => {
          listeners.delete(listener);
          resolve(null);
        }, 2_000);
        const listener = (message: Record<string, unknown>) => {
          const contract = message.proposal_open_contract as
            | {
                contract_id?: number | string;
                is_sold?: number;
                profit?: number;
                status?: string;
              }
            | undefined;
          if (String(contract?.contract_id ?? "") !== contractId || !contract?.is_sold) return;
          const profit = Number(contract.profit ?? 0);
          clearTimeout(timer);
          listeners.delete(listener);
          resolve({
            profit,
            status: profit >= 0 || contract.status === "won" ? "won" : "lost",
          });
        };
        listeners.add(listener);
      });
      conn.send(
        JSON.stringify({
          proposal_open_contract: 1,
          contract_id: contractId,
          subscribe: 1,
        }),
      );
      const result = await settled;
      if (!result) {
        // Settlement was slow: refresh the balance so the next order is sized
        // correctly and continue instead of ending the whole batch.
        const synced = waitFor((m) => !!m.balance, 800).catch(() => null);
        conn.send(JSON.stringify({ balance: 1 }));
        await synced;
        continue;
      }
      out.results.push({ contractId, ...result });
      out.settled += 1;
      out.netProfit += result.profit;
      if (result.status === "won") out.wins += 1;
      else out.losses += 1;
      if (liveBalance !== undefined) liveBalance += stake + result.profit;
    }
    if (liveBalance !== undefined) out.endingBalance = Math.max(0, liveBalance);
  } finally {
    conn.close();
  }
  return out;
}
