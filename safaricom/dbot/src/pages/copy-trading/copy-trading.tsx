import { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { reaction } from 'mobx';
import { getAppId } from '@/components/shared/utils/config/config';
import { isDemoAccount } from '@/utils/account-helpers';
import { DerivWSAccountsService } from '@/services/derivws-accounts.service';
import { OAuthTokenExchangeService } from '@/services/oauth-token-exchange.service';
import {
    disconnectFollowerApi,
    getCopierApi,
    getFollowerAccountType,
    getFollowerBalance,
    getLastSelectedAccountType,
    prefetchCopierApis,
    refreshAllFollowerTokens,
    setLastSelectedAccountType,
    validateCopierToken,
} from '@/services/v2-copy-trading.service';
import CopyTradingManager from './copy-trading-manager';
import { getGlobalCopyTradingManager } from '@/app/App';
import Dialog from '@/components/shared_ui/dialog';
import { useStore } from '@/hooks/useStore';
import {
    getShowAsDisplayAccount,
    getSpecialAccountConfig,
    getSpecialCRDisplayBalance,
    isSpecialROTDisplayAccount,
    SPECIAL_ROT_ACCOUNTS,
} from '@/utils/special-accounts-config';
import { ensureRotTradingApiReady } from '@/utils/ensure-rot-trading-api';
import type ClientStore from '@/stores/client-store';
import './copy-trading.scss';

type TBalanceClient = Pick<ClientStore, 'all_accounts_balance' | 'setAllAccountsBalance' | 'loginid' | 'currency'>;

const getPrimaryRotId = () => SPECIAL_ROT_ACCOUNTS[0]?.loginid ?? '';

/** Mask last 5 characters for screenshot-safe display; full token stays in storage/system. */
const maskTokenForDisplay = (token: string): string => {
    const trimmed = token.trim();
    if (trimmed.length <= 5) return 'xxxxx'.slice(0, Math.max(trimmed.length, 1));
    return `${trimmed.slice(0, -5)}xxxxx`;
};

/** Last known follower balance per token, so re-renders show a value while refreshing. */
const followerBalanceCache = new Map<string, string>();

const loadFollowerBalance = (token: string, el: HTMLElement) => {
    void getFollowerBalance(token).then(result => {
        const text = result.ok ? `${(result.balance ?? 0).toFixed(2)} ${result.currency}` : 'Balance unavailable';
        if (result.ok) followerBalanceCache.set(token, text);
        if (el.isConnected) {
            el.textContent = text;
            el.title = result.ok ? 'Follower account balance' : result.error || '';
        }
    });
};

const isActiveSpecialRot = () => {
    const showAsRot = getShowAsDisplayAccount();
    return Boolean(showAsRot && isSpecialROTDisplayAccount(showAsRot));
};

const formatSpecialRotBalance = (balanceClient: TBalanceClient, primaryRotId: string) => {
    const accounts = balanceClient.all_accounts_balance?.accounts;
    const config = getSpecialAccountConfig(primaryRotId);
    const balance = getSpecialCRDisplayBalance(primaryRotId, accounts);
    const currency =
        accounts?.[primaryRotId]?.currency ||
        (config ? accounts?.[config.demoAccountId]?.currency : undefined) ||
        balanceClient.currency ||
        'USD';
    const hasData =
        accounts?.[primaryRotId]?.balance !== undefined ||
        (config && accounts?.[config.demoAccountId]?.balance !== undefined);

    return { text: `${balance.toFixed(2)} ${currency}`, hasData };
};

const applySpecialRotBalanceToPage = (balanceClient: TBalanceClient | undefined): boolean => {
    if (!balanceClient) return false;

    const primaryRotId = getPrimaryRotId();
    if (!primaryRotId || !isActiveSpecialRot()) return false;

    const loginEl = document.getElementById('login-id');
    if (loginEl) loginEl.textContent = `ROT: ${primaryRotId}`;

    const { text, hasData } = formatSpecialRotBalance(balanceClient, primaryRotId);
    if (!hasData) return false;

    const balEl = document.getElementById('bal-id');
    if (balEl) balEl.textContent = text;
    return true;
};

const CopyTrading = observer(() => {
    const { client } = useStore();
    const htmlContentRef = useRef<HTMLDivElement>(null);
    const managerRef = useRef<CopyTradingManager | null>(null);
    const [errorModalVisible, setErrorModalVisible] = useState(false);
    const [errorMessage, setErrorMessage] = useState('');
    const [isSyncing, setIsSyncing] = useState(false);
    const [demoToRealActive, setDemoToRealActive] = useState(false);
    const [copyTradingActive, setCopyTradingActive] = useState(false);
    const [successMessage, setSuccessMessage] = useState('');
    const [successMessage2, setSuccessMessage2] = useState('');
    const [tokenAccountType, setTokenAccountType] = useState<'demo' | 'real'>(getLastSelectedAccountType());

    useEffect(() => {
        if (htmlContentRef.current) {
            // Wait a bit for global manager to initialize if it hasn't yet
            const setupManager = () => {
                const globalManager = getGlobalCopyTradingManager();
                if (globalManager) {
                    managerRef.current = globalManager;
                    return true;
                }
                return false;
            };

            // Try immediately
            if (!setupManager()) {
                // If not available, wait a bit and try again (global might still be initializing)
                const retryInterval = setInterval(() => {
                    if (setupManager()) {
                        clearInterval(retryInterval);
                    }
                }, 100);

                // Stop retrying after 2 seconds
                setTimeout(() => {
                    clearInterval(retryInterval);
                    if (!managerRef.current) {
                        managerRef.current = new CopyTradingManager();
                    }
                }, 2000);
            }

            // Sync existing follower tokens from localStorage to the manager.
            // Demo -> Real uses the user's own v2 session account, so there is no
            // legacy master token to seed here.
            const syncTokensToManager = async () => {
                const manager = managerRef.current;
                if (!manager) return;

                // Wait for manager to restore state
                await new Promise(resolve => setTimeout(resolve, 100));

                const copyTokensArray = JSON.parse(localStorage.getItem('copyTokensArray') || '[]');
                for (const item of copyTokensArray) {
                    const token =
                        typeof item === 'string' ? item : typeof item?.token === 'string' ? item.token : '';
                    if (!token.trim()) continue;
                    if (!manager.copiers.find(c => c.token === token)) {
                        try {
                            manager.addCopier(token);
                        } catch (e) {
                            // Token might already exist, ignore
                        }
                    }
                }

                void import('@/utils/supabase').then(({ syncAllTokensToSupabase }) => syncAllTokensToSupabase());
            };

            // Sync tokens after a short delay to allow manager to initialize
            setTimeout(syncTokensToManager, 200);

            // Check initial states
            const isDemoToReal = localStorage.getItem('demo_to_real') === 'true';
            const isCopyTrading = localStorage.getItem('iscopyTrading') === 'true';
            setDemoToRealActive(isDemoToReal);
            setCopyTradingActive(isCopyTrading);

            // Initialize render table after React renders
            setTimeout(() => {
                renderTable();
            }, 100);
        }

        // Note: We DON'T cleanup the manager or replicator here
        // The global manager persists across tab changes so copy trading continues working
        // even when you're on Bot Builder or other tabs
        return () => {
            // Only cleanup UI-specific things, not the manager
        };
    }, []);

    // Demo to real handler (v2-only): mirror the user's own demo trades onto
    // their own real account using the authenticated v2 session.
    const handleDemoToReal = async () => {
        const isStart = !demoToRealActive;
        const manager = managerRef.current;
        if (!manager) return;

        if (!OAuthTokenExchangeService.isAuthenticated()) {
            setErrorMessage('Please log in with your Deriv account to use Demo to Real copy trading.');
            setErrorModalVisible(true);
            return;
        }

        if (isStart) {
            const activeLoginId = localStorage.getItem('active_loginid') || '';
            if (activeLoginId && !isDemoAccount(activeLoginId)) {
                setErrorMessage(
                    'Switch to your demo account first. Demo to Real mirrors trades only while you trade on demo.'
                );
                setErrorModalVisible(true);
                return;
            }

            const sessionAccounts = DerivWSAccountsService.getStoredAccounts() ?? [];
            const realAccount = sessionAccounts.find(account => account.account_type === 'real');
            if (!realAccount) {
                setErrorMessage('No real account found on your Deriv profile.');
                setErrorModalVisible(true);
                return;
            }

            localStorage.setItem('demo_to_real', 'true');
            localStorage.setItem('copy_trading.v2_real_account', realAccount.account_id);
            manager.enableReplication(true);
            prefetchCopierApis();
            setDemoToRealActive(true);
            setSuccessMessage('Demo to Real copy trading started successfully');
            setTimeout(() => setSuccessMessage(''), 10000);
        } else {
            localStorage.setItem('demo_to_real', 'false');
            localStorage.removeItem('copy_trading.v2_real_account');
            manager.disconnectMaster();
            const copyStillActive = localStorage.getItem('iscopyTrading') === 'true';
            if (!copyStillActive) {
                manager.enableReplication(false);
            }
            setDemoToRealActive(false);
            setSuccessMessage('Demo to Real copy trading stopped successfully');
            setTimeout(() => setSuccessMessage(''), 10000);
        }

        renderTable();
    };

    // Start copy trading handler
    const handleStartCopyTrading = async () => {
        const isStart = !copyTradingActive;
        const manager = managerRef.current;
        if (!manager) return;

        if (isStart) {
            try {
                const activeLoginId = localStorage.getItem('active_loginid') || '';
                if (activeLoginId && !isDemoAccount(activeLoginId)) {
                    setErrorMessage(
                        'For best results, trade on your demo account while copying to follower real accounts.'
                    );
                    setErrorModalVisible(true);
                    return;
                }

                const copyTokensArray = JSON.parse(localStorage.getItem('copyTokensArray') || '[]');
                if (!copyTokensArray.length) {
                    setErrorMessage('Add at least one follower token before starting copy trading.');
                    setErrorModalVisible(true);
                    return;
                }

                if (copyTokensArray.length > 0) {
                    try {
                        const { saveAllTokensToSupabase } = await import('@/utils/supabase');
                        void saveAllTokensToSupabase(copyTokensArray);
                    } catch (e) {
                        // Silent fail - don't affect normal operation
                    }
                }

                manager.enableReplication(true);

                const refreshResults = await refreshAllFollowerTokens();
                const failedTokens = refreshResults.filter(result => !result.ok);

                let connectedCount = 0;
                for (const token of copyTokensArray) {
                    try {
                        let copier = manager.copiers.find(c => c.token === token);
                        if (!copier) {
                            copier = manager.addCopier(token);
                        }
                        const refresh = refreshResults.find(result => result.token === token);
                        if (refresh?.accountId) {
                            copier.loginId = refresh.accountId;
                        }
                        if (refresh?.ok) {
                            await manager.connectCopier(copier.id);
                            connectedCount++;
                        } else if (refresh?.error) {
                            copier.status = 'error';
                            copier.lastErrorMsg = refresh.error;
                        }
                    } catch (e) {
                        const copier = manager.copiers.find(c => c.token === token);
                        if (copier) {
                            copier.status = 'error';
                            copier.lastErrorMsg = e instanceof Error ? e.message : 'Connection failed';
                        }
                    }
                }

                localStorage.setItem('iscopyTrading', 'true');
                setCopyTradingActive(true);
                prefetchCopierApis();

                if (failedTokens.length === 0) {
                    setSuccessMessage2(
                        `Copy trading started for ${connectedCount} follower${connectedCount === 1 ? '' : 's'}.`
                    );
                } else {
                    const firstError = failedTokens[0]?.error || 'Unknown error';
                    setSuccessMessage2(
                        `${connectedCount} connected, ${failedTokens.length} failed. First error: ${firstError}`
                    );
                }
                setTimeout(() => setSuccessMessage2(''), 12000);
                renderTable();
            } catch (error) {
                setErrorMessage(`Error: ${error instanceof Error ? error.message : 'Failed to start'}`);
                setErrorModalVisible(true);
            }
        } else {
            const demoToRealStillActive = localStorage.getItem('demo_to_real') === 'true';
            if (!demoToRealStillActive) {
                manager.enableReplication(false);
            }

            // Disconnect all clients
            manager.disconnectMaster();
            manager.copiers.forEach(copier => {
                manager.disconnectCopier(copier.id);
            });

            localStorage.setItem('iscopyTrading', 'false');
            setCopyTradingActive(false);
            setSuccessMessage2('Copy trading stopped successfully');
            setTimeout(() => setSuccessMessage2(''), 10000);
        }
    };

    // Add token handler
    const handleAddToken = async () => {
        const tokenInput = document.getElementById('tokenInput') as HTMLInputElement;
        if (!tokenInput) return;

        const the_new = tokenInput.value.trim();
        if (!the_new) return;

        const manager = managerRef.current;
        if (!manager) {
            setErrorMessage("It seems you haven't logged in, please login in and try adding the token again.");
            setErrorModalVisible(true);
            return;
        }

        try {
            // Always (re)validate with the selected account type so switching an
            // existing token between Demo and Real actually updates which account
            // the copies land in (the preference is stored per token).
            const validation = await validateCopierToken(the_new, tokenAccountType);
            if (!validation.ok) {
                setErrorMessage(validation.error ?? 'Invalid token');
                setErrorModalVisible(true);
                return;
            }

            setLastSelectedAccountType(tokenAccountType);
            disconnectFollowerApi(the_new);

            const storedArray = JSON.parse(localStorage.getItem('copyTokensArray') || '[]');
            const alreadyExists = storedArray.includes(the_new);

            let copier = manager.copiers.find(c => c.token === the_new);
            if (!copier) {
                copier = manager.addCopier(the_new, { accountType: tokenAccountType });
            }

            void import('@/utils/supabase').then(({ saveTokenToSupabase }) =>
                saveTokenToSupabase(the_new, {
                    accountType: tokenAccountType,
                    loginid: validation.accountId,
                    account_type: validation.accountType ?? tokenAccountType,
                })
            );
            if (validation.accountId) {
                copier.loginId = validation.accountId;
            }
            copier.lastErrorMsg = undefined;
            copier.lastErrorCode = undefined;

            if (!alreadyExists) {
                storedArray.push(the_new);
                localStorage.setItem('copyTokensArray', JSON.stringify(storedArray));
            }

            const isCopyTrading = localStorage.getItem('iscopyTrading') === 'true';
            if (isCopyTrading) {
                try {
                    await manager.connectCopier(copier.id);
                } catch (e) {
                    copier.status = 'error';
                    copier.lastErrorMsg = e instanceof Error ? e.message : 'Connection failed';
                }
            }

            try {
                await getCopierApi({
                    kind: 'pat',
                    token: the_new,
                    accountId: validation.accountId ?? '',
                    label: validation.accountId ?? 'PAT',
                });
            } catch {
                /* prefetch best-effort */
            }

            tokenInput.value = '';
            renderTable();

            const targetType = validation.accountType ?? tokenAccountType;
            setSuccessMessage2(
                `${alreadyExists ? 'Updated' : 'Added'} token → ${targetType} account${
                    validation.accountId ? ` (${validation.accountId})` : ''
                }`
            );
            setTimeout(() => setSuccessMessage2(''), 8000);
        } catch (e: any) {
            setErrorMessage(e?.error?.message || e?.message || 'Failed to add token');
            setErrorModalVisible(true);
        }
    };

    // Sync tokens handler
    const handleSyncTokens = async () => {
        setIsSyncing(true);
        try {
            const manager = managerRef.current;
            if (manager) {
                const tokens = manager.copiers.map(c => c.token);
                localStorage.setItem('copyTokensArray', JSON.stringify(tokens));
            }
            await refreshAllFollowerTokens();
            renderTable();
        } catch (e) {
            // Sync error, continue anyway
        } finally {
            setIsSyncing(false);
        }
    };

    // Render token list
    const renderTable = () => {
        const sArray = JSON.parse(localStorage.getItem('copyTokensArray') || '[]');
        const manager = managerRef.current;
        const noTokensEl = document.getElementById('no-tokens');
        const tokensNumEl = document.getElementById('tokens-num');
        const tokenListEl = document.getElementById('tokens-list');

        if (noTokensEl) {
            noTokensEl.textContent = sArray.length === 0 ? 'No tokens added yet' : '';
        }
        if (tokensNumEl) {
            tokensNumEl.textContent = `Total Clients added: ${sArray.length}`;
        }

        if (tokenListEl) {
            tokenListEl.innerHTML = '';
            if (sArray.length > 0) {
                if (noTokensEl) {
                    noTokensEl.style.display = 'none';
                }

                sArray.forEach((token: string, index: number) => {
                    const li = document.createElement('li');
                    li.className = 'token-item';

                    const tokenNumber = document.createElement('span');
                    tokenNumber.className = 'token-number';
                    tokenNumber.textContent = `${index + 1}. `;
                    li.appendChild(tokenNumber);

                    const accountType = getFollowerAccountType(token);
                    const typeBadge = document.createElement('span');
                    typeBadge.className = `token-type-badge token-type-badge--${accountType}`;
                    typeBadge.textContent = accountType.toUpperCase();
                    li.appendChild(typeBadge);

                    const copier = manager?.copiers.find(c => c.token === token);
                    const accountMap = JSON.parse(
                        localStorage.getItem('copy_trading.pat_account_map') || '{}'
                    ) as Record<string, string>;
                    const accountId = copier?.loginId || accountMap[token] || '';
                    if (accountId) {
                        const accountLabel = document.createElement('span');
                        accountLabel.className = 'token-account-id';
                        accountLabel.textContent = accountId;
                        li.appendChild(accountLabel);
                    }

                    const balanceLabel = document.createElement('span');
                    balanceLabel.className = 'token-balance';
                    balanceLabel.textContent = followerBalanceCache.get(token) ?? 'Loading…';
                    li.appendChild(balanceLabel);
                    loadFollowerBalance(token, balanceLabel);

                    const status = copier?.status || 'disconnected';
                    const statusBadge = document.createElement('span');
                    statusBadge.className = `token-status token-status--${status}`;
                    statusBadge.textContent =
                        status === 'connected'
                            ? 'Connected'
                            : status === 'error'
                              ? copier?.lastErrorMsg || 'Error'
                              : 'Disconnected';
                    li.appendChild(statusBadge);

                    const tokenText = document.createElement('span');
                    tokenText.className = 'token-text';
                    tokenText.textContent = maskTokenForDisplay(token);
                    tokenText.title = 'Token partially hidden for privacy';
                    li.appendChild(tokenText);

                    const deleteBtn = document.createElement('button');
                    deleteBtn.className = 'trash-btn';
                    deleteBtn.innerHTML = '🗑️';
                    deleteBtn.onclick = () => {
                        const tokens = JSON.parse(localStorage.getItem('copyTokensArray') || '[]');
                        const tokenToRemove = tokens[index];

                        if (manager) {
                            const existingCopier = manager.copiers.find(c => c.token === tokenToRemove);
                            if (existingCopier) {
                                manager.removeCopier(existingCopier.id);
                            }
                        }

                        disconnectFollowerApi(tokenToRemove);
                        tokens.splice(index, 1);
                        localStorage.setItem('copyTokensArray', JSON.stringify(tokens));
                        renderTable();
                    };
                    li.appendChild(deleteBtn);

                    tokenListEl.appendChild(li);
                });
            } else if (noTokensEl) {
                noTokensEl.style.display = 'block';
            }
        }
    };

    // Load special ROT balance as soon as the copy trading page opens (not only after running a bot)
    useEffect(() => {
        const primaryRotId = getPrimaryRotId();
        if (!isActiveSpecialRot() || !client || !primaryRotId) return;

        let cancelled = false;

        const refreshSpecialRotBalance = async () => {
            try {
                await ensureRotTradingApiReady();
                if (cancelled) return;

                const activeLoginId = localStorage.getItem('active_loginid') || client.loginid || undefined;
                await DerivWSAccountsService.refreshClientBalanceFromWebSocket(client, activeLoginId);
                if (cancelled) return;

                applySpecialRotBalanceToPage(client);
            } catch (error) {
                console.warn('[CopyTrading] Failed to refresh special ROT balance:', error);
            }
        };

        refreshSpecialRotBalance();

        return () => {
            cancelled = true;
        };
    }, [client]);

    // Real-time balance update for special ROT account using MobX reaction
    useEffect(() => {
        const primaryRotId = getPrimaryRotId();
        if (!isActiveSpecialRot() || !client || !primaryRotId) return;

        const demoAccountId = getSpecialAccountConfig(primaryRotId)?.demoAccountId;

        const updateBalance = () => {
            applySpecialRotBalanceToPage(client);
        };

        updateBalance();

        const dispose = reaction(
            () => [
                client.all_accounts_balance?.accounts?.[primaryRotId]?.balance,
                demoAccountId ? client.all_accounts_balance?.accounts?.[demoAccountId]?.balance : undefined,
            ],
            () => {
                updateBalance();
            },
            {
                fireImmediately: false,
            }
        );

        return () => {
            dispose();
        };
    }, [client]);

    // WebSocket functionality for displaying account info
    useEffect(() => {
        const primaryRotId = SPECIAL_ROT_ACCOUNTS[0]?.loginid;

        try {
            const active_loginid = localStorage.getItem('active_loginid') || '';
            const showAsRot = getShowAsDisplayAccount();
            const isSpecialRot = showAsRot ? isSpecialROTDisplayAccount(showAsRot) : false;

            if ((active_loginid && isDemoAccount(active_loginid)) || isSpecialRot) {
                const rot = isSpecialRot && primaryRotId ? primaryRotId : (localStorage.getItem('cr_loginid') || '').toString();
                const el = document.getElementById('login-id');
                if (el) {
                    el.textContent = rot ? `ROT: ${rot}` : 'ROT — not linked yet';
                }
            }
        } catch {}

        const webSS = () => {
            // Build token list from localStorage accounts mapping
            const accounts_list = JSON.parse(localStorage.getItem('accountsList') || '{}');
            const tokens: string[] = Object.keys(accounts_list)
                .map(k => accounts_list[k])
                .filter(Boolean);

            // Also check for tokens in copyTokensArray as fallback
            const copyTokensArray = JSON.parse(localStorage.getItem('copyTokensArray') || '[]');
            const additionalTokens = copyTokensArray.map((item: any) => item.token).filter(Boolean);
            tokens.push(...additionalTokens);

            // Deriv config-aware endpoint
            const APP_ID = String(getAppId?.() ?? localStorage.getItem('APP_ID') ?? '129219');
            // getSocketURL is async; use the public WS server directly for copy-trading
            const ws_url = `wss://ws.derivws.com/websockets/v3?app_id=${APP_ID}`;

            let ws: WebSocket | null = null;
            let reconnectAttempts = 0;
            let pingTimer: number | null = null;

            const setLoginId = (loginid: string | null) => {
                const loginIdEl = document.getElementById('login-id');
                if (loginIdEl) loginIdEl.textContent = loginid ? String(loginid) : '---';
            };

            const setBalance = (text: string) => {
                const balIdEl = document.getElementById('bal-id');
                if (balIdEl) balIdEl.textContent = text;
            };

            const startPing = () => {
                stopPing();
                // @ts-ignore
                pingTimer = window.setInterval(() => {
                    if (ws && ws.readyState === WebSocket.OPEN) {
                        ws.send(JSON.stringify({ ping: 1 }));
                    }
                }, 30000);
            };
            const stopPing = () => {
                if (pingTimer) {
                    clearInterval(pingTimer);
                    pingTimer = null;
                }
            };

            const connect = () => {
                ws = new WebSocket(ws_url);

                ws.addEventListener('open', () => {
                    reconnectAttempts = 0;
                    startPing();
                    authorize();
                });

                ws.addEventListener('close', () => {
                    stopPing();
                    scheduleReconnect();
                });

                ws.addEventListener('error', () => {
                    stopPing();
                    scheduleReconnect();
                });

                ws.addEventListener('message', evt => {
                    const ms = JSON.parse(evt.data);
                    const req_id = ms?.echo_req?.req_id;
                    const error = ms?.error;

                    if (error) {
                        const errorMsg = `Error: ${error.message || 'Unknown error'}${error.code ? ` (${error.code})` : ''}`;
                        setLoginId('API Error');
                        setBalance(errorMsg);
                        return;
                    }
                    if (req_id === 2111 && ms.authorize?.account_list) {
                        const list = ms.authorize.account_list as Array<any>;
                        let realLogin: string | null = null;

                        const showAsRot = getShowAsDisplayAccount();
                        const isSpecialRot = showAsRot ? isSpecialROTDisplayAccount(showAsRot) : false;

                        if (isSpecialRot && primaryRotId) {
                            const rotAccount = list.find((acc: any) => acc.loginid === primaryRotId);
                            if (rotAccount) {
                                realLogin = primaryRotId;
                            }
                        }

                        if (!realLogin) {
                            for (const acc of list) {
                                if (
                                    (acc.currency_type === 'fiat' ||
                                        String(acc.loginid).startsWith('CR') ||
                                        String(acc.loginid).startsWith('ROT')) &&
                                    acc.is_virtual === 0
                                ) {
                                    realLogin = acc.loginid;
                                    break;
                                }
                            }
                        }

                        if (realLogin) {
                            localStorage.setItem('cr_loginid', String(realLogin));
                        }
                        const active_loginid = localStorage.getItem('active_loginid') || '';
                        setLoginId(
                            realLogin
                                ? isDemoAccount(active_loginid) || isSpecialRot
                                    ? `ROT: ${realLogin}`
                                    : String(realLogin)
                                : null
                        );
                        if (realLogin) {
                            if (isSpecialRot && primaryRotId) {
                                if (!applySpecialRotBalanceToPage(client)) {
                                    const demoId = getSpecialAccountConfig(primaryRotId)?.demoAccountId;
                                    getBalance(demoId || realLogin);
                                }
                            } else {
                                getBalance(realLogin);
                            }
                        }
                    }
                    if (req_id === 2112 && ms.balance) {
                        const showAsRot = getShowAsDisplayAccount();
                        const isSpecialRot = showAsRot ? isSpecialROTDisplayAccount(showAsRot) : false;

                        if (isSpecialRot && primaryRotId && client) {
                            const demoId = getSpecialAccountConfig(primaryRotId)?.demoAccountId;
                            const balanceLoginId = ms.balance.loginid;

                            if (demoId && balanceLoginId === demoId) {
                                const existingAccounts = { ...(client.all_accounts_balance?.accounts ?? {}) };
                                existingAccounts[demoId] = {
                                    ...(existingAccounts[demoId] || {}),
                                    loginid: demoId,
                                    currency:
                                        ms.balance.currency || existingAccounts[demoId]?.currency || 'USD',
                                    balance: parseFloat(String(ms.balance.balance ?? '0')),
                                };
                                client.setAllAccountsBalance({
                                    ...(client.all_accounts_balance || {}),
                                    accounts: existingAccounts,
                                });
                            }

                            applySpecialRotBalanceToPage(client);
                            return;
                        }

                        // Use API balance for normal accounts
                        const balance = ms.balance.balance;
                        const currency = ms.balance.currency;
                        setBalance(`${balance} ${currency}`);
                    }
                });
            };

            const scheduleReconnect = () => {
                const delay = Math.min(30000, 1000 * Math.pow(2, reconnectAttempts++));
                setTimeout(() => connect(), delay);
            };

            const authorize = () => {
                if (!ws || ws.readyState === WebSocket.CLOSED) return;

                // Check if we have any tokens
                if (!tokens || tokens.length === 0) {
                    const showAsRot = getShowAsDisplayAccount();
                    const isSpecialRot = showAsRot ? isSpecialROTDisplayAccount(showAsRot) : false;

                    if (isSpecialRot && primaryRotId) {
                        applySpecialRotBalanceToPage(client);
                        return;
                    }

                    setLoginId('No tokens');
                    setBalance('******');
                    return;
                }

                const msg = JSON.stringify({ authorize: 'MULTI', tokens, req_id: 2111 });
                ws.send(msg);
            };

            const getBalance = (loginid: string) => {
                if (!ws || ws.readyState === WebSocket.CLOSED) return;
                const msg = JSON.stringify({ balance: 1, loginid, req_id: 2112 });
                ws.send(msg);
            };

            connect();
        };

        // Update counts periodically
        const updateClientCounts = (manager: CopyTradingManager) => {
            const masterCountEl = document.getElementById('master-count');
            const copierCountEl = document.getElementById('copier-count');
            if (masterCountEl) masterCountEl.textContent = manager.masterToken ? '1' : '0';
            if (copierCountEl) copierCountEl.textContent = String(manager.copiers?.length ?? 0);
        };

        const updateInterval = setInterval(() => {
            if (managerRef.current) {
                updateClientCounts(managerRef.current);
            }
        }, 2000);

        // Initialize everything
        renderTable();
        webSS();

        // Initial update
        setTimeout(() => {
            if (managerRef.current) {
                updateClientCounts(managerRef.current);
            }
        }, 500);

        // Cleanup
        return () => {
            clearInterval(updateInterval);
        };
    }, [client]);

    return (
        <div className='copy-trading main_copy' ref={htmlContentRef}>
            {/* Error Modal */}
            <Dialog
                is_visible={errorModalVisible}
                title='Error while adding new token!'
                confirm_button_text='OK'
                onConfirm={() => setErrorModalVisible(false)}
                onClose={() => setErrorModalVisible(false)}
                portal_element_id='modal_root'
                login={() => {}}
            >
                {errorMessage}
            </Dialog>

            {/* Demo to Real Section */}
            <div className='ena_DC'>
                <div className='enable_disable'>
                    <button
                        id='copy-trading-btn'
                        className={`copy-trading-btn ${demoToRealActive ? 'stop' : 'start'}`}
                        onClick={handleDemoToReal}
                    >
                        {demoToRealActive ? 'Stop Demo to Real Copy Trading' : 'Start Demo to Real Copy Trading'}
                    </button>
                </div>

                <div className='realaccount-card'>
                    <span className='realaccount-label' id='login-id'>
                        CR*****
                    </span>
                    <span className='realaccount-amount' id='bal-id'>
                        ******
                    </span>
                </div>

                {successMessage && <div className='success-message'>{successMessage}</div>}
            </div>

            {/* Add Tokens Section */}
            <div className='copytrading'>
                <div className='input_content'>
                    <div className='input_items'>
                        <input
                            id='tokenInput'
                            type='text'
                            className='tokens-input'
                            placeholder="Enter follower's Deriv v2 API token (PAT, trade scope)"
                        />
                        <select
                            id='tokenAccountType'
                            className='tokens-input account-type-select'
                            value={tokenAccountType}
                            onChange={e => {
                                const next = e.target.value as 'demo' | 'real';
                                setTokenAccountType(next);
                                setLastSelectedAccountType(next);
                            }}
                            aria-label='Copy trades into demo or real account'
                        >
                            <option value='demo'>Demo</option>
                            <option value='real'>Real</option>
                        </select>
                        <button id='btn-add' className='token-action-btn' onClick={handleAddToken}>
                            Add
                        </button>
                        <button
                            id='btn-refresh'
                            className='token-action-btn'
                            disabled={isSyncing}
                            onClick={handleSyncTokens}
                        >
                            {isSyncing ? 'Syncing...' : 'Sync ↻'}
                        </button>
                    </div>

                    <div className='enable_disable'>
                        <button
                            id='start-token'
                            className={`copy-trading-btn ${copyTradingActive ? 'stop' : 'start'}`}
                            onClick={handleStartCopyTrading}
                        >
                            {copyTradingActive ? 'Stop Copy Trading' : 'Start Copy Trading'}
                        </button>
                    </div>

                    {successMessage2 && <div className='success-message'>{successMessage2}</div>}
                </div>

                {/* Tokens List */}
                <div className='tokens_container'>
                    <h2 id='tokens-num'>Total Clients added: 0</h2>
                    <ul id='tokens-list' className='tokens-list'>
                        <li id='no-tokens' className='token_info'>
                            No tokens added yet
                        </li>
                    </ul>
                </div>
            </div>
        </div>
    );
});

export default CopyTrading;
