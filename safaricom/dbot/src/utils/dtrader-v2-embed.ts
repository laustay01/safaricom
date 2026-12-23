import { getLegacyNumericAppId, getOAuthClientId } from '@/components/shared/utils/config/config';
import { V2GetActiveClientId, V2GetActiveToken } from '@/external/bot-skeleton/services/api/appId';
import { OAuthTokenExchangeService } from '@/services/oauth-token-exchange.service';

/**
 * Embedded DTrader (derivatives-trading-platform).
 * Auth handshake uses `DTRADER_AUTH` / `DTRADER_REQUEST_AUTH` (see packages/core/src/index.html).
 * URL `acct1`/`token1` params remain a fallback in dtrader.tsx.
 */
/** Deployed trading platform. App route is `/` on this host. */
export const DTRADER_EMBED_BASE_URL = 'https://derivatives-trading-platform.pages.dev/';

/** Relative path on the same host when you deploy manual-trader beside /dtrader */
export const MANUAL_TRADER_EMBED_PATH = '/manual-trader/';

export const DTRADER_EMBED_UI_QUERY = new URLSearchParams({
    chart_type: 'area',
    interval: '1t',
    symbol: '1HZ100V',
    trade_type: 'rise_fall',
    hide_bot: '1',
    bot_disabled: 'true',
    disable_bot: '1',
    no_bot: '1',
    manual_only: '1',
    hide_bot_controls: 'true',
}).toString();

export type DTraderEmbedClientAccount = {
    currency?: string;
    token?: string;
    is_virtual?: number;
};

export type DTraderEmbedAuthPayload = {
    access_token: string;
    active_loginid: string;
    /** OAuth client_id — the Deriv app used for login/commissions */
    app_id: number | string;
    client_id: string;
    account_type?: 'demo' | 'real';
    refresh_token?: string;
    expires_at?: number;
    expires_in?: number;
    /** Legacy per-account API token when OAuth bearer is absent */
    primary_token?: string;
    client_accounts?: Record<string, DTraderEmbedClientAccount>;
};

export type DTraderEmbedAuthMessage = {
    type: 'DTRADER_AUTH';
    source: 'Seatechtraders-parent';
    payload: DTraderEmbedAuthPayload;
};

export type DTraderEmbedLogoutMessage = {
    type: 'DTRADER_LOGOUT';
    source: 'Seatechtraders-parent';
};

export type DTraderEmbedParentMessage = DTraderEmbedAuthMessage | DTraderEmbedLogoutMessage;

/** @deprecated Use DTraderEmbedParentMessage — kept for any legacy listeners */
export type DTraderV2AuthClearMessage = {
    type: 'V2_AUTH';
    clear: true;
};

export type DTraderV2AuthPayloadMessage = {
    type: 'V2_AUTH';
    loginid: string;
    token: string;
    appId: number | string;
    clientId: string;
    accountsList: string;
    clientAccounts: string | null;
    oauth_access_token?: string;
};

export type DTraderV2PostMessage = DTraderV2AuthClearMessage | DTraderV2AuthPayloadMessage;

/** money8gg / ai.money8gg.com manual-trader handshake (primary for OAuth parents). */
export type AccountChangedMessage = {
    type: 'ACCOUNT_CHANGED';
    newLoginId: string;
    authToken: string;
    clientAccounts: string;
    isLegacy: boolean;
    /** Prefer OAuth client_id string for modern apps */
    appId: number | string;
    clientId: string;
    refresh_token?: string;
    expires_at?: number;
};

export type AccountChangedLogoutMessage = {
    type: 'LOGOUT';
};

function deriveAccountType(loginid: string): 'demo' | 'real' {
    return loginid.startsWith('VRT') || loginid.startsWith('VRTC') ? 'demo' : 'real';
}

function parseJsonRecord(raw: string | null): Record<string, unknown> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/**
 * Build `client_accounts` for the embed bridge from parent localStorage.
 */
export function buildClientAccountsForEmbed(): Record<string, DTraderEmbedClientAccount> {
    const accountsList = parseJsonRecord(localStorage.getItem('accountsList'));
    const clientAccounts = parseJsonRecord(localStorage.getItem('clientAccounts'));
    const merged: Record<string, DTraderEmbedClientAccount> = {};

    const allIds = new Set([...Object.keys(accountsList), ...Object.keys(clientAccounts)]);

    allIds.forEach(loginid => {
        const listVal = accountsList[loginid];
        const clientVal = clientAccounts[loginid];
        const tokenFromList = typeof listVal === 'string' ? listVal : undefined;
        const clientObj = clientVal && typeof clientVal === 'object' ? (clientVal as Record<string, unknown>) : null;

        merged[loginid] = {
            currency: (typeof clientObj?.currency === 'string' ? clientObj.currency : undefined) || undefined,
            token: tokenFromList || (typeof clientObj?.token === 'string' ? clientObj.token : undefined) || undefined,
            is_virtual: loginid.startsWith('VRT') || loginid.startsWith('VRTC') ? 1 : 0,
        };
    });

    return merged;
}

