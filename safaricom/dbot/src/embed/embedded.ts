/**
 * elitetrader embedded mode.
 *
 * This copy of the bot builder is built into elitetrader's `public/dbot/` and
 * shown inside elitetrader's "Deriv Bot" tab, on the same origin. It never logs
 * in by itself (Deriv's login page refuses to open in a frame). It runs on
 * elitetrader's Deriv session instead, which lives in the same localStorage.
 *
 * Built with DBOT_EMBEDDED=true (see rsbuild.config.ts).
 */
export const IS_EMBEDDED = process.env.DBOT_EMBEDDED === 'true';

/** Where elitetrader serves this build. */
export const EMBED_BASE_PATH = '/dbot';

/** elitetrader's OAuth client; its tokens must be sent with its own Deriv-App-ID. */
export const elitetrader_OAUTH_CLIENT_ID = '33qEv2oQxZXOQTQVhVSCv';

// elitetrader's session keys (written by elitetrader, only read here).
const DF_TOKEN = 'deriv_api_token';
const DF_EXPIRY = 'deriv_token_expiry';
const DF_ACCOUNT = 'deriv_active_account_id';

// This app's V2 session keys (see api-base.ts / appId.js).
const AUTH_INFO = 'auth_info';
const AUTH_MODE = 'auth_mode';
const CLIENT_ID = 'oauth_client_id';
const ACTIVE_LOGINID = 'active_loginid';

const read = (key: string) => {
    try {
        return localStorage.getItem(key)?.trim() || '';
    } catch {
        return '';
    }
};

const writeBoth = (key: string, value: string) => {
    try {
        localStorage.setItem(key, value);
        sessionStorage.setItem(key, value);
    } catch {
        /* storage blocked: the session can't be shared */
    }
};

const removeBoth = (key: string) => {
    try {
        localStorage.removeItem(key);
        sessionStorage.removeItem(key);
    } catch {
        /* ignore */
    }
};

/** V2 bearer tokens: OAuth (ory_…) or personal access tokens (pat_…). */
const isV2Token = (token: string) => token.startsWith('ory_') || token.startsWith('pat_');

/**
 * Copy elitetrader's session into the keys this app reads. The refresh token is
 * deliberately left out: elitetrader renews the token itself, and two apps
 * spending the same refresh token would invalidate each other.
 */
export const syncSessionFromelitetrader = (): boolean => {
    const token = read(DF_TOKEN);
    if (!token || !isV2Token(token)) {
        // No usable elitetrader login: drop the bridged session so nothing stale trades.
        removeBoth(AUTH_INFO);
        removeBoth(AUTH_MODE);
        sessionStorage.removeItem('v2_ws_url');
        return false;
    }

    const expiresAt = Number(read(DF_EXPIRY)) || 0;
    const info: Record<string, unknown> = { access_token: token, token_type: 'Bearer' };
    if (expiresAt) {
        info.expires_at = expiresAt;
        info.expires_in = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
    }
    let current: { access_token?: string; expires_at?: number } = {};
    try {
        current = JSON.parse(read(AUTH_INFO) || '{}');
    } catch {
        current = {};
    }
    if (current.access_token !== token || current.expires_at !== info.expires_at) {
        writeBoth(AUTH_INFO, JSON.stringify(info));
    }
    writeBoth(AUTH_MODE, 'v2');
    writeBoth(CLIENT_ID, elitetrader_OAUTH_CLIENT_ID);

    const account = read(DF_ACCOUNT);
    if (account && read(ACTIVE_LOGINID) !== account) {
        try {
            localStorage.setItem(ACTIVE_LOGINID, account);
            localStorage.setItem('account_type', /^(DOT|VR)/i.test(account) ? 'demo' : 'real');
        } catch {
            /* ignore */
        }
    }
    return true;
};

/**
 * One place for every network rule of the embedded build (all of this app's
 * own requests go through fetch):
 *  - root-absolute asset paths ("/xml/…", "/assets/…") live below /dbot here;
 *  - nothing may reach the stand-alone app's Supabase projects: competitions,
 *    trader/IP tracking, chat and copy-trading token sync would otherwise send
 *    elitetrader users' data to a database elitetrader doesn't own;
 *  - the stand-alone build's translation CDN isn't configured, so answer with
 *    "no translations" (the English source text is used) instead of a 404.
 */
const installNetworkGuards = () => {
    const needsPrefix = (url: string) => /^\/(xml|assets|icons|js)\//.test(url);
    const isBlockedHost = (host: string) => /(^|\.)supabase\.co$/i.test(host);
    const blocked = () =>
        Promise.resolve(
            new Response('[]', { status: 503, statusText: 'Disabled in elitetrader', headers: { 'Content-Type': 'application/json' } })
        );
    const originalFetch = window.fetch.bind(window);

    window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (typeof input === 'string' && needsPrefix(input)) return originalFetch(EMBED_BASE_PATH + input, init);

        let url: URL;
        try {
            url = new URL(raw, window.location.href);
        } catch {
            return originalFetch(input, init);
        }
        if (isBlockedHost(url.hostname)) return blocked();
        if (url.origin === window.location.origin) {
            if (url.pathname.includes('/undefined/undefined/undefined/translations/')) {
                return Promise.resolve(new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
            }
            if (needsPrefix(url.pathname)) {
                return originalFetch(new URL(EMBED_BASE_PATH + url.pathname + url.search, url.origin), init);
            }
        }
        return originalFetch(input, init);
    };
};

/**
 * Follow elitetrader while this frame is open: a renewed token is picked up in
 * place; a different account (or a logout) reloads the builder so it
 * reconnects on the right account.
 */
const followelitetraderSession = () => {
    let account = read(DF_ACCOUNT);
    window.addEventListener('storage', event => {
        if (event.key !== DF_TOKEN && event.key !== DF_EXPIRY && event.key !== DF_ACCOUNT && event.key !== null) return;
        const signedIn = syncSessionFromelitetrader();
        const nextAccount = read(DF_ACCOUNT);
        if (!signedIn || nextAccount !== account) {
            account = nextAccount;
            window.location.reload();
        }
    });
};

/** Run before anything else in main.tsx. */
export const initEmbeddedMode = () => {
    if (!IS_EMBEDDED) return;
    document.documentElement.classList.add('dbot-embedded');
    syncSessionFromelitetrader();
    installNetworkGuards();
    followelitetraderSession();
};

/** Tell elitetrader (the parent page) that a login is needed; this frame can't show Deriv's login. */
export const requestLoginFromelitetrader = () => {
    try {
        window.parent?.postMessage({ type: 'DBOT_LOGIN_REQUIRED' }, window.location.origin);
    } catch {
        /* not framed */
    }
};
