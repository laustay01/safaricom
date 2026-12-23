import { useCallback, useEffect, useRef, useState } from "react";
import {
  Loader2,
  ExternalLink,
  TrendingUp,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { logDTraderEvent } from "@/lib/deriv/dtraderLog.functions";
import {
  AUTH_STORAGE_KEYS,
  clearClassicToken,
  getActiveClassicToken as getActiveToken,
  getActiveLoginId,
  isClassicWsToken,
  readLS,
  saveClassicToken,
  CLASSIC_TOKEN_KEY,
} from "@/lib/deriv/classicToken";
import { Button } from "@/components/ui/button";


/** Deployed DTrader build embedded in the app. */
const DTRADER_BASE_URL = "https://deriv-dtrader.vercel.app/dtrader";
/** Only this origin may receive auth messages from the panel. */
const DTRADER_ORIGIN = new URL(DTRADER_BASE_URL).origin;
/** Numeric app id (the classic WS `authorize` requires a numeric app id). */
const DTRADER_APP_ID = "114292";
/**
 * The embedded DTrader build authorizes on the classic WebSocket, so tokens
 * are checked against the same server. The V2 socket (api.derivws.com) does
 * not understand `authorize` and rejects every token with "UnknownMethod".
 */
const DTRADER_WS_URL = `wss://ws.derivws.com/websockets/v3?app_id=${DTRADER_APP_ID}&l=EN`;

const UNAUTH_SRC = `${DTRADER_BASE_URL}?chart_type=area&interval=1t&symbol=1HZ100V&trade_type=over_under`;

/** Log a DTrader connection step to the console and the server log. */
function report(
  step: string,
  ok: boolean,
  detail: { reason?: string; loginId?: string; token?: string } = {},
) {
  const tokenHint = detail.token ? detail.token.slice(0, 4) : undefined;
  const line = `[DTrader] ${step}: ${ok ? "ok" : "FAILED"}${detail.reason ? ` — ${detail.reason}` : ""}${detail.loginId ? ` (${detail.loginId})` : ""}`;
  if (ok) {
    console.log(line);
  } else {
    console.warn(line);
  }
  // Fire-and-forget: diagnostics must never break the connection flow.
  void logDTraderEvent({
    data: {
      step,
      ok,
      reason: detail.reason,
      loginId: detail.loginId,
      tokenHint,
    },
  }).catch(() => undefined);
}

/** Shown when the session has no classic token DTrader can use. */
const NEEDS_TOKEN_MESSAGE =
  "DTrader needs a classic Deriv API token with trade scope. Deriv's new sign-in (OAuth) tokens don't work in DTrader, so paste a classic token to connect.";

/** Message types the embedded DTrader posts when it wants credentials. */
const IFRAME_AUTH_REQUEST_TYPES = new Set([
  "DTRADER_EMBED_READY",
  "DTRADER_AUTH_REQUEST",
  "REQUEST_AUTH",
  "REQUEST_AUTH_TOKEN",
  "NEW_DTRADER_AUTH_REQUEST",
  "V2_AUTH_REQUEST",
  "V2_REQUEST_AUTH",
]);

/**
 * IframeWrapper-style auth bridge: the embed host accepts postMessage auth so
 * the iframe can log in even when URL token params are ignored or stripped.
 */
function buildIframeAuthMessages(token: string, loginId: string, currency: string) {
  const accountChanged = {
    type: "ACCOUNT_CHANGED",
    newLoginId: loginId,
    token,
    currency,
    appId: DTRADER_APP_ID,
  };
  const dtraderAuth = {
    type: "DTRADER_AUTH",
    payload: {
      active_loginid: loginId,
      access_token: token,
      accounts: { [loginId]: token },
      currency,
      app_id: DTRADER_APP_ID,
    },
  };
  const newDTraderAuth = {
    type: "NEW_DTRADER_AUTH",
    payload: { active_loginid: loginId, token, currency, app_id: DTRADER_APP_ID },
  };
  const v2Auth = {
    type: "V2_AUTH",
    token,
    loginid: loginId,
    currency,
    appId: DTRADER_APP_ID,
  };
  const legacyAuth = {
    type: "AUTH_TOKEN",
    token,
    loginid: loginId,
    appId: DTRADER_APP_ID,
    timestamp: Date.now(),
  };
  return [accountChanged, dtraderAuth, newDTraderAuth, v2Auth, legacyAuth];
}

/**
 * Shown when Deriv's classic server is unreachable. As of Nov 2026 every
 * classic host (ws/green/blue.derivws.com, ws.binaryws.com) answers HTTP 520,
 * and Deriv's own apps have moved to api-core.deriv.com, which rejects the
 * classic `authorize` call, so this looks permanent rather than an outage.
 */
const CLASSIC_SERVER_DOWN_MESSAGE =
  "This DTrader build logs in through Deriv's classic server (ws.derivws.com), which no longer responds. Deriv's own apps have moved to a new server that doesn't accept classic tokens, so this embed can't log in. Use Deriv's official DTrader in a new tab instead. Reload retries in case the classic server comes back.";

function validateToken(token: string, loginId: string): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    let socket: WebSocket;
    const finish = (error: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      try {
        socket.close();
      } catch {
        /* ignore */
      }
      resolve(error);
    };
    const timeout = window.setTimeout(() => finish(CLASSIC_SERVER_DOWN_MESSAGE), 10000);
    try {
      socket = new WebSocket(DTRADER_WS_URL);
    } catch {
      finish(CLASSIC_SERVER_DOWN_MESSAGE);
      return;
    }
    socket.onopen = () => socket.send(JSON.stringify({ authorize: token }));
    socket.onerror = () => finish(CLASSIC_SERVER_DOWN_MESSAGE);
    socket.onclose = () => finish(CLASSIC_SERVER_DOWN_MESSAGE);
    socket.onmessage = (event) => {
      try {
        const response = JSON.parse(String(event.data)) as {
          error?: { message?: string };
          authorize?: { loginid?: string };
        };
        if (response.error) {
          finish(response.error.message || "The token is invalid.");
          return;
        }
        if (response.authorize) {
          const authorizedLoginId = response.authorize.loginid || "";
          finish(
            authorizedLoginId && authorizedLoginId !== loginId
              ? `This token belongs to ${authorizedLoginId}, not ${loginId}.`
              : null,
          );
        }
      } catch {
        finish("DTrader returned an invalid authorization response.");
      }
    };
  });
}

