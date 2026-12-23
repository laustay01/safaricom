import { hasExplicitLogout } from '@/utils/logout-sync';
import { getOAuthRedirectUri, storeOAuthRedirectContext } from '@/utils/oauth-redirect-uri';
import { IS_EMBEDDED, requestLoginFromelitetrader } from '../../../../embed/embedded';
import { isStaging } from '../url/helpers';

export const APP_IDS = {
    LOCALHOST: 36300,
    TMP_STAGING: 64584,
    STAGING: 29934,
    STAGING_BE: 29934,
    STAGING_ME: 29934,
    PRODUCTION: 66860,
    PRODUCTION_BE: 66860,  
    PRODUCTION_ME: 66860,
};
export const V2_OAUTH_CLIENT_ID = '34KRib46sPTOulQiIhVHS';

// Site origin (no trailing slash) and the OAuth callback route; must match getOAuthRedirectUri().
export const AUTH_CALLBACK_ROUTE = '/callback';
export const AUTH_REDIRECT_BASE_URL =
    typeof window !== 'undefined' ? window.location.origin : 'https://r8-site-623.pages.dev';
export const AUTH_CALLBACK_URL = `${AUTH_REDIRECT_BASE_URL}${AUTH_CALLBACK_ROUTE}`;

/**
 * OAuth client_id — login + commissions. The client that issued the current session's tokens
 * wins (Deriv rejects a Deriv-App-ID that doesn't match the token); a pending force-relogin id
 * only applies when no session client is recorded.
 */
export const getOAuthClientId = (): string => {
    try {
        const stored = sessionStorage.getItem('oauth_client_id') || localStorage.getItem('oauth_client_id') || '';
        if (stored && stored.trim()) return stored.trim();
    } catch {
        // ignore
    }
    try {
        const pending = localStorage.getItem('pending_force_oauth_client_id');
        if (pending && pending.trim()) return pending.trim();
    } catch {
        // ignore
    }
    try {
        const assigned = localStorage.getItem('assigned_oauth_client_id');
        if (assigned && assigned.trim()) return assigned.trim();
    } catch {
        // ignore
    }
    return V2_OAUTH_CLIENT_ID;
};

/**
 * Optional numeric legacy app_id.
 * Public guest ids (36300 / 129219) are ignored so the DTrader embed is not attributed to them.
 */
export const getLegacyNumericAppId = (): number | null => {
    try {
        const stored = localStorage.getItem('config.app_id');
        if (stored && /^\d+$/.test(stored) && stored !== '36300' && stored !== '129219') {
            return parseInt(stored, 10);
        }
    } catch {
        // ignore
    }
    return null;
};

export const normalizeDerivWsHttpUrlToWebSocket = (url: string): string => {
    if (url.startsWith('https://')) return `wss://${url.slice('https://'.length)}`;
    if (url.startsWith('http://')) return `ws://${url.slice('http://'.length)}`;
    return url;
};

export const domain_app_ids = {
    'dbot12.netlify.app': 80491,
    'kingstraders.site': 85821,
    'www.kingstraders.site': 85821,
    'wallacetraders.site': 86003,
    'www.wallacetraders.site': 86003,
    'legoo.site': 85150,
    'www.legoo.site': 85150,
    'dbotprinters.site': 86059,
    'www.dbotprinters.site': 86059,
    'www.kenyanhennessy.site': 97088,
    'kenyanhennessy.site': 97088,
    'masterhunter.site': 96223,
    'developmentviewport.netlify.app': 97311,
    'www.developmentviewport.netlify.app': 97311,
    'qtropwinninghub.vercel.app': 107823,
    'www.qtropwinninghub.vercel.app': 107823,
    'qtropwinnershub.site': 107823,
    'www.qtropwinnershub.site': 107823,
    'smarttradex.site': 107823,
    'www.smarttradex.site': 107823,
    'kenyanprince.netlify.app': 66860,
};

export const getCurrentProductionDomain = () => {
    // If it's staging, return null to use staging app ID
    if (/^staging\./.test(window.location.hostname)) {
        return null;
    }

    // Check if domain is explicitly configured
    const exactMatch = Object.keys(domain_app_ids).find(domain => window.location.hostname === domain);
    if (exactMatch) {
        return exactMatch;
    }

    // For any other production domain, return the hostname to use production app ID
    return window.location.hostname;
};

export const isProduction = () => {
    const all_domains = Object.keys(domain_app_ids).map(domain => `(www\\.)?${domain.replace('.', '\\.')}`);
    return new RegExp(`^(${all_domains.join('|')})$`, 'i').test(window.location.hostname);
};

export const isTestLink = () => {
    return (
        window.location.origin?.includes('.binary.sx') ||
        window.location.origin?.includes('bot-65f.pages.dev') ||
        isLocal()
    );
};

export const isLocal = () => /localhost(:\d+)?$/i.test(window.location.hostname);

