import { clearCodeVerifier, getCodeVerifier, V2_OAUTH_CLIENT_ID } from '@/components/shared/utils/config/config';
import { isStaging } from '@/components/shared/utils/url/helpers';
import {
    getStoredOAuthClientId,
    getStoredOAuthRedirectUri,
    OAUTH_REQUESTED_ACCOUNT_KEY,
} from '@/utils/oauth-redirect-uri';
import Cookies from 'js-cookie';
import { clearExplicitLogout, hasExplicitLogout } from '@/utils/logout-sync';
import { isSilentReloginPending, markFreshLogin } from '@/utils/silent-relogin';
import {
    getDemoAccountIdForSpecialROT,
    setSpecialRotTradeAccountId,
    SPECIAL_ROT_TRADE_ACCOUNT_KEY,
} from '@/utils/special-accounts-config';

type TokenExchangeResponse = {
    access_token?: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
};

export class OAuthTokenExchangeService {
    private static persistAuthInfo(authInfo: {
        access_token: string;
        refresh_token?: string | null;
        token_type?: string;
        expires_in?: number;
        expires_at?: number;
    }): void {
        const serialized = JSON.stringify(authInfo);
        sessionStorage.setItem('auth_info', serialized);
        localStorage.setItem('auth_info', serialized);
    }

    static getAuthInfo(): {
        access_token?: string;
        refresh_token?: string | null;
        expires_at?: number;
        expires_in?: number;
    } | null {
        try {
            // localStorage is the source of truth: every write goes to both storages, it holds the
            // newest tokens (another tab may have refreshed them), and logout removes it. A copy
            // left only in this tab's sessionStorage means the user logged out in another tab —
            // drop it rather than use it (or write it back and undo that logout).
            const raw = localStorage.getItem('auth_info');
            if (!raw) {
                sessionStorage.removeItem('auth_info');
                return null;
            }
            if (sessionStorage.getItem('auth_info') !== raw) sessionStorage.setItem('auth_info', raw);
            const authMode = localStorage.getItem('auth_mode');
            if (authMode && !sessionStorage.getItem('auth_mode')) {
                sessionStorage.setItem('auth_mode', authMode);
            }
            const parsed = JSON.parse(raw) as {
                access_token?: string;
                refresh_token?: string | null;
                expires_at?: number;
                expires_in?: number;
            };
            // Looks expired with no way to renew. Don't delete it: expires_at is only our estimate
            // from expires_in, and the server may still accept the token. Restore asks the server
            // (see api-base), and a real rejection there is what ends the session.
            if (parsed.expires_at && Date.now() >= parsed.expires_at && !parsed.refresh_token) return null;
            return parsed;
        } catch {
            return null;
        }
    }

    static isAuthenticated(): boolean {
        return Boolean(this.getAccessToken());
    }

    /**
     * True when an access token is saved, whatever its estimated expiry. Use this to decide
     * whether a session restore should be attempted: expires_at is only our estimate, and the
     * server (not this check) decides whether the token still works.
     */
    static hasStoredAccessToken(): boolean {
        try {
            // localStorage only: a sessionStorage-only copy is a session logged out in another tab
            const raw = localStorage.getItem('auth_info');
            return !!(raw && (JSON.parse(raw) as { access_token?: string })?.access_token);
        } catch {
            return false;
        }
    }

    static getAccessToken(): string | null {
        const authInfo = this.getAuthInfo();
        return authInfo?.access_token || null;
    }
    private static hydrateV2AccountsStorage(
        accounts: Array<{ account_id: string; currency: string; account_type: 'demo' | 'real' }>
    ) {
        if (!accounts?.length) return;

        // Keep legacy-compatible keys populated so existing auth checks treat v2 users as logged in.
        const accountsList: Record<string, string> = {};
        const clientAccounts: Record<string, { loginid: string; token: string; currency: string }> = {};

        accounts.forEach(account => {
            const loginid = account.account_id;
            accountsList[loginid] = accountsList[loginid] || '';
            clientAccounts[loginid] = {
                loginid,
                token: '',
                currency: account.currency || 'USD',
            };
        });

        localStorage.setItem('accountsList', JSON.stringify(accountsList));
        localStorage.setItem('clientAccounts', JSON.stringify(clientAccounts));
    }

    private static refresh_in_flight: Promise<string | null> | null = null;

    /**
     * Renew the V2 access_token using the stored refresh_token.
     * Resolves to the new access_token, or null when the login is definitely over (no refresh
     * token, or the auth server rejected it) — the caller should then treat the session as dead.
     * Rejects on network / 5xx errors: the login may still be fine, so the caller should retry later.
     *
     * Refresh tokens are single-use, so concurrent callers share one request, tabs take turns via
     * a Web Lock, and when the access token we started from has already been replaced (by another
     * tab or an earlier call) the newer one is returned instead of spending the refresh_token again.
     */
    static refreshAccessToken(failed_access_token?: string | null): Promise<string | null> {
        if (!this.refresh_in_flight) {
            const started_from = failed_access_token ?? this.getAuthInfo()?.access_token ?? null;
            const run = () => this.doRefreshAccessToken(started_from);
            const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
            this.refresh_in_flight = (locks ? locks.request('deriv-oauth-refresh', run) : run()).finally(() => {
                this.refresh_in_flight = null;
            });
        }
        return this.refresh_in_flight;
    }

