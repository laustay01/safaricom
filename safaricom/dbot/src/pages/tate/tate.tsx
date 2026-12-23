import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { getAppId } from '@/components/shared/utils/config/config';
import { useStore } from '@/hooks/useStore';
import './tate.scss';

// URL of the externally-hosted TATE deployment that will be iframed in.
// Override at build time via env: VITE_TATE_EMBED_URL or fallback below.
const TATE_EMBED_URL =
    (typeof import.meta !== 'undefined' && (import.meta as any)?.env?.VITE_TATE_EMBED_URL) ||
    (typeof process !== 'undefined' && (process as any)?.env?.VITE_TATE_EMBED_URL) ||
    'https://dtrader4.netlify.app/';

// Origin of the TATE deployment, used for postMessage targeting.
const computeTargetOrigin = (url: string) => {
    try {
        return new URL(url).origin;
    } catch {
        return '*';
    }
};

type LegacyClientAccount = {
    loginid: string;
    token: string;
    currency: string;
    is_virtual?: number | boolean;
    email?: string;
    landing_company_shortcode?: string;
};

const buildLegacyAuthPayload = () => {
    try {
        const accountsListRaw = localStorage.getItem('accountsList');
        const clientAccountsRaw = localStorage.getItem('clientAccounts');
        const activeLoginId = localStorage.getItem('active_loginid') || '';
        const authToken = localStorage.getItem('authToken') || '';

        if (!accountsListRaw || !activeLoginId || !authToken) return null;

        const accountsList = (JSON.parse(accountsListRaw) || {}) as Record<string, string>;
        const clientAccounts = (JSON.parse(clientAccountsRaw || '{}') || {}) as Record<string, LegacyClientAccount>;

        const loginIds = Object.keys(accountsList);
        if (loginIds.length === 0) return null;

        // Build TATE's expected `config.tokens` shape: { acct1, token1, cur1, acct2, ... }
        const tokensRecord: Record<string, string> = {};
        loginIds.forEach((lid, idx) => {
            const n = idx + 1;
            const account = clientAccounts[lid];
            tokensRecord[`acct${n}`] = lid;
            tokensRecord[`token${n}`] = account?.token || accountsList[lid] || '';
            tokensRecord[`cur${n}`] = account?.currency || '';
        });

        const normalizedClientAccounts: Record<string, LegacyClientAccount> = {};
        loginIds.forEach(lid => {
            const src = clientAccounts[lid];
            normalizedClientAccounts[lid] = {
                loginid: lid,
                token: src?.token || accountsList[lid] || '',
                currency: src?.currency || '',
                is_virtual: src?.is_virtual ?? (/^VRT/.test(lid) ? 1 : 0),
                email: src?.email || '',
                landing_company_shortcode: src?.landing_company_shortcode || '',
            };
        });

        return {
            active_loginid: activeLoginId,
            primary_token: authToken,
            client_accounts: normalizedClientAccounts,
            tokens_record: tokensRecord,
            app_id: getAppId(),
        };
    } catch (error) {
        console.error('[TATE] Failed to build legacy auth payload:', error);
        return null;
    }
};

