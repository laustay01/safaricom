import React, { useEffect, useState, useCallback } from 'react';
import { observer } from 'mobx-react-lite';
import IframeWrapper from '@/components/iframe-wrapper';
import { getAppId, getLegacyNumericAppId, getOAuthClientId } from '@/components/shared/utils/config/config';
import { OAuthTokenExchangeService } from '@/services/oauth-token-exchange.service';
import { DTRADER_EMBED_BASE_URL } from '@/utils/dtrader-v2-embed';

function parseAccountsList(): Record<string, unknown> {
    try {
        const raw = localStorage.getItem('accountsList') || '{}';
        return JSON.parse(raw) as Record<string, unknown>;
    } catch {
        return {};
    }
}

/**
 * Match TRADERGO-main behaviour: build `acct1/token1` from the most reliable source.
 * - Prefer active_loginid token stored in `accountsList`
 * - Fallback to first non-empty token in `accountsList`
 * - Fallback to OAuth access_token (when present)
 * - Fallback to legacy authToken (if present)
 */
/** OAuth bearers must not be sent as `token1` — iframe uses v4 OTP + DTRADER_AUTH postMessage. */
function isOAuthStyleToken(token: string): boolean {
    return token.startsWith('ory_at_');
}

function resolveDTraderEmbedCredentials(): { loginId?: string; accessToken?: string } {
    const activeLoginId = localStorage.getItem('active_loginid') || undefined;
    const accountsList = parseAccountsList();

    const direct =
        activeLoginId && typeof accountsList[activeLoginId] === 'string' ? (accountsList[activeLoginId] as string) : '';
    if (activeLoginId && direct) return { loginId: activeLoginId, accessToken: direct };

    const firstPair = Object.entries(accountsList).find(
        ([, token]) => typeof token === 'string' && token.length > 0
    ) as [string, string] | undefined;
    if (firstPair) return { loginId: firstPair[0], accessToken: firstPair[1] };

    const oauthToken =
        OAuthTokenExchangeService.getAuthInfo?.()?.access_token || OAuthTokenExchangeService.getAccessToken?.();
    if (oauthToken && activeLoginId) return { loginId: activeLoginId, accessToken: oauthToken };

    const legacy = localStorage.getItem('authToken') || undefined;
    if (legacy && activeLoginId) return { loginId: activeLoginId, accessToken: legacy };

    return {};
}

const GUEST_IFRAME_URL = `${DTRADER_EMBED_BASE_URL}?chart_type=area&interval=1t&symbol=1HZ100V&trade_type=rise_fall`;

const Dtrader = observer(() => {
    const [iframeSrc, setIframeSrc] = useState<string>('');
    const [isAuthenticated, setIsAuthenticated] = useState<boolean>(false);

    const buildIframeUrl = useCallback((token: string, loginId: string) => {
        // Get currency from clientAccounts or accountsList
        const clientAccountsStr = localStorage.getItem('clientAccounts') || '{}';
        const accountsListStr = localStorage.getItem('accountsList') || '{}';
        let currency = 'USD'; // Default currency

        try {
            const clientAccounts = JSON.parse(clientAccountsStr);
            const account = clientAccounts[loginId];
            if (account?.currency) {
                currency = account.currency;
            } else {
                // Fallback to accountsList
                const accountsList = JSON.parse(accountsListStr);
                const accountInfo = Object.keys(accountsList).find(key => key === loginId);
                if (accountInfo) {
                    // Try to get currency from account info if available
                    const accountData = JSON.parse(localStorage.getItem('accountList') || '[]');
                    const acc = accountData.find((a: any) => a.loginid === loginId);
                    if (acc?.currency) {
                        currency = acc.currency;
                    }
                }
            }
        } catch (error) {
            console.error('Error parsing clientAccounts:', error);
        }

        // Commission app = OAuth client_id. Optional numeric legacy app_id only if configured.
        const oauthClientId = getOAuthClientId();
        const legacyAppId = getLegacyNumericAppId();
        const isOAuth = isOAuthStyleToken(token);

        const params = new URLSearchParams({
            lang: 'EN',
            chart_type: 'area',
            interval: '1t',
            symbol: '1HZ100V',
            trade_type: 'rise_fall',
            embed: '1',
            hide_bot: '1',
            bot_disabled: 'true',
            disable_bot: '1',
            no_bot: '1',
            manual_only: '1',
            hide_bot_controls: 'true',
            client_id: oauthClientId,
        });

        if (legacyAppId != null) {
            params.set('app_id', String(legacyAppId));
        } else {
            // OAuth-only apps: do not send a fake public numeric app_id (that steals commissions).
            params.set('auth_type', isOAuth ? 'oauth' : 'legacy');
            if (isOAuth) params.set('api_version', 'v2');
        }

        // Legacy API tokens only in URL. OAuth uses DTRADER_AUTH postMessage with client_id.
        if (!isOAuth) {
            params.set('acct1', loginId);
            params.set('token1', token);
            params.set('cur1', currency);
            if (legacyAppId == null) {
                // last-resort for legacy token embeds that require app_id
                params.set('app_id', String(getAppId()));
            }
        }

        const url = `${DTRADER_EMBED_BASE_URL}?${params.toString()}`;
        setIframeSrc(url);
    }, []);

    useEffect(() => {
        const { loginId, accessToken } = resolveDTraderEmbedCredentials();

        if (loginId && accessToken) {
            setIsAuthenticated(true);
            buildIframeUrl(accessToken, loginId);
        } else {
            setIsAuthenticated(false);
            // Load dtrader without authentication (will prompt login)
            setIframeSrc(GUEST_IFRAME_URL);
        }
    }, [buildIframeUrl]);

    // Listen for account switches and authentication changes
    useEffect(() => {
        const checkAuthAndUpdate = () => {
            const { loginId, accessToken } = resolveDTraderEmbedCredentials();

            if (loginId && accessToken) {
                if (!isAuthenticated) {
                    setIsAuthenticated(true);
                }
                buildIframeUrl(accessToken, loginId);
            } else if (isAuthenticated) {
                setIsAuthenticated(false);
                setIframeSrc(GUEST_IFRAME_URL);
            }
        };

        // Listen for storage changes (account switches from other tabs)
        const handleStorageChange = (e: StorageEvent) => {
            if (
                e.key === 'authToken' ||
                e.key === 'active_loginid' ||
                e.key === 'clientAccounts' ||
                e.key === 'accountsList' ||
                e.key === 'show_as_rot' ||
                e.key === 'show_as_cr'
            ) {
                checkAuthAndUpdate();
            }
        };

        window.addEventListener('storage', handleStorageChange);

        // Check periodically for localStorage changes (same tab)
        // This handles cases where auth is set after component mount
        const interval = setInterval(checkAuthAndUpdate, 2000);

        return () => {
            window.removeEventListener('storage', handleStorageChange);
            clearInterval(interval);
        };
    }, [isAuthenticated, buildIframeUrl]);

    if (!iframeSrc) {
        return (
            <div style={{ padding: '20px', textAlign: 'center' }}>
                <p>Loading DTrader...</p>
            </div>
        );
    }

    return (
        <div className='dtrader-tab-panel'>
            <IframeWrapper src={iframeSrc} title='DTrader' className='dtrader-container' />
        </div>
    );
});

export default Dtrader;
