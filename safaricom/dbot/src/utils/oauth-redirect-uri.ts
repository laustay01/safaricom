/**
 * OAuth redirect_uri must match Deriv "Redirect URLs" exactly.
 * This site always uses the current origin plus /callback, same as dbotspace.
 */
export const OAUTH_REDIRECT_URI_KEY = 'oauth_redirect_uri';
export const OAUTH_CLIENT_ID_KEY = 'oauth_client_id';
export const OAUTH_REQUESTED_ACCOUNT_KEY = 'oauth_requested_account';
export const OAUTH_RETURN_PATH_KEY = 'oauth_return_path';

const normalizeRedirectUri = (uri: string): string => uri.replace(/\/$/, '');

// Storage can be missing (SSR/Node) or throw (private mode, blocked site data).
const safeGet = (storage: 'sessionStorage' | 'localStorage', key: string): string | null => {
    try {
        if (typeof window === 'undefined') return null;
        return window[storage].getItem(key);
    } catch {
        return null;
    }
};

const safeSet = (storage: 'sessionStorage' | 'localStorage', key: string, value: string): void => {
    try {
        if (typeof window === 'undefined') return;
        window[storage].setItem(key, value);
    } catch {
        // ignore unavailable storage
    }
};

export const getOAuthRedirectUri = (): string => {
    if (typeof window !== 'undefined') {
        return `${window.location.origin}/callback`;
    }
    return 'https://r8-site-623.pages.dev/callback';
};

export const storeOAuthRedirectContext = (redirectUri: string, clientId?: string): void => {
    const redirect = normalizeRedirectUri(redirectUri);
    safeSet('sessionStorage', OAUTH_REDIRECT_URI_KEY, redirect);
    safeSet('localStorage', OAUTH_REDIRECT_URI_KEY, redirect);
    if (clientId) {
        safeSet('sessionStorage', OAUTH_CLIENT_ID_KEY, clientId);
        safeSet('localStorage', OAUTH_CLIENT_ID_KEY, clientId);
    }
};

// Always derived from the current origin so a stale stored value can't cause a redirect_uri mismatch.
export const getStoredOAuthRedirectUri = (): string => normalizeRedirectUri(getOAuthRedirectUri());

export const getStoredOAuthClientId = (fallback: string): string =>
    safeGet('sessionStorage', OAUTH_CLIENT_ID_KEY) || safeGet('localStorage', OAUTH_CLIENT_ID_KEY) || fallback;