    private static async doRefreshAccessToken(started_from?: string | null): Promise<string | null> {
        const auth = this.getAuthInfo();
        if (!auth) return null;
        const is_fresh = !auth.expires_at || Date.now() < auth.expires_at;
        if (started_from && auth.access_token && auth.access_token !== started_from && is_fresh) {
            return auth.access_token;
        }
        const refreshToken = auth.refresh_token;
        if (!refreshToken) return null;

        const clientId =
            sessionStorage.getItem('oauth_client_id') || localStorage.getItem('oauth_client_id') || V2_OAUTH_CLIENT_ID;

        const body = new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: clientId,
        });

        const tokenEndpoint = isStaging()
            ? 'https://staging-auth.deriv.com/oauth2/token'
            : 'https://auth.deriv.com/oauth2/token';

        // A network failure throws here and propagates: the login may still be valid
        const response = await fetch(tokenEndpoint, {
            method: 'POST',
            credentials: 'include',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: body.toString(),
        });

        if (!response.ok) {
            // 400/401 means the auth server rejected the refresh_token (expired or revoked)
            if (response.status === 400 || response.status === 401) {
                // Another tab may have spent this refresh_token and stored a newer one meanwhile
                const latest = this.getAuthInfo();
                if (latest?.refresh_token && latest.refresh_token !== refreshToken && latest.access_token) {
                    return latest.access_token;
                }
                // Not wiped here: the caller tries a silent re-login, which either replaces these
                // tokens or confirms the user signed out at Deriv (and only then clears them).
                return null;
            }
            // 5xx / 429: temporary, keep the tokens for a later retry
            throw new Error(`Token refresh failed with status ${response.status}`);
        }

        let payload: TokenExchangeResponse;
        try {
            payload = (await response.json()) as TokenExchangeResponse;
        } catch {
            throw new Error('Token refresh returned an unreadable response');
        }
        if (!payload.access_token) return null;

        // The user logged out (here or in another tab) while this refresh was in flight: saving
        // the new tokens now would silently log them back in everywhere.
        if (!localStorage.getItem('auth_info') || hasExplicitLogout()) return null;

        this.persistAuthInfo({
            access_token: payload.access_token,
            refresh_token: payload.refresh_token || refreshToken,
            token_type: payload.token_type || 'bearer',
            expires_in: payload.expires_in || 3600,
            expires_at: Date.now() + (payload.expires_in || 3600) * 1000,
        });

        return payload.access_token;
    }

    static async exchangeCodeForToken(code: string): Promise<TokenExchangeResponse> {
        try {
            // Prefer sessionStorage (written there by generateOAuthURL); fall back to localStorage.
            const clientId = getStoredOAuthClientId(V2_OAUTH_CLIENT_ID);
            const redirectUri = getStoredOAuthRedirectUri();
            const codeVerifier = getCodeVerifier();
            if (!codeVerifier) {
                return {
                    error: 'invalid_request',
                    error_description:
                        'PKCE code verifier not found or expired. Please restart the authentication flow.',
                };
            }

            const body = new URLSearchParams({
                grant_type: 'authorization_code',
                code,
                client_id: clientId,
                redirect_uri: redirectUri,
                ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
            });

            const tokenEndpoint = isStaging()
                ? 'https://staging-auth.deriv.com/oauth2/token'
                : 'https://auth.deriv.com/oauth2/token';

            const response = await fetch(tokenEndpoint, {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                },
                body: body.toString(),
            });

            const payload = (await response.json()) as TokenExchangeResponse;

            if (payload.access_token) {
                // Mark v2 session immediately so layout/auth guards don't loop
                // while account bootstrap is still in progress.
                sessionStorage.setItem('auth_mode', 'v2');
                localStorage.setItem('auth_mode', 'v2');

                // Do NOT store OAuth access token in legacy authToken key.
                // Legacy websocket authorize() expects account token, not OAuth bearer token.
                localStorage.removeItem('authToken');
                const hostname = window.location.hostname;
                const cookieOptions = {
                    expires: 30,
                    path: '/',
                    secure: window.location.protocol === 'https:',
                };
                Cookies.set('logged_state', 'true', cookieOptions);
                // Don't set domain=.pages.dev — browsers reject the public suffix and the consent/login cookie never sticks.
                if (!hostname.endsWith('.pages.dev') && hostname.includes('.')) {
                    const cookieDomain = hostname.split('.').slice(-2).join('.');
                    Cookies.set('logged_state', 'true', { ...cookieOptions, domain: cookieDomain });
                }

                this.persistAuthInfo({
                    access_token: payload.access_token,
                    refresh_token: payload.refresh_token || null,
                    token_type: payload.token_type || 'bearer',
                    expires_in: payload.expires_in || 3600,
                    expires_at: Date.now() + (payload.expires_in || 3600) * 1000,
                });
                // A new login ends the "logged out on purpose" state (silent re-login, prompt=login)
                clearExplicitLogout();
                // If this session dies within minutes, show why instead of re-logging in (see trySilentRelogin)
                markFreshLogin();
                const access_token = payload.access_token;
                const previous_loginid = localStorage.getItem('active_loginid');
                const previous_rot = localStorage.getItem('show_as_rot');
                const is_silent_relogin = isSilentReloginPending();
                const requested_account = sessionStorage.getItem(OAUTH_REQUESTED_ACCOUNT_KEY);
                localStorage.removeItem('show_as_rot');
                localStorage.removeItem('show_as_cr');
                try {
                    const { DerivWSAccountsService } = await import('./derivws-accounts.service');
                    // Ask for the previously used account's socket alongside the account list (saves a
                    // round trip); it's only used if that account turns out to belong to this login.
                    const early_otp = previous_loginid
                        ? DerivWSAccountsService.fetchOTPWebSocketURL(access_token, previous_loginid).catch(() => null)
                        : Promise.resolve(null);
                    const accounts = await DerivWSAccountsService.fetchAccountsList(access_token);
                    this.hydrateV2AccountsStorage(accounts);

                    // Same person logging in again (e.g. a silent re-login): stay on their account
                    // instead of jumping to whichever account Deriv lists first.
                    const kept_account = previous_loginid
                        ? accounts.find(account => account.account_id === previous_loginid)
                        : undefined;
                    const requested = requested_account?.toLowerCase() === 'demo'
                        ? accounts.find(account => account.account_type === 'demo')
                        : accounts.find(
                              account =>
                                  account.account_type === 'real' &&
                                  account.currency?.toUpperCase() === requested_account?.toUpperCase()
                          );
                    const chosen = requested ?? kept_account ?? accounts[0];

                    // Keep the special ROT display through a silent re-login, but only when its linked
                    // demo account belongs to this login (so it can't leak to a different user).
                    const rot_demo_id = previous_rot ? getDemoAccountIdForSpecialROT(previous_rot) : null;
                    if (is_silent_relogin && previous_rot && rot_demo_id && accounts.some(a => a.account_id === rot_demo_id)) {
                        localStorage.setItem('show_as_rot', previous_rot);
                        localStorage.setItem('show_as_cr', previous_rot);
                    }

                    if (chosen?.account_id) {
                        localStorage.setItem('active_loginid', chosen.account_id);
                        localStorage.setItem(
                            'account_type',
                            chosen.account_type === 'demo' ? 'demo' : 'real'
                        );
                        if (chosen.account_type === 'real') {
                            setSpecialRotTradeAccountId(chosen.account_id);
                        } else {
                            localStorage.removeItem(SPECIAL_ROT_TRADE_ACCOUNT_KEY);
                        }
                        sessionStorage.removeItem('v2_ws_url');
                        sessionStorage.removeItem('v2_otp_url');
                        sessionStorage.removeItem('v2_otp_account_id');
                        const wsUrl =
                            (kept_account?.account_id === chosen.account_id ? await early_otp : null) ||
                            (await DerivWSAccountsService.fetchOTPWebSocketURL(access_token, chosen.account_id));

                        sessionStorage.setItem('auth_mode', 'v2');
                        localStorage.setItem('auth_mode', 'v2');
                        sessionStorage.setItem('v2_ws_url', wsUrl);
                        sessionStorage.setItem('v2_otp_url', wsUrl);
                        sessionStorage.setItem('v2_otp_account_id', chosen.account_id);
                        localStorage.setItem('active_loginid', chosen.account_id);
                    }
                } catch (innerError) {
                    // Do not block sign-in if DerivWS bootstrap endpoints are unavailable.
                    // App can still complete login and recover account data on the next app init cycle.
                    sessionStorage.removeItem('v2_ws_url');
                    sessionStorage.setItem(
                        'v2_bootstrap_error',
                        (innerError as Error)?.message || 'Failed to initialize V2 trading session'
                    );
                }
            }

            // generateOAuthURL writes the verifier to both storages; clear both once it has been used.
            clearCodeVerifier();
            sessionStorage.removeItem(OAUTH_REQUESTED_ACCOUNT_KEY);
            // oauth_client_id is kept: it records which client issued these tokens, and token
            // refresh plus the Deriv-App-ID header (in every tab) must use that same client.
            localStorage.removeItem('oauth_redirect_uri');
            return payload;
        } catch (error) {
            return {
                error: 'network_error',
                error_description: (error as Error)?.message || 'Token exchange failed',
            };
        }
    }
}

export default OAuthTokenExchangeService;
