/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { contract_stages } from '@/constants/contract-stage';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { tradeOptionToBuy } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { displayNameOf, getPublicApi, symbolOf } from '@/pages/chart/deriv-public-api';
import { ensureRotTradingApiReady, shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import { rememberMatchesPurchase } from '@/utils/special-rot-ui-outcomes';
import { ProposalOpenContract } from '@deriv/api-types';
import { localize } from '@deriv-com/translations';
import {
    ContractTracker,
    getApiErrorMessage,
    safeSend,
    TickHub,
    tickMsFor,
    TickSnapshot,
    withTimeout,
} from './auto-trader-services';
import './auto-trader.scss';

type ActiveSymbol = { symbol: string; display_name: string };
type TradePlan = { contractType: string; prediction?: number };
type Purchase = { contract_id: number; transaction_id?: number; buy_price?: number };

type Ctx = {
    hub: TickHub | null;
    tracker: ContractTracker | null;
    symbols: ActiveSymbol[];
    currency: string;
    canTrade: boolean;
    stopToken: number;
    onRunningChange: (id: string, running: boolean) => void;
    onPurchase: (purchase: Purchase, contractType: string, symbol: string, amount: number) => void;
};

type CardProps = { id: string; ctx: Ctx; pinned: boolean; onTogglePin: () => void };

const MIN_STAKE = 0.35;
const BUY_TIMEOUT_MS = 10000;
const DEFAULT_SYMBOL = '1HZ100V';
const PINNED_KEY = 'auto_trader_pinned';
const CRYPTO_CURRENCY = /^(BTC|ETH|LTC|USDC|USDT|EUSDT|TUSDT|UST|BCH|XRP)$/i;
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

const roundStake = (amount: number, currency: string) =>
    Number(amount.toFixed(CRYPTO_CURRENCY.test(currency) ? 8 : 2));

const toInt = (value: string, min: number, max: number) => {
    const n = Math.floor(Number(value));
    return value.trim() !== '' && Number.isFinite(n) && n >= min && n <= max ? n : null;
};

const toNum = (value: string, min: number) => {
    const n = Number(value);
    return value.trim() !== '' && Number.isFinite(n) && n >= min ? n : null;
};

const pct = (count: number, total: number) => (total > 0 ? (count / total) * 100 : 0);

const formatMoney = (value: number) => `${value >= 0 ? '+' : ''}${value.toFixed(2)}`;

const CONTRACT_LABELS: Record<string, string> = {
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Over',
    DIGITUNDER: 'Under',
    DIGITMATCH: 'Matches',
    DIGITDIFF: 'Differs',
    CALL: 'Rise',
    PUT: 'Fall',
};

const planLabel = (plan: TradePlan) =>
    `${CONTRACT_LABELS[plan.contractType] ?? plan.contractType}${plan.prediction !== undefined ? ` ${plan.prediction}` : ''}`;

const getPredictionError = (contractType: string, prediction: number | null) => {
    if (prediction === null) return localize('Choose a prediction digit from 0 to 9.');
    if (contractType === 'DIGITOVER' && prediction > 8) return localize('Over needs a prediction from 0 to 8.');
    if (contractType === 'DIGITUNDER' && prediction < 1) return localize('Under needs a prediction from 1 to 9.');
    return null;
};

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

const readPinned = (): string[] => {
    try {
        const raw = JSON.parse(localStorage.getItem(PINNED_KEY) || '[]');
        return Array.isArray(raw) ? raw.filter(x => typeof x === 'string') : [];
    } catch {
        return [];
    }
};

const writePinned = (ids: string[]) => {
    try {
        localStorage.setItem(PINNED_KEY, JSON.stringify(ids));
    } catch {
        // pinning is a convenience; ignore unavailable storage
    }
};

// ---------- hooks ----------

const useTicks = (hub: TickHub | null, symbol: string) => {
    const [snap, setSnap] = useState<TickSnapshot | null>(null);
    useEffect(() => {
        setSnap(null);
        if (!hub || !symbol) return undefined;
        return hub.subscribe(symbol, setSnap);
    }, [hub, symbol]);
    return snap;
};

type RunnerArgs = {
    id: string;
    ctx: Ctx;
    symbol: string;
    snap: TickSnapshot | null;
    ticks: string;
    stake: string;
    martingale: string;
    getPlan: (snap: TickSnapshot) => TradePlan | null;
    validate?: () => string | null;
};

/** Watches every new tick, and buys one contract at a time whenever the card's condition holds. */
const useRunner = ({ id, ctx, symbol, snap, ticks, stake, martingale, getPlan, validate }: RunnerArgs) => {
    const [running, setRunning] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const [pnl, setPnl] = useState(0);
    const [record, setRecord] = useState({ wins: 0, losses: 0 });

    const runningRef = useRef(false);
    const busyRef = useRef(false);
    const stakeRef = useRef(0);
    const settingsRef = useRef({ ticks: 1, baseStake: 0, martingale: 1, symbol });
    const ctxRef = useRef(ctx);
    ctxRef.current = ctx;
    const planRef = useRef(getPlan);
    planRef.current = getPlan;
    const snapRef = useRef(snap);
    snapRef.current = snap;

    // Check the condition against the ticks we already have instead of waiting for the next one
    const tryTradeNow = () => {
        const current = snapRef.current;
        if (!current || !runningRef.current || busyRef.current) return;
        const plan = planRef.current(current);
        if (plan) void placeTrade(plan);
    };

    const stop = useCallback(
        (message?: string) => {
            if (!runningRef.current) return;
            runningRef.current = false;
            setRunning(false);
            ctxRef.current.onRunningChange(id, false);
            setStatus(message ?? (busyRef.current ? localize('Stopping after the open trade…') : localize('Stopped.')));
        },
        [id]
    );

    const start = () => {
        const c = ctxRef.current;
        if (!c.canTrade) {
            setStatus(localize('Log in and wait for the connection before trading.'));
            return;
        }
        if (!symbol) {
            setStatus(localize('Select a market first.'));
            return;
        }
        const tickCount = toInt(ticks, 1, 10);
        const baseStake = toNum(stake, MIN_STAKE);
        const multiplier = toNum(martingale, 1);
        if (tickCount === null) return setStatus(localize('Ticks must be a whole number from 1 to 10.'));
        if (baseStake === null) return setStatus(localize('Stake must be at least {{min}}.', { min: MIN_STAKE }));
        if (multiplier === null) return setStatus(localize('Martingale must be 1 or more (1 turns it off).'));
        const error = validate?.();
        if (error) return setStatus(error);

        settingsRef.current = { ticks: tickCount, baseStake, martingale: multiplier, symbol };
        stakeRef.current = baseStake;
        runningRef.current = true;
        setRunning(true);
        setPnl(0);
        setRecord({ wins: 0, losses: 0 });
        setStatus(localize('Waiting for the condition…'));
        c.onRunningChange(id, true);
        tryTradeNow();
    };

    const placeTrade = async (plan: TradePlan) => {
        const c = ctxRef.current;
        const api = api_base.api as any;
        if (!api || !c.tracker || !c.canTrade) {
            stop(localize('Connection lost. Stopped.'));
            return;
        }
        busyRef.current = true;
        setBusy(true);

        const { ticks: duration, baseStake, martingale: multiplier, symbol: market } = settingsRef.current;
        const amount = roundStake(stakeRef.current, c.currency);
        const label = planLabel(plan);
        setStatus(localize('Buying {{label}} for {{amount}} {{currency}}…', { label, amount, currency: c.currency }));

        try {
            if (shouldUseRotTradingApi()) {
                await withTimeout(Promise.resolve(ensureRotTradingApiReady()), 5000);
            }
            const request = tradeOptionToBuy(plan.contractType, {
                amount,
                basis: 'stake',
                currency: c.currency,
                duration,
                duration_unit: 't',
                symbol: market,
                ...(plan.prediction !== undefined ? { prediction: plan.prediction } : {}),
            });

            let res: Record<string, any>;
            try {
                res = (await withTimeout(Promise.resolve(api.buy(request)), BUY_TIMEOUT_MS)) ?? {};
            } catch (e) {
                const err = (e as any)?.error ?? e;
                if (err?.code === 'Timeout') {
                    stop(localize('The purchase timed out and may still have gone through. Check Reports. Stopped.'));
                    return;
                }
                res = { error: err };
            }

            if (!res.buy?.contract_id) {
                stop(localize('Purchase failed: {{error}}. Stopped.', { error: getApiErrorMessage(res.error) }));
                return;
            }

            c.onPurchase(res.buy as Purchase, plan.contractType, market, amount);
            setStatus(localize('{{label}} is open…', { label }));

            const poc = await c.tracker.track(Number(res.buy.contract_id), duration, tickMsFor(market));
            if (!poc) {
                setStatus(
                    runningRef.current
                        ? localize('No result for the last trade yet; check Reports. Waiting for the condition…')
                        : localize('No result for the last trade yet; check Reports.')
                );
                return;
            }

            const profit = Number(poc.profit ?? Number(poc.sell_price ?? 0) - Number(poc.buy_price ?? 0));
            const won = profit > 0;
            setPnl(prev => prev + profit);
            setRecord(prev => (won ? { ...prev, wins: prev.wins + 1 } : { ...prev, losses: prev.losses + 1 }));
            stakeRef.current = won ? baseStake : stakeRef.current * multiplier;

            const result = localize('{{result}} {{profit}} {{currency}}.', {
                result: won ? localize('Won') : localize('Lost'),
                profit: formatMoney(profit),
                currency: c.currency,
            });
            setStatus(
                runningRef.current
                    ? `${result} ${localize('Next stake {{stake}}. Waiting for the condition…', {
                          stake: roundStake(stakeRef.current, c.currency),
                      })}`
                    : `${result} ${localize('Stopped.')}`
            );
        } catch (e) {
            stop(localize('Error: {{error}}. Stopped.', { error: getApiErrorMessage(e) }));
        } finally {
            busyRef.current = false;
            setBusy(false);
        }
        // Go again straight away if the condition still holds
        tryTradeNow();
    };

    // Evaluate the condition once per new tick.
    useEffect(() => {
        tryTradeNow();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [snap?.epoch]);

    // Stop button in the run panel.
    useEffect(() => {
        if (ctx.stopToken) stop(localize('Stopped from the run panel.'));
    }, [ctx.stopToken, stop]);

    // Leaving the tab stops the card.
    useEffect(
        () => () => {
            if (runningRef.current) {
                runningRef.current = false;
                ctxRef.current.onRunningChange(id, false);
            }
        },
        [id]
    );

    return { running, busy, status, pnl, record, start, stop: () => stop() };
};

const useCardBase = (ctx: Ctx) => {
    const [symbol, setSymbol] = useState('');
    const [ticks, setTicks] = useState('1');
    const [stake, setStake] = useState('0.5');
    const [martingale, setMartingale] = useState('1.2');
    const [expanded, setExpanded] = useState(false);

    useEffect(() => {
        if (symbol && ctx.symbols.some(s => s.symbol === symbol)) return;
        if (!ctx.symbols.length) return;
        setSymbol(ctx.symbols.find(s => s.symbol === DEFAULT_SYMBOL)?.symbol ?? ctx.symbols[0].symbol);
    }, [ctx.symbols, symbol]);

    const snap = useTicks(ctx.hub, symbol);
    return { symbol, setSymbol, ticks, setTicks, stake, setStake, martingale, setMartingale, expanded, setExpanded, snap };
};

// ---------- shared pieces ----------

const Select = ({
    value,
    options,
    onChange,
    disabled,
    label,
}: {
    value: string;
    options: Array<{ value: string; label: string }>;
    onChange: (value: string) => void;
    disabled?: boolean;
    label: string;
}) => (
    <select
        className='auto-trader__field'
        value={value}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
        aria-label={label}
    >
        {options.map(o => (
            <option key={o.value} value={o.value}>
                {o.label}
            </option>
        ))}
    </select>
);

const NumberInput = ({
    value,
    onChange,
    disabled,
    label,
    step,
    narrow,
}: {
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
    label: string;
    step?: number;
    narrow?: boolean;
}) => (
    <input
        className={`auto-trader__field${narrow ? ' auto-trader__field--narrow' : ''}`}
        type='number'
        inputMode='decimal'
        value={value}
        step={step}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
        aria-label={label}
    />
);

const PinIcon = () => (
    <svg width='16' height='16' viewBox='0 0 16 16' aria-hidden='true'>
        <path
            d='M10.5 1.5l4 4-1.6.6-2.6 2.6.3 3.1-1.3 1.3-2.7-2.7L3 14l-.9-.1.1-.9 3.6-3.6L3.1 6.7l1.3-1.3 3.1.3 2.6-2.6z'
            fill='currentColor'
        />
    </svg>
);

const CardFrame = ({
    accent,
    icons,
    title,
    pinned,
    onTogglePin,
    children,
}: {
    accent: 'green' | 'blue' | 'purple' | 'orange';
    icons: React.ReactNode;
    title: string;
    pinned: boolean;
    onTogglePin: () => void;
    children: React.ReactNode;
}) => (
    <section className={`auto-trader__card auto-trader__card--${accent}`}>
        <header className='auto-trader__card-head'>
            <span className='auto-trader__card-icons' aria-hidden='true'>
                {icons}
            </span>
            <h3 className='auto-trader__card-title'>{title}</h3>
            <button
                type='button'
                className={`auto-trader__pin${pinned ? ' auto-trader__pin--on' : ''}`}
                onClick={onTogglePin}
                aria-pressed={pinned}
                aria-label={pinned ? localize('Unpin card') : localize('Pin card to top')}
            >
                <PinIcon />
            </button>
        </header>
        <div className='auto-trader__card-body'>{children}</div>
    </section>
);

const MarketRow = ({
    ctx,
    symbol,
    setSymbol,
    snap,
    disabled,
}: {
    ctx: Ctx;
    symbol: string;
    setSymbol: (s: string) => void;
    snap: TickSnapshot | null;
    disabled: boolean;
}) => {
    const last = snap?.prices.length ? snap.prices[snap.prices.length - 1] : null;
    return (
        <div className='auto-trader__market'>
            <select
                className='auto-trader__field'
                value={symbol}
                onChange={e => setSymbol(e.target.value)}
                disabled={disabled || !ctx.symbols.length}
                aria-label={localize('Market')}
            >
                {!ctx.symbols.length && <option value=''>{localize('Loading markets…')}</option>}
                {ctx.symbols.map(s => (
                    <option key={s.symbol} value={s.symbol}>
                        {s.display_name}
                    </option>
                ))}
            </select>
            <span className='auto-trader__quote' aria-live='off'>
                {last !== null && snap ? last.toFixed(snap.pip) : '—'}
            </span>
        </div>
    );
};

type Chip = { label: string; tone: string; name: string };

const Chips = ({
    chips,
    expanded,
    onToggle,
}: {
    chips: Chip[];
    expanded: boolean;
    onToggle: () => void;
}) => {
    const shown = chips.slice(-(expanded ? 30 : 10));
    const lastName = chips.length ? chips[chips.length - 1].name : '';
    let streak = 0;
    for (let i = chips.length - 1; i >= 0 && chips[i].name === lastName; i--) streak++;

    return (
        <div className='auto-trader__chips-wrap'>
            <div className='auto-trader__chips'>
                {shown.length ? (
                    shown.map((chip, i) => (
                        <span key={i} className={`auto-trader__chip auto-trader__chip--${chip.tone}`}>
                            {chip.label}
                        </span>
                    ))
                ) : (
                    <span className='auto-trader__muted'>{localize('Loading ticks…')}</span>
                )}
            </div>
            <div className='auto-trader__chips-meta'>
                <span className='auto-trader__tag'>{streak ? `${streak}x ${lastName}` : '—'}</span>
                <button type='button' className='auto-trader__link' onClick={onToggle}>
                    {expanded ? localize('Show less') : localize('Show more')}
                </button>
            </div>
        </div>
    );
};

const PercentBar = ({ segments }: { segments: Array<{ label: string; value: number; tone: string }> }) => {
    const total = segments.reduce((sum, s) => sum + s.value, 0);
    return (
        <div className='auto-trader__bar'>
            {segments.map(s => (
                <div
                    key={s.label}
                    className={`auto-trader__bar-seg auto-trader__bar-seg--${s.tone}`}
                    style={{ flexGrow: total > 0 ? s.value : 1 }}
                >
                    {s.label}: {s.value.toFixed(2)}%
                </div>
            ))}
        </div>
    );
};

const DigitPicker = ({
    value,
    onChange,
    disabled,
    label,
}: {
    value: number;
    onChange: (d: number) => void;
    disabled: boolean;
    label: string;
}) => (
    <div className='auto-trader__digits' role='group' aria-label={label}>
        {DIGITS.map(d => (
            <button
                key={d}
                type='button'
                className={`auto-trader__digit${d === value ? ' auto-trader__digit--on' : ''}`}
                onClick={() => onChange(d)}
                disabled={disabled}
                aria-pressed={d === value}
            >
                {d}
            </button>
        ))}
    </div>
);

const TradeFields = ({
    base,
    disabled,
}: {
    base: ReturnType<typeof useCardBase>;
    disabled: boolean;
}) => (
    <div className='auto-trader__trade-fields'>
        <label>
            <span>{localize('Ticks')}</span>
            <NumberInput value={base.ticks} onChange={base.setTicks} disabled={disabled} label={localize('Ticks')} />
        </label>
        <label>
            <span>{localize('Stake')}</span>
            <NumberInput
                value={base.stake}
                onChange={base.setStake}
                disabled={disabled}
                label={localize('Stake')}
                step={0.01}
            />
        </label>
        <label>
            <span>{localize('Martingale')}</span>
            <NumberInput
                value={base.martingale}
                onChange={base.setMartingale}
                disabled={disabled}
                label={localize('Martingale')}
                step={0.1}
            />
        </label>
    </div>
);

const RunControls = ({ runner, currency }: { runner: ReturnType<typeof useRunner>; currency: string }) => {
    const trades = runner.record.wins + runner.record.losses;
    return (
        <>
            {runner.running ? (
                <button type='button' className='auto-trader__run auto-trader__run--stop' onClick={runner.stop}>
                    {localize('Stop Auto Trading')}
                </button>
            ) : (
                <button
                    type='button'
                    className='auto-trader__run'
                    onClick={runner.start}
                    disabled={runner.busy}
                >
                    {runner.busy ? localize('Finishing open trade…') : localize('Start Auto Trading')}
                </button>
            )}
            {(runner.status || trades > 0) && (
                <div className='auto-trader__status' role='status'>
                    {runner.running && <span className='auto-trader__pulse' aria-hidden='true' />}
                    <span>{runner.status}</span>
                    {trades > 0 && (
                        <span
                            className={`auto-trader__pnl ${runner.pnl >= 0 ? 'auto-trader__pnl--up' : 'auto-trader__pnl--down'}`}
                        >
                            {formatMoney(runner.pnl)} {currency} · {runner.record.wins}W / {runner.record.losses}L
                        </span>
                    )}
                </div>
            )}
        </>
    );
};

// ---------- icons ----------

const GridIcon = () => (
    <svg width='30' height='30' viewBox='0 0 30 30'>
        <rect x='2' y='2' width='11' height='11' rx='1.5' fill='#ef4444' />
        <rect x='17' y='2' width='11' height='11' rx='1.5' fill='#22c55e' />
        <rect x='2' y='17' width='11' height='11' rx='1.5' fill='#22c55e' />
        <rect x='17' y='17' width='11' height='11' rx='1.5' fill='#ef4444' />
    </svg>
);
const PeaksIcon = () => (
    <svg width='30' height='30' viewBox='0 0 30 30'>
        <path d='M10 6l7 12H3z' fill='#ef4444' />
        <path d='M20 10l8 14H12z' fill='#6b7280' />
    </svg>
);
const UpArrow = () => (
    <svg width='30' height='30' viewBox='0 0 30 30' fill='none' stroke='#ef4444' strokeWidth='2.6'>
        <path d='M4 24L24 6M12 6h12v12' strokeLinecap='round' strokeLinejoin='round' />
    </svg>
);
const DownArrow = () => (
    <svg width='30' height='30' viewBox='0 0 30 30' fill='none' stroke='#ef4444' strokeWidth='2.6'>
        <path d='M4 6l20 18M12 24h12V12' strokeLinecap='round' strokeLinejoin='round' />
    </svg>
);
const BurstIcon = () => (
    <svg width='30' height='30' viewBox='0 0 30 30' fill='none' stroke='#ef4444' strokeWidth='2.4'>
        <path d='M15 3v8M15 19v8M3 15h8M19 15h8M6.5 6.5l5 5M18.5 18.5l5 5M23.5 6.5l-5 5M11.5 18.5l-5 5' strokeLinecap='round' />
    </svg>
);

// ---------- cards ----------

const PARITY_OPTIONS = () => [
    { value: 'even', label: localize('Even') },
    { value: 'odd', label: localize('Odd') },
];
const EVEN_ODD_TRADES = () => [
    { value: 'DIGITEVEN', label: localize('Even') },
    { value: 'DIGITODD', label: localize('Odd') },
];
const OVER_UNDER_TRADES = () => [
    { value: 'DIGITOVER', label: localize('Over') },
    { value: 'DIGITUNDER', label: localize('Under') },
];
const OP_OPTIONS = [
    { value: 'gte', label: '≥' },
    { value: 'lte', label: '≤' },
];

const meetsPercent = (value: number, op: string, target: number) => (op === 'gte' ? value >= target : value <= target);

const evenOddChip = (d: number): Chip =>
    d % 2 === 0 ? { label: 'E', tone: 'green', name: 'even' } : { label: 'O', tone: 'red', name: 'odd' };

const EvenOddDigitsCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [count, setCount] = useState('5');
    const [parity, setParity] = useState('even');
    const [trade, setTrade] = useState('DIGITEVEN');

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(count, 1, 30) ?? 5;
            const last = snap.digits.slice(-n);
            const want = parity === 'even' ? 0 : 1;
            return last.length === n && last.every(d => d % 2 === want) ? { contractType: trade } : null;
        },
        validate: () => (toInt(count, 1, 30) === null ? localize('Digit count must be from 1 to 30.') : null),
    });
    const locked = runner.running;
    const chips = useMemo(() => (base.snap?.digits ?? []).slice(-30).map(evenOddChip), [base.snap]);

    return (
        <CardFrame
            accent='green'
            icons={[<GridIcon key='g' />, <PeaksIcon key='p' />]}
            title={localize('Even/Odd (Digits)')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <Chips chips={chips} expanded={base.expanded} onToggle={() => base.setExpanded(v => !v)} />
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('Check if the last')}</span>
                    <NumberInput value={count} onChange={setCount} disabled={locked} label={localize('Digit count')} narrow />
                    <span>{localize('digits are')}</span>
                    <Select value={parity} onChange={setParity} options={PARITY_OPTIONS()} disabled={locked} label={localize('Digit type')} />
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade')}</span>
                    <Select value={trade} onChange={setTrade} options={EVEN_ODD_TRADES()} disabled={locked} label={localize('Trade')} />
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const EvenOddPercentCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [metric, setMetric] = useState('even');
    const [op, setOp] = useState('gte');
    const [target, setTarget] = useState('60');
    const [sample, setSample] = useState('100');
    const [trade, setTrade] = useState('DIGITEVEN');

    const sampleSize = toInt(sample, 10, 1000) ?? 100;
    const recent = (base.snap?.digits ?? []).slice(-sampleSize);
    const evenPct = pct(recent.filter(d => d % 2 === 0).length, recent.length);
    const oddPct = recent.length ? 100 - evenPct : 0;

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(sample, 10, 1000) ?? 100;
            const last = snap.digits.slice(-n);
            if (last.length < n) return null;
            const even = pct(last.filter(d => d % 2 === 0).length, last.length);
            const value = metric === 'even' ? even : 100 - even;
            return meetsPercent(value, op, Number(target)) ? { contractType: trade } : null;
        },
        validate: () => {
            if (toNum(target, 0) === null || Number(target) > 100) return localize('Percentage must be from 0 to 100.');
            if (toInt(sample, 10, 1000) === null) return localize('Sample must be from 10 to 1000 ticks.');
            return null;
        },
    });
    const locked = runner.running;

    return (
        <CardFrame
            accent='green'
            icons={[<GridIcon key='g' />, <PeaksIcon key='p' />]}
            title={localize('Even/Odd (Percentages)')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <PercentBar
                segments={[
                    { label: localize('Even'), value: evenPct, tone: 'green' },
                    { label: localize('Odd'), value: oddPct, tone: 'red' },
                ]}
            />
            <div className='auto-trader__row'>
                <span>{localize('If')}</span>
                <Select
                    value={metric}
                    onChange={setMetric}
                    options={[
                        { value: 'even', label: localize('Even%') },
                        { value: 'odd', label: localize('Odd%') },
                    ]}
                    disabled={locked}
                    label={localize('Measure')}
                />
                <Select value={op} onChange={setOp} options={OP_OPTIONS} disabled={locked} label={localize('Comparison')} />
                <NumberInput value={target} onChange={setTarget} disabled={locked} label={localize('Percentage')} narrow />
                <span>%</span>
            </div>
            <div className='auto-trader__row'>
                <span>{localize('over the last')}</span>
                <NumberInput value={sample} onChange={setSample} disabled={locked} label={localize('Sample ticks')} narrow />
                <span>{localize('ticks')}</span>
            </div>
            <div className='auto-trader__row'>
                <span>{localize('Then trade')}</span>
                <Select value={trade} onChange={setTrade} options={EVEN_ODD_TRADES()} disabled={locked} label={localize('Trade')} />
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const overUnderChip = (d: number, barrier: number): Chip => {
    if (d > barrier) return { label: 'O', tone: 'blue', name: 'Over' };
    if (d < barrier) return { label: 'U', tone: 'orange', name: 'Under' };
    return { label: '=', tone: 'grey', name: 'Equal' };
};

const COMPARE_OPTIONS = () => [
    { value: 'gt', label: localize('Greater than') },
    { value: 'lt', label: localize('Less than') },
    { value: 'eq', label: localize('Equal to') },
];

const compareDigit = (d: number, cmp: string, barrier: number) =>
    cmp === 'gt' ? d > barrier : cmp === 'lt' ? d < barrier : d === barrier;

const OverUnderDigitsCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [barrier, setBarrier] = useState(5);
    const [count, setCount] = useState('3');
    const [cmp, setCmp] = useState('gt');
    const [trade, setTrade] = useState('DIGITOVER');
    const [prediction, setPrediction] = useState('4');

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(count, 1, 30) ?? 3;
            const last = snap.digits.slice(-n);
            const p = toInt(prediction, 0, 9);
            if (p === null || last.length < n) return null;
            return last.every(d => compareDigit(d, cmp, barrier)) ? { contractType: trade, prediction: p } : null;
        },
        validate: () =>
            toInt(count, 1, 30) === null
                ? localize('Digit count must be from 1 to 30.')
                : getPredictionError(trade, toInt(prediction, 0, 9)),
    });
    const locked = runner.running;
    const chips = useMemo(
        () => (base.snap?.digits ?? []).slice(-30).map(d => overUnderChip(d, barrier)),
        [base.snap, barrier]
    );

    return (
        <CardFrame
            accent='blue'
            icons={[<UpArrow key='u' />, <DownArrow key='d' />]}
            title={localize('Over/Under (Digits)')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <Chips chips={chips} expanded={base.expanded} onToggle={() => base.setExpanded(v => !v)} />
            <DigitPicker value={barrier} onChange={setBarrier} disabled={locked} label={localize('Compare digits against')} />
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('Check if the last')}</span>
                    <NumberInput value={count} onChange={setCount} disabled={locked} label={localize('Digit count')} narrow />
                    <span>{localize('digits are')}</span>
                    <Select value={cmp} onChange={setCmp} options={COMPARE_OPTIONS()} disabled={locked} label={localize('Comparison')} />
                    <span className='auto-trader__pill'>{barrier}</span>
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade')}</span>
                    <Select value={trade} onChange={setTrade} options={OVER_UNDER_TRADES()} disabled={locked} label={localize('Trade')} />
                    <span>{localize('prediction')}</span>
                    <NumberInput value={prediction} onChange={setPrediction} disabled={locked} label={localize('Prediction')} narrow />
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const OverUnderPercentCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [barrier, setBarrier] = useState(5);
    const [metric, setMetric] = useState('over');
    const [op, setOp] = useState('gte');
    const [target, setTarget] = useState('50');
    const [sample, setSample] = useState('100');
    const [trade, setTrade] = useState('DIGITOVER');
    const [prediction, setPrediction] = useState('4');

    const sampleSize = toInt(sample, 10, 1000) ?? 100;
    const recent = (base.snap?.digits ?? []).slice(-sampleSize);
    const overPct = pct(recent.filter(d => d > barrier).length, recent.length);
    const underPct = pct(recent.filter(d => d < barrier).length, recent.length);
    const equalPct = recent.length ? Math.max(0, 100 - overPct - underPct) : 0;

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(sample, 10, 1000) ?? 100;
            const last = snap.digits.slice(-n);
            const p = toInt(prediction, 0, 9);
            if (p === null || last.length < n) return null;
            const value = pct(last.filter(d => (metric === 'over' ? d > barrier : d < barrier)).length, last.length);
            return meetsPercent(value, op, Number(target)) ? { contractType: trade, prediction: p } : null;
        },
        validate: () => {
            if (toNum(target, 0) === null || Number(target) > 100) return localize('Percentage must be from 0 to 100.');
            if (toInt(sample, 10, 1000) === null) return localize('Sample must be from 10 to 1000 ticks.');
            return getPredictionError(trade, toInt(prediction, 0, 9));
        },
    });
    const locked = runner.running;

    return (
        <CardFrame
            accent='blue'
            icons={[<UpArrow key='u' />, <DownArrow key='d' />]}
            title={localize('Over/Under (Percentages)')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <PercentBar
                segments={[
                    { label: localize('Over {{d}}', { d: barrier }), value: overPct, tone: 'blue' },
                    { label: '=', value: equalPct, tone: 'grey' },
                    { label: localize('Under {{d}}', { d: barrier }), value: underPct, tone: 'orange' },
                ]}
            />
            <DigitPicker value={barrier} onChange={setBarrier} disabled={locked} label={localize('Compare digits against')} />
            <div className='auto-trader__row'>
                <span>{localize('If')}</span>
                <Select
                    value={metric}
                    onChange={setMetric}
                    options={[
                        { value: 'over', label: localize('Over%') },
                        { value: 'under', label: localize('Under%') },
                    ]}
                    disabled={locked}
                    label={localize('Measure')}
                />
                <Select value={op} onChange={setOp} options={OP_OPTIONS} disabled={locked} label={localize('Comparison')} />
                <NumberInput value={target} onChange={setTarget} disabled={locked} label={localize('Percentage')} narrow />
                <span>%</span>
            </div>
            <div className='auto-trader__row'>
                <span>{localize('over the last')}</span>
                <NumberInput value={sample} onChange={setSample} disabled={locked} label={localize('Sample ticks')} narrow />
                <span>{localize('ticks')}</span>
            </div>
            <div className='auto-trader__row'>
                <span>{localize('Then trade')}</span>
                <Select value={trade} onChange={setTrade} options={OVER_UNDER_TRADES()} disabled={locked} label={localize('Trade')} />
                <span>{localize('prediction')}</span>
                <NumberInput value={prediction} onChange={setPrediction} disabled={locked} label={localize('Prediction')} narrow />
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const moveChip = (prev: number, next: number): Chip => {
    if (next > prev) return { label: 'R', tone: 'green', name: 'Rise' };
    if (next < prev) return { label: 'F', tone: 'red', name: 'Fall' };
    return { label: '=', tone: 'grey', name: 'Flat' };
};

const RiseFallCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [count, setCount] = useState('3');
    const [direction, setDirection] = useState('rise');
    const [trade, setTrade] = useState('CALL');

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(count, 1, 30) ?? 3;
            const prices = snap.prices.slice(-(n + 1));
            if (prices.length < n + 1) return null;
            for (let i = 1; i < prices.length; i++) {
                const ok = direction === 'rise' ? prices[i] > prices[i - 1] : prices[i] < prices[i - 1];
                if (!ok) return null;
            }
            return { contractType: trade };
        },
        validate: () => (toInt(count, 1, 30) === null ? localize('Tick count must be from 1 to 30.') : null),
    });
    const locked = runner.running;
    const chips = useMemo(() => {
        const prices = (base.snap?.prices ?? []).slice(-31);
        return prices.slice(1).map((p, i) => moveChip(prices[i], p));
    }, [base.snap]);

    return (
        <CardFrame
            accent='purple'
            icons={[<UpArrow key='u' />, <DownArrow key='d' />]}
            title={localize('Rise/Fall')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <Chips chips={chips} expanded={base.expanded} onToggle={() => base.setExpanded(v => !v)} />
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('Check if the last')}</span>
                    <NumberInput value={count} onChange={setCount} disabled={locked} label={localize('Tick count')} narrow />
                    <span>{localize('ticks')}</span>
                    <Select
                        value={direction}
                        onChange={setDirection}
                        options={[
                            { value: 'rise', label: localize('Rose') },
                            { value: 'fall', label: localize('Fell') },
                        ]}
                        disabled={locked}
                        label={localize('Direction')}
                    />
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade')}</span>
                    <Select
                        value={trade}
                        onChange={setTrade}
                        options={[
                            { value: 'CALL', label: localize('Rise') },
                            { value: 'PUT', label: localize('Fall') },
                        ]}
                        disabled={locked}
                        label={localize('Trade')}
                    />
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const MatchesDiffersCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [digit, setDigit] = useState(5);
    const [count, setCount] = useState('3');
    const [relation, setRelation] = useState('not');
    const [trade, setTrade] = useState('DIGITDIFF');

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(count, 1, 30) ?? 3;
            const last = snap.digits.slice(-n);
            if (last.length < n) return null;
            const ok = last.every(d => (relation === 'is' ? d === digit : d !== digit));
            return ok ? { contractType: trade, prediction: digit } : null;
        },
        validate: () => (toInt(count, 1, 30) === null ? localize('Digit count must be from 1 to 30.') : null),
    });
    const locked = runner.running;
    const chips = useMemo(
        () =>
            (base.snap?.digits ?? [])
                .slice(-30)
                .map(d =>
                    d === digit
                        ? { label: 'M', tone: 'purple', name: 'Match' }
                        : { label: String(d), tone: 'grey', name: 'Differ' }
                ),
        [base.snap, digit]
    );

    return (
        <CardFrame
            accent='orange'
            icons={[<BurstIcon key='a' />, <BurstIcon key='b' />]}
            title={localize('Matches/Differs ({{digit}})', { digit })}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <Chips chips={chips} expanded={base.expanded} onToggle={() => base.setExpanded(v => !v)} />
            <DigitPicker value={digit} onChange={setDigit} disabled={locked} label={localize('Target digit')} />
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('Check if the last')}</span>
                    <NumberInput value={count} onChange={setCount} disabled={locked} label={localize('Digit count')} narrow />
                    <span>{localize('digits')}</span>
                    <Select
                        value={relation}
                        onChange={setRelation}
                        options={[
                            { value: 'not', label: localize('are not') },
                            { value: 'is', label: localize('are all') },
                        ]}
                        disabled={locked}
                        label={localize('Relation')}
                    />
                    <span className='auto-trader__pill'>{digit}</span>
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade')}</span>
                    <Select
                        value={trade}
                        onChange={setTrade}
                        options={[
                            { value: 'DIGITDIFF', label: localize('Differs') },
                            { value: 'DIGITMATCH', label: localize('Matches') },
                        ]}
                        disabled={locked}
                        label={localize('Trade')}
                    />
                    <span className='auto-trader__pill'>{digit}</span>
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const digitCounts = (digits: number[]) => {
    const counts = Array(10).fill(0) as number[];
    digits.forEach(d => {
        if (d >= 0 && d <= 9) counts[d]++;
    });
    return counts;
};