const getDefaultServerURL = () => {
    const server = 'ws';
    const server_url = `${server}.derivws.com`;

    return server_url;
};

export const getDefaultAppIdAndUrl = () => {
    const server_url = getDefaultServerURL();

    if (isTestLink()) {
        return { app_id: APP_IDS.LOCALHOST, server_url };
    }

    const current_domain = getCurrentProductionDomain() ?? '';
    const app_id = domain_app_ids[current_domain as keyof typeof domain_app_ids] ?? APP_IDS.PRODUCTION;

    return { app_id, server_url };
};

const DEFAULT_APP_ID = 66860;

const persistAppId = (app_id: number) => {
    window.localStorage.setItem('config.app_id', app_id.toString());
    return app_id;
};

/**
 * No-op function for backward compatibility - app ID no longer switches
 */
export const switchAppIdAfterTrade = () => {
    // App ID switching is disabled - always use legacy app ID from config
    return null;
};

// Force update app ID in localStorage on app initialization
export const forceUpdateAppId = () => {
    if (!isStaging() && !isTestLink()) {
        return persistAppId(resolveLegacyAppIdForCurrentRuntime());
    }
    return persistAppId(DEFAULT_APP_ID);
};

export const getAppId = () => {
    let app_id: number;

    if (isStaging()) {
        app_id = APP_IDS.STAGING;
    } else if (isTestLink()) {
        app_id = APP_IDS.LOCALHOST;
    } else {
        app_id = resolveLegacyAppIdForCurrentRuntime();
    }

    return persistAppId(app_id);
};

export const getSocketURL = () => {
    const local_storage_server_url = window.localStorage.getItem('config.server_url');
    if (local_storage_server_url) return local_storage_server_url;

    const server_url = getDefaultServerURL();

    return server_url;
};

export const checkAndSetEndpointFromUrl = () => {
    if (isTestLink()) {
        const url_params = new URLSearchParams(location.search.slice(1));

        if (url_params.has('qa_server') && url_params.has('app_id')) {
            const qa_server = url_params.get('qa_server') || '';
            const app_id = url_params.get('app_id') || '';

            url_params.delete('qa_server');
            url_params.delete('app_id');

            if (/^(^(www\.)?qa[0-9]{1,4}\.deriv.dev|(.*)\.derivws\.com)$/.test(qa_server) && /^[0-9]+$/.test(app_id)) {
                localStorage.setItem('config.app_id', app_id);
                localStorage.setItem('config.server_url', qa_server.replace(/"/g, ''));
            }

            const params = url_params.toString();
            const hash = location.hash;

            location.href = `${location.protocol}//${location.hostname}${location.pathname}${
                params ? `?${params}` : ''
            }${hash || ''}`;

            return true;
        }
    }

    return false;
};

export const getDebugServiceWorker = () => {
    const debug_service_worker_flag = window.localStorage.getItem('debug_service_worker');
    if (debug_service_worker_flag) return !!parseInt(debug_service_worker_flag);

    return false;
};

const OAUTH_CODE_VERIFIER_KEY = 'oauth_code_verifier';
const OAUTH_CODE_VERIFIER_TIMESTAMP_KEY = 'oauth_code_verifier_timestamp';
const OAUTH_CSRF_STATE_KEY = 'oauth_csrf_state';
const OAUTH_CSRF_STATE_TIMESTAMP_KEY = 'oauth_csrf_state_timestamp';
const OAUTH_EXPIRY_MS = 10 * 60 * 1000;
const LEGACY_APP_ID = 66860;
const LEGACY_APP_IDS = [LEGACY_APP_ID] as const;
const LEGACY_LAST_USED_APP_ID_KEY = 'legacy_last_used_app_id';
let runtime_selected_legacy_app_id: (typeof LEGACY_APP_IDS)[number] | null = null;

const base64UrlEncode = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes))
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');

const createRandomString = (length = 64) => {
    const random = new Uint8Array(length);
    crypto.getRandomValues(random);
    return base64UrlEncode(random).slice(0, length);
};

const generateCodeChallenge = async (codeVerifier: string) => {
    const encoder = new TextEncoder();
    const hashBuffer = await crypto.subtle.digest('SHA-256', encoder.encode(codeVerifier));
    return base64UrlEncode(new Uint8Array(hashBuffer));
};


const resolveLegacyAppIdForCurrentRuntime = (): (typeof LEGACY_APP_IDS)[number] => {
    if (runtime_selected_legacy_app_id) return runtime_selected_legacy_app_id;

    // Always use the single fixed legacy app ID — no alternating.
    localStorage.setItem(LEGACY_LAST_USED_APP_ID_KEY, LEGACY_APP_ID.toString());
    runtime_selected_legacy_app_id = LEGACY_APP_ID;
    return LEGACY_APP_ID;
};

export const getLegacyLoginLinks = () => {
    const base = `${window.location.origin}${window.location.pathname}`;
    return {
        app_66860: `${base}?legacy_app_id=66860`,
    };
};

