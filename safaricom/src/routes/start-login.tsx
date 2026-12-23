import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { buildOAuthUrl } from "@/lib/deriv/oauth";
import { MarketConnectionLoader } from "@/components/trading/MarketConnectionLoader";

export const Route = createFileRoute("/start-login")({
  head: () => ({
    meta: [
      { title: "Connecting to Deriv | elitetrader Pro" },
      { name: "description", content: "Securely continue to Deriv authentication for elitetrader Pro." },
      { property: "og:title", content: "Connecting to Deriv | elitetrader Pro" },
      { property: "og:description", content: "Securely continue to Deriv authentication for elitetrader Pro." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: StartLogin,
});

/**
 * Entry point external sites can link to so a visitor lands straight in the
 * Deriv OAuth flow instead of having to click Login again.
 *
 * It generates the PKCE code_verifier / code_challenge + state on THIS origin,
 * stores them, then redirects the browser to auth.deriv.com. Deriv returns to
 * `/callback`, where the normal exchange completes.
 *
 * Query params (all optional):
 *   ?prompt=registration  — open the Deriv sign-up screen instead of login
 *   ?signup=1             — alias for the registration prompt
 */
function StartLogin() {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const signup =
      params.get("prompt") === "registration" || params.get("signup") === "1";

    buildOAuthUrl({ signup })
      .then((url) => {
        window.location.replace(url);
      })
      .catch(() => {
        setError("Could not start the Deriv login. Please try again.");
      });
  }, []);

  return <MarketConnectionLoader variant="launch" title="Connecting to Deriv…" detail="Redirecting you to the secure Deriv login." error={error} />;
}