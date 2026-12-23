/**
 * The parts of logging out that reach beyond this tab: other open tabs, Deriv's auth server,
 * and the next login on this device.
 */
import { isStaging } from '@/components/shared/utils/url/helpers';

// Set by an explicit logout, cleared by the next successful login. While set:
// - silent re-login is off (it would sign the user straight back in), and
// - the next interactive login asks Deriv to show the sign-in form (prompt=login), so on a
//   shared computer "Log out" really means the next person can't walk into the account.
const EXPLICIT_LOGOUT_KEY = 'explicit_logout_at';
// Written on logout only to fire a `storage` event in the other tabs of this origin
const LOGOUT_BROADCAST_KEY = 'logout_broadcast';

export const markExplicitLogout = (): void => {
    try {
        localStorage.setItem(EXPLICIT_LOGOUT_KEY, String(Date.now()));
    } catch {
        // ignore unavailable storage
    }
};

export const hasExplicitLogout = (): boolean => {
    try {
        return !!localStorage.getItem(EXPLICIT_LOGOUT_KEY);
    } catch {
        return false;
    }
};

export const clearExplicitLogout = (): void => {
    try {
        localStorage.removeItem(EXPLICIT_LOGOUT_KEY);
    } catch {
        // ignore
    }
};

/** Tell every other open tab to drop its copy of the session. */
export const broadcastLogout = (): void => {
    try {
        localStorage.setItem(LOGOUT_BROADCAST_KEY, String(Date.now()));
    } catch {
        // ignore
    }
};

/**
 * Runs `onLogout` when another tab logs out. Each tab keeps its own sessionStorage copy of the
 * session and its own authorized socket, so without this a tab stays logged in (and can even
 * write the login back) after the user logged out elsewhere.
 */
export const listenForLogoutInOtherTabs = (onLogout: () => void): (() => void) => {
    const onStorage = (event: StorageEvent) => {
        if (event.key === LOGOUT_BROADCAST_KEY && event.newValue) onLogout();
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
};

type TStoredAuth = { access_token?: string; refresh_token?: string | null };

/** The saved OAuth tokens, read straight from storage (call before logout clears them). */
export const readStoredOAuthTokens = (): TStoredAuth | null => {
    try {
        const raw = localStorage.getItem('auth_info') || sessionStorage.getItem('auth_info');
        return raw ? (JSON.parse(raw) as TStoredAuth) : null;
    } catch {
        return null;
    }
};

/**
 * Ask Deriv's auth server to revoke the tokens, so a copy left anywhere (another tab, a
 * backup, an extension) stops working now instead of at expiry. Best effort: it uses the
 * standard OAuth revocation endpoint, keeps running while the page navigates away, and any
 * failure is ignored — the local logout has already happened.
 */
export const revokeOAuthTokens = (tokens: TStoredAuth | null, client_id: string): void => {
    if (!tokens) return;
    const endpoint = isStaging() ? 'https://staging-auth.deriv.com/oauth2/revoke' : 'https://auth.deriv.com/oauth2/revoke';
    // Refresh token first: revoking it also invalidates the access tokens issued from it
    const to_revoke = [
        tokens.refresh_token ? { token: tokens.refresh_token, hint: 'refresh_token' } : null,
        tokens.access_token ? { token: tokens.access_token, hint: 'access_token' } : null,
    ].filter(Boolean) as { token: string; hint: string }[];

    to_revoke.forEach(({ token, hint }) => {
        try {
            void fetch(endpoint, {
                method: 'POST',
                keepalive: true,
                credentials: 'include',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({ token, token_type_hint: hint, client_id }).toString(),
            }).catch(() => undefined);
        } catch {
            // ignore
        }
    });
};
