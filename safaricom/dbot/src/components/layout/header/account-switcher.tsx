import { useEffect, useState } from 'react';
import { lazy, Suspense, useMemo } from 'react';
import { observer } from 'mobx-react-lite';
import { CurrencyIcon } from '@/components/currency/currency-icon';
import { addComma, getDecimalPlaces } from '@/components/shared';
import Popover from '@/components/shared_ui/popover';
import { api_base } from '@/external/bot-skeleton';
import { useOauth2 } from '@/hooks/auth/useOauth2';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { getAccountDisplayInfo, getBalanceSwapState } from '@/utils/balance-swap-utils';
import { waitForDomElement } from '@/utils/dom-observer';
import { isDemoAccount } from '@/utils/account-helpers';
import {
    clearShowAsDisplayAccount,
    getDemoAccountIdForSpecialROT,
    getShowAsDisplayAccount,
    getSpecialRotTradeAccountId,
    getSpecialROTDisplayId,
    isSpecialROTDisplayAccount,
    setSpecialRotTradeAccountId,
    setShowAsDisplayAccount,
    SPECIAL_ROT_ACCOUNTS,
} from '@/utils/special-accounts-config';
import { getSpecialRotUiDisplayBalance } from '@/utils/special-rot-ui-outcomes';
import { localize } from '@deriv-com/translations';
import { AccountSwitcher as UIAccountSwitcher, Loader, useDevice } from '@deriv-com/ui';
import DemoAccounts from './common/demo-accounts';
import RealAccounts from './common/real-accounts';
import { TAccountSwitcher, TAccountSwitcherProps, TModifiedAccount } from './common/types';
import { LOW_RISK_COUNTRIES } from './utils';
import './account-switcher.scss';

const AccountInfoWallets = lazy(() => import('./wallets/account-info-wallets'));

const tabs_labels = {
    demo: localize('Demo'),
    real: localize('Real'),
};

const isV2AuthMode = () => sessionStorage.getItem('auth_mode') === 'v2';

const refreshV2WebSocketURLForAccount = async (accountId: string) => {
    // localStorage holds the current tokens; this tab's sessionStorage copy can be stale or logged out
    const authInfoRaw = localStorage.getItem('auth_info');
    if (!authInfoRaw) return;

    try {
        const parsed = JSON.parse(authInfoRaw) as { access_token?: string };
        if (!parsed?.access_token) return;

        const { DerivWSAccountsService } = await import('@/services/derivws-accounts.service');
        const v2WsUrl = await DerivWSAccountsService.fetchOTPWebSocketURL(parsed.access_token, accountId);
        sessionStorage.setItem('auth_mode', 'v2');
        localStorage.setItem('auth_mode', 'v2');
        sessionStorage.setItem('v2_ws_url', v2WsUrl);
        sessionStorage.setItem('v2_otp_account_id', accountId);
    } catch (error) {
        console.warn('[V2] Failed to refresh websocket URL for account switch:', error);
    }
};

