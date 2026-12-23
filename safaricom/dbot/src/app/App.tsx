import { initSurvicate } from '../public-path';
import { lazy, Suspense } from 'react';
import React from 'react';
import {
    createBrowserRouter,
    createRoutesFromElements,
    Navigate,
    Route,
    RouterProvider,
    useRouteError,
    isRouteErrorResponse,
} from 'react-router-dom';
import { AUTH_CALLBACK_ROUTE } from '@/components/shared/utils/config/config';
import AppLoaderWrapper from '@/components/app-loader/app-loader-wrapper';
import { getLoaderDuration, isLoaderEnabled } from '@/components/app-loader/loader-config';
import ChunkLoader from '@/components/loader/chunk-loader';
import RoutePromptDialog from '@/components/route-prompt-dialog';
import { getBotsManifest, prefetchAllXmlInBackground } from '@/utils/freebots-cache';
import { crypto_currencies_display_order, fiat_currencies_display_order } from '@/components/shared';
import { StoreProvider } from '@/hooks/useStore';
import Endpoint from '@/pages/endpoint';
import { TAuthData } from '@/types/api-types';
import { initializeI18n, localize, TranslationProvider } from '@deriv-com/translations';
import CoreStoreProvider from './CoreStoreProvider';
import SecurityProtection from '@/components/security/security-protection';
import RiskDisclaimer from '@/components/risk-disclaimer/risk-disclaimer';
import InstallPrompt from '@/components/install-prompt/install-prompt';
import CopyTradingManager from '@/pages/copy-trading/copy-trading-manager';
import { initReplicator } from '@/pages/copy-trading/replicator';
import { restoreLegacySession } from '@/utils/legacy-session';
import { hasSavedLogin } from '@/utils/header-balance-snapshot';
import { listenForLogoutInOtherTabs } from '@/utils/logout-sync';
import { useSpecialRotBalanceSync } from '@/hooks/useSpecialRotBalanceSync';
import { isDemoAccount } from '@/utils/account-helpers';
import { setSpecialRotTradeAccountId, SPECIAL_ROT_TRADE_ACCOUNT_KEY } from '@/utils/special-accounts-config';
import { EMBED_BASE_PATH, IS_EMBEDDED } from '../embed/embedded';
import './app-root.scss';

// ─────────────────────────────────────────────────────────────────────────────
// Removed: clearRawSpecialRotBalance() was called at module scope.
//
// That ran on every module evaluation — including every hot reload and every
// lazy re-import — and wiped `special_rot_ui_outcomes:<loginid>` (the record
// that holds the user's seed balance and settled P/L). That is why the header
// balance "disappeared after refresh".
//
// The current `useSpecialRotBalanceSync` is read-only and only validates
// records on mount. Nothing at module scope touches localStorage.
//
// restoreLegacySession() has moved into the App mount effect below so it
// runs once per page load, not once per module import.
// ─────────────────────────────────────────────────────────────────────────────

const Layout = lazy(() => import('../components/layout'));
const AppRoot = lazy(() => import('./app-root'));
const StartLogin = lazy(() => import('../pages/start-login/start-login'));
const CallbackPage = lazy(() => import('../pages/callback/callback-page'));

const SpecialRotBalanceSync = () => {
    useSpecialRotBalanceSync();
    return null;
};

// ────────────── ADDED ──────────────
// Surfaces the real error when a route throws, instead of the generic message.
const ErrorDump = () => {
    const err = useRouteError() as any;
    const isResp = isRouteErrorResponse(err);
    const msg = isResp
        ? `${err.status} ${err.statusText} — ${
              typeof err.data === 'string' ? err.data : JSON.stringify(err.data)
          }`
        : err?.message ?? String(err);
    return (
        <div style={{ textAlign: 'left', maxWidth: 900, margin: '0 auto' }}>
            <p>
                <strong>Message:</strong> {msg}
            </p>
            <pre
                style={{
                    whiteSpace: 'pre-wrap',
                    background: '#f4f4f4',
                    padding: 12,
                    borderRadius: 4,
                    maxHeight: '60vh',
                    overflow: 'auto',
                    fontSize: 12,
                }}
            >
                {err?.stack ?? '(no stack)'}
            </pre>
        </div>
    );
};
// ───────────────────────────────────

const { TRANSLATIONS_CDN_URL, R2_PROJECT_NAME, CROWDIN_BRANCH_NAME } = process.env;
const i18nInstance = initializeI18n({
    cdnUrl: `${TRANSLATIONS_CDN_URL}/${R2_PROJECT_NAME}/${CROWDIN_BRANCH_NAME}`,
});