// Least or most frequent digit; ties go to the lower digit
const pickDigit = (counts: number[], which: string) =>
    counts.reduce((best, c, d) => ((which === 'cold' ? c < counts[best] : c > counts[best]) ? d : best), 0);

const FrequencyGrid = ({ counts, hot, cold }: { counts: number[]; hot: number; cold: number }) => {
    const total = counts.reduce((s, c) => s + c, 0);
    return (
        <div className='auto-trader__freq'>
            {counts.map((c, d) => (
                <div
                    key={d}
                    className={`auto-trader__freq-cell${d === hot ? ' auto-trader__freq-cell--hot' : ''}${d === cold ? ' auto-trader__freq-cell--cold' : ''}`}
                >
                    <strong>{d}</strong>
                    <small>{pct(c, total).toFixed(1)}%</small>
                </div>
            ))}
        </div>
    );
};

const HotColdDigitCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [sample, setSample] = useState('100');
    const [which, setWhich] = useState('cold');
    const [op, setOp] = useState('lte');
    const [target, setTarget] = useState('8');
    const [trade, setTrade] = useState('DIGITDIFF');

    const sampleSize = toInt(sample, 10, 1000) ?? 100;
    const counts = digitCounts((base.snap?.digits ?? []).slice(-sampleSize));
    const hasData = counts.some(c => c > 0);

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(sample, 10, 1000) ?? 100;
            const last = snap.digits.slice(-n);
            if (last.length < n) return null;
            const c = digitCounts(last);
            const digit = pickDigit(c, which);
            return meetsPercent(pct(c[digit], last.length), op, Number(target))
                ? { contractType: trade, prediction: digit }
                : null;
        },
        validate: () => {
            if (toNum(target, 0) === null || Number(target) > 100) return localize('Percentage must be from 0 to 100.');
            if (toInt(sample, 10, 1000) === null) return localize('Sample must be from 10 to 1000 ticks.');
            return null;
        },
    });
    const locked = runner.running;

    return (
        <CardFrame
            accent='orange'
            icons={[<BurstIcon key='a' />, <GridIcon key='g' />]}
            title={localize('Hot/Cold Digit')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            {hasData ? (
                <FrequencyGrid counts={counts} hot={pickDigit(counts, 'hot')} cold={pickDigit(counts, 'cold')} />
            ) : (
                <span className='auto-trader__muted'>{localize('Loading ticks…')}</span>
            )}
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('Over the last')}</span>
                    <NumberInput value={sample} onChange={setSample} disabled={locked} label={localize('Sample ticks')} narrow />
                    <span>{localize('ticks, if the')}</span>
                    <Select
                        value={which}
                        onChange={setWhich}
                        options={[
                            { value: 'cold', label: localize('least frequent') },
                            { value: 'hot', label: localize('most frequent') },
                        ]}
                        disabled={locked}
                        label={localize('Digit to watch')}
                    />
                    <span>{localize('digit is')}</span>
                    <Select value={op} onChange={setOp} options={OP_OPTIONS} disabled={locked} label={localize('Comparison')} />
                    <NumberInput value={target} onChange={setTarget} disabled={locked} label={localize('Percentage')} narrow />
                    <span>%</span>
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade')}</span>
                    <Select
                        value={trade}
                        onChange={setTrade}
                        options={[
                            { value: 'DIGITDIFF', label: localize('Differs') },
                            { value: 'DIGITMATCH', label: localize('Matches') },
                        ]}
                        disabled={locked}
                        label={localize('Trade')}
                    />
                    <span>{localize('that digit')}</span>
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const RiseFallPercentCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [metric, setMetric] = useState('rise');
    const [op, setOp] = useState('gte');
    const [target, setTarget] = useState('60');
    const [sample, setSample] = useState('50');
    const [trade, setTrade] = useState('CALL');

    const moves = (prices: number[]) => {
        let up = 0;
        let down = 0;
        for (let i = 1; i < prices.length; i++) {
            if (prices[i] > prices[i - 1]) up++;
            else if (prices[i] < prices[i - 1]) down++;
        }
        const total = Math.max(1, prices.length - 1);
        return { rise: pct(up, total), fall: pct(down, total) };
    };

    const sampleSize = toInt(sample, 10, 1000) ?? 50;
    const recent = (base.snap?.prices ?? []).slice(-(sampleSize + 1));
    const { rise: risePct, fall: fallPct } = recent.length > 1 ? moves(recent) : { rise: 0, fall: 0 };
    const flatPct = recent.length > 1 ? Math.max(0, 100 - risePct - fallPct) : 0;

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(sample, 10, 1000) ?? 50;
            const prices = snap.prices.slice(-(n + 1));
            if (prices.length < n + 1) return null;
            const m = moves(prices);
            return meetsPercent(metric === 'rise' ? m.rise : m.fall, op, Number(target)) ? { contractType: trade } : null;
        },
        validate: () => {
            if (toNum(target, 0) === null || Number(target) > 100) return localize('Percentage must be from 0 to 100.');
            if (toInt(sample, 10, 1000) === null) return localize('Sample must be from 10 to 1000 ticks.');
            return null;
        },
    });
    const locked = runner.running;

    return (
        <CardFrame
            accent='purple'
            icons={[<UpArrow key='u' />, <DownArrow key='d' />]}
            title={localize('Rise/Fall (Percentages)')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <PercentBar
                segments={[
                    { label: localize('Rise'), value: risePct, tone: 'green' },
                    { label: '=', value: flatPct, tone: 'grey' },
                    { label: localize('Fall'), value: fallPct, tone: 'red' },
                ]}
            />
            <div className='auto-trader__row'>
                <span>{localize('If')}</span>
                <Select
                    value={metric}
                    onChange={setMetric}
                    options={[
                        { value: 'rise', label: localize('Rise%') },
                        { value: 'fall', label: localize('Fall%') },
                    ]}
                    disabled={locked}
                    label={localize('Measure')}
                />
                <Select value={op} onChange={setOp} options={OP_OPTIONS} disabled={locked} label={localize('Comparison')} />
                <NumberInput value={target} onChange={setTarget} disabled={locked} label={localize('Percentage')} narrow />
                <span>%</span>
            </div>
            <div className='auto-trader__row'>
                <span>{localize('over the last')}</span>
                <NumberInput value={sample} onChange={setSample} disabled={locked} label={localize('Sample ticks')} narrow />
                <span>{localize('ticks')}</span>
            </div>
            <div className='auto-trader__row'>
                <span>{localize('Then trade')}</span>
                <Select
                    value={trade}
                    onChange={setTrade}
                    options={[
                        { value: 'CALL', label: localize('Rise') },
                        { value: 'PUT', label: localize('Fall') },
                    ]}
                    disabled={locked}
                    label={localize('Trade')}
                />
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const EvenOddAlternatingCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [count, setCount] = useState('4');
    const [mode, setMode] = useState('continue');

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(count, 2, 30) ?? 4;
            const last = snap.digits.slice(-n);
            if (last.length < n) return null;
            for (let i = 1; i < last.length; i++) {
                if (last[i] % 2 === last[i - 1] % 2) return null;
            }
            const lastEven = last[last.length - 1] % 2 === 0;
            // Continuing the zig-zag means the next digit flips parity
            const nextEven = mode === 'continue' ? !lastEven : lastEven;
            return { contractType: nextEven ? 'DIGITEVEN' : 'DIGITODD' };
        },
        validate: () => (toInt(count, 2, 30) === null ? localize('Digit count must be from 2 to 30.') : null),
    });
    const locked = runner.running;
    const chips = useMemo(() => (base.snap?.digits ?? []).slice(-30).map(evenOddChip), [base.snap]);

    return (
        <CardFrame
            accent='green'
            icons={[<GridIcon key='g' />, <PeaksIcon key='p' />]}
            title={localize('Even/Odd (Alternating)')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <Chips chips={chips} expanded={base.expanded} onToggle={() => base.setExpanded(v => !v)} />
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('Check if the last')}</span>
                    <NumberInput value={count} onChange={setCount} disabled={locked} label={localize('Digit count')} narrow />
                    <span>{localize('digits alternate Even/Odd')}</span>
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade to')}</span>
                    <Select
                        value={mode}
                        onChange={setMode}
                        options={[
                            { value: 'continue', label: localize('continue the pattern') },
                            { value: 'break', label: localize('break the pattern') },
                        ]}
                        disabled={locked}
                        label={localize('Trade')}
                    />
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const RepeatDigitCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [count, setCount] = useState('2');
    const [trade, setTrade] = useState('DIGITDIFF');

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            const n = toInt(count, 2, 10) ?? 2;
            const last = snap.digits.slice(-n);
            if (last.length < n || !last.every(d => d === last[0])) return null;
            return { contractType: trade, prediction: last[0] };
        },
        validate: () => (toInt(count, 2, 10) === null ? localize('Repeat count must be from 2 to 10.') : null),
    });
    const locked = runner.running;
    const chips = useMemo(() => {
        const digits = (base.snap?.digits ?? []).slice(-31);
        return digits.slice(1).map((d, i) =>
            d === digits[i]
                ? { label: String(d), tone: 'purple', name: 'Repeat' }
                : { label: String(d), tone: 'grey', name: 'New' }
        );
    }, [base.snap]);

    return (
        <CardFrame
            accent='orange'
            icons={[<BurstIcon key='a' />, <BurstIcon key='b' />]}
            title={localize('Repeating Digit')}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <Chips chips={chips} expanded={base.expanded} onToggle={() => base.setExpanded(v => !v)} />
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('If the same digit appears')}</span>
                    <NumberInput value={count} onChange={setCount} disabled={locked} label={localize('Repeat count')} narrow />
                    <span>{localize('times in a row')}</span>
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade')}</span>
                    <Select
                        value={trade}
                        onChange={setTrade}
                        options={[
                            { value: 'DIGITDIFF', label: localize('Differs') },
                            { value: 'DIGITMATCH', label: localize('Matches') },
                        ]}
                        disabled={locked}
                        label={localize('Trade')}
                    />
                    <span>{localize('that digit')}</span>
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const DIGIT_TRIGGER_TRADES = () => [
    { value: 'DIGITOVER', label: localize('Over') },
    { value: 'DIGITUNDER', label: localize('Under') },
    { value: 'DIGITMATCH', label: localize('Matches') },
    { value: 'DIGITDIFF', label: localize('Differs') },
    { value: 'DIGITEVEN', label: localize('Even') },
    { value: 'DIGITODD', label: localize('Odd') },
];

