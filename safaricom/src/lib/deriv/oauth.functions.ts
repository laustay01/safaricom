import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { OAUTH_TOKEN_URL } from "@/lib/deriv/config";

interface TokenResult {
  accessToken: string | null;
  refreshToken: string | null;
  /** Lifetime of the access token in seconds. */
  expiresIn: number | null;
  error: string | null;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

/**
 * Exchanges a PKCE authorization code for an access token, server-side.
 * Runs in the worker runtime so the exchange never touches the browser CORS
 * boundary and the access token is returned only to the calling session.
 */
export const exchangeCode = createServerFn({ method: "POST" })
  .validator(
    z.object({
      code: z.string().min(1).max(2048),
      codeVerifier: z.string().min(1).max(256),
      clientId: z.string().min(1).max(128),
      redirectUri: z.string().url().max(2048),
    }),
  )
  .handler(async ({ data }): Promise<TokenResult> => {
    try {
      const body = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: data.clientId,
        code: data.code,
        code_verifier: data.codeVerifier,
        redirect_uri: data.redirectUri,
      });

      const res = await fetch(OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      const json = (await res.json().catch(() => null)) as TokenResponse | null;

      if (!res.ok || !json?.access_token) {
        return {
          accessToken: null,
          refreshToken: null,
          expiresIn: null,
          error:
            json?.error_description ||
            json?.error ||
            `Token exchange failed (${res.status})`,
        };
      }

      return {
        accessToken: json.access_token,
        refreshToken: json.refresh_token ?? null,
        expiresIn: json.expires_in ?? null,
        error: null,
      };
    } catch (err) {
      console.error("OAuth token exchange failed:", err);
      return {
        accessToken: null,
        refreshToken: null,
        expiresIn: null,
        error: "Could not reach Deriv token endpoint",
      };
    }
  });

/**
 * Silently exchanges a refresh token for a fresh access token (OAuth2 refresh
 * grant). Runs server-side so the refresh token never crosses the browser CORS
 * boundary. Ory rotates refresh tokens, so the caller must persist the newly
 * returned `refreshToken` for the next cycle.
 */
export const refreshAccessToken = createServerFn({ method: "POST" })
  .validator(
    z.object({
      refreshToken: z.string().min(1).max(4096),
      clientId: z.string().min(1).max(128),
    }),
  )
  .handler(async ({ data }): Promise<TokenResult> => {
    try {
      const body = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: data.clientId,
        refresh_token: data.refreshToken,
      });

      const res = await fetch(OAUTH_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      const json = (await res.json().catch(() => null)) as TokenResponse | null;

      if (!res.ok || !json?.access_token) {
        return {
          accessToken: null,
          refreshToken: null,
          expiresIn: null,
          error:
            json?.error_description ||
            json?.error ||
            `Token refresh failed (${res.status})`,
        };
      }

      return {
        accessToken: json.access_token,
        // Reuse the existing refresh token when the server doesn't rotate it.
        refreshToken: json.refresh_token ?? data.refreshToken,
        expiresIn: json.expires_in ?? null,
        error: null,
      };
    } catch (err) {
      console.error("OAuth token refresh failed:", err);
      return {
        accessToken: null,
        refreshToken: null,
        expiresIn: null,
        error: "Could not reach Deriv token endpoint",
      };
    }
  });