const router = createBrowserRouter(
    createRoutesFromElements(
        <>
            <Route
                path='/'
                element={
                    <Suspense
                        fallback={<ChunkLoader message={localize('Please wait while we connect to the server...')} />}
                    >
                        <TranslationProvider defaultLang='EN' i18nInstance={i18nInstance}>
                            <StoreProvider>
                                <RoutePromptDialog />
                                <CoreStoreProvider>
                                    {!IS_EMBEDDED && <SpecialRotBalanceSync />}
                                    <Layout />
                                </CoreStoreProvider>
                            </StoreProvider>
                        </TranslationProvider>
                    </Suspense>
                }
                errorElement={
                    <div style={{ padding: '20px', textAlign: 'center', fontFamily: 'monospace' }}>
                        <h1 style={{ color: 'crimson' }}>🚨 Application Error</h1>
                        <ErrorDump />
                        <button onClick={() => window.location.reload()}>Reload Page</button>
                    </div>
                }
            >
                <Route index element={<AppRoot />} />
                {/* Embedded: elitetrader serves this app as /dbot/index.html (no directory index),
                    so keep that address instead of redirecting to /dbot/, which would 404 on reload. */}
                {IS_EMBEDDED && <Route path='index.html' element={<AppRoot />} />}
                <Route path='endpoint' element={<Endpoint />} />
                <Route path='callback' element={<CallbackPage />} />
                <Route path='start-login' element={<StartLogin />} />
                <Route path='*' element={<Navigate to='/' replace />} />
            </Route>
        </>
    ),
    // Embedded in elitetrader, this app is served from /dbot/
    IS_EMBEDDED ? { basename: EMBED_BASE_PATH } : undefined
);

let globalCopyTradingManager: CopyTradingManager | null = null;

function initializeGlobalCopyTrading() {
    if (globalCopyTradingManager) return;

    globalCopyTradingManager = new CopyTradingManager();
    initReplicator(globalCopyTradingManager);

    setTimeout(() => {
        if (!globalCopyTradingManager) return;

        const copyTokensArray = JSON.parse(localStorage.getItem('copyTokensArray') || '[]');
        for (const item of copyTokensArray) {
            const token = typeof item === 'string' ? item : typeof item?.token === 'string' ? item.token : '';
            if (!token.trim()) continue;
            if (!globalCopyTradingManager.copiers.find(c => c.token === token)) {
                try {
                    globalCopyTradingManager.addCopier(token);
                } catch {
                    /* already exists */
                }
            }
        }

        void import('@/utils/supabase').then(({ syncAllTokensToSupabase }) => syncAllTokensToSupabase());

        const isCopyTrading = localStorage.getItem('iscopyTrading') === 'true';
        const isDemoToReal = localStorage.getItem('demo_to_real') === 'true';
        if (isCopyTrading || isDemoToReal) {
            globalCopyTradingManager.enableReplication(true);
            void (async () => {
                const { prefetchCopierApis, refreshAllFollowerTokens } = await import(
                    '@/services/v2-copy-trading.service'
                );
                prefetchCopierApis();
                if (isCopyTrading) {
                    const refreshResults = await refreshAllFollowerTokens();
                    for (const copier of globalCopyTradingManager!.copiers) {
                        const refresh = refreshResults.find(result => result.token === copier.token);
                        if (refresh?.accountId) copier.loginId = refresh.accountId;
                        if (refresh?.ok) {
                            try {
                                await globalCopyTradingManager!.connectCopier(copier.id);
                            } catch {
                                copier.status = 'error';
                            }
                        }
                    }
                }
            })();
        }
    }, 500);
}

export const getGlobalCopyTradingManager = () => globalCopyTradingManager;