const DigitTriggerCard = ({ id, ctx, pinned, onTogglePin }: CardProps) => {
    const base = useCardBase(ctx);
    const [trigger, setTrigger] = useState(0);
    const [trade, setTrade] = useState('DIGITOVER');
    const [prediction, setPrediction] = useState('2');
    const needsPrediction = trade !== 'DIGITEVEN' && trade !== 'DIGITODD';

    const runner = useRunner({
        id,
        ctx,
        ...base,
        getPlan: snap => {
            if (snap.digits[snap.digits.length - 1] !== trigger) return null;
            if (!needsPrediction) return { contractType: trade };
            const p = toInt(prediction, 0, 9);
            return p === null ? null : { contractType: trade, prediction: p };
        },
        validate: () => (needsPrediction ? getPredictionError(trade, toInt(prediction, 0, 9)) : null),
    });
    const locked = runner.running;
    const chips = useMemo(
        () =>
            (base.snap?.digits ?? [])
                .slice(-30)
                .map(d =>
                    d === trigger
                        ? { label: String(d), tone: 'blue', name: 'Trigger' }
                        : { label: String(d), tone: 'grey', name: 'Other' }
                ),
        [base.snap, trigger]
    );

    return (
        <CardFrame
            accent='blue'
            icons={[<BurstIcon key='a' />, <UpArrow key='u' />]}
            title={localize('Digit Trigger ({{digit}})', { digit: trigger })}
            pinned={pinned}
            onTogglePin={onTogglePin}
        >
            <MarketRow ctx={ctx} symbol={base.symbol} setSymbol={base.setSymbol} snap={base.snap} disabled={locked} />
            <Chips chips={chips} expanded={base.expanded} onToggle={() => base.setExpanded(v => !v)} />
            <DigitPicker value={trigger} onChange={setTrigger} disabled={locked} label={localize('Trigger digit')} />
            <div className='auto-trader__condition'>
                <span className='auto-trader__eyebrow'>{localize('Condition')}</span>
                <div className='auto-trader__row'>
                    <span>{localize('When the last digit is')}</span>
                    <span className='auto-trader__pill'>{trigger}</span>
                </div>
                <div className='auto-trader__row'>
                    <span>{localize('Then trade')}</span>
                    <Select value={trade} onChange={setTrade} options={DIGIT_TRIGGER_TRADES()} disabled={locked} label={localize('Trade')} />
                    {needsPrediction && (
                        <>
                            <span>{localize('prediction')}</span>
                            <NumberInput
                                value={prediction}
                                onChange={setPrediction}
                                disabled={locked}
                                label={localize('Prediction')}
                                narrow
                            />
                        </>
                    )}
                </div>
            </div>
            <TradeFields base={base} disabled={locked} />
            <RunControls runner={runner} currency={ctx.currency} />
        </CardFrame>
    );
};

