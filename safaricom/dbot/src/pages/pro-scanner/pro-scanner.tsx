/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import classNames from 'classnames';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { contract_stages } from '@/constants/contract-stage';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { tradeOptionToBuy } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { getPublicApi } from '@/pages/chart/deriv-public-api';
import { ensureRotTradingApiReady, shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import { rememberMatchesPurchase } from '@/utils/special-rot-ui-outcomes';
import { ProposalOpenContract } from '@deriv/api-types';
import { localize } from '@deriv-com/translations';
import {
    ContractTracker,
    getApiErrorMessage,
    TickHub,
    tickMsFor,
    TickSnapshot,
    withTimeout,
} from '../auto-trader/auto-trader-services';
import './pro-scanner.scss';

type Plan = {
    symbol: string;
    contractType: 'DIGITOVER' | 'DIGITUNDER';
    prediction: number;
    strategy: string;
    edge: number;
};

type Trade = {
    id: number;
    market: string;
    strategy: string;
    direction: string;
    profit: number;
};

type Phase = 'idle' | 'scanning' | 'signal' | 'open' | 'settled';
type Message = { text: string; tone: 'error' | 'info' };

// Lower-volatility markets only
const MARKETS = [
    { symbol: '1HZ10V', name: 'Volatility 10 (1s) Index' },
    { symbol: '1HZ15V', name: 'Volatility 15 (1s) Index' },
    { symbol: '1HZ25V', name: 'Volatility 25 (1s) Index' },
    { symbol: 'R_10', name: 'Volatility 10 Index' },
    { symbol: 'R_25', name: 'Volatility 25 Index' },
];
const MARKET_NAMES: Record<string, string> = Object.fromEntries(MARKETS.map(m => [m.symbol, m.name]));

const MIN_STAKE = 0.35;
const BUY_TIMEOUT_MS = 10000;
const SCAN_INTERVAL_MS = 1000;
const SAMPLE = 100; // ticks each market is judged on
const MIN_FORCED_SAMPLE = 10; // fewest ticks a market needs before it can be traded without a full signal
const MAX_TRADES_SHOWN = 100;
const CRYPTO_CURRENCY = /^(BTC|ETH|LTC|USDC|USDT|EUSDT|TUSDT|UST|BCH|XRP)$/i;

// Each setup buys the side that wins on most digits, but only once the losing digits have
// been rare over the sample (edge = how far below their fair share they are, in %).
// Only high win-chance setups (8 or 7 winning digits out of 10), with a strict entry bar.
const SETUPS = [
    { contractType: 'DIGITOVER', prediction: 1, strategy: 'Over 1 / Under 8 Pro', fair: 20, minEdge: 8 },
    { contractType: 'DIGITUNDER', prediction: 8, strategy: 'Over 1 / Under 8 Pro', fair: 20, minEdge: 8 },
    { contractType: 'DIGITOVER', prediction: 2, strategy: 'Over 2 / Under 7 Pro', fair: 30, minEdge: 12 },
    { contractType: 'DIGITUNDER', prediction: 7, strategy: 'Over 2 / Under 7 Pro', fair: 30, minEdge: 12 },
] as const;

const isLosingDigit = (contractType: string, prediction: number, digit: number) =>
    contractType === 'DIGITOVER' ? digit <= prediction : digit >= prediction;

// With `force`, skip the entry bar and return the strongest setup on whatever ticks are loaded,
// so the scanner always has something to trade.
const findSignal = (symbol: string, snap: TickSnapshot | undefined, force = false): Plan | null => {
    const digits = snap?.digits.slice(-SAMPLE) ?? [];
    if (digits.length < (force ? MIN_FORCED_SAMPLE : SAMPLE)) return null;
    const last = digits[digits.length - 1];

    let best: Plan | null = null;
    let bestScore = -Infinity;
    for (const setup of SETUPS) {
        const losing = digits.filter(d => isLosingDigit(setup.contractType, setup.prediction, d)).length;
        const edge = setup.fair - (losing / digits.length) * 100;
        const score = edge - setup.minEdge;
        // Enter only while the market is printing winning digits
        if (!force && (score < 0 || isLosingDigit(setup.contractType, setup.prediction, last))) continue;
        if (!best || score > bestScore) {
            bestScore = score;
            best = {
                symbol,
                contractType: setup.contractType,
                prediction: setup.prediction,
                strategy: setup.strategy,
                edge: score,
            };
        }
    }
    return best;
};

// How close a market is to a signal: 1 means the best setup has reached its entry bar
const signalStrength = (snap: TickSnapshot | undefined) => {
    const digits = snap?.digits.slice(-SAMPLE) ?? [];
    if (digits.length < SAMPLE) return { strength: 0, setup: '' };
    let strength = 0;
    let setup = '';
    for (const s of SETUPS) {
        const losing = digits.filter(d => isLosingDigit(s.contractType, s.prediction, d)).length;
        const ratio = (s.fair - (losing / digits.length) * 100) / s.minEdge;
        if (ratio > strength) {
            strength = ratio;
            setup = `${s.contractType === 'DIGITOVER' ? 'Over' : 'Under'} ${s.prediction}`;
        }
    }
    return { strength: Math.min(1, Math.max(0, strength)), setup };
};

const shortName = (name: string) => name.replace('Volatility ', 'Vol ').replace(' Index', '');

const roundStake = (amount: number, currency: string) =>
    Number(amount.toFixed(CRYPTO_CURRENCY.test(currency) ? 8 : 2));

const formatMoney = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;

const toNum = (value: string, min: number) => {
    const n = Number(value);
    return value.trim() !== '' && Number.isFinite(n) && n >= min ? n : null;
};

const directionOf = (plan: Plan) => `${plan.contractType === 'DIGITOVER' ? 'Over' : 'Under'} ${plan.prediction}`;

// ---------- icons (page-only, stroke based) ----------

const Icon = ({ children, size = 18 }: React.PropsWithChildren<{ size?: number }>) => (
    <svg
        width={size}
        height={size}
        viewBox='0 0 24 24'
        fill='none'
        stroke='currentColor'
        strokeWidth='2'
        strokeLinecap='round'
        strokeLinejoin='round'
        aria-hidden
    >
        {children}
    </svg>
);

const SettingsIcon = () => (
    <Icon size={26}>
        <circle cx='7' cy='7' r='3' />
        <path d='M10 7h11' />
        <circle cx='17' cy='17' r='3' />
        <path d='M3 17h11' />
    </Icon>
);
const PlayIcon = () => (
    <Icon>
        <path d='M7 4l13 8-13 8z' />
    </Icon>
);
const StopIcon = () => (
    <Icon>
        <rect x='6' y='6' width='12' height='12' rx='2' />
    </Icon>
);
const PulseIcon = () => (
    <Icon>
        <path d='M3 12h4l2-6 4 12 2-6h6' />
    </Icon>
);
const RadarIcon = () => (
    <Icon size={44}>
        <circle cx='12' cy='12' r='2' />
        <path d='M12 3a9 9 0 1 0 9 9' />
        <path d='M12 7a5 5 0 1 0 5 5' />
        <path d='M13.5 10.5L20 4' />
    </Icon>
);
const STEP_ICONS = [
    // scanning, signal found, trade open, settled
    <Icon key='scan' size={16}>
        <circle cx='11' cy='11' r='6' />
        <path d='M20 20l-4.5-4.5' />
    </Icon>,
    <Icon key='signal' size={16}>
        <path d='M13 2L4 14h7l-1 8 9-12h-7z' />
    </Icon>,
    <Icon key='open' size={16}>
        <rect x='3' y='6' width='18' height='13' rx='2' />
        <path d='M3 10h18M16 14h2' />
    </Icon>,
    <Icon key='settled' size={16}>
        <circle cx='12' cy='12' r='9' />
        <path d='M8 12l3 3 5-6' />
    </Icon>,
];
const PHASE_STEP: Record<Phase, number> = { idle: -1, scanning: 0, signal: 1, open: 2, settled: 3 };

const ProScanner = observer(() => {
    const { isAuthorized, authData, connectionStatus } = useApiBase();
    const isApiReady = connectionStatus === CONNECTION_STATUS.OPENED && !!api_base?.api;
    const { ui, run_panel, transactions, summary_card } = useStore();
    const { registerBotListeners, unregisterBotListeners, onContractStatusEvent } = run_panel;

    const [stake, setStake] = useState('1');
    const [takeProfit, setTakeProfit] = useState('10');
    const [stopLoss, setStopLoss] = useState('30');
    const [martingale, setMartingale] = useState(false);

    const [running, setRunning] = useState(false);
    const [phase, setPhase] = useState<Phase>('idle');
    const [focus, setFocus] = useState(MARKETS[MARKETS.length - 1].symbol);
    const [loadedMarkets, setLoadedMarkets] = useState(0);
    const [, setTickVersion] = useState(0); // re-renders the live market panel on each tick
    const [trades, setTrades] = useState<Trade[]>([]);
    const [tradeCount, setTradeCount] = useState(0);
    const [pnl, setPnl] = useState(0);
    const [message, setMessage] = useState<Message | null>(null);

    const [tracker, setTracker] = useState<ContractTracker | null>(null);
    const snapsRef = useRef<Map<string, TickSnapshot>>(new Map());
    const runningRef = useRef(false);
    const busyRef = useRef(false);
    const scanIndexRef = useRef(0);
    const settingsRef = useRef({ baseStake: 1, takeProfit: 10, stopLoss: 30, martingale: false });
    const stakeRef = useRef(1);
    const recoveryLossRef = useRef(0); // losses not yet won back, for martingale
    const runPnlRef = useRef(0); // TP / SL apply to the current run only
    const stoppingMessageRef = useRef<Message | null>(null);

    const currency =
        (authData as any)?.currency || (api_base.account_info as { currency?: string } | undefined)?.currency || 'USD';
    const currencyRef = useRef(currency);
    currencyRef.current = currency;
    const trackerRef = useRef(tracker);
    trackerRef.current = tracker;
    const canTrade = isApiReady && !!isAuthorized && !!tracker;
    const canTradeRef = useRef(canTrade);
    canTradeRef.current = canTrade;

    // Store updates so Reports / Transactions show the scanner's trades too.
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

    // Market data comes from the public channel, so the radar works without login.
    useEffect(() => {
        const hub = new TickHub(getPublicApi());
        const snaps = snapsRef.current;
        const unsubscribers = MARKETS.map(({ symbol }) =>
            hub.subscribe(symbol, snap => {
                const isNew = !snaps.has(symbol);
                snaps.set(symbol, snap);
                if (isNew) setLoadedMarkets(snaps.size);
                setTickVersion(v => v + 1);
                // Started before any data loaded: trade as soon as it arrives instead of waiting for the next scan
                if (isNew && runningRef.current && !busyRef.current) tradeNextRef.current();
            })
        );
        return () => {
            unsubscribers.forEach(unsubscribe => unsubscribe());
            hub.dispose();
            snaps.clear();
        };
    }, []);

    // Trading needs the app's logged-in connection.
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

    const stop = useCallback(
        (next?: Message) => {
            if (!runningRef.current) return;
            runningRef.current = false;
            setRunning(false);
            if (!busyRef.current) setPhase('idle');
            run_panel.setIsRunning(false);
            run_panel.setContractStage(contract_stages.NOT_RUNNING);
            if (next) {
                setMessage(next);
            } else if (busyRef.current) {
                stoppingMessageRef.current = { text: localize('Stopping after the open trade settles…'), tone: 'info' };
                setMessage(stoppingMessageRef.current);
            } else {
                setMessage(null);
            }
        },
        [run_panel]
    );

    const recordResult = (plan: Plan, contractId: number, profit: number, buy: Record<string, any>) => {
        const { baseStake, takeProfit: tp, stopLoss: sl, martingale: useMartingale } = settingsRef.current;
        const won = profit > 0;

        runPnlRef.current += profit;
        setPnl(prev => prev + profit);
        setTradeCount(prev => prev + 1);
        setTrades(prev =>
            [
                {
                    id: contractId,
                    market: MARKET_NAMES[plan.symbol] ?? plan.symbol,
                    strategy: plan.strategy,
                    direction: directionOf(plan),
                    profit,
                },
                ...prev,
            ].slice(0, MAX_TRADES_SHOWN)
        );

        if (won) {
            recoveryLossRef.current = 0;
            stakeRef.current = baseStake;
        } else if (useMartingale) {
            // Size the next stake so one win pays back every loss since the last win, plus the normal profit.
            recoveryLossRef.current += -profit;
            const payoutRatio = Number(buy.payout) / Number(buy.buy_price) - 1;
            stakeRef.current =
                payoutRatio > 0 ? baseStake + recoveryLossRef.current / payoutRatio : stakeRef.current;
        }

        const runPnl = runPnlRef.current;
        if (runPnl >= tp) {
            stop({
                text: localize('Take profit reached: {{pnl}} {{currency}}.', {
                    pnl: formatMoney(runPnl),
                    currency: currencyRef.current,
                }),
                tone: 'info',
            });
        } else if (runPnl <= -sl) {
            stop({
                text: localize('Stop loss reached: {{pnl}} {{currency}}.', {
                    pnl: formatMoney(runPnl),
                    currency: currencyRef.current,
                }),
                tone: 'error',
            });
        }
    };

    const placeTrade = async (plan: Plan) => {
        const api = api_base.api as any;
        const contractTracker = trackerRef.current;
        if (!api || !contractTracker || !canTradeRef.current) {
            stop({ text: localize('Connection lost. Check account positions before restarting.'), tone: 'error' });
            return;
        }

        const cur = currencyRef.current;
        const { stopLoss: sl } = settingsRef.current;
        // Never stake more than what is left before the stop loss
        const budget = sl + runPnlRef.current;
        const amount = roundStake(Math.min(stakeRef.current, budget), cur);
        if (amount < MIN_STAKE) {
            stop({ text: localize('Not enough stop-loss budget left for another trade.'), tone: 'error' });
            return;
        }

        busyRef.current = true;
        setFocus(plan.symbol);
        setPhase('signal');

        try {
            if (shouldUseRotTradingApi()) {
                await withTimeout(Promise.resolve(ensureRotTradingApiReady()), 5000);
            }
            const request = tradeOptionToBuy(plan.contractType, {
                amount,
                basis: 'stake',
                currency: cur,
                duration: 1,
                duration_unit: 't',
                symbol: plan.symbol,
                prediction: plan.prediction,
            });

            let res: Record<string, any>;
            try {
                res = (await withTimeout(Promise.resolve(api.buy(request)), BUY_TIMEOUT_MS)) ?? {};
            } catch (e) {
                const err = (e as any)?.error ?? e;
                if (err?.code === 'Timeout') {
                    stop({ text: localize('Request timed out. Check account positions before restarting.'), tone: 'error' });
                    return;
                }
                res = { error: err };
            }

            if (!res.buy?.contract_id) {
                stop({
                    text: localize('Purchase failed: {{error}}', { error: getApiErrorMessage(res.error) }),
                    tone: 'error',
                });
                return;
            }

            const contractId = Number(res.buy.contract_id);
            setPhase('open');
            runInAction(() => {
                rememberMatchesPurchase(contractId, plan.contractType, res.buy.transaction_id);
                transactions.onBotContractEvent({
                    contract_id: contractId,
                    transaction_ids: { buy: res.buy.transaction_id },
                    buy_price: res.buy.buy_price ?? amount,
                    currency: cur,
                    contract_type: plan.contractType,
                    underlying: plan.symbol,
                    display_name: MARKET_NAMES[plan.symbol] ?? plan.symbol,
                    date_start: Math.floor(Date.now() / 1000),
                    status: 'open',
                } as any);
                run_panel.setHasOpenContract(true);
                run_panel.setContractStage(contract_stages.RUNNING);
            });

            const poc = await contractTracker.track(contractId, 1, tickMsFor(plan.symbol));
            if (!poc) {
                stop({ text: localize('No result for the last trade. Check Reports before restarting.'), tone: 'error' });
                return;
            }

            const profit = Number(poc.profit ?? Number(poc.sell_price ?? 0) - Number(poc.buy_price ?? 0));
            setPhase('settled');
            recordResult(plan, contractId, profit, res.buy);
        } catch (e) {
            stop({ text: localize('Error: {{error}}', { error: getApiErrorMessage(e) }), tone: 'error' });
        } finally {
            busyRef.current = false;
            run_panel.setHasOpenContract(false);
            setPhase(runningRef.current ? 'scanning' : 'idle');
            // Clear "Stopping after the open trade…" now that the trade is done
            if (!runningRef.current) setMessage(prev => (prev === stoppingMessageRef.current ? null : prev));
            // Go straight into the next trade
            if (runningRef.current) setTimeout(() => tradeNextRef.current(), 0);
        }
    };
    const placeTradeRef = useRef(placeTrade);
    placeTradeRef.current = placeTrade;

    // Trade back to back: the strongest full signal if there is one, otherwise the strongest setup available.
    const tradeNext = () => {
        if (!runningRef.current || busyRef.current) return;
        const pick = (force: boolean) => {
            let best: Plan | null = null;
            for (const { symbol } of MARKETS) {
                const plan = findSignal(symbol, snapsRef.current.get(symbol), force);
                if (plan && (!best || plan.edge > best.edge)) best = plan;
            }
            return best;
        };
        const plan = pick(false) ?? pick(true);
        if (plan) void placeTradeRef.current(plan);
    };
    const tradeNextRef = useRef(tradeNext);
    tradeNextRef.current = tradeNext;

    // Walk the markets for the radar, and retry trading in case market data wasn't loaded yet.
    useEffect(() => {
        if (!running) return undefined;
        const timer = setInterval(() => {
            if (!runningRef.current || busyRef.current) return;
            scanIndexRef.current = (scanIndexRef.current + 1) % MARKETS.length;
            setFocus(MARKETS[scanIndexRef.current].symbol);
            tradeNextRef.current();
        }, SCAN_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [running]);

    // The run panel's Stop button (on other tabs) stops the scanner too.
    const isPanelRunning = run_panel.is_running;
    const prevPanelRunning = useRef(isPanelRunning);
    useEffect(() => {
        if (prevPanelRunning.current && !isPanelRunning && runningRef.current) {
            stop({ text: localize('Stopped from the run panel.'), tone: 'info' });
        }
        prevPanelRunning.current = isPanelRunning;
    }, [isPanelRunning, stop]);

    // Leaving the page stops the scanner.
    useEffect(
        () => () => {
            if (runningRef.current) {
                runningRef.current = false;
                run_panel.setIsRunning(false);
            }
        },
        [run_panel]
    );

    const start = () => {
        if (!isAuthorized) {
            setMessage({ text: localize('Log in to start scanning.'), tone: 'error' });
            return;
        }
        if (!canTrade) {
            setMessage({ text: localize('Waiting for the connection. Try again in a moment.'), tone: 'error' });
            return;
        }
        const baseStake = toNum(stake, MIN_STAKE);
        const tp = toNum(takeProfit, 0.01);
        const sl = toNum(stopLoss, MIN_STAKE);
        if (baseStake === null) {
            setMessage({ text: localize('Stake must be at least {{min}}.', { min: MIN_STAKE }), tone: 'error' });
            return;
        }
        if (tp === null) {
            setMessage({ text: localize('Enter a take profit above 0.'), tone: 'error' });
            return;
        }
        if (sl === null) {
            setMessage({ text: localize('Stop loss must be at least {{min}}.', { min: MIN_STAKE }), tone: 'error' });
            return;
        }

        settingsRef.current = { baseStake, takeProfit: tp, stopLoss: sl, martingale };
        stakeRef.current = baseStake;
        recoveryLossRef.current = 0;
        runPnlRef.current = 0;
        runningRef.current = true;
        setRunning(true);
        setPhase('scanning');
        setMessage(null);

        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(1);
        runInAction(() => {
            run_panel.run_id = `pro-scanner-${Date.now()}`;
        });
        run_panel.setIsRunning(true);
        run_panel.setContractStage(contract_stages.STARTING);

        // Trade straight away instead of waiting for the first scan
        tradeNextRef.current();
    };

    // Start scanning as soon as the tab is open and the account can trade (once per visit)
    const autoStartedRef = useRef(false);
    const startRef = useRef(start);
    startRef.current = start;
    useEffect(() => {
        if (autoStartedRef.current || !canTrade) return;
        autoStartedRef.current = true;
        startRef.current();
    }, [canTrade]);

    const activeStep = PHASE_STEP[phase];
    const isActive = running || phase !== 'idle';
    const statusLabel: Record<Phase, string> = {
        idle: localize('Paused'),
        scanning: localize('Scanning'),
        signal: localize('Signal found'),
        open: localize('Trade open'),
        settled: localize('Settled'),
    };

    return (
        <div className={classNames('pro-scanner', { 'pro-scanner--dark': ui.is_dark_mode_on })}>
            <div className='pro-scanner__top'>
                <section className='pro-scanner__card pro-scanner__card--settings'>
                    <header className='pro-scanner__header'>
                        <span className='pro-scanner__header-icon'>
                            <SettingsIcon />
                        </span>
                        <div>
                            <h2>{localize('Scanner Settings')}</h2>
                            <p>{localize('Configure your trade')}</p>
                        </div>
                    </header>

                    <div className='pro-scanner__fields'>
                        <label>
                            <span>{localize('Stake')}</span>
                            <input
                                type='number'
                                inputMode='decimal'
                                min={MIN_STAKE}
                                step='0.01'
                                value={stake}
                                disabled={running}
                                onChange={e => setStake(e.target.value)}
                            />
                        </label>
                        <label>
                            <span>{localize('TP')}</span>
                            <input
                                type='number'
                                inputMode='decimal'
                                min='0'
                                step='0.01'
                                value={takeProfit}
                                disabled={running}
                                onChange={e => setTakeProfit(e.target.value)}
                            />
                        </label>
                        <label>
                            <span>{localize('SL')}</span>
                            <input
                                type='number'
                                inputMode='decimal'
                                min='0'
                                step='0.01'
                                value={stopLoss}
                                disabled={running}
                                onChange={e => setStopLoss(e.target.value)}
                            />
                        </label>
                    </div>

                    <div className='pro-scanner__toggle-row'>
                        <div>
                            <strong>{localize('Martingale')}</strong>
                            <span>{localize('Auto recovery after a loss')}</span>
                        </div>
                        <button
                            type='button'
                            role='switch'
                            aria-checked={martingale}
                            aria-label={localize('Martingale')}
                            className={classNames('pro-scanner__switch', { 'pro-scanner__switch--on': martingale })}
                            disabled={running}
                            onClick={() => setMartingale(v => !v)}
                        >
                            <span />
                        </button>
                    </div>

                    <button
                        type='button'
                        className={classNames('pro-scanner__start', { 'pro-scanner__start--stop': running })}
                        onClick={() => (running ? stop() : start())}
                    >
                        {running ? <StopIcon /> : <PlayIcon />}
                        {running ? localize('Stop scanning') : localize('Start scanning')}
                    </button>

                    <div className='pro-scanner__stats'>
                        <div>
                            <PulseIcon />
                            <span>{localize('Trades')}</span>
                            <strong>{tradeCount}</strong>
                        </div>
                        <div>
                            <span>{localize('P/L')}</span>
                            <strong
                                className={classNames({
                                    'pro-scanner__profit': pnl > 0,
                                    'pro-scanner__loss': pnl < 0,
                                })}
                            >
                                {pnl.toFixed(2)}
                            </strong>
                        </div>
                    </div>

                    {message && (
                        <div className={`pro-scanner__message pro-scanner__message--${message.tone}`}>
                            {message.text}
                        </div>
                    )}
                </section>

                <section className='pro-scanner__card pro-scanner__card--radar'>
                    <h3 className='pro-scanner__eyebrow'>{localize('Live market scan')}</h3>
                    <div className='pro-scanner__radar-box'>
                        <div className={classNames('pro-scanner__radar', { 'pro-scanner__radar--active': isActive })}>
                            <span className='pro-scanner__ring pro-scanner__ring--1' />
                            <span className='pro-scanner__ring pro-scanner__ring--2' />
                            <span className='pro-scanner__sweep' />
                            {MARKETS.map(({ symbol }, i) => (
                                <span
                                    key={symbol}
                                    title={MARKET_NAMES[symbol]}
                                    className={classNames('pro-scanner__dot', {
                                        'pro-scanner__dot--focus': running && focus === symbol,
                                        'pro-scanner__dot--signal': !!findSignal(symbol, snapsRef.current.get(symbol)),
                                    })}
                                    style={{ transform: `rotate(${(i * 360) / MARKETS.length}deg) translateY(-118px)` }}
                                />
                            ))}
                            <div className='pro-scanner__core'>
                                <RadarIcon />
                                <span>
                                    {running
                                        ? localize('Scanning')
                                        : loadedMarkets < MARKETS.length
                                          ? `${loadedMarkets}/${MARKETS.length}`
                                          : localize('Ready')}
                                </span>
                            </div>
                        </div>
                    </div>
                    <div key={focus} className='pro-scanner__market'>
                        {MARKET_NAMES[focus] ?? focus}
                    </div>
                    <div className='pro-scanner__steps'>
                        {STEP_ICONS.map((icon, i) => (
                            <React.Fragment key={i}>
                                {i > 0 && (
                                    <span
                                        className={classNames('pro-scanner__step-line', {
                                            'pro-scanner__step-line--done': activeStep >= i,
                                        })}
                                    />
                                )}
                                <span
                                    className={classNames('pro-scanner__step', {
                                        'pro-scanner__step--done': activeStep > i,
                                        'pro-scanner__step--active': activeStep === i,
                                    })}
                                >
                                    {icon}
                                </span>
                            </React.Fragment>
                        ))}
                    </div>
                    <span className={classNames('pro-scanner__status', `pro-scanner__status--${phase}`)}>
                        {statusLabel[phase]}
                    </span>
                </section>
            </div>

            <section className='pro-scanner__card pro-scanner__card--markets'>
                <h3 className='pro-scanner__trades-title'>
                    {localize('Markets')}
                    <span className='pro-scanner__badge'>{MARKETS.length}</span>
                </h3>
                <ul className='pro-scanner__markets'>
                    {MARKETS.map(({ symbol, name }) => {
                        const snap = snapsRef.current.get(symbol);
                        const recent = snap?.digits.slice(-12) ?? [];
                        const { strength, setup } = signalStrength(snap);
                        const loading = !snap || snap.digits.length < SAMPLE;
                        const trading = focus === symbol && (phase === 'signal' || phase === 'open');
                        const signal = !loading && !!findSignal(symbol, snap);
                        const state = trading ? 'trading' : signal ? 'signal' : loading ? 'loading' : 'watching';
                        const stateLabel = {
                            trading: localize('Trading'),
                            signal: localize('Signal'),
                            loading: localize('Loading'),
                            watching: localize('Watching'),
                        }[state];
                        return (
                            <li
                                key={symbol}
                                className={classNames('pro-scanner__mkt', `pro-scanner__mkt--${state}`, {
                                    'pro-scanner__mkt--focus': running && focus === symbol,
                                })}
                            >
                                <div className='pro-scanner__mkt-head'>
                                    <strong>{shortName(name)}</strong>
                                    <span className={`pro-scanner__pill pro-scanner__pill--${state}`}>{stateLabel}</span>
                                </div>
                                <div className='pro-scanner__mkt-digits' aria-label={localize('Last digits')}>
                                    {recent.map((d, i) => (
                                        <span
                                            key={`${snap?.epoch}-${i}`}
                                            className={classNames('pro-scanner__digit', {
                                                'pro-scanner__digit--new': i === recent.length - 1,
                                            })}
                                        >
                                            {d}
                                        </span>
                                    ))}
                                </div>
                                <div className='pro-scanner__meter' title={localize('Distance to an entry signal')}>
                                    <i style={{ width: `${Math.round(strength * 100)}%` }} />
                                </div>
                                <div className='pro-scanner__mkt-foot'>
                                    <span>{setup ? `${localize('Best')}: ${setup}` : '—'}</span>
                                    <b>{Math.round(strength * 100)}%</b>
                                </div>
                            </li>
                        );
                    })}
                </ul>
            </section>

            <section className='pro-scanner__card pro-scanner__card--trades'>
                <h3 className='pro-scanner__trades-title'>
                    {localize('Settled trades')}
                    <span className='pro-scanner__badge'>{tradeCount}</span>
                </h3>
                {trades.length === 0 ? (
                    <p className='pro-scanner__empty'>{localize('Settled trades will show up here.')}</p>
                ) : (
                    <ul className='pro-scanner__trades'>
                        {trades.map(trade => (
                            <li
                                key={trade.id}
                                className={classNames('pro-scanner__trade', {
                                    'pro-scanner__trade--won': trade.profit > 0,
                                    'pro-scanner__trade--lost': trade.profit <= 0,
                                })}
                            >
                                <div>
                                    <strong>{trade.market}</strong>
                                    <span>
                                        {trade.direction} · {trade.strategy}
                                    </span>
                                </div>
                                <b>{formatMoney(trade.profit)}</b>
                            </li>
                        ))}
                    </ul>
                )}
            </section>
        </div>
    );
});

export default ProScanner;