function App() {
    React.useEffect(() => {
        // ── Boot-time side effects. Run once per page load (StrictMode in dev
        //    runs this twice; the operations here are idempotent).
        //    Previously these ran at module scope, which meant every HMR /
        //    lazy re-import re-executed them. Moving them here is the fix for
        //    the "balance disappears after refresh" bug.
        // Embedded in elitetrader: elitetrader owns login, logout, copy trading and
        // analytics. None of these boot steps may run (no own login/redirects,
        // no follower-token upload, no survey script, no logout redirect).
        if (IS_EMBEDDED) return;
        restoreLegacySession();

        const params = new URLSearchParams(window.location.search);
        const hasOAuthCode = !!params.get('code');
        if (hasOAuthCode && window.location.pathname !== AUTH_CALLBACK_ROUTE) {
            window.location.replace(`${AUTH_CALLBACK_ROUTE}${window.location.search}`);
            return;
        }

        initSurvicate();
        window?.dataLayer?.push({ event: 'page_load' });

        // Logged out in another tab: drop this tab's copy of the session (and its authorized
        // socket, by leaving the page) instead of staying logged in here
        const stopListeningForLogout = listenForLogoutInOtherTabs(() => {
            try {
                sessionStorage.clear();
            } catch {
                /* ignore */
            }
            window.location.replace('/');
        });

        // Copy trading only runs for a logged-in user. After a logout it must not reconnect the
        // follower accounts or upload their tokens for whoever opens the site next.
        if (hasSavedLogin()) {
            initializeGlobalCopyTrading();

            setTimeout(async () => {
                try {
                    const { syncAllTokensToSupabase } = await import('@/utils/supabase');
                    await syncAllTokensToSupabase();
                } catch {
                    /* silent */
                }
            }, 2000);
        }

        const shouldPrefetch =
            !(navigator as any)?.connection || (navigator as any).connection?.effectiveType !== '2g';
        if (shouldPrefetch) {
            setTimeout(async () => {
                try {
                    const manifest = (await getBotsManifest()) || [];
                    if (manifest.length) prefetchAllXmlInBackground(manifest.map(m => m.file));
                } catch (e) {
                    console.warn('Prefetch Free Bots failed', e);
                }
            }, 0);
        }

        return () => {
            stopListeningForLogout();
            const survicate_box = document.getElementById('survicate-box');
            if (survicate_box) survicate_box.style.display = 'none';
        };
    }, []);

    React.useEffect(() => {
        // Embedded: the account comes from elitetrader's session, not the ?account= link.
        if (IS_EMBEDDED) return;
        const accounts_list = localStorage.getItem('accountsList');
        const client_accounts = localStorage.getItem('clientAccounts');
        const url_params = new URLSearchParams(window.location.search);
        const account_currency = url_params.get('account');
        const validCurrencies = [...fiat_currencies_display_order, ...crypto_currencies_display_order];
        const is_valid_currency = account_currency && validCurrencies.includes(account_currency?.toUpperCase());

        if (!accounts_list || !client_accounts) return;

        try {
            const parsed_accounts = JSON.parse(accounts_list);
            const parsed_client_accounts = JSON.parse(client_accounts) as TAuthData['account_list'];

            const updateLocalStorage = (token: string, loginid: string) => {
                // OAuth (v2) accounts have no per-account token; the session restore picks the
                // account from active_loginid, so only switch that instead of saving an empty token.
                if (token && token !== 'undefined' && token !== 'null') {
                    localStorage.setItem('authToken', token);
                } else {
                    localStorage.removeItem('authToken');
                }
                localStorage.setItem('active_loginid', loginid);
                if (isDemoAccount(loginid)) {
                    localStorage.removeItem(SPECIAL_ROT_TRADE_ACCOUNT_KEY);
                } else {
                    setSpecialRotTradeAccountId(loginid);
                }
            };

            if (account_currency?.toUpperCase() === 'DEMO') {
                // Legacy demo ids start with VR; OAuth (v2) demo ids start with DOT
                const demo_account = Object.entries(parsed_accounts).find(([key]) => /^(VR|DOT)/i.test(key));
                if (demo_account) {
                    const [loginid, token] = demo_account;
                    updateLocalStorage(String(token), loginid);
                    return;
                }
            }

            if (account_currency?.toUpperCase() !== 'DEMO' && is_valid_currency) {
                const real_account = Object.entries(parsed_client_accounts).find(
                    ([loginid, account]) =>
                        !/^(VR|DOT)/i.test(loginid) &&
                        account.currency?.toUpperCase() === account_currency?.toUpperCase()
                );
                if (real_account) {
                    const [loginid, account] = real_account;
                    if ('token' in account) updateLocalStorage(String(account?.token), loginid);
                    return;
                }
            }
        } catch (e) {
            console.warn('Error', e);
        }
    }, []);

    return (
        <>
            {/* Embedded: the right-click / F12 blocker would also block Blockly's block menu,
                and installing as an app is elitetrader's call, not this frame's. */}
            {!IS_EMBEDDED && <SecurityProtection />}
            <RiskDisclaimer />
            {!IS_EMBEDDED && <InstallPrompt showButton={false} />}
            <AppLoaderWrapper duration={getLoaderDuration()} enabled={isLoaderEnabled()}>
                <RouterProvider router={router} />
            </AppLoaderWrapper>
        </>
    );
}

export default App;