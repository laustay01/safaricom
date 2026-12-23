/**
 * Classic Deriv API token helpers for the embedded DTrader build, which
 * authorizes on Deriv's classic WebSocket. That socket only accepts classic
 * API tokens, not the OAuth (`ory_…`) or PAT (`pat_…`) tokens issued by
 * Deriv's new sign-in.
 */

/** Where a pasted classic token is kept (historical DTrader key name). */
export const CLASSIC_TOKEN_KEY = "dtrader_api_token";

/** localStorage keys whose change can mean a different token or account. */
export const AUTH_STORAGE_KEYS = new Set([
  "deriv_api_token",
  CLASSIC_TOKEN_KEY,
  "deriv_active_loginid",
  "active_loginid",
  "accountsList",
  "authToken",
]);

export function readLS(key: string) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

export function isClassicWsToken(token: string) {
  const clean = token.trim();
  return !!clean && !clean.startsWith("ory_") && !clean.startsWith("pat_");
}

/** Login id → token map stored by the classic OAuth flow. */
function parseAccountsList(): Record<string, string> {
  try {
    const parsed = JSON.parse(readLS("accountsList") || "{}") as Record<string, unknown>;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v) out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

/** The best classic token available for this browser, or "" when there is none. */
export function getActiveClassicToken() {
  const pasted = readLS(CLASSIC_TOKEN_KEY).trim();
  if (isClassicWsToken(pasted)) return pasted;
  const sessionToken = readLS("deriv_api_token").trim();
  if (isClassicWsToken(sessionToken)) return sessionToken;
  for (const token of Object.values(parseAccountsList())) {
    if (isClassicWsToken(token)) return token.trim();
  }
  const legacy = readLS("authToken").trim();
  return isClassicWsToken(legacy) ? legacy : "";
}

/** The most reliable login id for an embed when the provider has none yet. */
export function getActiveLoginId() {
  const active = readLS("deriv_active_loginid") || readLS("active_loginid");
  if (active) return active;
  return Object.keys(parseAccountsList())[0] || "";
}

export function saveClassicToken(token: string) {
  try {
    localStorage.setItem(CLASSIC_TOKEN_KEY, token.trim());
  } catch {
    /* storage blocked — the token still works for this page view */
  }
}

export function clearClassicToken() {
  try {
    localStorage.removeItem(CLASSIC_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}