const OAUTH_CSRF_TOKEN_KEY = 'oauth_csrf_token';
const OAUTH_CSRF_TOKEN_TIMESTAMP_KEY = 'oauth_csrf_token_timestamp';

/**
 * PKCE values live in this tab's sessionStorage, as Deriv recommends. A copy goes to localStorage
 * only so a callback that opens in a new tab (e.g. sign-up email verification) can still finish.
 * The tab's own value is always read first: localStorage is shared, and a login or silent re-login
 * started in another tab overwrites it, which used to fail this tab's state check / code exchange.
 */
const storePkceValue = (key: string, timestampKey: string, value: string): void => {
    const now = Date.now().toString();
    sessionStorage.setItem(key, value);
    sessionStorage.setItem(timestampKey, now);
    localStorage.setItem(key, value);
    localStorage.setItem(timestampKey, now);
};

const readPkceValue = (key: string, timestampKey: string): string | null => {
    const storage = sessionStorage.getItem(key) ? sessionStorage : localStorage;
    const value = storage.getItem(key);
    const timestamp = parseInt(storage.getItem(timestampKey) || '', 10);
    if (!value || !Number.isFinite(timestamp)) return null;
    if (Date.now() - timestamp > OAUTH_EXPIRY_MS) {
        clearPkceValue(key, timestampKey);
        return null;
    }
    return value;
};

const clearPkceValue = (key: string, timestampKey: string): void => {
    sessionStorage.removeItem(key);
    sessionStorage.removeItem(timestampKey);
    localStorage.removeItem(key);
    localStorage.removeItem(timestampKey);
};

export const clearOAuthState = () => {
    clearPkceValue(OAUTH_CSRF_STATE_KEY, OAUTH_CSRF_STATE_TIMESTAMP_KEY);
    clearPkceValue(OAUTH_CSRF_TOKEN_KEY, OAUTH_CSRF_TOKEN_TIMESTAMP_KEY);
};

export const validateCSRFToken = (token: string): boolean => {
    const storedToken = readPkceValue(OAUTH_CSRF_TOKEN_KEY, OAUTH_CSRF_TOKEN_TIMESTAMP_KEY);
    return Boolean(token) && storedToken === token;
};

export const clearCSRFToken = (): void => clearPkceValue(OAUTH_CSRF_TOKEN_KEY, OAUTH_CSRF_TOKEN_TIMESTAMP_KEY);

export const getCodeVerifier = (): string | null =>
    readPkceValue(OAUTH_CODE_VERIFIER_KEY, OAUTH_CODE_VERIFIER_TIMESTAMP_KEY);

export const clearCodeVerifier = (): void => clearPkceValue(OAUTH_CODE_VERIFIER_KEY, OAUTH_CODE_VERIFIER_TIMESTAMP_KEY);

export const generateOAuthURL = async (prompt?: string) => {
    // Embedded in elitetrader every login path ends here (log-in buttons, silent re-login,
    // token-expiry handlers). This frame can't show Deriv's login, and navigating away
    // would break or replace elitetrader's page, so hand the login to elitetrader instead.
    if (IS_EMBEDDED) {
        requestLoginFromelitetrader();
        throw new Error('Embedded in elitetrader: login is handled by elitetrader');
    }
    const authBase = isStaging() ? 'https://staging-auth.deriv.com/oauth2/' : 'https://auth.deriv.com/oauth2/';
    const clientId = V2_OAUTH_CLIENT_ID;
    const csrfToken = createRandomString(43);
    const codeVerifier = createRandomString(43);
    const codeChallenge = await generateCodeChallenge(codeVerifier);
    const redirectUrl = getOAuthRedirectUri();

    storePkceValue(OAUTH_CSRF_TOKEN_KEY, OAUTH_CSRF_TOKEN_TIMESTAMP_KEY, csrfToken);
    storePkceValue(OAUTH_CODE_VERIFIER_KEY, OAUTH_CODE_VERIFIER_TIMESTAMP_KEY, codeVerifier);
    storeOAuthRedirectContext(redirectUrl, clientId);

    let oauthUrl = `${authBase}auth?scope=trade&response_type=code&client_id=${clientId}&redirect_uri=${encodeURIComponent(redirectUrl)}&state=${csrfToken}&code_challenge=${codeChallenge}&code_challenge_method=S256`;

    const legacyAppId = getLegacyNumericAppId();
    if (legacyAppId != null) {
        oauthUrl += `&app_id=${legacyAppId}`;
    }
    // After an explicit logout, make Deriv show the sign-in form even if its own session is
    // still active, so the next person on a shared computer can't walk into the account
    const effective_prompt = prompt || (hasExplicitLogout() ? 'login' : undefined);
    if (effective_prompt) {
        oauthUrl += `&prompt=${encodeURIComponent(effective_prompt)}`;
    }
    return oauthUrl;
};