const RenderAccountItems = ({
    isVirtual,
    modifiedCRAccountList,
    modifiedMFAccountList,
    modifiedVRTCRAccountList,
    switchAccount,
    activeLoginId,
    client,
}: TAccountSwitcherProps) => {
    const { oAuthLogout } = useOauth2({ handleLogout: async () => client.logout(), client });
    const is_low_risk_country = LOW_RISK_COUNTRIES().includes(client.account_settings?.country_code ?? '');
    const is_virtual = !!isVirtual;
    const residence = client.residence;

    const adminMirrorModeEnabled =
        typeof window !== 'undefined' && localStorage.getItem('adminMirrorModeEnabled') === 'true';
    const swapState = getBalanceSwapState();

    const isAdminMode = adminMirrorModeEnabled && swapState?.isSwapped && swapState?.isMirrorMode;
    const handleAccountSwitch = (loginId: number) => {
        if (isAdminMode && typeof window !== 'undefined') {
            localStorage.setItem('adminSwitchingFromRealTab', (!isVirtual).toString());
        }
        switchAccount(loginId);
    };

    useEffect(() => {
        const parent_container = document.getElementsByClassName('account-switcher-panel')?.[0] as HTMLDivElement;
        if (!isVirtual && parent_container) {
            parent_container.style.maxHeight = '70vh';
            waitForDomElement('.deriv-accordion__content', parent_container)?.then((accordionElement: unknown) => {
                const element = accordionElement as HTMLDivElement;
                if (element) {
                    element.style.maxHeight = '70vh';
                }
            });
        }
    }, [isVirtual]);

    if (is_virtual) {
        return (
            <>
                <DemoAccounts
                    modifiedVRTCRAccountList={modifiedVRTCRAccountList as TModifiedAccount[]}
                    switchAccount={handleAccountSwitch}
                    activeLoginId={activeLoginId}
                    isVirtual={is_virtual}
                    tabs_labels={tabs_labels}
                    oAuthLogout={oAuthLogout}
                    is_logging_out={client.is_logging_out}
                />
            </>
        );
    } else {
        return (
            <RealAccounts
                modifiedCRAccountList={modifiedCRAccountList as TModifiedAccount[]}
                modifiedMFAccountList={modifiedMFAccountList as TModifiedAccount[]}
                switchAccount={handleAccountSwitch}
                isVirtual={is_virtual}
                tabs_labels={tabs_labels}
                is_low_risk_country={is_low_risk_country}
                oAuthLogout={oAuthLogout}
                loginid={activeLoginId}
                is_logging_out={client.is_logging_out}
                upgradeable_landing_companies={client?.landing_companies?.all_company ?? null}
                residence={residence}
            />
        );
    }
};

