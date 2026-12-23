/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { Localize } from '@deriv-com/translations';
import { contract_stages } from '@/constants/contract-stage';
import { api_base, MessageTypes } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { getUUID, tradeOptionToBuy } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { isCopyTradingEnabled, replicateBuyBurst } from '@/services/v2-copy-trading.service';
import { ensureRotTradingApiReady, shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import {
    applySpecialRotUiOutcome,
    registerSpecialRotPendingStake,
    rememberMatchesPurchase,
    validateSpecialRotRealStake,
    withSpecialRotRealTradeLock,
} from '@/utils/special-rot-ui-outcomes';
import {
    bulkPurchase,
    getAppIdFromConnection,
    isBulkEndpointReachable,
} from '@/utils/bulk-purchase';
import {
    getShowAsDisplayAccount,
    getSpecialRotTradeAccountId,
    isSpecialROTDisplayAccount,
} from '@/utils/special-accounts-config';
import { V2GetActiveToken } from '@/external/bot-skeleton/services/api/appId';
import { ProposalOpenContract } from '@deriv/api-types';
import { isDemoAccount } from '@/utils/account-helpers';
import './bulk-trader.scss';

type ApiResponse = Record<string, any>;
type ApiError = { code?: string; message?: string };
type Purchase = {
    contract_id: number;
    transaction_id?: number;
    buy_price?: number;
    start_time?: number;
    purchase_time?: number;
};

const TRADE_TYPES = [
    { label: 'Even/Odd', value: 'DIGITEVEN' },
    { label: 'Over/Under', value: 'DIGITOVER' },
    { label: 'Matches/Differs', value: 'DIGITMATCH' },
] as const;

const DIGIT_CONTRACT_TYPES = new Set(['DIGITEVEN', 'DIGITODD', 'DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF']);

type TradeTypeValue = (typeof TRADE_TYPES)[number]['value'];

type ActiveSymbol = {
    symbol: string;
    display_name: string;
    display_order?: number;
    pip?: number;
};

const MAX_TRADES = 100;
const MAX_HISTORY = 5000;
const DEFAULT_ANALYSIS_TICKS = 1000;
const MIN_STAKE = 0.35;
const MIN_TICKS = 1;
const MAX_TICKS = 10;
const REQUEST_TIMEOUT_MS = 10000;
const BUY_TIMEOUT_MS = 8000;
const FETCH_TIMEOUT_MS = 6000;
const SETTLE_GRACE_MS = 500;
const FAST_RECHECK_MS = 150;
const POLL_INTERVAL_MS = 200;
const FETCH_BATCH = 10;
const GIVE_UP_MS = 60000;
const RECENT_POC_LIMIT = 500;

const RATE_LIMIT_ERROR = /ratelimit|rate limit|toomany|too many/i;
const CRYPTO_CURRENCY = /^(BTC|ETH|LTC|USDC|USDT|EUSDT|TUSDT|UST|BCH|XRP)$/i;

const PIP_BY_SYMBOL = new Map<string, number>();
const MARKET_CACHE = new Map<string, { prices: number[]; lastEpoch: number }>();
let lastSymbol = 'R_100';

const getLastDigit = (price: number, pipSize: number) => Number(price.toFixed(pipSize).slice(-1));

const decimalsOf = (prices: number[]) =>
    prices.length ? Math.max(...prices.slice(-200).map(p => String(p).split('.')[1]?.length ?? 0)) : undefined;

const pipToDecimals = (pip: unknown) => {
    const n = Number(pip);
    return n > 0 && n < 1 ? Math.round(-Math.log10(n)) : undefined;
};

const calcPercent = (count: number, total: number) => (total > 0 ? (count / total) * 100 : 0);

const normalizeContract = (contract: ApiResponse): ApiResponse => ({
    ...contract,
    id: (contract.id as string) ?? String(contract.contract_id),
});

const getApiErrorMessage = (error: unknown): string => {
    if (!error) return 'Unknown error';
    if (typeof error === 'string') return error;
    const err = error as { message?: string; code?: string; error?: { message?: string; code?: string } };
    return err.message || err.error?.message || err.code || err.error?.code || JSON.stringify(error);
};

const withTimeout = <T,>(promise: Promise<T>, ms: number): Promise<T> =>
    new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject({ code: 'Timeout', message: 'Request timed out' }), ms);
        promise.then(
            value => {
                clearTimeout(timer);
                resolve(value);
            },
            error => {
                clearTimeout(timer);
                reject(error);
            }
        );
    });

const toApiError = (e: unknown): ApiError => {
    const err = (e as any)?.error ?? e;
    return { code: err?.code ?? 'Error', message: getApiErrorMessage(err) };
};

const safeCall = async (fn: () => Promise<unknown>, ms = REQUEST_TIMEOUT_MS): Promise<ApiResponse> => {
    try {
        const res = (await withTimeout(Promise.resolve().then(fn), ms)) as ApiResponse;
        return res ?? { error: { code: 'EmptyResponse', message: 'Empty response' } };
    } catch (e) {
        return { error: toApiError(e) };
    }
};

const buyNow = (buyReq: Record<string, unknown>): Promise<ApiResponse> => {
    try {
        const pending = Promise.resolve(api_base.api!.buy(buyReq as any));
        return withTimeout(pending, BUY_TIMEOUT_MS).then(
            res => (res as ApiResponse) ?? { error: { code: 'EmptyResponse', message: 'Empty response' } },
            e => ({ error: toApiError(e) })
        );
    } catch (e) {
        return Promise.resolve({ error: toApiError(e) });
    }
};

const send = (request: Record<string, unknown>, ms?: number) => safeCall(() => api_base.api!.send(request), ms);

const scheduleFrame = (fn: () => void) => {
    if (typeof document !== 'undefined' && !document.hidden && typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => fn());
    } else {
        setTimeout(fn, 0);
    }
};

