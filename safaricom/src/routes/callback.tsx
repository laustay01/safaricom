import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { MarketConnectionLoader } from "@/components/trading/MarketConnectionLoader";
import { exchangeCode } from "@/lib/deriv/oauth.functions";
import {
  OAUTH_CLIENT_ID,
  clearOAuthState,
  getStoredRedirect,
  getStoredVerifier,
  resolveCallbackState,
} from "@/lib/deriv/oauth";
import { getWsAppId } from "@/lib/deriv/config";

export const Route = createFileRoute("/callback")({
  head: () => ({
    meta: [
      { title: "Signing In | elitetrader Pro" },
      { name: "description", content: "Securely connect your Deriv account to elitetrader Pro." },
      { property: "og:title", content: "Signing In | elitetrader Pro" },
      { property: "og:description", content: "Securely connect your Deriv account to elitetrader Pro." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: Callback,
});

function Callback() {
  const navigate = useNavigate();
  const exchange = useServerFn(exchangeCode);
  const [error, setError] = useState<string | null>(null);
  const ran = useRef(false);

  useEffect(() => {
    // Guard against React re-invoking the effect (StrictMode) which would
    // try to exchange the same single-use code twice ("consent verifier has
    // already been used").
    if (ran.current) return;
    ran.current = true;
    let cancelled = false;

    const finish = (token: string) => {
      localStorage.setItem("deriv_api_token", token);
      localStorage.setItem("deriv_app_id", getWsAppId());
      localStorage.setItem("deriv_oauth_autoconnect", "1");
      clearOAuthState();
      navigate({ to: "/" });
    };

    const fail = (message: string) => {
      // Always discard PKCE state on failure so the next attempt generates a
      // fresh verifier/state and a brand-new authorization code.
      clearOAuthState();
      setError(message);
    };

    const run = async () => {
      const params = new URLSearchParams(window.location.search);
      // Strip the one-time code/state from the address bar so a refresh or
      // back-navigation can't replay an already-used authorization code.
      window.history.replaceState({}, "", window.location.pathname);

      if (params.get("error")) {
        fail(params.get("error_description") || params.get("error") || "Login failed");
        return;
      }

      // OAuth 2.0 Authorization-Code + PKCE flow.
      const code = params.get("code");
      const state = params.get("state");
      if (!code) {
        navigate({ to: "/" });
        return;
      }
      // Handles both same-origin logins (opaque state) and cross-origin logins
      // started by another site (state packed as "csrf|codeVerifier").
      if (!resolveCallbackState(state).valid) {
        fail("Security check failed (state mismatch). Please try again.");
        return;
      }
      const verifier = getStoredVerifier();
      if (!verifier) {
        fail("Login session expired. Please try again.");
        return;
      }

      try {
        const result = await exchange({
          data: {
            code,
            codeVerifier: verifier,
            clientId: OAUTH_CLIENT_ID,
            redirectUri: getStoredRedirect(),
          },
        });
        if (cancelled) return;
        if (!result.accessToken) {
          fail(result.error || "Token exchange failed.");
          return;
        }
        // Persist refresh-token + expiry so the session can renew silently.
        if (result.refreshToken) {
          localStorage.setItem("deriv_refresh_token", result.refreshToken);
        }
        if (result.expiresIn) {
          localStorage.setItem(
            "deriv_token_expiry",
            String(Date.now() + result.expiresIn * 1000),
          );
        }
        finish(result.accessToken);
      } catch {
        if (!cancelled) fail("Could not complete login. Please try again.");
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [exchange, navigate]);

  return <MarketConnectionLoader title="Signing you in…" detail="Securely synchronizing your Deriv account." error={error} onBack={() => navigate({ to: "/" })} />;
}