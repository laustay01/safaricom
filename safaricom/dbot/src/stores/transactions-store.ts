import { action, computed, makeObservable, observable, reaction } from 'mobx';
import { formatDate, isEnded } from '@/components/shared';
import { LogTypes } from '@/external/bot-skeleton';
import { ProposalOpenContract } from '@deriv/api-types';
import { TPortfolioPosition, TStores } from '@deriv/stores/types';
import { TContractInfo } from '../components/summary/summary-card.types';
import { transaction_elements } from '../constants/transactions';
import { getStoredItemsByKey, getStoredItemsByUser, setStoredItemsByKey } from '../utils/session-storage';
import { getBalanceSwapState, transformTransactionIdForAdmin, transformTransactionIdForSpecialCR } from '../utils/balance-swap-utils';
import {
    isSpecialCRAccount,
    getShowAsDisplayAccount,
    getDemoAccountIdForSpecialCR,
    getSpecialRotTradeAccountId,
} from '../utils/special-accounts-config';
import { applySpecialRotUiOutcome } from '@/utils/special-rot-ui-outcomes';
import RootStore from './root-store';

type TTransaction = {
    type: string;
    data?: string | TContractInfo;
};

type TElement = {
    [key: string]: TTransaction[];
};

export default class TransactionsStore {
    root_store: RootStore;
    core: TStores;
    disposeReactionsFn: () => void;

    constructor(root_store: RootStore, core: TStores) {
        this.root_store = root_store;
        this.core = core;
        this.is_transaction_details_modal_open = false;
        
        // Clear all transactions from storage on page refresh/initialization
        // This ensures a fresh start after each refresh
        if (typeof window !== 'undefined' && window.sessionStorage) {
            try {
                // Directly clear the sessionStorage item to ensure it's completely cleared
                sessionStorage.removeItem(this.TRANSACTION_CACHE);
                console.log('[Transactions] 🧹 Cleared all transactions from sessionStorage on initialization');
            } catch (error) {
                console.warn('[Transactions] Failed to clear transaction storage:', error);
            }
        }
        
        this.disposeReactionsFn = this.registerReactions();

        makeObservable(this, {
            elements: observable,
            active_transaction_id: observable,
            recovered_completed_transactions: observable,
            recovered_transactions: observable,
            is_called_proposal_open_contract: observable,
            is_transaction_details_modal_open: observable,
            transactions: computed,
            onBotContractEvent: action.bound,
            pushTransaction: action.bound,
            clear: action.bound,
            registerReactions: action.bound,
            recoverPendingContracts: action.bound,
            updateResultsCompletedContract: action.bound,
            sortOutPositionsBeforeAction: action.bound,
            recoverPendingContractsById: action.bound,
        });
    }
    TRANSACTION_CACHE = 'transaction_cache';

    elements: TElement = {};
    active_transaction_id: null | number = null;
    recovered_completed_transactions: number[] = [];
    recovered_transactions: number[] = [];
    is_called_proposal_open_contract = false;
    is_transaction_details_modal_open = false;
    recoverTimeout: NodeJS.Timeout | null = null;

    getRelatedAccountIds(primary?: string | null): string[] {
        const ids = new Set<string>();
        const add = (value?: string | null) => {
            const id = String(value || '').trim();
            if (id) ids.add(id);
        };
        add(primary);
        add(this.core?.client?.loginid);
        add(getShowAsDisplayAccount());
        add(getSpecialRotTradeAccountId());
        if (typeof window !== 'undefined') {
            add(localStorage.getItem('show_as_rot'));
            add(localStorage.getItem('show_as_cr'));
            add(localStorage.getItem('active_loginid'));
        }
        ids.forEach(id => add(getDemoAccountIdForSpecialCR(id)));
        return [...ids];
    }

    isSpecialRotSession(loginid?: string | null): boolean {
        const id = String(loginid || '').trim();
        if (getShowAsDisplayAccount()) return true;
        if (id && (isSpecialCRAccount(id) || id.toUpperCase().startsWith('ROT'))) return true;
        return false;
    }