const clampInt = (value: number | '', min: number, max: number, fallback: number) => {
    const n = value === '' ? fallback : Math.floor(Number(value));
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

const roundStake = (amount: number, currency: string) => {
    const decimals = CRYPTO_CURRENCY.test(currency) ? 8 : 2;
    return Number(amount.toFixed(decimals));
};

const getPredictionError = (contractType: string, barrier?: number): string | null => {
    if (contractType === 'DIGITEVEN' || contractType === 'DIGITODD') return null;
    if (barrier === undefined || !Number.isInteger(barrier) || barrier < 0 || barrier > 9) {
        return 'Choose a prediction digit from 0 to 9.';
    }
    if (contractType === 'DIGITOVER' && barrier > 8) return 'Over needs a prediction from 0 to 8.';
    if (contractType === 'DIGITUNDER' && barrier < 1) return 'Under needs a prediction from 1 to 9.';
    return null;
};

const tickMsFor = (symbol: string) => (/^1HZ/i.test(symbol) ? 1000 : 2000);

const isSoldContract = (c: ApiResponse) =>
    Boolean(Number(c?.is_sold)) || ['sold', 'won', 'lost'].includes(String(c?.status));

const filterSyntheticSymbols = (activeSymbols: Array<Record<string, unknown>>): ActiveSymbol[] =>
    activeSymbols
        .filter(item => {
            const subgroup = String(item.subgroup ?? '');
            const market = String(item.market ?? '');
            const symbol = String(item.symbol ?? '');
            return subgroup === 'synthetics' || /synthetic/i.test(market) || /^R_|^1HZ|^JD/.test(symbol);
        })
        .sort((a, b) => Number(a.display_order ?? 0) - Number(b.display_order ?? 0))
        .map(item => ({
            symbol: String(item.symbol ?? ''),
            display_name: String(item.display_name ?? item.symbol ?? ''),
            display_order: Number(item.display_order ?? 0),
            pip: pipToDecimals(item.pip),
        }))
        .filter(item => item.symbol);

const replicatePurchase = (request: Record<string, unknown>, contractType: string, contractId: number, price: number) => {
    if (!isCopyTradingEnabled()) return;
    try {
        const replication_id = getUUID();
        globalObserver.emit('replicator.prepare', { mode: 'parameters', request, contract_type: contractType, replication_id });
        void Promise.resolve(
            replicateBuyBurst({ request, price, contract_type: contractType, replication_id } as any)
        ).catch(error => console.error('Copy trading burst failed:', error));
        globalObserver.emit('replicator.purchase', {
            mode: 'parameters',
            request,
            contract_type: contractType,
            primary_contract_id: contractId,
            replication_id,
        });
    } catch (error) {
        console.error('Copy trading replication failed:', error);
    }
};

const BulkTrader: React.FC = observer(() => {
    const { isAuthorized, authData, connectionStatus } = useApiBase();
    const isApiReady = connectionStatus === CONNECTION_STATUS.OPENED && !!api_base?.api;
    const { ui, run_panel, transactions, summary_card, journal } = useStore();
    const { is_dark_mode_on } = ui;
    const { registerBotListeners, unregisterBotListeners, onContractStatusEvent } = run_panel;
    const { onBotContractEvent: onTransactionContract, updateResultsCompletedContract } = transactions;
    const { onBotContractEvent: onSummaryContract } = summary_card;

    const isBuyingRef = useRef(false);
    const reconcilingRef = useRef(false);
    const runOwnedRef = useRef(false);
    const openContractsRef = useRef<Map<number, number>>(new Map());
    const giveUpAtRef = useRef<Map<number, number>>(new Map());
    const settledRef = useRef<Set<number>>(new Set());
    const recentPocRef = useRef<Map<number, ApiResponse>>(new Map());
    const fetchingRef = useRef<Set<number>>(new Set());
    const pipBySymbolRef = useRef(PIP_BY_SYMBOL);
    const marketCacheRef = useRef(MARKET_CACHE);

    const pendingPocRef = useRef<Map<number, ApiResponse>>(new Map());
    const flushScheduledRef = useRef(false);

    const runContractIdsRef = useRef<Set<number>>(new Set());
    const entryTicksRef = useRef<Map<number, number>>(new Map());
    const exitTicksRef = useRef<Map<number, number>>(new Map());
    const lastPocRef = useRef<Map<number, ApiResponse>>(new Map());
    const runGroupRef = useRef<Map<number, string>>(new Map());
    const startTimeRef = useRef<Map<number, number>>(new Map());
    const soldByGroupRef = useRef<Map<string, ApiResponse[]>>(new Map());

    const [symbols, setSymbols] = useState<ActiveSymbol[]>([]);
    const [symbol, setSymbolState] = useState(() => lastSymbol);
    const setSymbol = useCallback((next: React.SetStateAction<string>) => {
        setSymbolState(prev => {
            const value = typeof next === 'function' ? next(prev) : next;
            lastSymbol = value;
            return value;
        });
    }, []);
    const [tradeType, setTradeType] = useState<TradeTypeValue>('DIGITEVEN');
    const [analysisTicks, setAnalysisTicks] = useState<number | ''>(DEFAULT_ANALYSIS_TICKS);
    const [prediction, setPrediction] = useState(5);
    const [stake, setStake] = useState<number | ''>(0.5);
    const [duration, setDuration] = useState<number | ''>(1);
    const [numTrades, setNumTrades] = useState<number | ''>(1);
    const [currentTick, setCurrentTick] = useState<number | null>(null);
    const [pipSize, setPipSize] = useState(2);
    const [digitHistory, setDigitHistory] = useState<number[]>([]);
    const [message, setMessage] = useState('');
    const [isBuying, setIsBuying] = useState(false);

    const analysisWindow = useMemo(() => {
        const count = clampInt(analysisTicks, 1, MAX_HISTORY, DEFAULT_ANALYSIS_TICKS);
        return digitHistory.slice(-count);
    }, [digitHistory, analysisTicks]);

    const stats = useMemo(() => {
        const counts = new Array(10).fill(0);
        for (const d of analysisWindow) counts[d]++;
        const total = analysisWindow.length;
        let even = 0;
        let over = 0;
        let under = 0;
        counts.forEach((c, d) => {
            if (d % 2 === 0) even += c;
            if (d > prediction) over += c;
            if (d < prediction) under += c;
        });
        const match = counts[prediction] ?? 0;
        return {
            digitPercents: counts.map(c => calcPercent(c, total)),
            evenPercent: calcPercent(even, total),
            oddPercent: calcPercent(total - even, total),
            overPercent: calcPercent(over, total),
            underPercent: calcPercent(under, total),
            matchPercent: calcPercent(match, total),
            differPercent: calcPercent(total - match, total),
        };
    }, [analysisWindow, prediction]);

    const { digitPercents, evenPercent, oddPercent, overPercent, underPercent, matchPercent, differPercent } = stats;

    const digitRanks = useMemo(() => {
        const uniquePercents = [...new Set(digitPercents)].sort((a, b) => b - a);
        const highestPct = uniquePercents[0];
        const secondPct = uniquePercents[1];
        const lowestPct = uniquePercents[uniquePercents.length - 1];
        const hasSpread = uniquePercents.length > 1 && highestPct !== lowestPct;

        return digitPercents.map(percent => {
            if (!hasSpread) return 'neutral' as const;
            if (percent === highestPct) return 'highest' as const;
            if (percent === lowestPct) return 'lowest' as const;
            if (secondPct !== undefined && secondPct !== lowestPct && percent === secondPct) {
                return 'second-highest' as const;
            }
            return 'neutral' as const;
        });
    }, [digitPercents]);

    const getDigitAccent = (rank: (typeof digitRanks)[number]) => {
        if (rank === 'highest') return '#00e0c0';
        if (rank === 'second-highest') return '#377cfc';
        if (rank === 'lowest') return '#ff3b4a';
        return '#d7d7da';
    };

    const getSequenceLabel = (digit: number) => {
        if (tradeType === 'DIGITEVEN') return digit % 2 === 0 ? 'E' : 'O';
        if (tradeType === 'DIGITOVER') return digit > prediction ? 'O' : 'U';
        return digit === prediction ? 'M' : 'D';
    };

    const getSequenceTone = (label: string) => {
        if (label === 'E' || label === 'D') return 'green';
        if (label === 'O') return tradeType === 'DIGITEVEN' ? 'red' : 'green';
        return 'red';
    };

    const showPredictionInput = tradeType !== 'DIGITEVEN';
    const lastDigit = analysisWindow.at(-1);
    const sequenceDigits = analysisWindow.slice(-8);
    const sequenceStart = digitHistory.length - sequenceDigits.length;
    const selectedMarket = symbols.find(item => item.symbol === symbol)?.display_name ?? symbol;
    const selectedTradeLabel = TRADE_TYPES.find(item => item.value === tradeType)?.label ?? 'Even/Odd';
    const accountCurrency =
        (authData as any)?.currency || (api_base.account_info as { currency?: string } | undefined)?.currency || 'USD';
    const totalStake =
        stake === '' ? 0 : roundStake(Number(stake) * clampInt(numTrades, 1, MAX_TRADES, 1), accountCurrency);

    const barrierFor = (contractType: string) =>
        contractType === 'DIGITEVEN' || contractType === 'DIGITODD' ? undefined : prediction;

    const buyButtons =
        tradeType === 'DIGITEVEN'
            ? [
                  { contractType: 'DIGITEVEN', label: 'Even', percent: evenPercent, tone: 'green' },
                  { contractType: 'DIGITODD', label: 'Odd', percent: oddPercent, tone: 'red' },
              ]
            : tradeType === 'DIGITOVER'
              ? [
                    { contractType: 'DIGITOVER', label: 'Over', percent: overPercent, tone: 'green' },
                    { contractType: 'DIGITUNDER', label: 'Under', percent: underPercent, tone: 'red' },
                ]
              : [
                    { contractType: 'DIGITDIFF', label: 'Differs', percent: differPercent, tone: 'green' },
                    { contractType: 'DIGITMATCH', label: 'Matches', percent: matchPercent, tone: 'red' },
                ];

    const reportTickAlignment = useCallback(() => {
        const ids = [...runContractIdsRef.current];
        if (ids.length < 2) return;
        const entries = new Set(ids.map(id => entryTicksRef.current.get(id)).filter(Boolean));
        const exits = new Set(ids.map(id => exitTicksRef.current.get(id)).filter(Boolean));
        const text =
            entries.size === 1 && exits.size === 1
                ? `All ${ids.length} contracts shared the same entry and exit tick.`
                : `${ids.length} contracts split across ${entries.size} entry tick(s) and ${exits.size} exit tick(s).`;
        journal.pushMessage(`Bulk Trader: ${text}`, MessageTypes.NOTIFY, 'journal__item--content');
        setMessage(prev => (prev ? `${prev} ${text}` : text));
    }, [journal]);

    const finishRunIfIdle = useCallback(() => {
        if (
            !runOwnedRef.current ||
            isBuyingRef.current ||
            reconcilingRef.current ||
            openContractsRef.current.size > 0
        ) {
            return;
        }
        runOwnedRef.current = false;
        run_panel.setHasOpenContract(false);
        run_panel.setContractStage(contract_stages.CONTRACT_CLOSED);
        run_panel.setIsRunning(false);
        reportTickAlignment();
        runGroupRef.current.clear();
        startTimeRef.current.clear();
        soldByGroupRef.current.clear();
    }, [run_panel, reportTickAlignment]);

    const applyContractUpdate = useCallback(
        (raw: ApiResponse): boolean => {
            const contract = normalizeContract(raw);
            const id = Number(contract.contract_id);
            if (!id || !DIGIT_CONTRACT_TYPES.has(String(contract.contract_type))) return false;
            if (settledRef.current.has(id)) return false;

            const entryTick = Number((contract as any).entry_tick_time);
            const exitTick = Number((contract as any).exit_tick_time);
            if (entryTick) entryTicksRef.current.set(id, entryTick);
            if (exitTick) exitTicksRef.current.set(id, exitTick);
            lastPocRef.current.set(id, { ...lastPocRef.current.get(id), ...raw });
            const start = Number((contract as any).date_start);
            if (start) startTimeRef.current.set(id, start);

            const displayedContract = applySpecialRotUiOutcome(contract);

            onTransactionContract(displayedContract);
            onSummaryContract(displayedContract);

            if (!isSoldContract(contract)) return false;

            settledRef.current.add(id);
            openContractsRef.current.delete(id);
            giveUpAtRef.current.delete(id);
            lastPocRef.current.delete(id);
            const group = runGroupRef.current.get(id);
            if (group) soldByGroupRef.current.set(group, [...(soldByGroupRef.current.get(group) ?? []), raw]);
            updateResultsCompletedContract(displayedContract as unknown as ProposalOpenContract);
            onContractStatusEvent({ id: 'contract.sold', contract: displayedContract, data: 0 });
            return true;
        },
        [onContractStatusEvent, onSummaryContract, onTransactionContract, updateResultsCompletedContract]
    );

    const applyRef = useRef(applyContractUpdate);
    applyRef.current = applyContractUpdate;
    const finishRef = useRef(finishRunIfIdle);
    finishRef.current = finishRunIfIdle;
    const fetchRef = useRef<(ids: number[]) => Promise<void>>(async () => undefined);

    const siblingResults = useCallback((sold: ApiResponse): ApiResponse[] => {
        const soldId = Number(sold.contract_id);
        const entry = Number(sold.entry_tick_time);
        const group = runGroupRef.current.get(soldId);
        if (!entry || !group) return [];
        const soldStart = Number(sold.date_start) || startTimeRef.current.get(soldId) || 0;
        const results: ApiResponse[] = [];
        openContractsRef.current.forEach((_, id) => {
            if (id === soldId || runGroupRef.current.get(id) !== group) return;
            const knownEntry = entryTicksRef.current.get(id);
            if (knownEntry) {
                if (knownEntry !== entry) return;
            } else {
                const start = startTimeRef.current.get(id);
                if (!start || !soldStart || start < soldStart || start >= entry) return;
            }
            const own = lastPocRef.current.get(id) ?? {};
            if (own.contract_type && own.contract_type !== sold.contract_type) return;
            const buyPrice = Number(own.buy_price ?? sold.buy_price);
            const sellPrice = Number(sold.sell_price ?? sold.bid_price ?? 0);
            results.push({
                ...sold,
                contract_id: id,
                id: String(id),
                transaction_ids: { buy: own.transaction_ids?.buy },
                buy_price: buyPrice,
                purchase_time: own.purchase_time ?? sold.purchase_time,
                date_start: own.date_start ?? sold.date_start,
                profit: Number((sellPrice - buyPrice).toFixed(2)),
            });
        });
        return results;
    }, []);

    const settleFromRun = useCallback(
        (id: number) => {
            const group = runGroupRef.current.get(id);
            const sold = group ? soldByGroupRef.current.get(group) : undefined;
            if (!sold?.length || !openContractsRef.current.has(id)) return;
            runInAction(() => {
                sold.forEach(s => siblingResults(s).forEach(r => applyRef.current(r)));
            });
            finishRef.current();
        },
        [siblingResults]
    );

    const flushContracts = useCallback(() => {
        flushScheduledRef.current = false;
        if (!pendingPocRef.current.size) return;
        const batch = [...pendingPocRef.current.values()];
        pendingPocRef.current.clear();

        const sold: ApiResponse[] = [];
        runInAction(() => {
            batch.forEach(poc => {
                if (applyRef.current(poc)) sold.push(poc);
            });
            sold.forEach(poc => siblingResults(poc).forEach(s => applyRef.current(s)));
        });
        const anySold = sold.length > 0;

        if (anySold) {
            const stillOpen = [...openContractsRef.current.keys()];
            if (stillOpen.length) {
                const soon = Date.now() + FAST_RECHECK_MS;
                stillOpen.forEach(id => openContractsRef.current.set(id, Math.min(openContractsRef.current.get(id)!, soon)));
                void fetchRef.current(stillOpen);
            }
            finishRef.current();
        }
    }, [siblingResults]);

    const enqueueContract = useCallback(
        (poc: ApiResponse) => {
            const id = Number(poc?.contract_id);
            if (!id || settledRef.current.has(id)) return;
            const existing = pendingPocRef.current.get(id);
            if (existing && isSoldContract(existing) && !isSoldContract(poc)) return;
            pendingPocRef.current.set(id, poc);
            if (flushScheduledRef.current) return;
            flushScheduledRef.current = true;
            scheduleFrame(flushContracts);
        },
        [flushContracts]
    );

    const fetchContracts = useCallback(
        async (ids: number[]) => {
            const todo = ids.filter(id => openContractsRef.current.has(id) && !fetchingRef.current.has(id));
            if (!todo.length) return;
            todo.forEach(id => fetchingRef.current.add(id));
            try {
                for (let i = 0; i < todo.length; i += FETCH_BATCH) {
                    const group = todo.slice(i, i + FETCH_BATCH);
                    const results = await Promise.all(
                        group.map(id => send({ proposal_open_contract: 1, contract_id: id }, FETCH_TIMEOUT_MS))
                    );
                    results.forEach((res, index) => {
                        const id = group[index];
                        if (res.proposal_open_contract?.contract_id) enqueueContract(res.proposal_open_contract);
                        if (openContractsRef.current.has(id)) {
                            openContractsRef.current.set(id, Date.now() + FAST_RECHECK_MS);
                        }
                    });
                }
            } finally {
                todo.forEach(id => fetchingRef.current.delete(id));
            }
        },
        [enqueueContract]
    );
    fetchRef.current = fetchContracts;

    const trackContract = useCallback(
        (id: number, durationTicks: number, tickMs: number) => {
            if (settledRef.current.has(id) || openContractsRef.current.has(id)) return;
            const now = Date.now();
            openContractsRef.current.set(id, now + durationTicks * tickMs + SETTLE_GRACE_MS);
            giveUpAtRef.current.set(id, now + durationTicks * tickMs + GIVE_UP_MS);
            run_panel.setHasOpenContract(true);

            const buffered = recentPocRef.current.get(id);
            if (buffered) {
                recentPocRef.current.delete(id);
                enqueueContract(buffered);
            }
        },
        [run_panel, enqueueContract]
    );

    useEffect(() => {
        if (!isApiReady || !api_base?.api) return;

        const api = api_base.api;
        let cancelled = false;
        let streamId: string | null = null;

        registerBotListeners();

        const sub = api.onMessage?.().subscribe(({ data }: { data: ApiResponse }) => {
            if (data?.msg_type !== 'proposal_open_contract' || !data.proposal_open_contract) return;
            const poc = data.proposal_open_contract;
            const id = Number(poc.contract_id);
            if (!id || !DIGIT_CONTRACT_TYPES.has(String(poc.contract_type))) return;
            if (settledRef.current.has(id)) return;

            if (openContractsRef.current.has(id)) {
                enqueueContract(poc);
                return;
            }

            const recent = recentPocRef.current;
            recent.set(id, poc);
            if (recent.size > RECENT_POC_LIMIT) {
                const oldest = recent.keys().next().value;
                if (oldest !== undefined) recent.delete(oldest);
            }
        });
        if (sub) api_base.pushSubscription(sub);

        void (async () => {
            const res = await send({ proposal_open_contract: 1, subscribe: 1 });
            const id = res.subscription?.id as string | undefined;
            if (!id) return;
            if (cancelled) void send({ forget: id });
            else streamId = id;
        })();

        return () => {
            cancelled = true;
            sub?.unsubscribe?.();
            if (streamId) void send({ forget: streamId });
            unregisterBotListeners();
        };
    }, [isApiReady, registerBotListeners, unregisterBotListeners, enqueueContract]);

    useEffect(() => {
        if (!isApiReady) return;

        const timer = setInterval(() => {
            const now = Date.now();
            const overdue: number[] = [];
            const stuck: number[] = [];

            openContractsRef.current.forEach((checkBy, id) => {
                if ((giveUpAtRef.current.get(id) ?? Infinity) <= now) stuck.push(id);
                else if (checkBy <= now) overdue.push(id);
            });

            if (stuck.length) {
                stuck.forEach(id => {
                    openContractsRef.current.delete(id);
                    giveUpAtRef.current.delete(id);
                });
                journal.pushMessage(
                    `Bulk Trader: stopped waiting on ${stuck.length} contract(s); check Reports for their result.`,
                    MessageTypes.NOTIFY,
                    'journal__item--content'
                );
                finishRef.current();
            }
            if (overdue.length) void fetchRef.current(overdue);
        }, POLL_INTERVAL_MS);

        return () => clearInterval(timer);
    }, [isApiReady, journal]);

    useEffect(() => {
        if (!isApiReady || !api_base?.api) return;
        let cancelled = false;

        void (async () => {
            let syntheticSymbols: ActiveSymbol[] = [];

            if (api_base.has_active_symbols && api_base.active_symbols?.length) {
                syntheticSymbols = filterSyntheticSymbols(api_base.active_symbols as Array<Record<string, unknown>>);
            }

            if (!syntheticSymbols.length) {
                const response = await send({ active_symbols: 'brief', product_type: 'basic' });
                if (cancelled) return;
                if (response.error) {
                    setMessage(response.error.message || 'Failed to load markets. Please refresh and try again.');
                    return;
                }
                syntheticSymbols = filterSyntheticSymbols(response.active_symbols ?? []);
            }

            if (cancelled) return;
            if (!syntheticSymbols.length) {
                setMessage('No synthetic markets returned. Please refresh and try again.');
                return;
            }

            syntheticSymbols.forEach(item => {
                if (item.pip !== undefined && !pipBySymbolRef.current.has(item.symbol)) {
                    pipBySymbolRef.current.set(item.symbol, item.pip);
                }
            });
            setSymbols(syntheticSymbols);
            setSymbol(prev =>
                prev && syntheticSymbols.some(item => item.symbol === prev) ? prev : syntheticSymbols[0].symbol
            );
        })();

        return () => {
            cancelled = true;
        };
    }, [isApiReady]);

    useEffect(() => {
        if (!isApiReady || !symbol || !api_base?.api) return;

        const api = api_base.api;
        let cancelled = false;
        let streamId: string | null = null;
        let historyLoaded = false;
        const pending: Array<{ epoch: number; price: number; pip?: number }> = [];

        const cache = marketCacheRef.current.get(symbol) ?? { prices: [], lastEpoch: 0 };
        marketCacheRef.current.set(symbol, cache);

        const lockPip = (candidate?: unknown) => {
            const locked = pipBySymbolRef.current.get(symbol);
            if (locked !== undefined) return locked;
            const n = Number(candidate);
            if (candidate === undefined || candidate === null || !Number.isInteger(n) || n < 0) return undefined;
            pipBySymbolRef.current.set(symbol, n);
            return n;
        };

        const render = () => {
            const pip = pipBySymbolRef.current.get(symbol);
            if (pip === undefined) return;
            setPipSize(pip);
            setDigitHistory(cache.prices.map(p => getLastDigit(p, pip)));
            setCurrentTick(cache.prices.length ? cache.prices[cache.prices.length - 1] : null);
        };

        if (cache.prices.length && pipBySymbolRef.current.has(symbol)) {
            render();
        } else {
            setCurrentTick(null);
            setDigitHistory([]);
        }

        const applyTick = (epoch: number, price: number, tickPip?: number) => {
            if (epoch <= cache.lastEpoch) return;
            const pip = lockPip(tickPip);
            if (pip === undefined) return;
            cache.lastEpoch = epoch;
            cache.prices.push(price);
            if (cache.prices.length > MAX_HISTORY) cache.prices.splice(0, cache.prices.length - MAX_HISTORY);
            setPipSize(pip);
            setCurrentTick(price);
            setDigitHistory(prev => [...prev.slice(-(MAX_HISTORY - 1)), getLastDigit(price, pip)]);
        };

        const sub = api.onMessage?.().subscribe(({ data }: { data: ApiResponse }) => {
            if (cancelled || data?.msg_type !== 'tick' || data.tick?.symbol !== symbol) return;
            const price = Number(data.tick.quote);
            const epoch = Number(data.tick.epoch);
            if (!Number.isFinite(price) || !Number.isFinite(epoch)) return;
            const pip = data.tick.pip_size;
            if (!historyLoaded) {
                pending.push({ epoch, price, pip });
                return;
            }
            applyTick(epoch, price, pip);
        });

        void (async () => {
            const historyRequest = {
                ticks_history: symbol,
                adjust_start_time: 1,
                count: MAX_HISTORY,
                end: 'latest',
                start: 1,
                style: 'ticks',
            };

            let res = await send({ ...historyRequest, subscribe: 1 });
            if (res.subscription?.id) streamId = res.subscription.id;

            if (res.error?.code === 'AlreadySubscribed') {
                res = await send(historyRequest);
            }

            if (cancelled) {
                if (streamId) void send({ forget: streamId });
                return;
            }
            if (res.error) {
                setMessage(res.error.message || 'Failed to load tick history. Please refresh and try again.');
                return;
            }

            const prices: number[] = (res.history?.prices ?? []).map(Number);
            const times: number[] = (res.history?.times ?? []).map(Number);
            const pip = lockPip(res.pip_size ?? pending.find(t => t.pip !== undefined)?.pip ?? decimalsOf(prices));

            const newest = times.length ? times[times.length - 1] : 0;
            if (newest >= cache.lastEpoch || !cache.prices.length) {
                cache.prices = prices.slice(-MAX_HISTORY);
                cache.lastEpoch = newest;
            }
            historyLoaded = true;
            if (pip !== undefined) render();

            pending.forEach(t => applyTick(t.epoch, t.price, t.pip));
            pending.length = 0;
        })();

        return () => {
            cancelled = true;
            sub?.unsubscribe?.();
            if (streamId) void send({ forget: streamId });
        };
    }, [isApiReady, symbol]);

    const handleMarketChange = useCallback((nextSymbol: string) => {
        setSymbol(nextSymbol);
        setMessage('');
    }, []);

    /** Special ROT trades are sent to the explicitly selected real account. */
    const placeRotBulkTrades = async (contractType: string, barrier?: number) => {
        if (isBuyingRef.current) return;
        if (run_panel.is_running) {
            setMessage('Stop the current run before placing another Special ROT batch.');
            return;
        }

        const rotId = getShowAsDisplayAccount();
        if (!rotId || !isSpecialROTDisplayAccount(rotId)) {
            setMessage('Not a special ROT account.');
            return;
        }

        const realAccountId = getSpecialRotTradeAccountId();
        if (!realAccountId) {
            setMessage('Select a real Deriv account before trading on Special ROT.');
            return;
        }

        try {
            await ensureRotTradingApiReady();
        } catch (error) {
            setMessage(getApiErrorMessage(error));
            return;
        }

        if (api_base.account_info?.loginid !== realAccountId || isDemoAccount(realAccountId)) {
            setMessage('Trade blocked: the selected real Deriv account is not authorized.');
            return;
        }

        let accountList: Record<string, string> = {};
        try {
            accountList = JSON.parse(localStorage.getItem('accountsList') ?? '{}');
        } catch {
            setMessage('Could not read the selected real account credentials.');
            return;
        }
        const token = accountList[realAccountId] || V2GetActiveToken();
        if (!token) {
            setMessage('No access token available for the selected real account.');
            return;
        }

        const appId = getAppIdFromConnection(api_base.api?.connection?.url as string | undefined);
        if (!appId) {
            setMessage('Could not determine Deriv App ID from the connection.');
            return;
        }

        const amount = stake === '' ? NaN : roundStake(Number(stake), accountCurrency);
        const durationTicks = clampInt(duration, MIN_TICKS, MAX_TICKS, 1);
        const count = clampInt(numTrades, 1, MAX_TRADES, 1);
        const tradeCurrency = String(api_base.account_info?.currency || accountCurrency).toUpperCase();

        if (!Number.isFinite(amount) || amount < MIN_STAKE) {
            setMessage(`Enter a stake of at least ${MIN_STAKE}.`);
            return;
        }
        if (tradeCurrency !== 'USD') {
            setMessage('Special ROT balance is in USD. Select a USD real account to trade.');
            return;
        }
        const predictionError = getPredictionError(contractType, barrier);
        if (predictionError) {
            setMessage(predictionError);
            return;
        }

        isBuyingRef.current = true;
        setIsBuying(true);

        const label = contractType.replace('DIGIT', '');
        setMessage(`Placing ${count} ${label} trade${count > 1 ? 's' : ''}…`);

        try {
            const reachable = await isBulkEndpointReachable(appId, 'real');
            if (!reachable) {
                setMessage('Bulk purchase endpoint not reachable from this browser (CORS or network).');
                return;
            }

            runOwnedRef.current = true;
            runContractIdsRef.current = new Set();
            run_panel.toggleDrawer(true);
            run_panel.setActiveTabIndex(1);
            runInAction(() => {
                (run_panel as any).run_id = `bulk-trader-rot-${Date.now()}`;
            });
            run_panel.setIsRunning(true);
            run_panel.setContractStage(contract_stages.PURCHASE_SENT);
            onContractStatusEvent({ id: 'contract.purchase_sent', data: 0 } as any);

            const contractParameters: Record<string, unknown> = {
                contract_type: contractType,
                underlying_symbol: symbol,
                currency: tradeCurrency,
                amount,
                basis: 'stake',
                duration: durationTicks,
                duration_unit: 't',
            };
            if (barrier !== undefined) contractParameters.barrier = String(barrier);

            const outcome = await withSpecialRotRealTradeLock(async () => {
                const balanceResponse = await api_base.api.send({ balance: 1 });
                const balanceData = balanceResponse?.balance;
                const actualBalance = Number(balanceData?.balance ?? balanceData);
                if (balanceData?.loginid !== realAccountId) {
                    throw new Error('Could not verify the selected real account on the trading connection.');
                }
                if (String(balanceData?.currency || '').toUpperCase() !== 'USD') {
                    throw new Error('Special ROT balance is in USD. Select a USD real account to trade.');
                }

                const balanceError = validateSpecialRotRealStake(
                    roundStake(amount * count, tradeCurrency),
                    actualBalance,
                    1,
                    rotId
                );
                if (balanceError) throw new Error(balanceError);

                const purchaseOutcome = await bulkPurchase({
                    appId,
                    accountType: 'real',
                    token,
                    accountId: realAccountId,
                    contractParameters,
                    count,
                });
                for (const tx of purchaseOutcome.transactions) {
                    if (tx.contract_id && !tx.error) {
                        registerSpecialRotPendingStake(tx.contract_id, Number(tx.buy_price ?? amount));
                    }
                }
                return purchaseOutcome;
            });

            const runKey = `${contractType}:${barrier ?? ''}:${symbol}:${durationTicks}:${amount}:${getUUID()}`;
            const successful = outcome.transactions.filter(tx => tx.contract_id && !tx.error);

            if (successful.length === 0) {
                if (outcome.uncertain > 0) {
                    const warning = `The purchase status for ${outcome.uncertain} order(s) is uncertain. Check Deriv Reports before retrying.`;
                    setMessage(warning);
                    journal.onError(warning);
                    return;
                }
                const reason = outcome.error || outcome.transactions[0]?.error?.message || 'no transactions returned';
                setMessage(`No contracts placed: ${reason}`);
                journal.onError(reason);
                return;
            }

            const startSec = Math.floor(Date.now() / 1000);

            // Register successful real contracts and reserve their stakes in the ROT display.
            runInAction(() => {
                for (const tx of successful) {
                    const id = Number(tx.contract_id);
                    if (!id) continue;
                    const buyPrice = Number(tx.buy_price ?? amount);

                    runContractIdsRef.current.add(id);
                    runGroupRef.current.set(id, runKey);
                    lastPocRef.current.set(id, {
                        contract_id: id,
                        contract_type: contractType,
                        transaction_ids: { buy: tx.transaction_id },
                        buy_price: buyPrice,
                        date_start: startSec,
                        ...lastPocRef.current.get(id),
                    });

                    rememberMatchesPurchase(id, contractType, tx.transaction_id);
                    registerSpecialRotPendingStake(id, buyPrice);

                    onTransactionContract({
                        contract_id: id,
                        transaction_ids: { buy: tx.transaction_id },
                        buy_price: buyPrice,
                        currency: tradeCurrency,
                        contract_type: contractType,
                        underlying: symbol,
                        display_name: selectedMarket,
                        date_start: startSec,
                        status: 'open',
                    } as any);

                    trackContract(id, durationTicks, tickMsFor(symbol));
                }
                run_panel.setContractStage(contract_stages.RUNNING);
            });

            setMessage(
                outcome.uncertain > 0
                    ? `Placed ${successful.length}; status of ${outcome.uncertain} additional order(s) is uncertain. Check Deriv Reports before retrying.`
                    : `Placed ${successful.length} ${label} contract${successful.length !== 1 ? 's' : ''}.`
            );
            journal.pushMessage(
                `Bulk Trader (ROT): ${successful.length}/${count} ${label} contracts placed.`,
                MessageTypes.NOTIFY,
                'journal__item--content'
            );

        } catch (e) {
            const text = getApiErrorMessage(e);
            setMessage(text);
            journal.onError(text);
        } finally {
            isBuyingRef.current = false;
            setIsBuying(false);
        }
    };

    const placeBulkTrades = async (contractType: string, barrier?: number) => {
        if (isBuyingRef.current) return;

        // ── Special ROT: route through the V2 REST bulk purchase endpoint ──
        if (shouldUseRotTradingApi()) {
            void placeRotBulkTrades(contractType, barrier);
            return;
        }

        const api = api_base?.api;
        if (!api || !isApiReady || api.connection?.readyState !== WebSocket.OPEN) {
            setMessage('Connection not ready. Wait a moment and try again.');
            return;
        }
        if (!isAuthorized) {
            setMessage('Log in to place trades.');
            return;
        }
        if (!symbol) {
            setMessage('Select a market before buying.');
            return;
        }

        const amount = stake === '' ? NaN : roundStake(Number(stake), accountCurrency);
        const durationTicks = clampInt(duration, MIN_TICKS, MAX_TICKS, 1);
        const count = clampInt(numTrades, 1, MAX_TRADES, 1);
        const tickMs = tickMsFor(symbol);

        if (!Number.isFinite(amount) || amount < MIN_STAKE) {
            setMessage(`Enter a stake of at least ${MIN_STAKE}.`);
            return;
        }
        const predictionError = getPredictionError(contractType, barrier);
        if (predictionError) {
            setMessage(predictionError);
            return;
        }
        const balance = Number((api_base.account_info as any)?.balance ?? (authData as any)?.balance);
        const total = roundStake(amount * count, accountCurrency);
        if (Number.isFinite(balance) && total > balance) {
            setMessage(`Total stake ${total} ${accountCurrency} is more than your balance of ${balance} ${accountCurrency}.`);
            return;
        }

        isBuyingRef.current = true;
        setIsBuying(true);

        const label = contractType.replace('DIGIT', '');
        const placed = new Set<number>();
        const failures = new Map<string, number>();
        let timedOut = 0;
        let progressScheduled = false;
        const addFailure = (reason: string, n = 1) => failures.set(reason, (failures.get(reason) ?? 0) + n);

        const report = () => {
            const ok = placed.size;
            const failed = [...failures.values()].reduce((a, b) => a + b, 0);
            const reasons = [...failures].map(([reason, n]) => `${n}× ${reason}`).join('; ');
            if (failed === 0) setMessage(`Placed ${ok} ${label} contract${ok !== 1 ? 's' : ''}.`);
            else if (ok > 0) setMessage(`${ok} placed, ${failed} not placed: ${reasons}`);
            else {
                setMessage(`No contracts placed: ${reasons}`);
                journal.onError(reasons);
            }
            journal.pushMessage(
                `Bulk Trader: ${ok}/${count} ${label} contracts placed.`,
                MessageTypes.NOTIFY,
                'journal__item--content'
            );
        };

        try {
            if (shouldUseRotTradingApi()) await withTimeout(Promise.resolve(ensureRotTradingApiReady()), 5000);

            const buyReq = tradeOptionToBuy(contractType, {
                amount,
                basis: 'stake',
                currency: accountCurrency,
                duration: durationTicks,
                duration_unit: 't',
                symbol,
                ...(barrier !== undefined ? { prediction: barrier } : {}),
            } as any);
            const statementFrom = Math.floor(Date.now() / 1000) - 5;

            const buys: Promise<ApiResponse>[] = [];
            for (let i = 0; i < count; i++) buys.push(buyNow(buyReq));

            runOwnedRef.current = true;
            runContractIdsRef.current = new Set();
            run_panel.toggleDrawer(true);
            run_panel.setActiveTabIndex(1);
            runInAction(() => {
                (run_panel as any).run_id = `bulk-trader-${Date.now()}`;
            });
            run_panel.setIsRunning(true);
            run_panel.setContractStage(contract_stages.PURCHASE_SENT);
            onContractStatusEvent({ id: 'contract.purchase_sent', data: 0 } as any);
            setMessage(`Placing ${count} ${label} trade${count > 1 ? 's' : ''}…`);

            const runKey = `${contractType}:${barrier ?? ''}:${symbol}:${durationTicks}:${amount}:${getUUID()}`;

            const onPurchased = (p: Purchase) => {
                const id = Number(p.contract_id);
                if (!id || placed.has(id)) return;
                placed.add(id);
                runContractIdsRef.current.add(id);
                runGroupRef.current.set(id, runKey);
                const start = Number(p.start_time ?? p.purchase_time);
                if (start && !startTimeRef.current.has(id)) startTimeRef.current.set(id, start);
                const actualBuyPrice = Number(p.buy_price ?? amount);
                lastPocRef.current.set(id, {
                    contract_id: id,
                    contract_type: contractType,
                    transaction_ids: { buy: p.transaction_id },
                    buy_price: actualBuyPrice,
                    purchase_time: p.purchase_time ?? start,
                    date_start: start || undefined,
                    ...lastPocRef.current.get(id),
                });
                runInAction(() => {
                    rememberMatchesPurchase(id, contractType, p.transaction_id);
                    onTransactionContract({
                        contract_id: id,
                        transaction_ids: { buy: p.transaction_id },
                        buy_price: actualBuyPrice,
                        currency: accountCurrency,
                        contract_type: contractType,
                        underlying: symbol,
                        display_name: selectedMarket,
                        date_start: start || Math.floor(Date.now() / 1000),
                        status: 'open',
                    } as any);
                    trackContract(id, durationTicks, tickMs);
                    run_panel.setContractStage(contract_stages.RUNNING);
                });
                settleFromRun(id);
                replicatePurchase(buyReq, contractType, id, amount);
            };

            const showProgress = () => {
                if (progressScheduled) return;
                progressScheduled = true;
                scheduleFrame(() => {
                    progressScheduled = false;
                    if (placed.size + failures.size + timedOut < count) {
                        setMessage(`Placed ${placed.size}/${count} ${label}…`);
                    }
                });
            };

            const onResult = (res: ApiResponse) => {
                if (res.buy?.contract_id) onPurchased(res.buy);
                else if (res.error && res.error.code !== 'Timeout') {
                    const text = `${res.error.code ?? ''} ${res.error.message ?? ''}`;
                    addFailure(RATE_LIMIT_ERROR.test(text) ? 'Rate limited by Deriv' : res.error.message || 'Purchase failed');
                } else timedOut++;
                showProgress();
            };

            await Promise.all(buys.map(b => b.then(onResult)));

            if (timedOut === 0) {
                report();
            } else {
                reconcilingRef.current = true;
                const pendingCount = timedOut;
                setMessage(`${placed.size} placed, confirming ${pendingCount} with Deriv…`);
                void (async () => {
                    try {
                        const res = await send(
                            { statement: 1, action_type: 'buy', date_from: statementFrom, description: 1, limit: 999 },
                            FETCH_TIMEOUT_MS
                        );
                        if (res.error) {
                            addFailure('Could not confirm (check Reports > Statement)', pendingCount);
                        } else {
                            const prefix = `${contractType}_${symbol}_`;
                            const found = ((res.statement?.transactions ?? []) as ApiResponse[])
                                .filter(
                                    t =>
                                        t.contract_id &&
                                        !placed.has(Number(t.contract_id)) &&
                                        String(t.shortcode ?? '').startsWith(prefix)
                                )
                                .slice(0, pendingCount);
                            found.forEach(t =>
                                onPurchased({
                                    contract_id: Number(t.contract_id),
                                    transaction_id: Number(t.transaction_id),
                                    buy_price: Math.abs(Number(t.amount)),
                                })
                            );
                            const missing = pendingCount - found.length;
                            if (missing > 0) addFailure('Request timed out and was not placed', missing);
                        }
                        report();
                    } finally {
                        reconcilingRef.current = false;
                        if (placed.size === 0 && openContractsRef.current.size === 0 && runOwnedRef.current) {
                            runOwnedRef.current = false;
                            run_panel.setContractStage(contract_stages.NOT_RUNNING);
                            run_panel.setIsRunning(false);
                        } else {
                            finishRef.current();
                        }
                    }
                })();
            }
        } catch (e) {
            const text = getApiErrorMessage(e);
            setMessage(text);
            journal.onError(text);
        } finally {
            isBuyingRef.current = false;
            setIsBuying(false);
            if (runOwnedRef.current && !reconcilingRef.current) {
                if (placed.size === 0 && openContractsRef.current.size === 0) {
                    runOwnedRef.current = false;
                    run_panel.setContractStage(contract_stages.NOT_RUNNING);
                    run_panel.setIsRunning(false);
                } else {
                    finishRunIfIdle();
                }
            }
        }
    };

    return (
        <div className={`bulk-trader ${is_dark_mode_on ? 'bulk-trader--dark' : 'bulk-trader--light'}`}>
            <div className='bulk-trader__selectors'>
                <label className='bulk-trader__select-card'>
                    <span>
                        <Localize i18n_default_text='Market' />
                    </span>
                    <select
                        value={symbol}
                        onChange={e => handleMarketChange(e.target.value)}
                        disabled={!symbols.length || isBuying}
                    >
                        {symbols.length > 0 ? (
                            symbols.map(item => (
                                <option key={item.symbol} value={item.symbol}>
                                    {item.display_name}
                                </option>
                            ))
                        ) : (
                            <option value={symbol}>Loading markets...</option>
                        )}
                    </select>
                    <strong>{selectedMarket}</strong>
                </label>

                <label className='bulk-trader__select-card'>
                    <span>
                        <Localize i18n_default_text='Trade type' />
                    </span>
                    <select
                        value={tradeType}
                        disabled={isBuying}
                        onChange={e => setTradeType(e.target.value as TradeTypeValue)}
                    >
                        {TRADE_TYPES.map(item => (
                            <option key={item.value} value={item.value}>
                                {item.label}
                            </option>
                        ))}
                    </select>
                    <strong>{selectedTradeLabel}</strong>
                </label>
            </div>

            <div
                className={`bulk-trader__analysis-inputs${
                    showPredictionInput ? '' : ' bulk-trader__analysis-inputs--single'
                }`}
            >
                <label>
                    <span>
                        <Localize i18n_default_text='Number of ticks' />
                    </span>
                    <input
                        type='number'
                        min={1}
                        max={MAX_HISTORY}
                        value={analysisTicks}
                        onChange={e => setAnalysisTicks(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                </label>

                {showPredictionInput && (
                    <label>
                        <span>
                            <Localize i18n_default_text='Prediction' />
                        </span>
                        <input
                            type='number'
                            min={0}
                            max={9}
                            step={1}
                            value={prediction}
                            onChange={e => {
                                const v = Math.round(Number(e.target.value));
                                setPrediction(Number.isFinite(v) ? Math.max(0, Math.min(9, v)) : 0);
                            }}
                        />
                    </label>
                )}
            </div>

            <div className='bulk-trader__current-tick'>
                <span>
                    <Localize i18n_default_text='Current tick' />
                </span>
                <strong>
                    {currentTick === null ? (
                        <Localize i18n_default_text='Loading...' />
                    ) : (
                        currentTick.toFixed(pipSize)
                    )}
                </strong>
            </div>

            <div className='bulk-trader__digits'>
                {digitPercents.map((percent, digit) => {
                    const rank = digitRanks[digit];
                    const isCurrent = lastDigit === digit;
                    return (
                        <button
                            key={digit}
                            type='button'
                            className={`bulk-trader__digit${
                                rank !== 'neutral' ? ` bulk-trader__digit--${rank}` : ''
                            }${isCurrent ? ' bulk-trader__digit--current' : ''}`}
                            style={{ '--digit-accent': getDigitAccent(rank) } as React.CSSProperties}
                            onClick={() => setPrediction(digit)}
                        >
                            <span className='bulk-trader__digit-glow' />
                            <span className='bulk-trader__digit-ring'>
                                <span className='bulk-trader__digit-ring-inner'>
                                    <strong className='bulk-trader__digit-value'>{digit}</strong>
                                    <span className='bulk-trader__digit-percent'>{percent.toFixed(1)}%</span>
                                </span>
                            </span>
                        </button>
                    );
                })}
            </div>

            <div className='bulk-trader__pattern-wrap'>
                <div className='bulk-trader__sequence'>
                    {sequenceDigits.map((digit, index) => {
                        const seqLabel = getSequenceLabel(digit);
                        return (
                            <span
                                key={sequenceStart + index}
                                className={`bulk-trader__seq bulk-trader__seq--${getSequenceTone(seqLabel)}`}
                            >
                                {seqLabel}
                            </span>
                        );
                    })}
                </div>
            </div>

            <div className='bulk-trader__purchase-row'>
                <label>
                    <span>
                        <Localize i18n_default_text='Ticks' />
                    </span>
                    <input
                        type='number'
                        min={MIN_TICKS}
                        max={MAX_TICKS}
                        step={1}
                        value={duration}
                        onChange={e => setDuration(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                </label>
                <label>
                    <span>
                        <Localize i18n_default_text='Stake' />
                    </span>
                    <input
                        type='number'
                        min={MIN_STAKE}
                        step={0.01}
                        value={stake}
                        onChange={e => setStake(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                </label>
                <label>
                    <span>
                        <Localize i18n_default_text='No of Trades' />
                    </span>
                    <input
                        type='number'
                        min={1}
                        max={MAX_TRADES}
                        step={1}
                        value={numTrades}
                        onChange={e => setNumTrades(e.target.value === '' ? '' : Number(e.target.value))}
                    />
                </label>
            </div>

            <div className='bulk-trader__current-tick'>
                <span>
                    <Localize i18n_default_text='Total stake' />
                </span>
                <strong>
                    {totalStake} {accountCurrency}
                </strong>
            </div>

            <div className='bulk-trader__actions'>
                {buyButtons.map(button => {
                    const barrier = barrierFor(button.contractType);
                    const invalidReason = getPredictionError(button.contractType, barrier);
                    return (
                        <button
                            key={button.contractType}
                            type='button'
                            className={`bulk-trader__buy bulk-trader__buy--${button.tone}`}
                            disabled={isBuying || !isApiReady || !isAuthorized || !!invalidReason}
                            title={invalidReason ?? undefined}
                            onClick={() => void placeBulkTrades(button.contractType, barrier)}
                        >
                            <span>{button.label}</span>
                            <strong>{button.percent.toFixed(2)}%</strong>
                        </button>
                    );
                })}
            </div>

            {message && <div className='bulk-trader__message'>{message}</div>}
        </div>
    );
});

export default BulkTrader;