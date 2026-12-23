// Deriv OAuth 2.0 (PKCE) helpers — client-side.
// Implements the Authorization-Code + PKCE flow described in Deriv's docs:
// generate a code_verifier / code_challenge / state, redirect to
// auth.deriv.com, then exchange the returned code for a token server-side.

import {
  AUTH_CALLBACK_URL,
  OAUTH_AUTHORIZE_URL,
  OAUTH_CLIENT_ID as CLIENT_ID,
  OAUTH_SCOPE,
} from "@/lib/deriv/config";

export const OAUTH_CLIENT_ID = CLIENT_ID;
export const OAUTH_APP_ID = CLIENT_ID;

const VERIFIER_KEY = "pkce_code_verifier";
const STATE_KEY = "oauth_state";
const REDIRECT_KEY = "oauth_redirect_uri";

const VERIFIER_CHARSET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";

const base64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

/** Cryptographically random code_verifier (43–128 chars). */
const randomVerifier = (): string => {
  const array = crypto.getRandomValues(new Uint8Array(64));
  return Array.from(array)
    .map((v) => VERIFIER_CHARSET[v % VERIFIER_CHARSET.length])
    .join("");
};

/** code_challenge = BASE64URL(SHA256(code_verifier)). */
const deriveChallenge = async (verifier: string): Promise<string> => {
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return base64Url(new Uint8Array(hash));
};

const randomState = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/**
 * Build the Deriv OAuth 2.0 authorization URL with PKCE. Stores the
 * code_verifier + state in sessionStorage so the callback can complete the
 * exchange. Pass `{ signup: true }` to show the registration form.
 */
export const buildOAuthUrl = async (
  opts?: { signup?: boolean },
): Promise<string> => {
  const verifier = randomVerifier();
  const challenge = await deriveChallenge(verifier);
  const state = randomState();

  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(STATE_KEY, state);
  sessionStorage.setItem(REDIRECT_KEY, AUTH_CALLBACK_URL);

  const params = new URLSearchParams({
    response_type: "code",
    client_id: CLIENT_ID,
    redirect_uri: AUTH_CALLBACK_URL,
    scope: OAUTH_SCOPE,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  if (opts?.signup) params.set("prompt", "registration");

  return `${OAUTH_AUTHORIZE_URL}?${params.toString()}`;
};

/** Confirm the returned state matches the one we stored (CSRF protection). */
export const validateState = (state: string | null): boolean =>
  !!state && sessionStorage.getItem(STATE_KEY) === state;

/**
 * Resolve the callback `state` parameter for both same-origin and cross-origin
 * logins.
 *
 * A login started on THIS origin stores its code_verifier in sessionStorage and
 * sends an opaque random `state`, validated against the stored value.
 *
 * A login started on ANOTHER site (e.g. a legacy front-end that links straight
 * to Deriv) cannot write to this origin's storage, so it packs the verifier
 * into the state as `"<csrf>|<codeVerifier>"`. We detect that format, persist
 * the verifier locally so the exchange can use it, and treat the state as valid
 * (the verifier itself is the PKCE secret protecting the exchange).
 */
export const resolveCallbackState = (
  state: string | null,
): { valid: boolean; isCrossOrigin: boolean } => {
  if (!state) return { valid: false, isCrossOrigin: false };

  const sep = state.indexOf("|");
  if (sep === -1) {
    return { valid: validateState(state), isCrossOrigin: false };
  }

  const verifier = state.slice(sep + 1);
  if (!verifier) return { valid: false, isCrossOrigin: true };

  sessionStorage.setItem(VERIFIER_KEY, verifier);
  sessionStorage.setItem(REDIRECT_KEY, AUTH_CALLBACK_URL);
  return { valid: true, isCrossOrigin: true };
};

export const getStoredVerifier = (): string =>
  sessionStorage.getItem(VERIFIER_KEY) || "";

export const getStoredRedirect = (): string =>
  sessionStorage.getItem(REDIRECT_KEY) || AUTH_CALLBACK_URL;

/** Clear PKCE state after a successful exchange or on failure. */
export const clearOAuthState = (): void => {
  sessionStorage.removeItem(VERIFIER_KEY);
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(REDIRECT_KEY);
};