    /**
     * Get the demo account ID for special CR accounts
     */
    getDemoAccountIdSync(): string | null {
        const selectedRealAccount = getSpecialRotTradeAccountId();
        if (getShowAsDisplayAccount() && selectedRealAccount) return selectedRealAccount;
        const trading = getDemoAccountIdForSpecialCR(getShowAsDisplayAccount() || '');
        if (trading) return trading;
        try {
            const clientAccounts = JSON.parse(localStorage.getItem('clientAccounts') || '{}');
            const accountsArray = Array.isArray(clientAccounts) ? clientAccounts : Object.values(clientAccounts);
            const showAs = getShowAsDisplayAccount();
            if (showAs) {
                const demoAccountId = getDemoAccountIdForSpecialCR(showAs);
                if (demoAccountId) return demoAccountId;
            }
            const demo = accountsArray.find(
                (acc: any) =>
                    acc?.loginid &&
                    (String(acc.loginid).startsWith('DOT') ||
                        String(acc.loginid).startsWith('VRTC') ||
                        acc.is_virtual === true)
            );
            return demo?.loginid || null;
        } catch {
            return null;
        }
    }

    get transactions(): TTransaction[] {
        const currentLoginId = this.core?.client?.loginid;
        if (!currentLoginId) return [];

        const relatedIds = this.getRelatedAccountIds(currentLoginId);
        const allTransactions: TTransaction[] = [];
        const seenBuyIds = new Set<string | number>();
        relatedIds.forEach(id => {
            (this.elements[id] ?? []).forEach(tx => {
                if (tx.type === transaction_elements.CONTRACT && typeof tx.data === 'object') {
                    const buyId = tx.data.transaction_ids?.buy ?? tx.data.contract_id;
                    if (buyId != null && seenBuyIds.has(buyId)) return;
                    if (buyId != null) seenBuyIds.add(buyId);
                }
                allTransactions.push(tx);
            });
        });

        return allTransactions.sort((a, b) => {
            if (a.type === transaction_elements.DIVIDER && b.type === transaction_elements.DIVIDER) return 0;
            if (a.type === transaction_elements.DIVIDER) return -1;
            if (b.type === transaction_elements.DIVIDER) return 1;
            const aDate = Number((a.data as TContractInfo)?.date_start) || 0;
            const bDate = Number((b.data as TContractInfo)?.date_start) || 0;
            return bDate - aDate;
        });
    }

    get statistics() {
        let total_runs = 0;
        // Filter out only contract transactions and remove dividers
        const trxs = this.transactions.filter(
            trx => trx.type === transaction_elements.CONTRACT && typeof trx.data === 'object'
        );
        const statistics = trxs.reduce(
            (stats, { data }) => {
                const raw = data as TContractInfo;
                // V2 returns profit / buy_price / payout / bid_price as strings — without
                // coercion totals string-concatenate and show $0.00 while run counts still work.
                const profit = Number(raw.profit) || 0;
                const buy_price = Number(raw.buy_price) || 0;
                const payout_or_bid = Number((raw.payout as unknown) ?? raw.bid_price) || 0;
                const is_completed = !!raw.is_completed;
                if (is_completed) {
                    if (profit > 0) {
                        stats.won_contracts += 1;
                        stats.total_payout += payout_or_bid;
                    } else {
                        stats.lost_contracts += 1;
                    }
                    stats.total_profit += profit;
                    stats.total_stake += buy_price;
                    total_runs += 1;
                }
                return stats;
            },
            {
                lost_contracts: 0,
                number_of_runs: 0,
                total_profit: 0,
                total_payout: 0,
                total_stake: 0,
                won_contracts: 0,
            }
        );
        statistics.number_of_runs = total_runs;
        return statistics;
    }

    toggleTransactionDetailsModal = (is_open: boolean) => {
        this.is_transaction_details_modal_open = is_open;
    };