const Tate = observer(() => {
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const [hasError, setHasError] = useState(false);
    // `isLoading` stays true from the moment the component mounts until the
    // embedded TATE app posts back `DTRADER_DASHBOARD_READY` (sent by its own
    // DtraderOpeningLoader when the trade dashboard renders) -- so the parent
    // overlay covers the gap between the iframe document loading and its
    // dashboard actually being on screen.
    const [isLoading, setIsLoading] = useState(true);
    const lastSentSignatureRef = useRef<string>('');

    const { client } = useStore();
    // Reading these observables inside the observer'd component creates a MobX
    // dependency, so any account-switch in the parent triggers an instant re-render
    // (and the dependent useEffect below) without waiting for the 1.5s safety poll.
    const activeLoginIdFromStore = client?.loginid ?? '';
    const isLoggedInFromStore = client?.is_logged_in ?? false;

    const targetOrigin = useMemo(() => computeTargetOrigin(TATE_EMBED_URL), []);

    const sendAuth = useCallback(
        (force = false) => {
            const iframe = iframeRef.current;
            if (!iframe?.contentWindow) return;

            const payload = buildLegacyAuthPayload();
            if (!payload) {
                if (force) console.warn('[TATE] No legacy login available to forward to iframe.');
                return;
            }

            // Skip identical re-sends to keep iframe console quiet.
            const signature = `${payload.active_loginid}|${payload.primary_token}|${payload.app_id}`;
            if (!force && signature === lastSentSignatureRef.current) return;
            lastSentSignatureRef.current = signature;

            try {
                iframe.contentWindow.postMessage(
                    {
                        type: 'DTRADER_AUTH',
                        source: 'prodigit-parent',
                        payload,
                    },
                    targetOrigin
                );
            } catch (error) {
                console.error('[TATE] Failed to postMessage auth to iframe:', error);
            }
        },
        [targetOrigin]
    );

    useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            const data = event.data as { type?: string; source?: string } | null;
            if (!data || typeof data !== 'object') return;

            const expectedOrigin = targetOrigin;
            const originAllowed =
                expectedOrigin === '*' || !event.origin || event.origin === expectedOrigin;

            if (data.type === 'DTRADER_REQUEST_AUTH') {
                if (!originAllowed) return;
                sendAuth(true);
                return;
            }

            // Iframe's DtraderOpeningLoader signals when the trade dashboard is
            // actually painted -- at that moment we drop our parent overlay so the
            // user sees a continuous spinner-to-app transition with no flash.
            if (data.type === 'DTRADER_DASHBOARD_READY') {
                if (!originAllowed) return;
                setIsLoading(false);
                return;
            }
        };

        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [sendAuth, targetOrigin]);

    // Safety net: if the iframe never sends DTRADER_DASHBOARD_READY (older deploy,
    // network issue, etc.), still drop the overlay after a hard ceiling so the
    // user isn't permanently looking at our spinner.
    useEffect(() => {
        if (!isLoading) return undefined;
        const id = window.setTimeout(() => setIsLoading(false), 25_000);
        return () => window.clearTimeout(id);
    }, [isLoading]);

    // Primary trigger: react instantly to MobX `client` store changes (account
    // switch, login, logout). This fires within ~50ms instead of the 1.5s poll.
    useEffect(() => {
        if (!activeLoginIdFromStore) return;
        // localStorage is updated synchronously by client-store.switchAccount BEFORE
        // loginid changes, so by the time this effect runs the auth payload is fresh.
        sendAuth(true);
    }, [activeLoginIdFromStore, isLoggedInFromStore, sendAuth]);

    // Cross-tab storage changes still fire the `storage` event, but in-tab account
    // switches inside the parent don't. The MobX effect above handles in-tab changes;
    // the poll + heartbeat below stay as a safety net for storage shape edits we
    // don't observe directly, plus the cross-tab `storage` event.
    useEffect(() => {
        const handleStorageChange = (event: StorageEvent) => {
            const watchedKeys = ['authToken', 'active_loginid', 'accountsList', 'clientAccounts'];
            if (event.key && watchedKeys.includes(event.key)) {
                sendAuth();
            }
        };
        window.addEventListener('storage', handleStorageChange);

        const pollId = window.setInterval(() => sendAuth(), 1500);
        const heartbeatId = window.setInterval(() => sendAuth(true), 10_000);

        return () => {
            window.removeEventListener('storage', handleStorageChange);
            window.clearInterval(pollId);
            window.clearInterval(heartbeatId);
        };
    }, [sendAuth]);

    const overlayVisible = isLoading || hasError;

    return (
        <div className='tate'>
            {overlayVisible && (
                <div
                    className={`tate__overlay${hasError ? ' tate__overlay--error' : ''}`}
                    role='status'
                    aria-live='polite'
                >
                    <div className='tate__overlay-inner'>
                        {!hasError && (
                            <div className='tate__spinner-wrap' aria-hidden='true'>
                                <div className='tate__spinner' />
                                <div className='tate__spinner tate__spinner--inner' />
                            </div>
                        )}
                        {hasError ? (
                            <>
                                <p className='tate__overlay-error-text'>Failed to load DTrader.</p>
                                <a
                                    className='tate__overlay-link'
                                    href={TATE_EMBED_URL}
                                    target='_blank'
                                    rel='noopener noreferrer'
                                >
                                    Open in a new tab
                                </a>
                            </>
                        ) : (
                            <p className='tate__overlay-text'>Please wait for Dtrader to open</p>
                        )}
                    </div>
                </div>
            )}
            <iframe
                ref={iframeRef}
                src={TATE_EMBED_URL}
                title='TATE'
                className='tate__frame'
                loading='eager'
                allow='accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen'
                referrerPolicy='no-referrer-when-downgrade'
                onLoad={() => {
                    // We DON'T setIsLoading(false) here -- the iframe's <html>
                    // has loaded but its React app + trade dashboard hasn't.
                    // Wait for the iframe's DTRADER_DASHBOARD_READY postMessage
                    // (with a safety timeout above) so the spinner stays
                    // continuous through the whole boot sequence.
                    setHasError(false);
                    setTimeout(() => sendAuth(true), 200);
                }}
                onError={() => {
                    setIsLoading(false);
                    setHasError(true);
                }}
            />
        </div>
    );
});

export default Tate;
