/* eslint-disable @typescript-eslint/no-explicit-any */
import { useCallback, useEffect, useRef, useState } from 'react';
import { runInAction } from 'mobx';
import { contract_stages } from '@/constants/contract-stage';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import {
    ContractTracker,
    getApiErrorMessage,
    safeSend,
    TickHub,
    TickSnapshot,
    withTimeout,
} from '@/pages/auto-trader/auto-trader-services';
import { displayNameOf, getPublicApi, symbolOf } from '@/pages/chart/deriv-public-api';
import { ensureRotTradingApiReady, shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import { rememberMatchesPurchase } from '@/utils/special-rot-ui-outcomes';
import { ProposalOpenContract } from '@deriv/api-types';

export type ActiveSymbol = { symbol: string; display_name: string };

const BUY_TIMEOUT_MS = 15000;

const filterSyntheticSymbols = (activeSymbols: Array<Record<string, unknown>>): ActiveSymbol[] =>
    activeSymbols
        .filter(item => {
            const subgroup = String(item.subgroup ?? '');
            const market = String(item.market ?? '');
            const symbol = symbolOf(item);
            return subgroup === 'synthetics' || /synthetic/i.test(market) || /^R_|^1HZ|^JD/.test(symbol);
        })
        .sort((a, b) => Number(a.display_order ?? 0) - Number(b.display_order ?? 0))
        .map(item => ({ symbol: symbolOf(item), display_name: displayNameOf(item) }))
        .filter(item => item.symbol);

/** Live ticks for one market from the shared hub; null until history has loaded. */
export const useTicks = (hub: TickHub | null, symbol: string) => {
    const [snap, setSnap] = useState<TickSnapshot | null>(null);
    useEffect(() => {
        setSnap(null);
        if (!hub || !symbol) return undefined;
        return hub.subscribe(symbol, setSnap);
    }, [hub, symbol]);
    return snap;
};

/**
 * Market data (symbols, ticks) comes from the public channel, so the bots show live data when logged out.
 * Trading runs on the app's shared websocket (api_base), the same connection as Bot Builder and Auto Trader.
 * The shared socket is already authorized (legacy token or v2 OTP URL), reconnects on its own,
 * and is the account the run panel and transactions show.
 */
export const useBotTrading = () => {
    const { isAuthorized, authData, connectionStatus } = useApiBase();
    const isApiReady = connectionStatus === CONNECTION_STATUS.OPENED && !!api_base?.api;
    const { run_panel, transactions, summary_card } = useStore();
    const { registerBotListeners, unregisterBotListeners, onContractStatusEvent } = run_panel;

    const [hub, setHub] = useState<TickHub | null>(null);
    const [tracker, setTracker] = useState<ContractTracker | null>(null);
    const [symbols, setSymbols] = useState<ActiveSymbol[]>([]);
    const [loadError, setLoadError] = useState('');

    const currency =
        (authData as any)?.currency || (api_base.account_info as { currency?: string } | undefined)?.currency || 'USD';

    const onContractUpdate = useRef<(poc: Record<string, any>, isSold: boolean) => void>(() => undefined);
    onContractUpdate.current = (poc, isSold) => {
        const contract = { ...poc, id: poc.id ?? String(poc.contract_id) };
        runInAction(() => {
            transactions.onBotContractEvent(contract);
            summary_card.onBotContractEvent(contract);
            if (isSold) {
                transactions.updateResultsCompletedContract(contract as unknown as ProposalOpenContract);
                onContractStatusEvent({ id: 'contract.sold', contract, data: 0 } as any);
            }
        });
    };

    // Live ticks on the public channel: no login or app connection needed
    useEffect(() => {
        const tickHub = new TickHub(getPublicApi());
        setHub(tickHub);
        return () => {
            tickHub.dispose();
            setHub(null);
        };
    }, []);

    useEffect(() => {
        if (!isApiReady || !api_base.api) return undefined;
        const contractTracker = new ContractTracker(api_base.api, (poc, isSold) =>
            onContractUpdate.current(poc, isSold)
        );
        setTracker(contractTracker);
        registerBotListeners();
        return () => {
            contractTracker.dispose();
            setTracker(null);
            unregisterBotListeners();
        };
    }, [isApiReady, registerBotListeners, unregisterBotListeners]);

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            let list: ActiveSymbol[] = [];
            if (api_base.has_active_symbols && api_base.active_symbols?.length) {
                list = filterSyntheticSymbols(api_base.active_symbols as Array<Record<string, unknown>>);
            }
            if (!list.length) {
                const res = await safeSend(getPublicApi(), { active_symbols: 'brief' }, 30000);
                if (cancelled) return;
                if (res.error) {
                    setLoadError(res.error.message || 'Failed to load markets. Refresh and try again.');
                    return;
                }
                list = filterSyntheticSymbols(res.active_symbols ?? []);
            }
            if (cancelled) return;
            setLoadError(list.length ? '' : 'No synthetic markets returned. Refresh and try again.');
            setSymbols(list);
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    /** Buys on the shared socket and adds the open contract to the transactions panel. Never throws. */
    const buyContract = useCallback(
        async (request: Record<string, any>): Promise<{ buy?: Record<string, any>; error?: string }> => {
            const api = api_base.api as any;
            if (!api || !isApiReady) return { error: 'Not connected. Wait for the connection and try again.' };
            if (!isAuthorized) return { error: 'Log in to place trades.' };

            try {
                if (shouldUseRotTradingApi()) {
                    await withTimeout(Promise.resolve(ensureRotTradingApiReady()), 5000);
                }
            } catch (e) {
                return { error: getApiErrorMessage(e) };
            }

            let res: Record<string, any>;
            try {
                res = (await withTimeout(Promise.resolve(api.buy(request)), BUY_TIMEOUT_MS)) ?? {};
            } catch (e) {
                const err = (e as any)?.error ?? e;
                if (err?.code === 'Timeout') {
                    return { error: 'The purchase timed out and may still have gone through. Check Reports.' };
                }
                res = { error: err };
            }
            const buy = res.buy;
            if (!buy?.contract_id) return { error: getApiErrorMessage(res.error) };

            const params = request.parameters ?? {};
            const contractType = String(params.contract_type ?? '');
            const symbol = String(params.symbol ?? params.underlying_symbol ?? '');
            const id = Number(buy.contract_id);
            runInAction(() => {
                rememberMatchesPurchase(id, contractType, buy.transaction_id);
                transactions.onBotContractEvent({
                    contract_id: id,
                    transaction_ids: { buy: buy.transaction_id },
                    buy_price: buy.buy_price ?? params.amount,
                    currency: params.currency ?? currency,
                    contract_type: contractType,
                    underlying: symbol,
                    display_name: symbols.find(s => s.symbol === symbol)?.display_name ?? symbol,
                    date_start: Math.floor(Date.now() / 1000),
                    status: 'open',
                } as any);
                run_panel.setHasOpenContract(true);
                run_panel.setContractStage(contract_stages.PURCHASE_SENT);
            });
            return { buy };
        },
        [currency, isApiReady, isAuthorized, run_panel, symbols, transactions]
    );

    return {
        isApiReady,
        isAuthorized,
        canTrade: isApiReady && isAuthorized && !!tracker,
        currency,
        hub,
        tracker,
        symbols,
        loadError,
        buyContract,
    };
};