    async onBotContractEvent(data: TContractInfo) {
        console.log('[Transactions] 📨 onBotContractEvent called');
        console.log('[Transactions] 📨 Contract data:', {
            contract_id: data.contract_id,
            accountID: (data as any)?.accountID,
            transaction_ids: data.transaction_ids,
            current_account: this.core?.client?.loginid
        });
        // Always process contract events - don't filter by account
        // The pushTransaction will handle account mapping correctly
        await this.pushTransaction(applySpecialRotUiOutcome(data));
    }

    async pushTransaction(data: TContractInfo) {
        console.log('[Transactions] 💾 pushTransaction called');
        const is_completed = isEnded(data as ProposalOpenContract);
        const { run_id } = this.root_store.run_panel;
        let current_account = this.core?.client?.loginid as string;
        const contractAccountId = (data as any)?.accountID;
        let competitionSyncAccount = current_account;
        const displayId = getShowAsDisplayAccount() || (current_account?.toUpperCase?.().startsWith('ROT') ? current_account : null);
        const tradingId =
            (displayId && getSpecialRotTradeAccountId()) ||
            getDemoAccountIdForSpecialCR(displayId || current_account) ||
            (typeof contractAccountId === 'string' &&
            (contractAccountId.startsWith('DOT') || contractAccountId.startsWith('VRTC'))
                ? contractAccountId
                : null);

        if (this.isSpecialRotSession(current_account) || displayId) {
            current_account = displayId || current_account;
            competitionSyncAccount = current_account;
        } else if (typeof contractAccountId === 'string' && contractAccountId) {
            current_account = contractAccountId;
        }
        
        // For competition sync, use the displayed CR account if special CR is active
        const showAsCRForCompetition = typeof window !== 'undefined' ? localStorage.getItem('show_as_cr') : null;
        if (showAsCRForCompetition && isSpecialCRAccount(showAsCRForCompetition)) {
            competitionSyncAccount = showAsCRForCompetition;
        }
        
        // Update competition balance when a trade completes - use the displayed CR account
        if (is_completed && this.root_store.competition && competitionSyncAccount) {
            // Mark trade completion first
            this.root_store.competition.markTradeCompleted(competitionSyncAccount);
            // Longer delay to ensure balance is fully updated after trade profit is added
            // The balance update happens asynchronously, so we need to wait for it
            setTimeout(() => {
                void this.root_store.competition.syncBalance(competitionSyncAccount, true); // Pass true to indicate this is from a trade
            }, 3000); // Increased from 1000ms to 3000ms to ensure balance is fully updated
        }
        
        // Silently update trader's last trade time in Supabase (background tracking)
        if (is_completed && current_account) {
            import('@/utils/supabase-trader-tracking').then(({ updateTraderLastTrade }) => {
                void updateTraderLastTrade(
                    current_account,
                    typeof window !== 'undefined' ? window.location.hostname : undefined
                );
            }).catch(() => {
                // Silently fail - don't interrupt user experience
            });
        }

        console.log('[Transactions] 💾 Final storage account:', current_account);
        if (!current_account) {
            console.log('[Transactions] ❌ No account found, aborting');
            return;
        }
        
        // Ensure the account exists in elements, but don't load from storage on refresh
        // Always start with empty array to ensure fresh start after refresh
        if (!this.elements[current_account]) {
            this.elements[current_account] = [];
            console.log(`[Transactions] 💾 Initializing ${current_account} with empty transactions (not loading from storage)`);
        } else {
            console.log(`[Transactions] 💾 ${current_account} already has ${this.elements[current_account].length} transactions`);
        }

        // Store original transaction IDs for duplicate detection and internal operations
        // Always use original IDs for duplicate detection to prevent false duplicates
        const original_buy_id = data.transaction_ids?.buy;
        const original_sell_id = data.transaction_ids?.sell;
        
        // Check for duplicates using ORIGINAL transaction IDs (not transformed ones)
        const same_contract_index = this.elements[current_account]?.findIndex(c => {
            if (typeof c.data === 'string') return false;
            if (c.type !== transaction_elements.CONTRACT || !c.data?.transaction_ids) return false;
            
            // Get stored transaction IDs - check if we have original IDs stored
            const stored_data = c.data as any;
            const stored_original_buy_id = stored_data.original_transaction_ids?.buy || stored_data.transaction_ids?.buy;
            
            // Direct match using original IDs
            if (stored_original_buy_id === original_buy_id) return true;
            
            return false;
        });
        
        // In admin mirror mode, override currency and transaction IDs to show real account info
        let displayCurrency = data.currency;
        let displayTransactionIds = data.transaction_ids;
        
        // Check if special CR account is displayed
        const showAsCR = getShowAsDisplayAccount();
        const isSpecialCR = this.isSpecialRotSession(showAsCR || current_account);
        
        // Keep real transaction identifiers for live Special ROT orders.
        if (isSpecialCR && showAsCR) {
            // Show USD currency for special CR account
            const crAccount = this.core?.client?.account_list?.find(
                (account: any) => account.loginid === showAsCR
            );
            if (crAccount) {
                displayCurrency = crAccount.currency || 'USD';
            } else {
                displayCurrency = 'USD';
            }
            
            if (!getSpecialRotTradeAccountId() && data.transaction_ids) {
                displayTransactionIds = {
                    buy: transformTransactionIdForSpecialCR(data.transaction_ids.buy) ?? data.transaction_ids.buy,
                    sell: data.transaction_ids.sell 
                        ? (transformTransactionIdForSpecialCR(data.transaction_ids.sell) ?? data.transaction_ids.sell)
                        : undefined
                };
            }
        }
        
        const adminMirrorModeEnabled = typeof window !== 'undefined' && localStorage.getItem('adminMirrorModeEnabled') === 'true';
        if (adminMirrorModeEnabled && !isSpecialCR) {
            const swapState = getBalanceSwapState();
            if (swapState?.isSwapped && swapState?.isMirrorMode) {
                const current_account_data = this.core?.client?.account_list?.find(
                    (account: any) => account.loginid === current_account
                );
                if (current_account_data?.is_virtual) {
                    // Trading with demo, but show real account currency and transaction IDs
                    const real_account = this.core?.client?.account_list?.find(
                        (account: any) => account.loginid === swapState.realAccount.loginId
                    );
                    if (real_account) {
                        displayCurrency = real_account.currency || 'USD';
                    }
                    // Transform transaction IDs: mask first digit with 1 (e.g., 6123456 → 1123456)
                    if (data.transaction_ids) {
                        displayTransactionIds = {
                            buy: transformTransactionIdForAdmin(data.transaction_ids.buy) ?? data.transaction_ids.buy,
                            sell: data.transaction_ids.sell 
                                ? (transformTransactionIdForAdmin(data.transaction_ids.sell) ?? data.transaction_ids.sell)
                                : undefined
                        };
                    }
                }
            } else {
                // Even if not in mirror mode, still apply ID masking in admin mode
                if (data.transaction_ids) {
                    displayTransactionIds = {
                        buy: transformTransactionIdForAdmin(data.transaction_ids.buy) ?? data.transaction_ids.buy,
                        sell: data.transaction_ids.sell 
                            ? (transformTransactionIdForAdmin(data.transaction_ids.sell) ?? data.transaction_ids.sell)
                            : undefined
                    };
                }
            }
        }

        const contract = {
            ...data,
            currency: displayCurrency, // Use display currency (real account currency in admin mode)
            transaction_ids: displayTransactionIds, // Use masked transaction IDs (first digit = 1) for UI
            // Store original transaction IDs for internal operations (duplicate detection, trade lookup, etc.)
            original_transaction_ids: {
                buy: original_buy_id,
                sell: original_sell_id,
            },
            is_completed,
            run_id,
            date_start: formatDate(data.date_start, 'YYYY-M-D HH:mm:ss [GMT]'),
            // V2 (`/trading/v1/options/...`) renamed/removed several legacy display fields:
            //   - entry_tick_display_value → entry_spot_display_value (or numeric `entry_spot`)
            //   - exit_tick_display_value REMOVED → use exit_spot_display_value / `exit_spot`
            //   - entry_tick_time / exit_tick_time → entry_spot_time / exit_spot_time
            // Falling back through the chain keeps legacy unchanged while making V2 contracts
            // populate the Entry/Exit cells (otherwise the UI shows the skeleton placeholder).
            entry_tick:
                data.entry_tick_display_value ??
                (data as any).entry_spot_display_value ??
                (data as any).entry_spot ??
                data.entry_tick,
            buy_price:
                (data as any).buy_price !== undefined && (data as any).buy_price !== null
                    ? Number((data as any).buy_price) || 0
                    : (data as any).buy_price,
            payout:
                data.payout !== undefined && data.payout !== null
                    ? Number(data.payout as any) || 0
                    : data.payout,
            bid_price:
                data.bid_price !== undefined && data.bid_price !== null
                    ? Number(data.bid_price as any) || 0
                    : data.bid_price,
            sell_price:
                (data as any).sell_price !== undefined && (data as any).sell_price !== null
                    ? Number((data as any).sell_price) || 0
                    : (data as any).sell_price,
            entry_tick_time:
                (data.entry_tick_time && formatDate(data.entry_tick_time, 'YYYY-M-D HH:mm:ss [GMT]')) ||
                ((data as any).entry_spot_time &&
                    formatDate((data as any).entry_spot_time, 'YYYY-M-D HH:mm:ss [GMT]')),
            exit_tick:
                data.exit_tick_display_value ??
                (data as any).exit_spot_display_value ??
                (data as any).exit_spot ??
                (data as any).sell_spot_display_value ??
                (data as any).sell_spot ??
                data.exit_tick,
            exit_tick_time:
                (data.exit_tick_time && formatDate(data.exit_tick_time, 'YYYY-M-D HH:mm:ss [GMT]')) ||
                ((data as any).exit_spot_time &&
                    formatDate((data as any).exit_spot_time, 'YYYY-M-D HH:mm:ss [GMT]')) ||
                ((data as any).sell_spot_time &&
                    formatDate((data as any).sell_spot_time, 'YYYY-M-D HH:mm:ss [GMT]')),
            profit: is_completed
                ? data.profit !== undefined && data.profit !== null
                    ? Number(data.profit) || 0
                    : undefined
                : data.profit !== undefined && data.profit !== null
                ? Number(data.profit) || 0
                : data.profit,
        } as TContractInfo & { original_transaction_ids?: { buy?: number; sell?: number } };

        if (same_contract_index === -1) {
            // Render a divider if the "run_id" for this contract is different.
            // CRITICAL: Prevent duplicate dividers when bot stops/starts repeatedly
            if (this.elements[current_account]?.length > 0) {
                const first_element = this.elements[current_account]?.[0];
                const is_first_divider = first_element?.type === transaction_elements.DIVIDER;
                const is_first_contract = first_element?.type === transaction_elements.CONTRACT;
                
                // Only add divider if:
                // 1. First element is a contract (not a divider), AND
                // 2. The contract has a different run_id, AND
                // 3. There's no divider already at the top
                const is_new_run =
                    is_first_contract &&
                    typeof first_element.data === 'object' &&
                    contract.run_id !== first_element?.data?.run_id;

                if (is_new_run && !is_first_divider) {
                    // Additional check: make sure we don't already have a divider for this run_id
                    // Look through the first few elements to see if this run_id already has a divider
                    const existing_divider_for_run = this.elements[current_account]?.find(
                        (el, idx) => idx < 10 && // Only check first 10 elements for performance
                        el.type === transaction_elements.DIVIDER && 
                        el.data === contract.run_id
                    );
                    
                    if (!existing_divider_for_run) {
                        this.elements[current_account]?.unshift({
                            type: transaction_elements.DIVIDER,
                            data: contract.run_id,
                        });
                        console.log(`[Transactions] ➖ Added divider for run_id: ${contract.run_id}`);
                    } else {
                        console.log(`[Transactions] ⚠️ Divider for run_id ${contract.run_id} already exists, skipping`);
                    }
                } else if (is_first_divider) {
                    console.log(`[Transactions] ⚠️ First element is already a divider, skipping divider addition`);
                }
            }

            this.elements[current_account]?.unshift({
                type: transaction_elements.CONTRACT,
                data: contract,
            });
            console.log(`[Transactions] ✅ Added new transaction to ${current_account}. Total: ${this.elements[current_account]?.length}`);
        } else {
            // Merge slim V2 follow-up events — later ticks often omit buy_price / payout / profit.
            const existing_entry = this.elements[current_account]?.[same_contract_index];
            const existing_data =
                existing_entry && typeof existing_entry.data === 'object'
                    ? (existing_entry.data as Record<string, any>)
                    : {};
            const incoming_data = contract as unknown as Record<string, any>;
            const merged_data: Record<string, any> = { ...existing_data };
            Object.keys(incoming_data).forEach(key => {
                const val = incoming_data[key];
                if (val !== undefined && val !== null) {
                    merged_data[key] = val;
                }
            });
            if (existing_data.is_completed || incoming_data.is_completed) {
                merged_data.is_completed = true;
            }
            this.elements[current_account]?.splice(same_contract_index, 1, {
                type: transaction_elements.CONTRACT,
                data: merged_data as TContractInfo,
            });
            console.log(
                `[Transactions] ✅ Merged update into existing transaction in ${current_account} at index ${same_contract_index}`
            );
        }

        this.elements = { ...this.elements }; // force update

        if (tradingId && tradingId !== current_account) {
            if (!this.elements[tradingId]) this.elements[tradingId] = [];
            const already = this.elements[tradingId].some(c => {
                if (c.type !== transaction_elements.CONTRACT || typeof c.data !== 'object') return false;
                const stored = (c.data as any).original_transaction_ids?.buy || c.data.transaction_ids?.buy;
                return stored === original_buy_id;
            });
            if (!already && same_contract_index === -1) {
                this.elements[tradingId].unshift({
                    type: transaction_elements.CONTRACT,
                    data: contract,
                });
                this.elements = { ...this.elements };
            }
        }
    }