const CARDS: Array<{ id: string; Component: React.ComponentType<CardProps> }> = [
    { id: 'even-odd-digits', Component: EvenOddDigitsCard },
    { id: 'even-odd-percent', Component: EvenOddPercentCard },
    { id: 'even-odd-alternating', Component: EvenOddAlternatingCard },
    { id: 'over-under-digits', Component: OverUnderDigitsCard },
    { id: 'over-under-percent', Component: OverUnderPercentCard },
    { id: 'digit-trigger', Component: DigitTriggerCard },
    { id: 'rise-fall', Component: RiseFallCard },
    { id: 'rise-fall-percent', Component: RiseFallPercentCard },
    { id: 'matches-differs', Component: MatchesDiffersCard },
    { id: 'hot-cold-digit', Component: HotColdDigitCard },
    { id: 'repeat-digit', Component: RepeatDigitCard },
];

// ---------- page ----------

const AutoTrader = observer(() => {
    const { isAuthorized, authData, connectionStatus } = useApiBase();
    const isApiReady = connectionStatus === CONNECTION_STATUS.OPENED && !!api_base?.api;
    const { ui, run_panel, transactions, summary_card } = useStore();
    const { registerBotListeners, unregisterBotListeners, onContractStatusEvent } = run_panel;

    const [hub, setHub] = useState<TickHub | null>(null);
    const [tracker, setTracker] = useState<ContractTracker | null>(null);
    const [symbols, setSymbols] = useState<ActiveSymbol[]>([]);
    const [loadError, setLoadError] = useState('');
    const [stopToken, setStopToken] = useState(0);
    const [pinned, setPinned] = useState<string[]>(readPinned);
    const runningIdsRef = useRef<Set<string>>(new Set());

    const currency =
        (authData as any)?.currency || (api_base.account_info as { currency?: string } | undefined)?.currency || 'USD';

    // Store updates for every contract the cards bought.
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

    // Market data comes from the public channel, so prices show straight away without login.
    useEffect(() => {
        const tickHub = new TickHub(getPublicApi());
        setHub(tickHub);
        return () => {
            tickHub.dispose();
            setHub(null);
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
                    setLoadError(res.error.message || localize('Failed to load markets. Refresh and try again.'));
                    return;
                }
                list = filterSyntheticSymbols(res.active_symbols ?? []);
            }
            if (cancelled) return;
            setLoadError(list.length ? '' : localize('No synthetic markets returned. Refresh and try again.'));
            setSymbols(list);
        })();
        return () => {
            cancelled = true;
        };
    }, []);

    const onRunningChange = useCallback(
        (id: string, running: boolean) => {
            const ids = runningIdsRef.current;
            const before = ids.size;
            if (running) ids.add(id);
            else ids.delete(id);

            if (before === 0 && ids.size > 0) {
                run_panel.toggleDrawer(true);
                run_panel.setActiveTabIndex(1);
                runInAction(() => {
                    run_panel.run_id = `auto-trader-${Date.now()}`;
                });
                run_panel.setIsRunning(true);
                run_panel.setContractStage(contract_stages.STARTING);
            } else if (before > 0 && ids.size === 0) {
                run_panel.setIsRunning(false);
                run_panel.setContractStage(contract_stages.NOT_RUNNING);
            }
        },
        [run_panel]
    );

    const onPurchase = useCallback(
        (purchase: Purchase, contractType: string, symbol: string, amount: number) => {
            const id = Number(purchase.contract_id);
            const display = symbols.find(s => s.symbol === symbol)?.display_name ?? symbol;
            runInAction(() => {
                rememberMatchesPurchase(id, contractType, purchase.transaction_id);
                transactions.onBotContractEvent({
                    contract_id: id,
                    transaction_ids: { buy: purchase.transaction_id },
                    buy_price: purchase.buy_price ?? amount,
                    currency,
                    contract_type: contractType,
                    underlying: symbol,
                    display_name: display,
                    date_start: Math.floor(Date.now() / 1000),
                    status: 'open',
                } as any);
                run_panel.setHasOpenContract(true);
                run_panel.setContractStage(contract_stages.RUNNING);
            });
        },
        [currency, run_panel, symbols, transactions]
    );

    // The run panel's Stop button stops every card.
    const isPanelRunning = run_panel.is_running;
    const prevPanelRunning = useRef(isPanelRunning);
    useEffect(() => {
        if (prevPanelRunning.current && !isPanelRunning && runningIdsRef.current.size > 0) {
            setStopToken(t => t + 1);
        }
        prevPanelRunning.current = isPanelRunning;
    }, [isPanelRunning]);

    const ctx: Ctx = useMemo(
        () => ({
            hub,
            tracker,
            symbols,
            currency,
            canTrade: isApiReady && !!isAuthorized && !!tracker,
            stopToken,
            onRunningChange,
            onPurchase,
        }),
        [hub, tracker, symbols, currency, isApiReady, isAuthorized, stopToken, onRunningChange, onPurchase]
    );

    const togglePin = (id: string) =>
        setPinned(prev => {
            const next = prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id];
            writePinned(next);
            return next;
        });

    const ordered = [...CARDS].sort((a, b) => Number(pinned.includes(b.id)) - Number(pinned.includes(a.id)));

    return (
        <div className={`auto-trader ${ui.is_dark_mode_on ? 'auto-trader--dark' : ''}`}>
            {!isAuthorized && (
                <div className='auto-trader__notice'>{localize('Log in to start auto trading.')}</div>
            )}
            {loadError && <div className='auto-trader__notice auto-trader__notice--error'>{loadError}</div>}
            <div className='auto-trader__grid'>
                {ordered.map(({ id, Component }) => (
                    <Component
                        key={id}
                        id={id}
                        ctx={ctx}
                        pinned={pinned.includes(id)}
                        onTogglePin={() => togglePin(id)}
                    />
                ))}
            </div>
        </div>
    );
});

export default AutoTrader;
