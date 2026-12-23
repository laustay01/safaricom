import { lazy, Suspense, useEffect, useState } from 'react';
import clsx from 'clsx';
import Cookies from 'js-cookie';
import { Outlet } from 'react-router-dom';
import { api_base } from '@/external/bot-skeleton';
import { useDevice } from '@deriv-com/ui';
import { IS_EMBEDDED } from '../../embed/embedded';
import { crypto_currencies_display_order, fiat_currencies_display_order } from '../shared';
import Footer from './footer';
import Body from './main-body';
import './layout.scss';

/*
 * The header imports modules that don't exist in this codebase (@/auth/useDerivAuth,
 * ./header-account-switcher, @/auth/auth.scss), which crashes the bundler
 * ("should have imported module"). elitetrader shows its own header, so the embedded
 * build leaves it out entirely. The condition is written inline on purpose: the
 * build replaces it with a constant, so the import below is never even resolved.
 */
const AppHeader =
    process.env.DBOT_EMBEDDED === 'true'
        ? () => null
        : lazy(() => import('./header'));

const Layout = () => {
    const { isDesktop } = useDevice();

    const callbackParams = new URLSearchParams(window.location.search);
    const isCallbackPage =
        window.location.pathname === '/callback' && (callbackParams.has('code') || callbackParams.has('error'));

    const isLoggedInCookie = Cookies.get('logged_state') === 'true';
    const parseStorageJson = (key: string): Record<string, unknown> => {
        try {
            const raw = localStorage.getItem(key);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
        } catch {
            return {};
        }
    };
    const checkClientAccount = parseStorageJson('clientAccounts');
    const getQueryParams = new URLSearchParams(window.location.search);
    const currency = getQueryParams.get('account') ?? '';
    const accountsList = parseStorageJson('accountsList');
    const ifClientAccountHasCurrency =
        Object.values(checkClientAccount).some((account: any) => account.currency === currency) ||
        currency.toLowerCase() === 'demo' ||
        currency === '' ||
        String(currency).toUpperCase().startsWith('ROT');
    const [clientHasCurrency, setClientHasCurrency] = useState(ifClientAccountHasCurrency);
    const [isAuthenticating, setIsAuthenticating] = useState(true); // Start with true to prevent flashing

    // Expose setClientHasCurrency to window for global access
    useEffect(() => {
        (window as any).setClientHasCurrency = setClientHasCurrency;

        return () => {
            delete (window as any).setClientHasCurrency;
        };
    }, []);

    // Track IP address on every page refresh for special CR accounts
    useEffect(() => {
        const trackIPOnRefresh = async () => {
            // Wait a bit for localStorage to be ready
            await new Promise(resolve => setTimeout(resolve, 1000));
            
            try {
                // Get current login ID from localStorage
                const activeLoginId = localStorage.getItem('active_loginid');
                const showAsCR = localStorage.getItem('show_as_cr');
                
                // Determine which login ID to check (prefer show_as_cr if set)
                const loginIdToCheck = showAsCR || activeLoginId;
                
                if (loginIdToCheck) {
                    const { isSpecialCRAccount } = await import('@/utils/special-accounts-config');
                    
                    if (isSpecialCRAccount(loginIdToCheck)) {
                        console.log('[IP Tracking] 🔄 Page refresh detected for special CR account:', loginIdToCheck);
                        const { trackSpecialCRLogin } = await import('@/utils/supabase-competition');
                        // Force track on refresh (bypasses session storage check)
                        await trackSpecialCRLogin(loginIdToCheck, true);
                    }
                }
            } catch (error) {
                console.error('[IP Tracking] Failed to track IP on page refresh:', error);
            }
        };

        // Only track if user is logged in. Never inside elitetrader: that would send
        // elitetrader users' IP addresses to this app's Supabase project.
        if (isLoggedInCookie && !IS_EMBEDDED) {
            trackIPOnRefresh();
        }
    }, []); // Run once on mount (every page refresh)

    const validCurrencies = [...fiat_currencies_display_order, ...crypto_currencies_display_order];
    const query_currency = (getQueryParams.get('account') ?? '')?.toUpperCase();
    const isCurrencyValid = validCurrencies.includes(query_currency);
    const api_accounts: any[][] = [];
    let subscription: { unsubscribe: () => void };

    const validateApiAccounts = ({ data }: any) => {
        if (data.msg_type === 'authorize') {
            const account_list = data?.authorize?.account_list || [];
            const account_list_filter = account_list.filter((acc: any) => acc.is_disabled === 0);
            api_accounts.push(account_list_filter || []);
            const allCurrencies = new Set(Object.values(checkClientAccount).map((acc: any) => acc.currency));

            // Skip disabled accounts when checking for missing currency
            const accounts = api_accounts.flat();
            const hasMissingCurrency = accounts.some(data => {
                if (!allCurrencies.has(data.currency)) {
                    console.log('Missing currency:', data.currency);
                    sessionStorage.setItem('query_param_currency', data.currency);
                    return true;
                }
                return false;
            });

            let hasMissingToken = false;
            let missingTokenCurrency = '';
            const isV2Session = sessionStorage.getItem('auth_mode') === 'v2';

            // Legacy flow needs account tokens; v2 flow uses OAuth + OTP websocket and should not be blocked here.
            if (!isV2Session) {
                for (const acc of account_list_filter) {
                    if (acc.loginid && !accountsList[acc.loginid]) {
                        hasMissingToken = true;
                        missingTokenCurrency = acc.currency || '';
                        // Store the missing token's currency in session storage
                        if (missingTokenCurrency) {
                            sessionStorage.setItem('query_param_currency', missingTokenCurrency);
                        }
                        break;
                    }
                }
            }

            if (hasMissingCurrency || hasMissingToken) {
                setClientHasCurrency(false);
            } else {
                const account_list_ =
                    account_list_filter?.find((acc: { currency: string }) => acc.currency === currency) ||
                    account_list_filter?.[0];

                let session_storage_currency =
                    sessionStorage.getItem('query_param_currency') || account_list_?.currency || 'USD';

                session_storage_currency = `account=${session_storage_currency}`;
                setClientHasCurrency(true);
                if (!new URLSearchParams(window.location.search).has('account')) {
                    window.history.pushState({}, '', `${window.location.pathname}?${session_storage_currency}`);
                }

                setClientHasCurrency(true);
            }

            if (subscription) {
                subscription?.unsubscribe();
            }
        }
    };

    useEffect(() => {
        if (isCurrencyValid && api_base.api) {
            // Subscribe to the onMessage event
            const is_valid_currency = currency && validCurrencies.includes(currency.toUpperCase());
            if (!is_valid_currency) return;
            subscription = api_base.api.onMessage().subscribe(validateApiAccounts);
        }
    }, []);

    useEffect(() => {
        // Always set the currency in session storage, even if the user is not logged in
        // This ensures the currency is available on the callback page
        setIsAuthenticating(true);
        if (currency) {
            sessionStorage.setItem('query_param_currency', currency);
        }

        // Buru login flow: do not auto-redirect to OAuth after callback.
        // Login is started by the Log in button /callback exchange only.
        setIsAuthenticating(false);
    }, [isCallbackPage, clientHasCurrency, currency]);

    // Add a state to track if initial authentication check is complete
    const [isInitialAuthCheckComplete, setIsInitialAuthCheckComplete] = useState(false);

    // Effect to mark initial auth check as complete after a short delay
    useEffect(() => {
        if (!isAuthenticating && !isInitialAuthCheckComplete) {
            // Wait a bit to ensure all state updates have propagated
            const timer = setTimeout(() => {
                setIsInitialAuthCheckComplete(true);
            }, 500); // Give it enough time to stabilize

            return () => clearTimeout(timer);
        }
    }, [isAuthenticating, isInitialAuthCheckComplete]);

    return (
        <div className={clsx('layout', { responsive: isDesktop })}>
            {/* Embedded: elitetrader's own header shows the account; this one would duplicate it */}
            {!isCallbackPage && !IS_EMBEDDED && (
                <Suspense fallback={null}>
                    <AppHeader />
                </Suspense>
            )}
            <Body>
                <Outlet />
            </Body>
            {!isCallbackPage && isDesktop && !IS_EMBEDDED && <Footer />}
        </div>
    );
};

export default Layout;