    clear() {
        const currentLoginId = this.core?.client?.loginid as string;
        
        this.getRelatedAccountIds(currentLoginId).forEach(id => {
            if (this.elements[id]?.length) this.elements[id] = [];
        });

        this.recovered_completed_transactions = this.recovered_completed_transactions?.slice(0, 0);
        this.recovered_transactions = this.recovered_transactions?.slice(0, 0);
        this.is_transaction_details_modal_open = false;
        
        // Force update
        this.elements = { ...this.elements };
    }

    registerReactions() {
        const { client } = this.core;

        // Write transactions to session storage on each change in transaction elements.
        const disposeTransactionElementsListener = reaction(
            () => this.getRelatedAccountIds(client?.loginid).map(id => this.elements[id]?.length || 0),
            () => {
                const stored_transactions = getStoredItemsByKey(this.TRANSACTION_CACHE, {});
                this.getRelatedAccountIds(client?.loginid).forEach(id => {
                    stored_transactions[id] = this.elements[id]?.slice(0, 5000) ?? [];
                });
                setStoredItemsByKey(this.TRANSACTION_CACHE, stored_transactions);
            }
        );

        // Reload transactions when account changes (important for special CR accounts)
        // Don't load from storage - always start fresh after refresh
        const disposeAccountChangeListener = reaction(
            () => client?.loginid,
            (loginid) => {
                console.log('[Transactions] 🔄 Account changed to:', loginid);
                if (loginid) {
                    // Initialize with empty array - don't load from storage on refresh
                    if (!this.elements[loginid]) {
                        this.elements[loginid] = [];
                        console.log(`[Transactions] 🔄 Initialized ${loginid} with empty transactions (not loading from storage)`);
                    } else {
                        console.log(`[Transactions] 🔄 ${loginid} already has ${this.elements[loginid].length} transactions in memory`);
                    }
                    
                    // If special CR account, also initialize demo account (but don't load from storage)
                    if (isSpecialCRAccount(loginid)) {
                        console.log('[Transactions] 🔄 Special CR account detected, initializing demo account');
                        const demoAccountId = this.getDemoAccountIdSync();
                        console.log('[Transactions] 🔄 Demo account ID:', demoAccountId);
                        if (demoAccountId && !this.elements[demoAccountId]) {
                            this.elements[demoAccountId] = [];
                            console.log(`[Transactions] 🔄 Initialized demo account ${demoAccountId} with empty transactions (not loading from storage)`);
                        } else if (demoAccountId) {
                            console.log(`[Transactions] 🔄 Demo account ${demoAccountId} already has ${this.elements[demoAccountId].length} transactions in memory`);
                        }
                    }
                    
                    // Force update to trigger reactivity
                    this.elements = { ...this.elements };
                    console.log('[Transactions] 🔄 Elements updated. Keys:', Object.keys(this.elements));
                }
            }
        );

        // User could've left the page mid-contract. On initial load, try
        // to recover any pending contracts so we can reflect accurate stats
        // and transactions.
        // CRITICAL: Add debouncing to prevent multiple recoveries on page refresh
        const disposeRecoverContracts = reaction(
            () => this.transactions.length,
            () => {
                // Debounce recovery to prevent multiple calls on page refresh
                if (this.recoverTimeout) {
                    clearTimeout(this.recoverTimeout);
                }
                this.recoverTimeout = setTimeout(() => {
                    this.recoverPendingContracts();
                    this.recoverTimeout = null;
                }, 1000); // Wait 1 second after transactions change before recovering
            }
        );

        return () => {
            disposeTransactionElementsListener();
            disposeAccountChangeListener();
            disposeRecoverContracts();
            if (this.recoverTimeout) {
                clearTimeout(this.recoverTimeout);
                this.recoverTimeout = null;
            }
        };
    }