/**
 * Same payload shape as ai.money8gg.com `247.2d9b9963.js` → iframe `ACCOUNT_CHANGED`.
 * OAuth only (`isLegacy: false`); legacy accountsList tokens are not used for DTrader embed.
 */
export function buildAccountChangedPayload(): AccountChangedMessage | null {
    const loginid = V2GetActiveClientId();
    if (!loginid) return null;

    if (localStorage.getItem('auth_type') === 'legacy') {
        console.warn('[DTrader] Legacy auth_type — skipping ACCOUNT_CHANGED (use OAuth on parent)');
        return null;
    }

    let authToken = OAuthTokenExchangeService.getAccessToken() || '';
    let refresh_token: string | undefined;
    let expires_at: number | undefined;

    if (!authToken) {
        try {
            // localStorage only: a sessionStorage-only copy is a session logged out in another tab
            const raw = localStorage.getItem('auth_info') || 'null';
            const info = JSON.parse(raw);
            if (info?.access_token && (!info.expires_at || Date.now() < info.expires_at)) {
                authToken = info.access_token;
                refresh_token = info.refresh_token;
                expires_at = info.expires_at;
            }
        } catch {
            /* ignore */
        }
    } else {
        const oauth = OAuthTokenExchangeService.getAuthInfo();
        if (oauth) {
            refresh_token = oauth.refresh_token;
            expires_at = oauth.expires_at;
        }
    }

    if (!authToken) return null;

    const clientId = getOAuthClientId();
    const legacyAppId = getLegacyNumericAppId();

    return {
        type: 'ACCOUNT_CHANGED',
        newLoginId: loginid,
        authToken,
        clientAccounts: localStorage.getItem('clientAccounts') ?? '{}',
        isLegacy: false,
        // OAuth-only affiliates: send client_id as appId so iframe does not use public 36300
        appId: legacyAppId ?? clientId,
        clientId,
        ...(refresh_token ? { refresh_token } : {}),
        ...(expires_at ? { expires_at } : {}),
    };
}

export function getDTraderV2EmbedFingerprint(): string {
    const loginid = V2GetActiveClientId() ?? '';
    const session = V2GetActiveToken() ?? '';
    const accounts = localStorage.getItem('accountsList') ?? '';
    const oauth = OAuthTokenExchangeService.getAccessToken() ?? '';
    return [loginid, session, accounts, oauth].join('\u001e');
}

/**
 * Message the derivatives-trading-platform embed expects from the parent.
 */
export function buildDTraderEmbedAuthMessage(): DTraderEmbedParentMessage {
    const loginid = V2GetActiveClientId();
    const sessionToken = V2GetActiveToken();
    const oauth = OAuthTokenExchangeService.getAuthInfo();
    const access_token = oauth?.access_token || sessionToken || localStorage.getItem('authToken') || '';

    if (!loginid || !access_token) {
        return { type: 'DTRADER_LOGOUT', source: 'Seatechtraders-parent' };
    }

    const clientId = getOAuthClientId();
    const legacyAppId = getLegacyNumericAppId();

    return {
        type: 'DTRADER_AUTH',
        source: 'Seatechtraders-parent',
        payload: {
            access_token,
            active_loginid: loginid,
            app_id: legacyAppId ?? clientId,
            client_id: clientId,
            account_type: deriveAccountType(loginid),
            ...(oauth?.refresh_token ? { refresh_token: oauth.refresh_token } : {}),
            ...(oauth?.expires_at ? { expires_at: oauth.expires_at } : {}),
            ...(oauth?.expires_in ? { expires_in: oauth.expires_in } : {}),
            ...(sessionToken && !oauth?.access_token ? { primary_token: sessionToken } : {}),
            client_accounts: buildClientAccountsForEmbed(),
        },
    };
}

/** Legacy V2_AUTH shape — still sent alongside DTRADER_AUTH for older embed builds */
export function buildDTraderV2PostMessagePayload(): DTraderV2PostMessage {
    const loginid = V2GetActiveClientId();
    const sessionToken = V2GetActiveToken();
    const oauthToken = OAuthTokenExchangeService.getAccessToken();
    const token = sessionToken || oauthToken;

    if (!loginid || !token) {
        return { type: 'V2_AUTH', clear: true };
    }

    const clientId = getOAuthClientId();
    const legacyAppId = getLegacyNumericAppId();

    return {
        type: 'V2_AUTH',
        loginid,
        token,
        appId: legacyAppId ?? clientId,
        clientId,
        accountsList: localStorage.getItem('accountsList') ?? '{}',
        clientAccounts: localStorage.getItem('clientAccounts'),
        ...(oauthToken ? { oauth_access_token: oauthToken } : {}),
    };
}