const AccountSwitcher = observer(({ activeAccount }: TAccountSwitcher) => {
    const { isDesktop } = useDevice();
    const { accountList } = useApiBase();
    const { ui, run_panel, client } = useStore();
    const { accounts } = client;
    const { toggleAccountsDialog, is_accounts_switcher_on, account_switcher_disabled_message } = ui;
    const { is_stop_button_visible } = run_panel;
    const has_wallet = Object.keys(accounts).some(id => accounts[id].account_category === 'wallet');

    // --- ROT overlay: re-render the dropdown list when the display balance changes ---
    const [rotOverlayTick, setRotOverlayTick] = useState(0);
    useEffect(() => {
        const onUpdate = () => setRotOverlayTick(t => t + 1);
        window.addEventListener('special-rot-ui-overlay-updated', onUpdate);
        const onStorage = (e: StorageEvent) => {
            if (e.key && e.key.startsWith('special_rot_ui_outcomes')) onUpdate();
        };
        window.addEventListener('storage', onStorage);
        return () => {
            window.removeEventListener('special-rot-ui-overlay-updated', onUpdate);
            window.removeEventListener('storage', onStorage);
        };
    }, []);
    // ------------------------------------------------------------------------------

    const enrichedAccountList = useMemo(() => {
        const list = [...(accountList || [])];
        SPECIAL_ROT_ACCOUNTS.forEach(config => {
            const ownsLinkedDemo = list.some(
                account =>
                    String(account.loginid || '').toUpperCase() === String(config.demoAccountId || '').toUpperCase()
            );
            if (!ownsLinkedDemo) return;
            if (!list.find(account => account.loginid === config.loginid)) {
                list.push({
                    loginid: config.loginid,
                    currency: 'USD',
                    is_virtual: 0,
                } as (typeof list)[number]);
            }
        });
        return list;
    }, [accountList]);

    const modifiedAccountList = useMemo(() => {
        const showAsRot = getShowAsDisplayAccount();
        return enrichedAccountList.map(account => {
            const isSpecialRot = !isDemoAccount(account.loginid) && isSpecialROTDisplayAccount(account.loginid);
            const balanceData = client?.all_accounts_balance?.accounts?.[account.loginid];
            const originalBalanceNum =
                balanceData?.balance !== undefined && balanceData?.balance !== null
                    ? Number(balanceData.balance)
                    : 0;
            const originalBalance = originalBalanceNum.toString();

            const accountDataWithBalance = {
                ...account,
                balance: originalBalance,
                is_virtual: isSpecialRot ? 0 : account.is_virtual,
            };

            const accountDisplay = getAccountDisplayInfo(
                account.loginid,
                accountDataWithBalance,
                client?.all_accounts_balance,
                false
            );

            // Determine the *raw* balance (what Deriv reports for this account).
            let rawBalance: number;
            if (accountDisplay.balance != null && accountDisplay.balance !== '') {
                const parsed =
                    typeof accountDisplay.balance === 'string'
                        ? parseFloat(String(accountDisplay.balance).replace(/,/g, ''))
                        : Number(accountDisplay.balance);
                rawBalance = Number.isFinite(parsed) ? parsed : originalBalanceNum;
            } else {
                rawBalance = originalBalanceNum;
            }

            // ── Read the same display value the header uses ──────────────────
            // For ROT accounts: returns the stored `displayBalance` from
            // localStorage (seed, minus pending, plus settled P/L). For any
            // other account: returns `rawBalance` clamped, unchanged.
            //
            // Replaces the old `applySpecialRotUiBalance(raw, loginid)` call,
            // which only added the `overlay` field and used the lagging
            // raw-API path.
            const displayBalance = getSpecialRotUiDisplayBalance(rawBalance, account.loginid);
            // ────────────────────────────────────────────────────────────────

            const displayIsVirtual = isSpecialRot ? false : isDemoAccount(account.loginid);
            const isActive =
                showAsRot && isSpecialRot
                    ? account.loginid === showAsRot
                    : account.loginid === activeAccount?.loginid;

            return {
                ...account,
                balance: addComma(displayBalance?.toFixed(getDecimalPlaces(account.currency)) ?? '0'),
                currencyLabel: displayIsVirtual
                    ? tabs_labels.demo
                    : (client.website_status?.currencies_config?.[account?.currency]?.name ?? account?.currency),
                icon: <CurrencyIcon currency={account?.currency?.toLowerCase()} isVirtual={displayIsVirtual} />,
                isVirtual: displayIsVirtual,
                isActive,
            };
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        enrichedAccountList,
        client?.all_accounts_balance,
        client.website_status?.currencies_config,
        activeAccount?.loginid,
        rotOverlayTick,
    ]);

    const modifiedCRAccountList = useMemo(() => {
        return (
            modifiedAccountList?.filter(account => !account?.isVirtual && !account?.loginid?.toUpperCase()?.includes('MF')) ??
            []
        );
    }, [modifiedAccountList]);

    const modifiedMFAccountList = useMemo(() => {
        return (
            modifiedAccountList?.filter(account => !account?.isVirtual && account?.loginid?.toUpperCase()?.includes('MF')) ??
            []
        );
    }, [modifiedAccountList]);

    const modifiedVRTCRAccountList = useMemo(() => {
        return modifiedAccountList?.filter(account => account?.isVirtual) ?? [];
    }, [modifiedAccountList]);

    const switchAccount = async (loginId: number) => {
        const loginIdStr = loginId.toString();
        const isV2Session = isV2AuthMode();
        console.log('🔄 [ACCOUNT SWITCH] Starting switch to:', loginIdStr);
        console.log('🔄 [ACCOUNT SWITCH] Current active:', activeAccount?.loginid);
        console.log('🔄 [ACCOUNT SWITCH] Current show_as_cr:', localStorage.getItem('show_as_cr'));
        console.log('🔄 [ACCOUNT SWITCH] auth_mode v2?', isV2Session);

        const normalizedLoginId = loginIdStr;
        const showAsRot = getShowAsDisplayAccount();
        const isSwitchingToROT = isSpecialROTDisplayAccount(normalizedLoginId);
        const adminMirrorModeEnabled =
            typeof window !== 'undefined' && localStorage.getItem('adminMirrorModeEnabled') === 'true';
        const swapState = getBalanceSwapState();
        const isAdminMode = adminMirrorModeEnabled && swapState?.isSwapped && swapState?.isMirrorMode;

        if (
            normalizedLoginId === activeAccount?.loginid ||
            (showAsRot && isSwitchingToROT && normalizedLoginId === showAsRot)
        ) {
            console.log('🔄 [ACCOUNT SWITCH] Same account, skipping');
            return;
        }

        const account_list = JSON.parse(localStorage.getItem('accountsList') ?? '{}');
        console.log('🔄 [ACCOUNT SWITCH] Available accounts:', Object.keys(account_list));

        let actualLoginId = normalizedLoginId;
        let token = account_list[normalizedLoginId];
        let account_param: string;
        let isSwitchingToSpecialCR = isSwitchingToROT;
        const rotDisplayLoginId = getSpecialROTDisplayId(normalizedLoginId) || normalizedLoginId;

        if (isAdminMode && !isSwitchingToROT) {
            const selected_account = modifiedAccountList.find(acc => acc.loginid === normalizedLoginId);
            if (!selected_account) return;

            const switchingFromRealTab = typeof window !== 'undefined' &&
                localStorage.getItem('adminSwitchingFromRealTab') === 'true';

            if (selected_account.is_virtual) {
                actualLoginId = normalizedLoginId;
                token = account_list[normalizedLoginId];
                account_param = 'demo';
            } else {
                actualLoginId = normalizedLoginId;
                token = account_list[normalizedLoginId];
                account_param = selected_account.currency || 'USD';
            }

            if (switchingFromRealTab && selected_account.is_virtual && swapState) {
                localStorage.setItem('adminRealAccountUsingDemo', 'true');
                const realDisplayLoginId = swapState.realAccount.loginId;
                localStorage.setItem('adminRealAccountDisplayLoginId', realDisplayLoginId);
                const real_account = accountList?.find(acc => acc.loginid === realDisplayLoginId);
                account_param = real_account?.currency || 'USD';
            } else {
                localStorage.removeItem('adminRealAccountUsingDemo');
                localStorage.removeItem('adminRealAccountDisplayLoginId');
            }

            localStorage.setItem('account_type', selected_account.is_virtual && !switchingFromRealTab ? 'demo' : 'real');

            if (typeof window !== 'undefined') {
                localStorage.removeItem('adminSwitchingFromRealTab');
            }
        } else {
            let selected_account = modifiedAccountList.find(acc => acc.loginid === normalizedLoginId);

            if (!selected_account) {
                const accountFromList = accountList?.find(acc => acc.loginid === normalizedLoginId);
                if (accountFromList) {
                    selected_account = {
                        loginid: accountFromList.loginid,
                        is_virtual: accountFromList.is_virtual ?? false,
                        currency: accountFromList.currency || 'USD',
                    } as any;
                }
            }

            const displayLoginId = rotDisplayLoginId;
            isSwitchingToSpecialCR = isSwitchingToROT;

            if (isSwitchingToSpecialCR) {
                const demoAccountId = getDemoAccountIdForSpecialROT(normalizedLoginId);
                const ownsLinkedDemo = Boolean(
                    demoAccountId &&
                        ((accountList || []).some(acc => acc.loginid === demoAccountId) ||
                            Object.keys(account_list).includes(demoAccountId))
                );
                if (!demoAccountId || !ownsLinkedDemo) {
                    clearShowAsDisplayAccount();
                    actualLoginId = normalizedLoginId;
                    account_param = selected_account?.currency || 'USD';
                    localStorage.setItem('active_loginid', normalizedLoginId);
                    localStorage.setItem('account_type', 'real');
                    isSwitchingToSpecialCR = false;
                } else {
                    const activeRealLoginId =
                        activeAccount?.loginid &&
                        !isDemoAccount(activeAccount.loginid) &&
                        !isSpecialROTDisplayAccount(activeAccount.loginid)
                            ? activeAccount.loginid
                            : null;
                    if (activeRealLoginId) setSpecialRotTradeAccountId(activeRealLoginId);

                    const selectedRealLoginId = getSpecialRotTradeAccountId();
                    const selectedRealAccount = accountList?.find(
                        account => account.loginid === selectedRealLoginId && !account.is_virtual
                    );
                    if (!selectedRealLoginId || !selectedRealAccount) {
                        ui.setAccountSwitcherDisabledMessage(
                            'Select a real Deriv account before switching to Special ROT. Special ROT trades use real funds.'
                        );
                        return;
                    }

                    token = account_list[selectedRealLoginId];
                    actualLoginId = selectedRealLoginId;
                    account_param = selectedRealAccount.currency || 'USD';
                    setShowAsDisplayAccount(displayLoginId || normalizedLoginId);
                    localStorage.setItem('active_loginid', selectedRealLoginId);
                    localStorage.setItem('account_type', 'real');
                }
            } else if (!selected_account) {
                console.error('❌ [ACCOUNT SWITCH] Account not found:', normalizedLoginId);
                return;
            } else {
                clearShowAsDisplayAccount();
                token = account_list[normalizedLoginId];
                if (!token && !isV2Session) {
                    console.error('❌ [ACCOUNT SWITCH] Token not found for:', normalizedLoginId);
                    return;
                }
                actualLoginId = normalizedLoginId;
                account_param = isDemoAccount(normalizedLoginId) || selected_account.is_virtual ? 'demo' : selected_account.currency;
                localStorage.setItem('active_loginid', normalizedLoginId);
                localStorage.setItem('account_type', account_param === 'demo' ? 'demo' : 'real');
                if (account_param !== 'demo') setSpecialRotTradeAccountId(normalizedLoginId);
            }

            localStorage.removeItem('adminRealAccountUsingDemo');
            localStorage.removeItem('adminRealAccountDisplayLoginId');
        }

        if (!token && !isV2Session) {
            console.error('❌ [ACCOUNT SWITCH] No token found!');
            return;
        }

        console.log('💾 [ACCOUNT SWITCH] Saving to localStorage:');
        console.log('   - authToken:', token ? `${String(token).substring(0, 10)}...` : '(none, v2 session)');
        console.log('   - active_loginid:', actualLoginId);
        console.log('   - show_as_cr:', localStorage.getItem('show_as_cr') || 'null');
        console.log('   - URL param:', account_param);

        if (token) {
            localStorage.setItem('authToken', token);
        } else if (isV2Session) {
            localStorage.removeItem('authToken');
        }
        localStorage.setItem('active_loginid', actualLoginId);

        if (isV2Session) {
            await refreshV2WebSocketURLForAccount(actualLoginId);
        }

        console.log('🔌 [ACCOUNT SWITCH] Initializing API...');

        try {
            await api_base?.init(true);

            let authAttempts = 0;
            const maxAuthAttempts = 10;
            while (!api_base?.is_authorized && authAttempts < maxAuthAttempts) {
                await new Promise(resolve => setTimeout(resolve, 200));
                authAttempts++;
            }

            if (!api_base?.is_authorized) {
                console.warn('⚠️ [ACCOUNT SWITCH] API not authorized after init, but continuing...');
            }

            console.log('✅ [ACCOUNT SWITCH] API initialized and authorized');
            console.log(
                '✅ [ACCOUNT SWITCH] API account_info.loginid:',
                (api_base.account_info as { loginid?: string } | undefined)?.loginid
            );

            if (isV2Session && client) {
                try {
                    const { DerivWSAccountsService } = await import('@/services/derivws-accounts.service');
                    const authRaw = localStorage.getItem('auth_info');
                    const auth = authRaw ? (JSON.parse(authRaw) as { access_token?: string }) : {};
                    if (auth.access_token) {
                        await DerivWSAccountsService.fetchAccountsList(auth.access_token);
                    }
                    DerivWSAccountsService.mergePersistedDerivAccountsIntoClient(client);
                } catch (e) {
                    console.warn('[V2] Post-switch account balance refresh failed:', e);
                    try {
                        const { DerivWSAccountsService } = await import('@/services/derivws-accounts.service');
                        DerivWSAccountsService.mergePersistedDerivAccountsIntoClient(client);
                    } catch {
                        /* ignore */
                    }
                }
            }
        } catch (error) {
            console.error('❌ [ACCOUNT SWITCH] API initialization error:', error);
        }

        if (client) {
            setTimeout(() => {
                const displayLoginId = isSwitchingToSpecialCR
                    ? rotDisplayLoginId
                    : ((api_base.account_info as { loginid?: string } | undefined)?.loginid || actualLoginId);
                client.setLoginId(displayLoginId);

                setTimeout(() => {
                    const liveBalance: number | undefined = (api_base.account_info as any)?.balance;
                    const liveCurrency: string = (api_base.account_info as any)?.currency || 'USD';
                    const liveLoginId: string = (api_base.account_info as any)?.loginid || actualLoginId;
                    const existing = client.all_accounts_balance?.accounts ?? {};

                    if (liveBalance !== undefined) {
                        client.setAllAccountsBalance(
                            {
                                accounts: {
                                    ...existing,
                                    [liveLoginId]: { balance: liveBalance, currency: liveCurrency },
                                },
                            } as unknown as Parameters<typeof client.setAllAccountsBalance>[0]
                        );
                    } else {
                        client.setAllAccountsBalance(
                            { accounts: { ...existing } } as unknown as Parameters<typeof client.setAllAccountsBalance>[0]
                        );
                    }

                    const displayEntry = client.all_accounts_balance?.accounts?.[displayLoginId];
                    const displayBalance = displayEntry?.balance ?? (isSwitchingToSpecialCR ? undefined : liveBalance);
                    if (displayBalance !== undefined && displayBalance !== null) {
                        client.setBalance(Number(displayBalance).toString());
                        client.setCurrency(displayEntry?.currency || liveCurrency);
                    }
                }, 300);
            }, 200);
        }

        const search_params = new URLSearchParams(window.location.search);
        search_params.set('account', account_param);
        window.history.pushState({}, '', `${window.location.pathname}?${search_params.toString()}`);

        console.log('✅ [ACCOUNT SWITCH] Complete!');
        console.log('   - API LoginID:', actualLoginId);
        console.log('   - Will Display As:', localStorage.getItem('show_as_cr') || actualLoginId);
        console.log('   - show_as_cr flag:', localStorage.getItem('show_as_cr') || 'null');
    };

    return (
        activeAccount &&
        (has_wallet ? (
            <Suspense fallback={<Loader />}>
                <AccountInfoWallets is_dialog_on={is_accounts_switcher_on} toggleDialog={toggleAccountsDialog} />
            </Suspense>
        ) : (
            <Popover
                className='run-panel__info'
                classNameBubble='run-panel__info--bubble'
                alignment='bottom'
                message={account_switcher_disabled_message}
                zIndex='5'
            >
                <UIAccountSwitcher
                    activeAccount={{ ...activeAccount, isVirtual: activeAccount.isVirtual }}
                    isDisabled={is_stop_button_visible}
                    tabsLabels={tabs_labels}
                    modalContentStyle={{
                        content: {
                            top: isDesktop ? '30%' : '50%',
                            borderRadius: '10px',
                        },
                    }}
                >
                    {/* Passed as an array: the library's Tabs maps over children and breaks on a single child */}
                    {[
                        <UIAccountSwitcher.Tab key='real' title={tabs_labels.real}>
                            <RenderAccountItems
                                modifiedCRAccountList={modifiedCRAccountList as TModifiedAccount[]}
                                modifiedMFAccountList={modifiedMFAccountList as TModifiedAccount[]}
                                modifiedVRTCRAccountList={modifiedVRTCRAccountList as TModifiedAccount[]}
                                switchAccount={switchAccount}
                                activeLoginId={activeAccount?.loginid}
                                client={client}
                                isVirtual={false}
                            />
                        </UIAccountSwitcher.Tab>,
                        <UIAccountSwitcher.Tab key='demo' title={tabs_labels.demo}>
                            <RenderAccountItems
                                modifiedCRAccountList={modifiedCRAccountList as TModifiedAccount[]}
                                modifiedMFAccountList={modifiedMFAccountList as TModifiedAccount[]}
                                modifiedVRTCRAccountList={modifiedVRTCRAccountList as TModifiedAccount[]}
                                switchAccount={switchAccount}
                                activeLoginId={activeAccount?.loginid}
                                client={client}
                                isVirtual={true}
                            />
                        </UIAccountSwitcher.Tab>,
                    ]}
                </UIAccountSwitcher>
            </Popover>
        ))
    );
});

export default AccountSwitcher;