export function DTraderPanel() {
  const { account, accounts } = useDeriv();
  const [iframeSrc, setIframeSrc] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [authError, setAuthError] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const authSignatureRef = useRef("");
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const lastPostedSignatureRef = useRef("");

  /** Post the full auth message set into the iframe (IframeWrapper-style). */
  const postAuthToIframe = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    const token = getActiveToken();
    const loginId = account?.loginid || getActiveLoginId();
    if (!token || !loginId) return;
    const currency =
      accounts.find((a) => a.account_id === loginId)?.currency ||
      account?.currency ||
      "USD";
    const signature = `${loginId}|${token}`;
    try {
      // Never "*": the token must only ever reach the DTrader origin, even if
      // the iframe has navigated somewhere else.
      for (const msg of buildIframeAuthMessages(token, loginId, currency)) {
        win.postMessage(msg, DTRADER_ORIGIN);
      }
      lastPostedSignatureRef.current = signature;
    } catch {
      /* cross-origin timing — retry on next tick */
    }
  }, [account?.loginid, account?.currency, accounts]);

  // IframeWrapper-style: answer iframe auth requests + resend on auth changes.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe?.contentWindow || event.source !== iframe.contentWindow) return;
      if (event.origin !== DTRADER_ORIGIN) return;
      const type = (event.data as { type?: string } | null)?.type;
      if (!type) return;
      if (type === "COMPONENTS_READY") {
        setIsLoading(false);
        postAuthToIframe();
        return;
      }
      if (IFRAME_AUTH_REQUEST_TYPES.has(type)) {
        postAuthToIframe();
      }
    };
    window.addEventListener("message", onMessage);
    // Resend when the auth signature changes (login / account switch), never
    // on a fixed poll — polling DTrader causes a WS reconnect loop.
    const id = window.setInterval(() => {
      const token = getActiveToken();
      const loginId = account?.loginid || getActiveLoginId();
      if (token && loginId && `${loginId}|${token}` !== lastPostedSignatureRef.current) {
        postAuthToIframe();
      }
    }, 1500);
    return () => {
      window.removeEventListener("message", onMessage);
      window.clearInterval(id);
    };
  }, [account?.loginid, postAuthToIframe]);

  const buildIframeUrl = useCallback(
    (token: string, loginId: string) => {
      const currency =
        accounts.find((a) => a.account_id === loginId)?.currency ||
        account?.currency ||
        "USD";

      const params = new URLSearchParams({
        acct1: loginId,
        token1: token,
        cur1: currency,
        lang: "EN",
        app_id: DTRADER_APP_ID,
        client_id: DTRADER_APP_ID,
        embed: "1",
        chart_type: "area",
        interval: "1t",
        symbol: "1HZ100V",
        trade_type: "over_under",
        hide_bot: "1",
        bot_disabled: "true",
        disable_bot: "1",
        no_bot: "1",
        manual_only: "1",
        hide_bot_controls: "true",
      });

      setIframeSrc(`${DTRADER_BASE_URL}?${params.toString()}`);
    },
    [accounts, account?.currency],
  );

  // Build the URL on mount and whenever auth / active account changes.
  // Each login/token combination is checked once; the interval only notices
  // changes, so a missing or rejected token never turns into a retry loop.
  useEffect(() => {
    let cancelled = false;
    const checkAuthAndUpdate = async () => {
      const token = getActiveToken();
      const loginId = account?.loginid || getActiveLoginId();
      if (!loginId) {
        if (authSignatureRef.current !== "signed-out") {
          authSignatureRef.current = "signed-out";
          report("connect-attempt", false, { reason: "no signed-in account detected" });
        }
        return;
      }
      const signature = `${loginId}|${token || "no-token"}`;
      const previousSignature = authSignatureRef.current;
      if (signature === previousSignature) return;
      authSignatureRef.current = signature;
      if (!token) {
        // OAuth sessions (ory_…) carry no classic token, and Deriv's V2 API
        // cannot create one, so the user has to paste one.
        report("connect-attempt", false, {
          loginId,
          reason: "signed in without a classic token; waiting for a pasted token",
        });
        setIframeSrc("");
        setIsVerifying(false);
        // Same login whose token was just rejected: keep Deriv's reason on
        // screen instead of replacing it with the generic prompt.
        const sameLogin = previousSignature.startsWith(`${loginId}|`);
        setAuthError((prev) => (sameLogin && prev ? prev : NEEDS_TOKEN_MESSAGE));
        return;
      }
      setIframeSrc("");
      setAuthError("");
      setIsVerifying(true);
      const error = await validateToken(token, loginId);
      if (cancelled) return;
      setIsVerifying(false);
      if (error) {
        report("validate-token", false, { loginId, token, reason: error });
        setAuthError(error);
        // Drop a stored DTrader token only when Deriv actually rejected it, not
        // when the classic server was simply unreachable.
        if (
          error !== CLASSIC_SERVER_DOWN_MESSAGE &&
          readLS(CLASSIC_TOKEN_KEY).trim() === token
        ) {
          clearClassicToken();
        }
        return;
      }
      report("connect-attempt", true, { loginId, token, reason: "DTrader connected" });
      setIsLoading(true);
      buildIframeUrl(token, loginId);
    };

    void checkAuthAndUpdate();

    const onStorage = (e: StorageEvent) => {
      if (e.key && AUTH_STORAGE_KEYS.has(e.key)) {
        authSignatureRef.current = "";
        void checkAuthAndUpdate();
      }
    };
    window.addEventListener("storage", onStorage);
    const id = window.setInterval(checkAuthAndUpdate, 2000);
    return () => {
      cancelled = true;
      window.removeEventListener("storage", onStorage);
      window.clearInterval(id);
    };
  }, [account?.loginid, buildIframeUrl]);


  const connectToken = useCallback(async () => {
    const token = tokenDraft.trim();
    const loginId = account?.loginid || getActiveLoginId();
    if (!token || !loginId || !isClassicWsToken(token)) {
      report("manual-connect", false, {
        loginId,
        reason: !loginId
          ? "no signed-in account detected"
          : "the pasted value is not a classic API token",
      });
      setAuthError("Enter a classic Deriv API token with trade scope.");
      return;
    }
    setIsVerifying(true);
    setAuthError("");
    const error = await validateToken(token, loginId);
    setIsVerifying(false);
    if (error) {
      report("manual-connect", false, { loginId, token, reason: error });
      setAuthError(error);
      return;
    }
    report("manual-connect", true, { loginId, token, reason: "DTrader connected" });
    saveClassicToken(token);
    authSignatureRef.current = `${loginId}|${token}`;
    setTokenDraft("");
    setIsLoading(true);
    buildIframeUrl(token, loginId);
  }, [account?.loginid, buildIframeUrl, tokenDraft]);

  const reload = useCallback(() => {
    // Not connected yet: re-run the auth check (e.g. after the classic server
    // was down). Connected: just reload the embedded DTrader.
    if (!iframeSrc) {
      authSignatureRef.current = "";
      setAuthError("");
      return;
    }
    setIsLoading(true);
    setReloadKey((k) => k + 1);
  }, [iframeSrc]);

  return (
    <div className="relative h-full min-h-[520px] w-full overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-card/80 px-3 py-1.5 backdrop-blur">
        <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <TrendingUp className="h-3.5 w-3.5 text-info" /> DTrader
          {account?.loginid ? (
            <span className="rounded-full bg-rise/15 px-1.5 py-0.5 text-[10px] font-bold text-rise">
              {account.loginid}
            </span>
          ) : null}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onClick={reload}
            title="Reload"
            className="h-7 gap-1 px-2 text-[11px] text-muted-foreground"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Reload
          </Button>
          <a
            href={iframeSrc || UNAUTH_SRC}
            target="_blank"
            rel="noopener noreferrer"
            title="Open in a new tab"
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <ExternalLink className="h-3.5 w-3.5" /> New tab
          </a>
        </div>
      </div>
      <div className="relative h-[calc(100%-2.25rem)] w-full">
        {(authError || (!iframeSrc && !isVerifying)) && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-card p-6 text-center">
            <ShieldAlert className="h-9 w-9 text-warning" />
            <p className="text-sm font-semibold text-foreground">Connect DTrader</p>
            <p className="max-w-md text-xs text-muted-foreground">
              {authError || "Sign in first, then connect DTrader."}
            </p>
            {account?.loginid ? (
              <div className="flex w-full max-w-sm gap-2">
                <input
                  type="password"
                  value={tokenDraft}
                  onChange={(event) => setTokenDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") void connectToken();
                  }}
                  placeholder="Classic API token"
                  aria-label="DTrader API token"
                  className="h-9 min-w-0 flex-1 rounded-md border border-border bg-background px-3 text-xs text-foreground outline-none focus:ring-2 focus:ring-ring"
                />
                <Button
                  size="sm"
                  onClick={() => void connectToken()}
                  disabled={!tokenDraft.trim() || isVerifying}
                >
                  {isVerifying ? <Loader2 className="h-4 w-4 animate-spin" /> : "Connect"}
                </Button>
              </div>
            ) : null}
          </div>
        )}
        {(isLoading || isVerifying) && !authError && (
          <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-card/95 backdrop-blur">
            <Loader2 className="h-8 w-8 animate-spin text-info" />
            <p className="text-sm font-medium text-muted-foreground">
              Loading DTrader…
            </p>
          </div>
        )}
        {iframeSrc && (
          <iframe
            ref={iframeRef}
            key={`${reloadKey}|${iframeSrc}`}
            title="DTrader"
            src={iframeSrc}
            className="h-full w-full border-0"
            allow="clipboard-write; clipboard-read; fullscreen; payment; autoplay"
            onLoad={() => {
              setIsLoading(false);
              // Give the embedded app a moment to boot, then push auth.
              window.setTimeout(postAuthToIframe, 500);
            }}
          />
        )}
      </div>
    </div>
  );
}
