// Central Deriv / app configuration.
// App IDs, OAuth client IDs, LiveChat, and redirect URLs live here so the
// whole app references a single source of truth.

export const livechat_license_id = 12049137;
export const livechat_client_id = "66aa088aad5a414484c1fd1fa8a5ace7";

export const AUTH_REDIRECT_BASE_URL = "https://www.elitetrader.pro";
export const AUTH_CALLBACK_ROUTE = "/callback";
export const AUTH_CALLBACK_URL = `${AUTH_REDIRECT_BASE_URL}${AUTH_CALLBACK_ROUTE}`;

// â”€â”€ Deriv OAuth 2.0 (PKCE) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// `35cOwzMJVqN4ZSKiWAjt3` is a NEW OAuth2 client id, not a numeric legacy app
// id. It only works with the Authorization-Code + PKCE flow (auth.deriv.com)
// and the V2 REST API (api.derivws.com). The `ory_at_â€¦` access tokens it
// issues are NOT accepted by the classic WebSocket `authorize` call.
export const OAUTH_CLIENT_ID = "35cOwzMJVqN4ZSKiWAjt3";
/** OAuth 2.0 authorization endpoint (PKCE). */
export const OAUTH_AUTHORIZE_URL = "https://auth.deriv.com/oauth2/auth";
/** OAuth 2.0 token endpoint (server-side code exchange). */
export const OAUTH_TOKEN_URL = "https://auth.deriv.com/oauth2/token";
/**
 * Permissions requested at login.
 *
 * Only the `trade` scope is requested. Deriv rejects any scope the app is NOT
 * registered with â€” server logs showed `account_manage` and `offline_access`
 * returning `invalid_scope`. No `offline_access` means no refresh token; the
 * session lasts for the access-token lifetime.
 */
export const OAUTH_SCOPE = "trade";
/** V2 REST API base â€” used with the Bearer access token. */
export const V2_API_BASE = "https://api.derivws.com";

// â”€â”€ Public tick stream â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// The live indicator streams public ticks before login. The classic
// WebSocket requires a NUMERIC app id, so we use Deriv's public id (1089)
// purely for unauthenticated tick data. Authenticated balance/trading goes
// through the OTP-minted socket tied to the user's own OAuth app.
export const TICKS_WS_APP_ID = 1089;
/** New Deriv public WebSocket (api.derivws.com). */
export const DERIV_WS_URL = "wss://api.derivws.com/trading/v1/options/ws/public";
/** Legacy endpoint kept only for reference. */
export const LEGACY_DERIV_WS_URL = `wss://ws.derivws.com/websockets/v3?app_id=${TICKS_WS_APP_ID}&l=EN`;

// Back-compat aliases used by older imports.
export const WS_APP_ID = OAUTH_CLIENT_ID;
export const getWsAppId = (): string => OAUTH_CLIENT_ID;
export const APP_ID = OAUTH_CLIENT_ID;
export const getAppId = (): string => OAUTH_CLIENT_ID;