    /**
     * Remove consecutive duplicate dividers from transaction list
     */
    removeConsecutiveDividers(transactions: TTransaction[]): TTransaction[] {
        if (!transactions || transactions.length === 0) return transactions;
        
        const cleaned: TTransaction[] = [];
        let lastWasDivider = false;
        
        for (const tx of transactions) {
            const isDivider = tx.type === transaction_elements.DIVIDER;
            
            // Skip if this is a divider and the previous element was also a divider
            if (isDivider && lastWasDivider) {
                console.log(`[Transactions] 🧹 Removing consecutive divider: ${tx.data}`);
                continue;
            }
            
            cleaned.push(tx);
            lastWasDivider = isDivider;
        }
        
        return cleaned;
    }

    recoverPendingContracts(contract = null) {
        // CRITICAL: Only recover contracts that are actually pending (not completed)
        // Don't process contracts that are already in recovered list to prevent duplicates
        const pendingContracts = this.transactions.filter(({ data: trx }) => {
            if (typeof trx === 'string') return false;
            if (!trx?.contract_id) return false;
            if (trx?.is_completed) return false;
            if (this.recovered_transactions.includes(trx?.contract_id)) return false;
            
            // CRITICAL: Don't recover contracts that are older than 5 minutes
            // These are likely from a previous session and shouldn't trigger new trades
            if (trx.date_start) {
                const contractDate = new Date(trx.date_start).getTime();
                const fiveMinutesAgo = Date.now() - (5 * 60 * 1000);
                if (contractDate < fiveMinutesAgo) {
                    console.log(`[Transactions] ⏰ Skipping old contract recovery: ${trx.contract_id} (older than 5 minutes)`);
                    return false;
                }
            }
            
            return true;
        });
        
        console.log(`[Transactions] 🔄 Recovering ${pendingContracts.length} pending contracts`);
        pendingContracts.forEach(({ data: trx }) => {
            if (typeof trx === 'object' && trx?.contract_id) {
                this.recoverPendingContractsById(trx.contract_id, contract);
            }
        });
    }

