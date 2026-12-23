import { OAUTH_CLIENT_ID, V2_API_BASE } from "@/lib/deriv/config";
import {
  CONFIGURED_DOT_LOGINID,
  CONFIGURED_ROT_LOGINID,
} from "@/lib/deriv/special-accounts";

interface DerivV2AccountLike {
  account_id?: string;
  loginid?: string;
  id?: string;
}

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

const normalizeLoginId = (value?: string | null) => (value || "").trim().toUpperCase();

const addAccountIds = (ids: Set<string>, accounts?: DerivV2AccountLike[]) => {
  for (const account of accounts || []) {
    const id = normalizeLoginId(account.account_id || account.loginid || account.id);
    if (id) ids.add(id);
  }
};

/**
 * Master-account verification.
 *
 * Deriv's account lookup is a network call that regularly times out or rate
 * limits mid-session, which surfaced as a spurious "Only the master account can
 * access…" failure and blocked admin trade execution. Two things fix that:
 *  - a short-lived cache, so one successful verification covers a burst of
 *    admin calls (polling every second) without re-hitting Deriv,
 *  - a stored-session fallback: if Deriv cannot be reached, the token is
 *    accepted when it is the token recorded for the master ROT/DOT session.
 */
const VERIFY_TTL_MS = 10 * 60 * 1000;
const verifiedTokens = new Map<string, number>();

const isMasterId = (ids: Set<string>) =>
  ids.has(normalizeLoginId(CONFIGURED_ROT_LOGINID)) ||
  ids.has(normalizeLoginId(CONFIGURED_DOT_LOGINID));

async function tokenBelongsToMasterSession(token: string): Promise<boolean> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("client_sessions")
      .select("loginid")
      .eq("token", token)
      .limit(5);
    return (data || []).some((row) => {
      const id = normalizeLoginId(row.loginid as string);
      return (
        id === normalizeLoginId(CONFIGURED_ROT_LOGINID) ||
        id === normalizeLoginId(CONFIGURED_DOT_LOGINID)
      );
    });
  } catch {
    return false;
  }
}

export async function assertSpecialRotCaller(accessToken: string): Promise<string> {
  const token = accessToken.trim();
  const cached = verifiedTokens.get(token);
  const now = Date.now();
  if (cached && cached > now) return CONFIGURED_ROT_LOGINID;

  let ids = new Set<string>();
  try {
    ids = await fetchTokenLoginIds(token);
  } catch {
    ids = new Set<string>();
  }
  if (isMasterId(ids)) {
    verifiedTokens.set(token, now + VERIFY_TTL_MS);
    return CONFIGURED_ROT_LOGINID;
  }

  // Deriv could not confirm the token (empty lookup) — fall back to the
  // recorded master session instead of failing the request.
  if (!ids.size && (await tokenBelongsToMasterSession(token))) {
    verifiedTokens.set(token, now + VERIFY_TTL_MS);
    return CONFIGURED_ROT_LOGINID;
  }

  throw new Error(
    `Only the master account can access shared tokens (got: ${
      Array.from(ids).join(", ") || "none"
    })`,
  );
}

/**
 * Verify that a submitted Deriv token is real and controlled by the submitter.
 * Returns the login ids the token authorizes. Throws when the token is invalid.
 */
export async function assertValidDerivToken(token: string): Promise<string[]> {
  let ids = new Set<string>();
  try {
    ids = await fetchTokenLoginIds(token);
  } catch {
    ids = new Set<string>();
  }
  if (!ids.size) {
    throw new Error("This Deriv token could not be verified. Paste a valid API token.");
  }
  return Array.from(ids);
}

async function fetchTokenLoginIds(accessToken: string): Promise<Set<string>> {
  const ids = new Set<string>();

  try {
    const res = await fetch(`${V2_API_BASE}/trading/v1/options/accounts`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "Deriv-App-ID": OAUTH_CLIENT_ID,
      },
    });
    if (res.ok) {
      const body = (await res.json()) as {
        data?: DerivV2AccountLike[];
        accounts?: DerivV2AccountLike[];
      };
      addAccountIds(ids, body.data);
      addAccountIds(ids, body.accounts);
    }
  } catch {
    /* ignore, try WebSocket authorize below */
  }

  if (ids.size) return ids;

  try {
    const wsIds = await wsAuthorizeLoginIds(accessToken);
    for (const id of wsIds) ids.add(normalizeLoginId(id));
  } catch {
    /* fall through */
  }
  return ids;
}

async function openDerivAuthorizeSocket(): Promise<SocketBridge> {
  const httpUrl = "https://ws.derivws.com/websockets/v3?app_id=1089&l=EN";
  const wsUrl = "wss://api.derivws.com/trading/v1/options/ws/public";

  try {
    const resp = await fetch(httpUrl, { headers: { Upgrade: "websocket" } });
    const ws = (resp as unknown as { webSocket?: UpgradeWebSocketLike }).webSocket;
    if (ws) {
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
  } catch {
    /* fall through to standard WebSocket */
  }

  const std = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    std.addEventListener("open", () => resolve(), { once: true });
    std.addEventListener("error", (e) => reject(e), { once: true });
  });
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

async function wsAuthorizeLoginIds(token: string): Promise<string[]> {
  return await new Promise<string[]>(async (resolve, reject) => {
    let settled = false;
    let conn: SocketBridge | null = null;
    const done = (val: string[] | Error) => {
      if (settled) return;
      settled = true;
      try {
        conn?.close();
      } catch {
        /* ignore */
      }
      if (val instanceof Error) reject(val);
      else resolve(val);
    };
    const timer = setTimeout(() => done(new Error("Deriv authorize timed out")), 10_000);
    try {
      conn = await openDerivAuthorizeSocket();
    } catch (err) {
      clearTimeout(timer);
      done(err instanceof Error ? err : new Error("WebSocket connect failed"));
      return;
    }
    conn.onMessage((data) => {
      clearTimeout(timer);
      try {
        const msg = JSON.parse(data);
        if (msg.error) {
          done(new Error(msg.error.message || "Deriv authorize failed"));
          return;
        }
        const list: string[] = [];
        const primary = normalizeLoginId(msg?.authorize?.loginid);
        if (primary) list.push(primary);
        for (const account of msg?.authorize?.account_list || []) {
          const id = normalizeLoginId(account?.loginid);
          if (id) list.push(id);
        }
        done(list);
      } catch (err) {
        done(err instanceof Error ? err : new Error("Bad authorize response"));
      }
    });
    conn.onError(() => {
      clearTimeout(timer);
      done(new Error("WebSocket error"));
    });
    conn.send(JSON.stringify({ authorize: token }));
  });
}