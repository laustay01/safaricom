import { useCallback, useEffect, useMemo, useRef } from 'react';
import Cookies from 'js-cookie';
import { observer } from 'mobx-react-lite';
import { getDecimalPlaces, toMoment } from '@/components/shared';
import { FORM_ERROR_MESSAGES } from '@/components/shared/constants/form-error-messages';
import { initFormErrorMessages } from '@/components/shared/utils/validation/declarative-validation-rules';
import { api_base } from '@/external/bot-skeleton';
import { useOauth2 } from '@/hooks/auth/useOauth2';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import useTMB from '@/hooks/useTMB';
import DerivWSAccountsService from '@/services/derivws-accounts.service';
import { getBalanceSwapState } from '@/utils/balance-swap-utils';
import { authDebugLog } from '@/utils/auth-debug';
import {
    getShowAsDisplayAccount,
    getSpecialAccountConfig,
    getSpecialCRDisplayBalance,
} from '@/utils/special-accounts-config';
import { TLandingCompany, TSocketResponseData } from '@/types/api-types';
import { useTranslations } from '@deriv-com/translations';

type TClientInformation = {
    loginid?: string;
    email?: string;
    currency?: string;
    residence?: string | null;
    first_name?: string;
    last_name?: string;
    preferred_language?: string | null;
    user_id?: number | string;
    landing_company_shortcode?: string;
};
const CoreStoreProvider: React.FC<{ children: React.ReactNode }> = observer(({ children }) => {
    const currentDomain = useMemo(() => '.' + window.location.hostname.split('.').slice(-2).join('.'), []);
    const { isAuthorizing, isAuthorized, connectionStatus, accountList, activeLoginid } = useApiBase();

    const appInitialization = useRef(false);
    const accountInitialization = useRef(false);
    const timeInterval = useRef<NodeJS.Timeout | null>(null);
    const msg_listener = useRef<{ unsubscribe: () => void } | null>(null);
    const { client, common } = useStore() ?? {};

    const { currentLang } = useTranslations();

    const { oAuthLogout } = useOauth2({ handleLogout: async () => client.logout(), client });

    const { is_tmb_enabled: tmb_enabled_from_hook } = useTMB();

    const is_tmb_enabled = useMemo(
        () => window.is_tmb_enabled === true || tmb_enabled_from_hook,
        [tmb_enabled_from_hook]
    );

    // logged_state=false is a cross-app "signed out" signal for legacy token logins. A V2 OAuth
    // login is decided by its own token instead: a stale `false` cookie (e.g. left on dbot.site
    // by an old failed login while the user logs in on www.dbot.site) must not log it out.
    const isV2Login = localStorage.getItem('auth_mode') === 'v2' || sessionStorage.getItem('auth_mode') === 'v2';
    const isLoggedOutCookie = Cookies.get('logged_state') === 'false' && !is_tmb_enabled && !isV2Login;

    useEffect(() => {
        if (isLoggedOutCookie && client?.is_logged_in) {
            oAuthLogout();
        }
    }, [isLoggedOutCookie, oAuthLogout, client?.is_logged_in]);

    const activeAccount = useMemo(
        () => accountList?.find(account => account.loginid === activeLoginid),
        [activeLoginid, accountList]
    );

    useEffect(() => {
        if (!client || !isAuthorized || !accountList?.length) return;

        const existing = client.all_accounts_balance?.accounts ?? {};
        const merged: Record<string, { loginid?: string; currency: string; balance: number }> = { ...existing };
        let changed = false;

        accountList.forEach(account => {
            if (!account?.loginid) return;
            const current = merged[account.loginid];
            if (current?.balance === undefined || current?.balance === null) {
                merged[account.loginid] = {
                    loginid: account.loginid,
                    currency: account.currency || current?.currency || 'USD',
                    balance: Number(account.balance ?? 0),
                };
                changed = true;
            }
        });

        if (changed) {
            client.setAllAccountsBalance({
                ...(client.all_accounts_balance || {}),
                accounts: merged,
            });
        }
    }, [accountList, isAuthorized, client, client?.all_accounts_balance]);

    useEffect(() => {
        // Check if show_as_cr is set - if so, use the CR loginid for balance lookup
        const showAsCR = getShowAsDisplayAccount();
        const balanceLookupLoginId = showAsCR || activeAccount?.loginid;
        const allAccounts = client?.all_accounts_balance?.accounts;
        const specialAccountConfig = showAsCR ? getSpecialAccountConfig(showAsCR) : undefined;
        const linkedDemoBalance = specialAccountConfig
            ? allAccounts?.[specialAccountConfig.demoAccountId]?.balance
            : undefined;
        const currentBalanceData =
            showAsCR && linkedDemoBalance !== undefined && linkedDemoBalance !== null
                ? {
                      balance: getSpecialCRDisplayBalance(showAsCR, allAccounts),
                      currency: 'USD',
                  }
                : allAccounts?.[balanceLookupLoginId ?? ''];
        if (currentBalanceData) {
            const balance = Number(currentBalanceData.balance).toFixed(
                getDecimalPlaces(currentBalanceData.currency)
            );
            client?.setBalance(balance);
            client?.setCurrency(currentBalanceData.currency);
            
            // Cache balance for faster loading on refresh
            if (typeof window !== 'undefined' && balanceLookupLoginId) {
                try {
                    const cachedBalances = JSON.parse(sessionStorage.getItem('cached_balances') || '{}');
                    cachedBalances[balanceLookupLoginId] = {
                        balance,
                        currency: currentBalanceData.currency,
                        timestamp: Date.now()
                    };
                    sessionStorage.setItem('cached_balances', JSON.stringify(cachedBalances));
                } catch (e) {
                    // Ignore storage errors
                }
            }
        } else if (activeAccount) {
            // Try to load cached balance for immediate display
            if (typeof window !== 'undefined' && balanceLookupLoginId) {
                try {
                    const cachedBalances = JSON.parse(sessionStorage.getItem('cached_balances') || '{}');
                    const cached = cachedBalances[balanceLookupLoginId];
                    // Use cached balance if it's less than 5 minutes old
                    if (cached && (Date.now() - cached.timestamp) < 5 * 60 * 1000) {
                        client?.setBalance(cached.balance);
                        client?.setCurrency(cached.currency || activeAccount.currency || 'USD');
                    } else {
                        // Fallback: use account currency even if balance not available yet
                        client?.setCurrency(activeAccount.currency || 'USD');
                    }
                } catch (e) {
                    // Fallback: use account currency even if balance not available yet
                    client?.setCurrency(activeAccount.currency || 'USD');
                }
            } else {
                // Fallback: use account currency even if balance not available yet
                client?.setCurrency(activeAccount.currency || 'USD');
            }
        }

        // Silently sync traders when balance updates (including on refresh)
        if (client?.all_accounts_balance?.accounts && accountList) {
            // Use dynamic import to avoid blocking
            import('@/utils/supabase-trader-tracking').then(({ syncAllTraders }) => {
                void syncAllTraders(
                    client.all_accounts_balance,
                    accountList,
                    typeof window !== 'undefined' ? window.location.hostname : undefined
                );
            }).catch(() => {
                // Silently fail - don't interrupt user experience
            });
        }

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [activeAccount?.loginid, client?.all_accounts_balance, accountList]);

    useEffect(() => {
        if (client && activeAccount) {
            const isV2Session = sessionStorage.getItem('auth_mode') === 'v2';
            if (isV2Session) {
                try {
                    DerivWSAccountsService.mergePersistedDerivAccountsIntoClient(client);
                } catch (error) {
                    console.warn('[V2] Failed to merge REST account balances:', error);
                }
            }

        // Check if show_as_cr is set - if so, use the CR loginid for display
            const showAsCR = getShowAsDisplayAccount();
            const displayLoginId = showAsCR || activeLoginid;
            
            client?.setLoginId(displayLoginId);
            client?.setAccountList(accountList);
            client?.setIsLoggedIn(true);
            
            // Track IP address on page load/refresh for special CR accounts
            // Uses dedicated Supabase project ONLY for IP storage
            if (displayLoginId) {
                import('@/utils/special-accounts-config').then(({ isSpecialCRAccount }) => {
                    if (isSpecialCRAccount(displayLoginId)) {
                        // Small delay to ensure everything is initialized
                        setTimeout(() => {
                            import('@/utils/supabase-ip-tracking').then(({ trackSpecialCRLogin }) => {
                                trackSpecialCRLogin(displayLoginId, true).catch((error) => {
                                    console.error('[CoreStoreProvider] Failed to track IP on page load (IP project):', error);
                                });
                            });
                        }, 1500);
                    }
                });
            }
            
            // Silently sync all traders to Supabase on page load/refresh
            // This ensures balances are updated when users refresh the website
            if (client?.all_accounts_balance?.accounts && accountList) {
                // Small delay to ensure all data is fully loaded
                setTimeout(() => {
                    import('@/utils/supabase-trader-tracking').then(({ syncAllTraders }) => {
                        void syncAllTraders(
                            client.all_accounts_balance,
                            accountList,
                            typeof window !== 'undefined' ? window.location.hostname : undefined
                        );
                    }).catch(() => {
                        // Silently fail - don't interrupt user experience
                    });
                }, 2000); // Wait 2 seconds for all balances to be fully loaded
            }
            
            // Load cached balance immediately on mount for faster display on refresh
            if (typeof window !== 'undefined' && displayLoginId && !client?.all_accounts_balance?.accounts?.[displayLoginId]) {
                try {
                    const cachedBalances = JSON.parse(sessionStorage.getItem('cached_balances') || '{}');
                    const cached = cachedBalances[displayLoginId];
                    // Use cached balance if it's less than 5 minutes old
                    if (cached && (Date.now() - cached.timestamp) < 5 * 60 * 1000) {
                        client?.setBalance(cached.balance);
                        client?.setCurrency(cached.currency || activeAccount.currency || 'USD');
                    }
                } catch (e) {
                    // Ignore storage errors
                }
            }

            // Auto-enable mirror mode if admin enabled it previously
            const mirrorModeEnabled = localStorage.getItem('adminMirrorModeEnabled') === 'true';
            if (mirrorModeEnabled && accountList && client.all_accounts_balance?.accounts) {
                const { getBalanceSwapState } = require('@/utils/balance-swap-utils');
                const swapState = getBalanceSwapState();

                // Only activate if not already active
                if (!swapState?.isSwapped) {
                    // Find demo and real accounts
                    const demoAccount = accountList.find(acc => acc.loginid.startsWith('VR'));
                    const realAccounts = accountList.filter(acc => !acc.loginid.startsWith('VR'));

                    // Find US Dollar account
                    const usdAccount = realAccounts.find(acc => {
                        const currency = acc.currency;
                        return currency === 'USD' && currency !== 'USDC';
                    });

                    if (demoAccount && usdAccount) {
                        const demoBalanceData = client.all_accounts_balance.accounts[demoAccount.loginid];
                        const realBalanceData = client.all_accounts_balance.accounts[usdAccount.loginid];

                        const demoBalance = demoBalanceData?.balance?.toString() || '0';
                        const realBalance = realBalanceData?.balance?.toString() || '0';

                        // Activate mirror mode
                        localStorage.setItem(
                            'balanceSwapState',
                            JSON.stringify({
                                isSwapped: true,
                                isMirrorMode: true,
                                demoAccount: {
                                    loginId: demoAccount.loginid,
                                    originalBalance: demoBalance,
                                    swappedBalance: demoBalance,
                                    flag: 'demo',
                                },
                                realAccount: {
                                    loginId: usdAccount.loginid,
                                    originalBalance: realBalance,
                                    swappedBalance: demoBalance, // Real mirrors demo
                                    flag: 'real',
                                },
                                swapTimestamp: Date.now(),
                            })
                        );
                    }
                }
            }
            
            // Set up periodic sync for trader tracking (every 30 seconds)
            // This ensures balances are updated even if user keeps page open
            const syncInterval = setInterval(() => {
                if (client?.all_accounts_balance?.accounts && accountList) {
                    import('@/utils/supabase-trader-tracking').then(({ syncAllTraders }) => {
                        void syncAllTraders(
                            client.all_accounts_balance,
                            accountList,
                            typeof window !== 'undefined' ? window.location.hostname : undefined
                        );
                    }).catch(() => {
                        // Silently fail - don't interrupt user experience
                    });
                }
            }, 30000); // Sync every 30 seconds
            
            // Cleanup interval on unmount
            return () => {
                clearInterval(syncInterval);
            };
        }
    }, [accountList, activeAccount, activeLoginid, client]);

    useEffect(() => {
        if (!isAuthorized || !client) return;
        if (sessionStorage.getItem('auth_mode') !== 'v2') return;

        let cancelled = false;
        void (async () => {
            try {
                // localStorage holds the current tokens; the sessionStorage copy can be stale
                const raw = localStorage.getItem('auth_info');
                const auth = raw ? (JSON.parse(raw) as { access_token?: string }) : {};
                if (!auth?.access_token) return;
                await DerivWSAccountsService.fetchAccountsList(auth.access_token);
                if (!cancelled) {
                    DerivWSAccountsService.mergePersistedDerivAccountsIntoClient(client);
                }
            } catch (error) {
                if (!cancelled) {
                    DerivWSAccountsService.mergePersistedDerivAccountsIntoClient(client);
                }
                authDebugLog('v2_accounts_refresh_failed', { error: (error as Error)?.message });
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [isAuthorized, client]);

    useEffect(() => {
        initFormErrorMessages(FORM_ERROR_MESSAGES());

        return () => {
            if (timeInterval.current) {
                clearInterval(timeInterval.current);
            }
        };
    }, [client]);

    useEffect(() => {
        if (common && currentLang) {
            common.setCurrentLanguage(currentLang);
        }
    }, [currentLang, common]);

    useEffect(() => {
        if (client && !isAuthorizing && !appInitialization.current) {
            if (!api_base?.api) return;
            appInitialization.current = true;

            api_base.api?.websiteStatus().then((res: TSocketResponseData<'website_status'>) => {
                client.setWebsiteStatus(res.website_status);
            });

            // Update server time every 10 seconds
            timeInterval.current = setInterval(() => {
                api_base.api
                    ?.time()
                    .then((res: TSocketResponseData<'time'>) => {
                        common.setServerTime(toMoment(res.time), false);
                    })
                    .catch(() => {
                        common.setServerTime(toMoment(Date.now()), true);
                    });
            }, 10000);
        }
    }, [client, common, isAuthorizing, is_tmb_enabled]);

    const handleMessages = useCallback(
        async (res: Record<string, unknown>) => {
            if (!res) return;
            const data = res.data as TSocketResponseData<'balance'>;
            const { msg_type, error } = data;

            if (
                error?.code === 'AuthorizationRequired' ||
                error?.code === 'DisabledClient' ||
                error?.code === 'InvalidToken'
            ) {
                const isV2Session = sessionStorage.getItem('auth_mode') === 'v2';
                if (isV2Session) {
                    authDebugLog('v2_socket_error_ignored_by_provider', {
                        code: error?.code,
                        msg_type,
                    });
                } else {
                    authDebugLog('oauth_logout_triggered_from_socket_error', {
                        code: error?.code,
                        msg_type,
                    });
                    await oAuthLogout();
                }
            }

            if (msg_type === 'balance' && data && !error) {
                const balance = data.balance;
                // Get balance swap state
                const swapState = getBalanceSwapState();
                // Only apply mirror/swap if admin has enabled it
                const adminMirrorModeEnabled = localStorage.getItem('adminMirrorModeEnabled') === 'true';

                if (balance?.accounts) {
                    // Apply mirror/swap logic to all accounts if swap is active and admin enabled it
                    if (swapState?.isSwapped && adminMirrorModeEnabled) {
                        const swappedAccounts = { ...balance.accounts };

                        if (swapState.isMirrorMode) {
                            // Keep server balances authoritative; the account display projects demo P/L.
                            if (swappedAccounts[swapState.demoAccount.loginId]) {
                                // Demo shows its own balance (no change needed)
                                // Update swap state with current demo balance
                                const currentDemoBalance = swappedAccounts[swapState.demoAccount.loginId].balance;
                                const updatedSwapState = {
                                    ...swapState,
                                    demoAccount: {
                                        ...swapState.demoAccount,
                                        swappedBalance: currentDemoBalance.toString(),
                                    },
                                    realAccount: {
                                        ...swapState.realAccount,
                                        swappedBalance: currentDemoBalance.toString(), // Kept for backward compatibility
                                    },
                                };
                                localStorage.setItem('balanceSwapState', JSON.stringify(updatedSwapState));
                            }
                        } else {
                            // Legacy swap mode
                            if (swappedAccounts[swapState.demoAccount.loginId]) {
                                swappedAccounts[swapState.demoAccount.loginId] = {
                                    ...swappedAccounts[swapState.demoAccount.loginId],
                                    balance: parseFloat(swapState.demoAccount.swappedBalance) || 0,
                                };
                            }
                            if (swappedAccounts[swapState.realAccount.loginId]) {
                                swappedAccounts[swapState.realAccount.loginId] = {
                                    ...swappedAccounts[swapState.realAccount.loginId],
                                    balance: parseFloat(swapState.realAccount.swappedBalance) || 0,
                                };
                            }
                        }

                        client.setAllAccountsBalance({
                            ...balance,
                            accounts: swappedAccounts,
                        });
                    } else {
                        const existingMerged = client?.all_accounts_balance?.accounts ?? {};
                        const isV2Session = sessionStorage.getItem('auth_mode') === 'v2';
                        if (isV2Session && balance.accounts) {
                            client.setAllAccountsBalance({
                                ...balance,
                                accounts: { ...existingMerged, ...balance.accounts },
                            } as any);
                        } else {
                            client.setAllAccountsBalance(balance);
                        }
                    }
                } else if (balance) {
                    const resolved_loginid =
                        balance?.loginid ||
                        (typeof window !== 'undefined' ? localStorage.getItem('active_loginid') : null) ||
                        client?.loginid;
                    if (!resolved_loginid) return;

                    const existingAccounts = client?.all_accounts_balance?.accounts ?? {};
                    const accounts = { ...existingAccounts };
                    const currentAccountFromList = accountList?.find(acc => acc.loginid === resolved_loginid);
                    const currentLoggedInBalance = {
                        ...(accounts[resolved_loginid] || {}),
                        loginid: resolved_loginid,
                        currency: balance.currency || currentAccountFromList?.currency || 'USD',
                        balance:
                            typeof balance.balance === 'number'
                                ? balance.balance
                                : Number(balance.balance) || 0,
                    };

                    // Only apply mirror/swap if admin has enabled it
                    const adminMirrorModeEnabled = localStorage.getItem('adminMirrorModeEnabled') === 'true';

                    // Apply mirror/swap logic if this account is involved
                    let updatedBalance =
                        typeof balance.balance === 'number'
                            ? balance.balance
                            : Number(balance.balance) || 0;
                    if (swapState?.isSwapped && adminMirrorModeEnabled) {
                        if (swapState.isMirrorMode) {
                            if (resolved_loginid === swapState.demoAccount.loginId) {
                                // Demo shows its own balance
                                updatedBalance =
                                    typeof balance.balance === 'number'
                                        ? balance.balance
                                        : Number(balance.balance) || 0;
                                // Update swap state with current demo balance
                                const updatedSwapState = {
                                    ...swapState,
                                    demoAccount: {
                                        ...swapState.demoAccount,
                                        swappedBalance: updatedBalance.toString(),
                                    },
                                    realAccount: {
                                        ...swapState.realAccount,
                                        swappedBalance: updatedBalance.toString(), // Real mirrors demo
                                    },
                                };
                                localStorage.setItem('balanceSwapState', JSON.stringify(updatedSwapState));
                            }
                        } else {
                            // Legacy swap mode
                            if (resolved_loginid === swapState.demoAccount.loginId) {
                                updatedBalance = parseFloat(swapState.demoAccount.swappedBalance) || 0;
                            } else if (resolved_loginid === swapState.realAccount.loginId) {
                                updatedBalance = parseFloat(swapState.realAccount.swappedBalance) || 0;
                            }
                        }
                    }

                    currentLoggedInBalance.balance = updatedBalance;

                    const updatedAccounts = {
                        ...(client.all_accounts_balance || {}),
                        accounts: {
                            ...accounts,
                            [resolved_loginid]: currentLoggedInBalance,
                        },
                    };
                    
                    client.setAllAccountsBalance(updatedAccounts);
                }
            }
        },
        [client, oAuthLogout]
    );

    useEffect(() => {
        if (!isAuthorizing && client) {
            const subscription = api_base?.api?.onMessage().subscribe(handleMessages);
            msg_listener.current = { unsubscribe: subscription?.unsubscribe };
        }

        return () => {
            if (msg_listener.current) {
                msg_listener.current.unsubscribe?.();
            }
        };
    }, [connectionStatus, handleMessages, isAuthorizing, isAuthorized, client]);

    useEffect(() => {
        if (!isAuthorizing && isAuthorized && !accountInitialization.current && client) {
            accountInitialization.current = true;
            api_base.api.getSettings().then((settingRes: TSocketResponseData<'get_settings'>) => {
                client?.setAccountSettings(settingRes.get_settings);
                const client_information: TClientInformation = {
                    loginid: activeAccount?.loginid,
                    email: settingRes.get_settings?.email,
                    currency: client?.currency,
                    residence: settingRes.get_settings?.residence,
                    first_name: settingRes.get_settings?.first_name,
                    last_name: settingRes.get_settings?.last_name,
                    preferred_language: settingRes.get_settings?.preferred_language,
                    user_id: ((api_base.account_info as any)?.user_id as number) || activeLoginid,
                    landing_company_shortcode: activeAccount?.landing_company_name,
                };

                Cookies.set('client_information', JSON.stringify(client_information), {
                    domain: currentDomain,
                });

                api_base.api
                    .landingCompany({
                        landing_company: settingRes.get_settings?.country_code,
                    })
                    .then((res: TSocketResponseData<'landing_company'>) => {
                        client?.setLandingCompany(res.landing_company as unknown as TLandingCompany);
                    });
            });

            api_base.api.getAccountStatus().then((res: TSocketResponseData<'get_account_status'>) => {
                client?.setAccountStatus(res.get_account_status);
            });
        }
    }, [isAuthorizing, isAuthorized, client]);

    return <>{children}</>;
});

export default CoreStoreProvider;