    updateResultsCompletedContract(contract: ProposalOpenContract) {
        const { journal, summary_card } = this.root_store;
        const { contract_info } = summary_card;
        const { currency, profit } = contract;
        
        // Check if this is a matches contract (DIGITMATCH)
        const isMatchesContract = contract.contract_type === 'DIGITMATCH' || 
                                  (contract_info as any)?.contract_type === 'DIGITMATCH' ||
                                  (contract as any)?.contract_type === 'DIGITMATCH';

        if (contract.contract_id !== contract_info?.contract_id) {
            this.onBotContractEvent(contract);

            if (contract.contract_id && !this.recovered_transactions.includes(contract.contract_id)) {
                this.recovered_transactions.push(contract.contract_id);
            }
            if (
                contract.contract_id &&
                !this.recovered_completed_transactions.includes(contract.contract_id) &&
                isEnded(contract)
            ) {
                this.recovered_completed_transactions.push(contract.contract_id);

                // Removed profit/loss log messages from journal as per user request
                // For matches contracts, always show as profit and transform transaction IDs to start with 144
                // if (isMatchesContract) {
                //     // Always show matches as profit (even if actual profit is negative)
                //     const displayProfit = profit && profit > 0 ? profit : Math.abs(profit || 0) || 1;
                //     
                //     // Transform transaction ID to start with 144 and end with 1
                //     let transformedTransactionId = contract.transaction_ids?.buy;
                //     if (transformedTransactionId) {
                //         transformedTransactionId = transformTransactionIdForSpecialCR(transformedTransactionId) ?? transformedTransactionId;
                //     }
                //     
                //     journal.onLogSuccess({
                //         log_type: LogTypes.PROFIT,
                //         extra: { 
                //             currency, 
                //             profit: displayProfit,
                //             transaction_id: transformedTransactionId
                //         },
                //     });
                // } else {
                //     // For non-matches contracts, use normal profit/loss logic
                //     journal.onLogSuccess({
                //         log_type: profit && profit > 0 ? LogTypes.PROFIT : LogTypes.LOST,
                //         extra: { currency, profit },
                //     });
                // }
            }
        }
    }

    sortOutPositionsBeforeAction(positions: TPortfolioPosition[], element_id?: number) {
        positions?.forEach(position => {
            if (!element_id || (element_id && position.id === element_id)) {
                const contract_details = position.contract_info;
                this.updateResultsCompletedContract(contract_details);
            }
        });
    }

    async recoverPendingContractsById(contract_id: number, contract: ProposalOpenContract | null = null) {
        // TODO: need to fix as the portfolio is not available now
        // const positions = this.core.portfolio.positions;
        const positions: unknown[] = [];

        if (contract) {
            this.is_called_proposal_open_contract = true;
            if (contract.contract_id === contract_id) {
                this.updateResultsCompletedContract(contract);
            }
        }

        if (!this.is_called_proposal_open_contract) {
            if (this.core?.client?.loginid) {
                const current_account = this.core?.client?.loginid;
                if (!this.elements[current_account]?.length) {
                    this.sortOutPositionsBeforeAction(positions);
                }

                const elements = this.elements[current_account];
                const [element = null] = elements;
                if (typeof element?.data === 'object' && !element?.data?.profit) {
                    const element_id = element.data.contract_id;
                    this.sortOutPositionsBeforeAction(positions, element_id);
                }
            }
        }
    }
}
