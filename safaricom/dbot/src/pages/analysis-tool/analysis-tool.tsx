import React, { useEffect, useRef, useState } from 'react';
import { getPublicApi } from '../chart/deriv-public-api';
import './analysis-tool.scss';

/* ------------------------------------------------------------------ */
/* Markets and settings                                                */
/* ------------------------------------------------------------------ */

type Market = { symbol: string; name: string; short: string };

const MARKETS: Market[] = [
    { symbol: '1HZ10V', name: 'Volatility 10 (1s) Index', short: 'Volatility 10 (1s)' },
    { symbol: 'R_10', name: 'Volatility 10 Index', short: 'Volatility 10' },
    { symbol: '1HZ100V', name: 'Volatility 100 (1s) Index', short: 'Volatility 100 (1s)' },
    { symbol: 'R_100', name: 'Volatility 100 Index', short: 'Volatility 100' },
    { symbol: '1HZ15V', name: 'Volatility 15 (1s) Index', short: 'Volatility 15 (1s)' },
    { symbol: '1HZ25V', name: 'Volatility 25 (1s) Index', short: 'Volatility 25 (1s)' },
    { symbol: 'R_25', name: 'Volatility 25 Index', short: 'Volatility 25' },
    { symbol: '1HZ30V', name: 'Volatility 30 (1s) Index', short: 'Volatility 30 (1s)' },
    { symbol: '1HZ50V', name: 'Volatility 50 (1s) Index', short: 'Volatility 50 (1s)' },
    { symbol: 'R_50', name: 'Volatility 50 Index', short: 'Volatility 50' },
    { symbol: '1HZ75V', name: 'Volatility 75 (1s) Index', short: 'Volatility 75 (1s)' },
    { symbol: 'R_75', name: 'Volatility 75 Index', short: 'Volatility 75' },
    { symbol: '1HZ90V', name: 'Volatility 90 (1s) Index', short: 'Volatility 90 (1s)' },
    { symbol: 'JD10', name: 'Jump 10 Index', short: 'Jump 10' },
    { symbol: 'JD25', name: 'Jump 25 Index', short: 'Jump 25' },
    { symbol: 'JD50', name: 'Jump 50 Index', short: 'Jump 50' },
    { symbol: 'JD75', name: 'Jump 75 Index', short: 'Jump 75' },
    { symbol: 'JD100', name: 'Jump 100 Index', short: 'Jump 100' },
    { symbol: 'RDBEAR', name: 'Bear Market Index', short: 'Bear Market' },
    { symbol: 'RDBULL', name: 'Bull Market Index', short: 'Bull Market' },
];

const CURRENCY = 'USD';
const MAX_TICKS = 1000;
const TICK_OPTIONS = [30, 60, 100, 120, 240, 500, 1000];
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const STRONG_THRESHOLD = 55;

export type TradeType = 'evenodd' | 'overunder' | 'matchdiff' | 'risefall';

// Sent to the page around this tool when someone taps a trade, so it can fill in Trading Configuration
export type TradePreset = {
    symbol: string;
    tradeType: TradeType;
    contract: string;
    prediction: number;
    stake: string;
    duration: string;
};

const TRADE_TYPES: { value: TradeType; label: string }[] = [
    { value: 'evenodd', label: 'Even / Odd' },
    { value: 'overunder', label: 'Over / Under' },
    { value: 'matchdiff', label: 'Matches / Differs' },
    { value: 'risefall', label: 'Rise / Fall' },
];

const CONTRACTS: Record<TradeType, [string, string]> = {
    evenodd: ['DIGITEVEN', 'DIGITODD'],
    overunder: ['DIGITOVER', 'DIGITUNDER'],
    matchdiff: ['DIGITMATCH', 'DIGITDIFF'],
    risefall: ['CALL', 'PUT'],
};

const needsDigit = (t: TradeType) => t === 'overunder' || t === 'matchdiff';

// Over/Under uses one barrier for both sides: Over allows 0-8 and Under 1-9, so only 1-8 is valid for both
const OU_BARRIERS = [1, 2, 3, 4, 5, 6, 7, 8];
const digitChoices = (t: TradeType) => (t === 'overunder' ? OU_BARRIERS : DIGITS);
const validDigit = (t: TradeType, d: number) => (t === 'overunder' ? clampDigit(d) : d);
const clampDigit = (d: number) => Math.min(Math.max(d, 1), 8);

export type TradeOptions = { buyNow?: boolean; prepare?: boolean };

// Mouse buys fire on press instead of release (saves the click delay); touch and keyboard use a normal tap
const fastPress = (fn: () => void) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (e.pointerType === 'mouse' && e.button === 0) {
            e.currentTarget.dataset.fired = '1';
            fn();
        }
    },
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        if (e.currentTarget.dataset.fired === '1') {
            delete e.currentTarget.dataset.fired;
            return;
        }
        fn();
    },
});


type CardCfg = { type: TradeType; digit: number; stake: string; ticks: string };
const DEFAULT_CFG: CardCfg = { type: 'evenodd', digit: 4, stake: '0.5', ticks: '1' };

type View = 'dcircle' | 'pattern' | 'analysis';

/* ------------------------------------------------------------------ */
/* Data helpers                                                        */
/* ------------------------------------------------------------------ */

type Feed = {
    prices: number[];
    digits: number[];
    pip: number;
    status: 'loading' | 'live' | 'error';
    lastEpoch: number;
    count: number; // total ticks ever received, used for stable animation keys
};

type PayoutEntry = { token: string; values: [number | null, number | null]; pending: number };

const emptyFeed = (): Feed => ({ prices: [], digits: [], pip: 2, status: 'loading', lastEpoch: 0, count: 0 });

// active_symbols gives pip_size as a fraction (0.01); ticks_history gives a decimal count (2)
const toDecimals = (pip: unknown, fallback = 2): number => {
    const n = Number(pip);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    if (n >= 1) return Math.round(n);
    return Math.max(0, Math.round(-Math.log10(n)));
};

const lastDigit = (price: number, decimals: number): number => {
    const text = price.toFixed(decimals);
    return Number(text[text.length - 1]);
};

const sum = (a: number, b: number) => a + b;
const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi);

type Stats = {
    total: number;
    digits: number[];
    counts: number[];
    pct: number[];
    evenCount: number;
    oddCount: number;
    evenPct: number;
    oddPct: number;
    risePct: number;
    fallPct: number;
    current: number;
    rank: number[];
    streak: { even: boolean; length: number };
    longest: { even: number; odd: number };
    runs: { length: number; even: number; odd: number }[];
};

const computeStats = (feed: Feed | undefined, windowSize: number): Stats | null => {
    if (!feed || feed.digits.length < 2) return null;

    const digits = feed.digits.slice(-windowSize);
    const prices = feed.prices.slice(-(windowSize + 1));
    const total = digits.length;
    const pctOf = (n: number, base = total) => (base ? (n / base) * 100 : 0);

    const counts = new Array(10).fill(0);
    digits.forEach(d => {
        counts[d] += 1;
    });

    const evenCount = counts.reduce((s, c, d) => (d % 2 === 0 ? s + c : s), 0);

    let rise = 0;
    let fall = 0;
    for (let i = 1; i < prices.length; i++) {
        if (prices[i] > prices[i - 1]) rise += 1;
        else if (prices[i] < prices[i - 1]) fall += 1;
    }

    const order = [...DIGITS].sort((a, b) => counts[b] - counts[a] || a - b);

    const runMap = new Map<number, { even: number; odd: number }>();
    let longestEven = 0;
    let longestOdd = 0;
    const closeRun = (isEven: boolean, len: number) => {
        const entry = runMap.get(len) ?? { even: 0, odd: 0 };
        if (isEven) {
            entry.even += 1;
            longestEven = Math.max(longestEven, len);
        } else {
            entry.odd += 1;
            longestOdd = Math.max(longestOdd, len);
        }
        runMap.set(len, entry);
    };
    let runEven = digits[0] % 2 === 0;
    let runLen = 0;
    digits.forEach(d => {
        const isEven = d % 2 === 0;
        if (isEven === runEven) runLen += 1;
        else {
            closeRun(runEven, runLen);
            runEven = isEven;
            runLen = 1;
        }
    });
    closeRun(runEven, runLen);

    return {
        total,
        digits,
        counts,
        pct: counts.map(c => pctOf(c)),
        evenCount,
        oddCount: total - evenCount,
        evenPct: pctOf(evenCount),
        oddPct: pctOf(total - evenCount),
        risePct: pctOf(rise, rise + fall),
        fallPct: pctOf(fall, rise + fall),
        current: digits[total - 1],
        rank: DIGITS.map(d => order.indexOf(d)),
        streak: { even: runEven, length: runLen },
        longest: { even: longestEven, odd: longestOdd },
        runs: Array.from(runMap.entries())
            .map(([length, v]) => ({ length, ...v }))
            .sort((a, b) => a.length - b.length),
    };
};

const pctAbove = (s: Stats, b: number) => (s.counts.slice(b + 1).reduce(sum, 0) / s.total) * 100;
const pctBelow = (s: Stats, b: number) => (s.counts.slice(0, b).reduce(sum, 0) / s.total) * 100;

type Side = { label: string; pct: number };

const sidesFor = (s: Stats, type: TradeType, digit: number): [Side, Side] => {
    switch (type) {
        case 'overunder':
            return [
                { label: `Over ${digit}`, pct: pctAbove(s, digit) },
                { label: `Under ${digit}`, pct: pctBelow(s, digit) },
            ];
        case 'matchdiff':
            return [
                { label: `Matches ${digit}`, pct: s.pct[digit] },
                { label: `Differs ${digit}`, pct: 100 - s.pct[digit] },
            ];
        case 'risefall':
            return [
                { label: 'Rise', pct: s.risePct },
                { label: 'Fall', pct: s.fallPct },
            ];
        default:
            return [
                { label: 'Even', pct: s.evenPct },
                { label: 'Odd', pct: s.oddPct },
            ];
    }
};

type SeqItem = { id: number; digit: number; side: 'L' | 'R' | 'N' };

const sequenceFor = (feed: Feed, type: TradeType, digit: number, count: number): SeqItem[] => {
    const n = feed.digits.length;
    const start = Math.max(type === 'risefall' ? 1 : 0, n - count);
    const out: SeqItem[] = [];
    for (let i = start; i < n; i++) {
        const d = feed.digits[i];
        let side: SeqItem['side'];
        if (type === 'overunder') side = d > digit ? 'L' : d < digit ? 'R' : 'N';
        else if (type === 'matchdiff') side = d === digit ? 'L' : 'R';
        else if (type === 'risefall') {
            const p = feed.prices;
            side = p[i] > p[i - 1] ? 'L' : p[i] < p[i - 1] ? 'R' : 'N';
        } else side = d % 2 === 0 ? 'L' : 'R';
        out.push({ id: feed.count - (n - i), digit: d, side });
    }
    return out;
};

const SEQ_LETTERS: Record<TradeType, [string, string]> = {
    evenodd: ['E', 'O'],
    overunder: ['O', 'U'],
    matchdiff: ['M', 'D'],
    risefall: ['R', 'F'],
};

type StrongSignal = { symbol: string; market: string; pick: string; pct: number; type: TradeType; digit: number };

const scanMarket = (m: Market, s: Stats): StrongSignal[] => {
    const out: StrongSignal[] = [];
    const push = (pick: string, pct: number, type: TradeType, digit = 4) => {
        if (pct >= STRONG_THRESHOLD) out.push({ symbol: m.symbol, market: m.name, pick, pct, type, digit });
    };
    push('Even', s.evenPct, 'evenodd');
    push('Odd', s.oddPct, 'evenodd');
    push('Over 4', pctAbove(s, 4), 'overunder', 4);
    push('Under 5', pctBelow(s, 5), 'overunder', 5);
    push('Rise', s.risePct, 'risefall');
    push('Fall', s.fallPct, 'risefall');
    return out;
};

/* ------------------------------------------------------------------ */
/* Icons and small UI pieces                                           */
/* ------------------------------------------------------------------ */

const PinIcon = () => (
    <svg viewBox='0 0 24 24' width='16' height='16' aria-hidden='true'>
        <path
            d='M14.5 2.5l7 7-2.2.6-3.6 3.6.4 4.6-1.6 1.6-4.1-4.1L5 21.2l-.9-.9 5.4-5.4-4.1-4.1 1.6-1.6 4.6.4 3.6-3.6z'
            fill='currentColor'
        />
    </svg>
);

const GearIcon = () => (
    <svg viewBox='0 0 24 24' width='14' height='14' aria-hidden='true'>
        <path
            d='M12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7zm8.4 2.3l-1.9-.4a6.9 6.9 0 00-.7-1.6l1.1-1.6-1.6-1.6-1.6 1.1c-.5-.3-1-.5-1.6-.7L13.7 4h-2.3l-.4 1.9c-.6.2-1.1.4-1.6.7L7.8 5.5 6.2 7.1l1.1 1.6c-.3.5-.5 1-.7 1.6l-1.9.4v2.3l1.9.4c.2.6.4 1.1.7 1.6l-1.1 1.6 1.6 1.6 1.6-1.1c.5.3 1 .5 1.6.7l.4 1.9h2.3l.4-1.9c.6-.2 1.1-.4 1.6-.7l1.6 1.1 1.6-1.6-1.1-1.6c.3-.5.5-1 .7-1.6l1.9-.4z'
            fill='currentColor'
        />
    </svg>
);

const ChevronIcon = () => (
    <svg viewBox='0 0 24 24' width='14' height='14' aria-hidden='true'>
        <path d='M6 9l6 6 6-6' fill='none' stroke='currentColor' strokeWidth='2.4' />
    </svg>
);

const BookIcon = () => (
    <svg viewBox='0 0 24 24' width='26' height='26' aria-hidden='true'>
        <path
            d='M3 5.5C5.5 4 8.5 4 12 6c3.5-2 6.5-2 9-.5v13c-2.5-1.5-5.5-1.5-9 .5-3.5-2-6.5-2-9-.5z M12 6v13'
            fill='none'
            stroke='currentColor'
            strokeWidth='1.6'
        />
    </svg>
);

// Price that flashes green when it rises and red when it falls
const LivePrice: React.FC<{ feed?: Feed; className?: string }> = ({ feed, className = '' }) => {
    if (!feed || !feed.prices.length) return <span className={className}>—</span>;
    const n = feed.prices.length;
    const last = feed.prices[n - 1];
    const prev = n > 1 ? feed.prices[n - 2] : last;
    const dir = last > prev ? 'up' : last < prev ? 'down' : 'flat';
    return (
        <span key={feed.count} className={`${className} at-flash at-flash--${dir}`}>
            {last.toFixed(feed.pip)}
        </span>
    );
};

const RING_R = 18;
const RING_C = 2 * Math.PI * RING_R;

const circleTone = (pct: number) => {
    const diff = pct - 10;
    if (diff >= 1) return 'up';
    if (diff <= -1.5) return 'down';
    if (diff < -0.5) return 'warn';
    return 'flat';
};

const CircleRing: React.FC<{ digit: number; pct: number; current: boolean }> = ({ digit, pct, current }) => {
    const fill = Math.min(pct / 20, 1) * RING_C;
    return (
        <div className={`dc-ring tone-${circleTone(pct)} ${current ? 'is-current' : ''}`}>
            <svg viewBox='0 0 44 44' aria-hidden='true'>
                <circle className='dc-ring__track' cx='22' cy='22' r={RING_R} />
                <circle
                    className='dc-ring__arc'
                    cx='22'
                    cy='22'
                    r={RING_R}
                    strokeDasharray={`${fill} ${RING_C}`}
                    transform='rotate(-90 22 22)'
                />
            </svg>
            <span className='dc-ring__label'>
                <b>{digit}</b>
                <small>{pct.toFixed(1)}%</small>
            </span>
        </div>
    );
};

const ARC_LEN = RING_C * 0.28;
const ARC_START = 90 - (0.28 * 360) / 2;

const rankTone = (rank: number) =>
    rank === 0 ? 'top' : rank === 1 ? 'high' : rank === 9 ? 'low' : rank === 8 ? 'lowish' : 'none';

const AnalysisRing: React.FC<{ digit: number; pct: number; rank: number; current: boolean }> = ({
    digit,
    pct,
    rank,
    current,
}) => {
    const tone = rankTone(rank);
    return (
        <div className={`av-ring tone-${tone} ${current ? 'is-current' : ''}`}>
            <svg viewBox='0 0 44 44' aria-hidden='true'>
                <circle className='av-ring__track' cx='22' cy='22' r={RING_R} />
                {tone !== 'none' && (
                    <circle
                        className='av-ring__arc'
                        cx='22'
                        cy='22'
                        r={RING_R}
                        strokeDasharray={`${ARC_LEN} ${RING_C}`}
                        transform={`rotate(${ARC_START} 22 22)`}
                    />
                )}
            </svg>
            <span className='av-ring__label'>
                <b>{digit}</b>
                <small>{pct.toFixed(2)}%</small>
            </span>
        </div>
    );
};

/* ------------------------------------------------------------------ */
/* Main component                                                      */
/* ------------------------------------------------------------------ */

const AnalysisTool: React.FC<{ onTrade?: (preset: TradePreset, opts?: TradeOptions) => void }> = ({ onTrade }) => {
    const rootRef = useRef<HTMLDivElement>(null);
    const feedsRef = useRef<Record<string, Feed>>({});
    const payoutsRef = useRef<Record<string, PayoutEntry>>({});
    const dirtyRef = useRef(false);
    const [, setVersion] = useState(0);

    const [view, setView] = useState<View>('dcircle');
    const [windowSize, setWindowSize] = useState(120);
    const [showGuide, setShowGuide] = useState(false);
    const [showSignals, setShowSignals] = useState(false);
    const [pinned, setPinned] = useState<string[]>([]);
    const [cardCfg, setCardCfg] = useState<Record<string, CardCfg>>({});
    const [expanded, setExpanded] = useState<Record<string, { seq?: boolean; freq?: boolean }>>({});

    const [aSymbol, setASymbol] = useState('R_10');
    const [aType, setAType] = useState<TradeType>('evenodd');
    const [aDigit, setADigit] = useState(4);
    const [aTicksText, setATicksText] = useState('120');

    const cardCfgRef = useRef(cardCfg);
    cardCfgRef.current = cardCfg;
    const cfgOf = (sym: string): CardCfg => cardCfgRef.current[sym] ?? DEFAULT_CFG;

    /* ---------------- Payouts (Deriv proposal on the shared connection) ---------------- */
    const fetchPayouts = (symbol: string, cfg: CardCfg) => {
        const api = getPublicApi();
        const stake = parseFloat(cfg.stake);
        const ticks = clamp(parseInt(cfg.ticks, 10) || 1, 1, 10);
        const token = `${cfg.type}|${cfg.digit}|${cfg.stake}|${ticks}`;
        if (!(stake > 0)) {
            payoutsRef.current[symbol] = { token, values: [null, null], pending: 0 };
            dirtyRef.current = true;
            return;
        }
        payoutsRef.current[symbol] = { token, values: [null, null], pending: 2 };
        dirtyRef.current = true;

        const settle = (side: 0 | 1, value: number | null) => {
            const entry = payoutsRef.current[symbol];
            if (!entry || entry.token !== token) return; // settings changed since this request
            entry.values[side] = value;
            entry.pending = Math.max(entry.pending - 1, 0);
            dirtyRef.current = true;
        };

        CONTRACTS[cfg.type].forEach((contract_type, side) => {
            const req: Record<string, unknown> = {
                proposal: 1,
                amount: stake,
                basis: 'stake',
                contract_type,
                currency: CURRENCY,
                duration: ticks,
                duration_unit: 't',
                symbol,
            };
            if (needsDigit(cfg.type)) req.barrier = String(cfg.digit);
            api.send(req as any)
                .then((res: any) => settle(side as 0 | 1, Number(res?.proposal?.payout) || null))
                .catch(() => settle(side as 0 | 1, null));
        });
    };
    const fetchPayoutsRef = useRef(fetchPayouts);
    fetchPayoutsRef.current = fetchPayouts;

    /* ---------------- Live ticks (shared public connection, same as DCircles) ---------------- */
    useEffect(() => {
        const api = getPublicApi();
        let cancelled = false;
        const subIds: string[] = [];
        const ours = new Set(MARKETS.map(m => m.symbol));

        const listener = api.onMessage().subscribe(({ data }: { data: any }) => {
            if (cancelled || data?.msg_type !== 'tick' || !data.tick) return;
            const sym: string = data.tick.symbol;
            if (!ours.has(sym)) return;
            const feed = feedsRef.current[sym];
            if (!feed || feed.status !== 'live') return;

            const epoch = Number(data.tick.epoch) || 0;
            if (epoch && epoch <= feed.lastEpoch) return; // same tick from another subscription
            const price = Number(data.tick.quote);
            if (!Number.isFinite(price)) return;

            if (data.tick.pip_size !== undefined) feed.pip = toDecimals(data.tick.pip_size, feed.pip);
            feed.lastEpoch = epoch || feed.lastEpoch;
            feed.prices.push(price);
            feed.digits.push(lastDigit(price, feed.pip));
            feed.count += 1;
            if (feed.prices.length > MAX_TICKS) {
                feed.prices.splice(0, feed.prices.length - MAX_TICKS);
                feed.digits.splice(0, feed.digits.length - MAX_TICKS);
            }
            dirtyRef.current = true;
        });

        const loadHistory = (m: Market, subscribe: boolean) => {
            const req: Record<string, unknown> = {
                ticks_history: m.symbol,
                adjust_start_time: 1,
                count: MAX_TICKS,
                end: 'latest',
                style: 'ticks',
            };
            if (subscribe) req.subscribe = 1;

            api.send(req as any)
                .then((res: any) => {
                    const id = res?.subscription?.id;
                    if (id) {
                        if (cancelled) {
                            api.forget(id);
                            return;
                        }
                        subIds.push(id);
                    }
                    if (cancelled) return;

                    const pip = toDecimals(res?.pip_size);
                    const prices: number[] = (res?.history?.prices ?? [])
                        .map((p: unknown) => Number(p))
                        .filter((p: number) => Number.isFinite(p));
                    const times: unknown[] = res?.history?.times ?? [];
                    feedsRef.current[m.symbol] = {
                        prices,
                        digits: prices.map(p => lastDigit(p, pip)),
                        pip,
                        status: 'live',
                        lastEpoch: Number(times[times.length - 1]) || 0,
                        count: prices.length,
                    };
                    fetchPayoutsRef.current(m.symbol, cardCfgRef.current[m.symbol] ?? DEFAULT_CFG);
                    dirtyRef.current = true;
                })
                .catch((e: any) => {
                    if (cancelled) return;
                    // Another page already streams this market on the shared connection:
                    // load history only, the live ticks still reach our listener.
                    if (subscribe && e?.error?.code === 'AlreadySubscribed') {
                        loadHistory(m, false);
                        return;
                    }
                    feedsRef.current[m.symbol] = { ...(feedsRef.current[m.symbol] ?? emptyFeed()), status: 'error' };
                    dirtyRef.current = true;
                });
        };

        MARKETS.forEach(m => {
            if (!feedsRef.current[m.symbol]) feedsRef.current[m.symbol] = emptyFeed();
            loadHistory(m, true);
        });

        const flushTimer = window.setInterval(() => {
            if (dirtyRef.current) {
                dirtyRef.current = false;
                setVersion(v => v + 1);
            }
        }, 400);

        return () => {
            cancelled = true;
            window.clearInterval(flushTimer);
            listener.unsubscribe();
            subIds.forEach(id => api.forget(id));
        };
    }, []);

    /* ---------------- Derived data ---------------- */
    const feeds = feedsRef.current;
    const statsBySymbol: Record<string, Stats | null> = {};
    MARKETS.forEach(m => {
        statsBySymbol[m.symbol] = computeStats(feeds[m.symbol], windowSize);
    });

    const strong = MARKETS.flatMap(m => {
        const s = statsBySymbol[m.symbol];
        return s ? scanMarket(m, s) : [];
    }).sort((a, b) => b.pct - a.pct);
    const strongSymbols = new Set(strong.map(x => x.symbol));

    const orderedMarkets = [
        ...MARKETS.filter(m => pinned.includes(m.symbol)),
        ...MARKETS.filter(m => !pinned.includes(m.symbol)),
    ];

    const setCfg = (sym: string, patch: Partial<CardCfg>, refetch = true) => {
        const next = { ...cfgOf(sym), ...patch };
        setCardCfg(prev => ({ ...prev, [sym]: next }));
        if (refetch) fetchPayouts(sym, next);
    };

    const scanAll = () => MARKETS.forEach(m => fetchPayouts(m.symbol, cfgOf(m.symbol)));

    const togglePin = (sym: string) =>
        setPinned(prev => (prev.includes(sym) ? prev.filter(s => s !== sym) : [...prev, sym]));

    const toggleExpanded = (sym: string, key: 'seq' | 'freq') =>
        setExpanded(prev => ({ ...prev, [sym]: { ...prev[sym], [key]: !prev[sym]?.[key] } }));

    const openAnalysis = (sym: string, type: TradeType, digit: number) => {
        setASymbol(sym);
        setAType(type);
        setADigit(validDigit(type, digit));
        setATicksText(String(windowSize));
        setView('analysis');
        setShowSignals(false);
        rootRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const tradeSide = (
        sym: string,
        type: TradeType,
        digit: number,
        side: 0 | 1,
        buyNow = false,
        prepare = false
    ) => {
        const cfg = cfgOf(sym);
        const preset: TradePreset = {
            symbol: sym,
            tradeType: type,
            contract: CONTRACTS[type][side],
            prediction: validDigit(type, digit),
            stake: cfg.stake,
            duration: String(clamp(parseInt(cfg.ticks, 10) || 1, 1, 10)),
        };
        if (onTrade) onTrade(preset, { buyNow, prepare });
        else if (!prepare) openAnalysis(sym, type, digit);
    };

    const emptyText = (sym: string) => (feeds[sym]?.status === 'error' ? 'Unavailable right now' : 'Loading ticks…');

    const payoutText = (sym: string, side: 0 | 1) => {
        const entry = payoutsRef.current[sym];
        const v = entry?.values[side];
        if (v != null) return `${CURRENCY} ${v.toFixed(2)}`;
        return entry?.pending ? '…' : '—';
    };

    /* ---------------- DCIRCLE ---------------- */
    const renderDcircle = () => (
        <div className='dc'>
            <div className='dc-bar'>
                <button type='button' className='dc-guide-btn' onClick={() => setShowGuide(v => !v)}>
                    <span className='dc-guide-btn__i'>i</span>
                    Guide
                </button>

                <div className='dc-ticks'>
                    <span className='dc-ticks__label'>No. of ticks</span>
                    <div className='dc-ticks__seg' role='group' aria-label='Number of ticks'>
                        {TICK_OPTIONS.map(n => (
                            <button
                                key={n}
                                type='button'
                                className={n === windowSize ? 'is-active' : ''}
                                aria-pressed={n === windowSize}
                                onClick={() => setWindowSize(n)}
                            >
                                {n}
                            </button>
                        ))}
                    </div>
                </div>

                <div className='dc-bar__right'>
                    <div className='dc-signals'>
                        <button
                            type='button'
                            className='dc-signals__btn'
                            aria-expanded={showSignals}
                            onClick={() => setShowSignals(v => !v)}
                        >
                            Signals{' '}
                            <span className={`dc-signals__badge ${strong.length ? 'is-hot' : ''}`}>
                                {strong.length} Strong
                            </span>
                            <ChevronIcon />
                        </button>
                        {showSignals && (
                            <div className='dc-signals__menu'>
                                {strong.length ? (
                                    strong.slice(0, 20).map(sig => (
                                        <button
                                            key={`${sig.symbol}-${sig.pick}`}
                                            type='button'
                                            className='dc-signals__item'
                                            onClick={() => openAnalysis(sig.symbol, sig.type, sig.digit)}
                                        >
                                            <span>{sig.market}</span>
                                            <strong>{sig.pick}</strong>
                                            <em>{sig.pct.toFixed(1)}%</em>
                                        </button>
                                    ))
                                ) : (
                                    <p className='dc-signals__empty'>
                                        No side is above {STRONG_THRESHOLD}% in the last {windowSize} ticks.
                                    </p>
                                )}
                            </div>
                        )}
                    </div>
                    <button type='button' className='dc-scanall' onClick={scanAll}>
                        <GearIcon /> Scan All
                    </button>
                </div>
            </div>

            {showGuide && (
                <div className='dc-guide'>
                    <p>
                        Each circle shows how often a last digit appeared in the selected number of ticks. Green rings
                        are above 10%, red and orange are below, grey is close to 10%. The pulsing circle with the dot is
                        the latest digit.
                    </p>
                    <p>
                        The coloured tiles are the last 10 digits. Pick a trade type, stake and ticks, then press Scan to
                        load the live payout from Deriv. Tap a coloured result box to open Trading Configuration with
                        that trade filled in, or tap the market name for the full analysis. Signals lists every side
                        above {STRONG_THRESHOLD}%; cards with a teal border have at least one.
                    </p>
                </div>
            )}

            <div className='dc-grid'>
                {orderedMarkets.map(m => {
                    const s = statsBySymbol[m.symbol];
                    const f = feeds[m.symbol];
                    const cfg = cfgOf(m.symbol);
                    const isPinned = pinned.includes(m.symbol);
                    return (
                        <article
                            key={m.symbol}
                            className={`dc-card ${strongSymbols.has(m.symbol) ? 'is-strong' : ''}`}
                        >
                            <header className='dc-card__head'>
                                <button
                                    type='button'
                                    className={`dc-pin ${isPinned ? 'is-pinned' : ''}`}
                                    onClick={() => togglePin(m.symbol)}
                                    aria-label={isPinned ? `Unpin ${m.name}` : `Pin ${m.name}`}
                                    aria-pressed={isPinned}
                                >
                                    <PinIcon />
                                </button>
                                <button
                                    type='button'
                                    className='dc-card__name'
                                    onClick={() => openAnalysis(m.symbol, cfg.type, cfg.digit)}
                                    title='Open in AnalysisTool'
                                >
                                    {m.name}
                                </button>
                                <LivePrice feed={f} className='dc-card__price' />
                            </header>

                            {s && f ? (
                                <>
                                    <div className='dc-rings'>
                                        {DIGITS.map(d => (
                                            <CircleRing key={d} digit={d} pct={s.pct[d]} current={d === s.current} />
                                        ))}
                                    </div>

                                    <div className='dc-tiles'>
                                        {sequenceFor(f, cfg.type, cfg.digit, 10).map(it => (
                                            <span key={it.id} className={`dc-tile side-${it.side}`}>
                                                {it.digit}
                                            </span>
                                        ))}
                                    </div>

                                    <div className='dc-trade'>
                                        <label className='dc-field dc-field--type'>
                                            <span>Trade type</span>
                                            <select
                                                value={cfg.type}
                                                onChange={e => {
                                                    const type = e.target.value as TradeType;
                                                    setCfg(m.symbol, { type, digit: validDigit(type, cfg.digit) });
                                                }}
                                            >
                                                {TRADE_TYPES.map(t => (
                                                    <option key={t.value} value={t.value}>
                                                        {t.label}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        {needsDigit(cfg.type) && (
                                            <label className='dc-field dc-field--digit'>
                                                <span>{cfg.type === 'overunder' ? 'Barrier' : 'Digit'}</span>
                                                <select
                                                    value={cfg.digit}
                                                    onChange={e => setCfg(m.symbol, { digit: Number(e.target.value) })}
                                                >
                                                    {digitChoices(cfg.type).map(d => (
                                                        <option key={d} value={d}>
                                                            {d}
                                                        </option>
                                                    ))}
                                                </select>
                                            </label>
                                        )}
                                        <label className='dc-field'>
                                            <span>Stake</span>
                                            <input
                                                type='number'
                                                min={0.35}
                                                step={0.01}
                                                value={cfg.stake}
                                                onChange={e => setCfg(m.symbol, { stake: e.target.value }, false)}
                                                onBlur={() => fetchPayouts(m.symbol, cfgOf(m.symbol))}
                                            />
                                        </label>
                                        <label className='dc-field'>
                                            <span>Ticks</span>
                                            <input
                                                type='number'
                                                min={1}
                                                max={10}
                                                value={cfg.ticks}
                                                onChange={e => setCfg(m.symbol, { ticks: e.target.value }, false)}
                                                onBlur={() => fetchPayouts(m.symbol, cfgOf(m.symbol))}
                                            />
                                        </label>
                                        <button
                                            type='button'
                                            className='dc-scan'
                                            onClick={() => fetchPayouts(m.symbol, cfgOf(m.symbol))}
                                        >
                                            Scan <GearIcon />
                                        </button>
                                    </div>

                                    <div className='dc-results'>
                                        {(() => {
                                            const sides = sidesFor(s, cfg.type, cfg.digit);
                                            return sides.map((side, i) => (
                                                <button
                                                    key={side.label}
                                                    type='button'
                                                    className={`dc-result ${i === 0 ? 'dc-result--up' : 'dc-result--down'} ${
                                                        side.pct > sides[1 - i].pct ? 'is-winning' : ''
                                                    }`}
                                                    onClick={() => tradeSide(m.symbol, cfg.type, cfg.digit, i as 0 | 1)}
                                                    title={onTrade ? `Set up a ${side.label} trade` : 'Open in AnalysisTool'}
                                                >
                                                    <span className='dc-result__top'>
                                                        <span>{side.label}</span>
                                                        <strong>{side.pct.toFixed(1)}%</strong>
                                                    </span>
                                                    <span className='dc-result__bottom'>
                                                        <span>{side.label} payout</span>
                                                        <span>{payoutText(m.symbol, i as 0 | 1)}</span>
                                                    </span>
                                                </button>
                                            ));
                                        })()}
                                    </div>
                                </>
                            ) : (
                                <p className='dc-card__empty'>{emptyText(m.symbol)}</p>
                            )}
                        </article>
                    );
                })}
            </div>
        </div>
    );

    /* ---------------- Pattern ---------------- */
    const renderPattern = () => (
        <div className='pt-grid'>
            {MARKETS.map(m => {
                const f = feeds[m.symbol];
                const s = computeStats(f, MAX_TICKS);
                const ex = expanded[m.symbol] ?? {};
                const base = f ? f.count - (s?.total ?? 0) : 0; // id of the first digit in the sample
                const items = s ? s.digits.map((d, j) => ({ d, id: base + j })) : [];
                const strip = ex.seq ? items : items.slice(-50);
                const ordered = ex.seq ? strip : [...strip].reverse();
                return (
                    <article key={m.symbol} className='pt-card'>
                        <header className='pt-card__head'>
                            <div>
                                <h3>{m.name}</h3>
                                <span className='pt-card__code'>{m.symbol}</span>
                            </div>
                            <div className='pt-card__price'>
                                <small>Live price</small>
                                <LivePrice feed={f} className='pt-card__price-value' />
                            </div>
                        </header>

                        {s ? (
                            <>
                                <section className='pt-section'>
                                    <div className='pt-row'>
                                        <span className='pt-row__title'>Latest pattern</span>
                                        <span className='pt-row__meta'>
                                            {ex.seq ? `All ${s.total} digits` : 'Last 50 digits'}
                                        </span>
                                        <button
                                            type='button'
                                            className='pt-showall'
                                            onClick={() => toggleExpanded(m.symbol, 'seq')}
                                        >
                                            {ex.seq ? 'Show less' : 'Show all'}
                                        </button>
                                    </div>
                                    <div className={`pt-strip ${ex.seq ? 'is-wrapped' : ''}`}>
                                        {ordered.map((it, i) => {
                                            const isLatest = ex.seq ? i === ordered.length - 1 : i === 0;
                                            return (
                                                <span
                                                    key={it.id}
                                                    className={`pt-chip ${it.d % 2 === 0 ? 'is-even' : 'is-odd'} ${
                                                        isLatest ? 'is-latest' : ''
                                                    }`}
                                                >
                                                    {it.d}
                                                </span>
                                            );
                                        })}
                                    </div>
                                </section>

                                <section className='pt-section'>
                                    <div className='pt-stats'>
                                        <div className='pt-stat'>
                                            <span>Even</span>
                                            <strong className='is-even'>{s.evenPct.toFixed(1)}%</strong>
                                            <small>{s.evenCount} Digits</small>
                                        </div>
                                        <div className='pt-stat'>
                                            <span>Odd</span>
                                            <strong className='is-odd'>{s.oddPct.toFixed(1)}%</strong>
                                            <small>{s.oddCount} Digits</small>
                                        </div>
                                        <div className={`pt-stat ${s.streak.even ? 'is-even-run' : 'is-odd-run'}`}>
                                            <span>Current Streak</span>
                                            <strong key={`${s.streak.length}-${s.streak.even}`} className='pt-pop'>
                                                {s.streak.length}
                                            </strong>
                                            <small>{s.streak.even ? 'Even' : 'Odd'}</small>
                                        </div>
                                        <div className='pt-stat'>
                                            <span>Longest Streak</span>
                                            <strong>{Math.max(s.longest.even, s.longest.odd)}</strong>
                                            <small>
                                                E {s.longest.even} · O {s.longest.odd}
                                            </small>
                                        </div>
                                    </div>
                                    <div
                                        className='pt-ratio'
                                        role='img'
                                        aria-label={`Even ${s.evenPct.toFixed(1)}%, odd ${s.oddPct.toFixed(1)}%`}
                                    >
                                        <i className='is-even' style={{ width: `${s.evenPct}%` }} />
                                        <i className='is-odd' style={{ width: `${s.oddPct}%` }} />
                                    </div>
                                </section>

                                <section className='pt-section'>
                                    <div className='pt-row pt-row--last'>
                                        <span className='pt-row__title'>Sequence frequency</span>
                                        <button
                                            type='button'
                                            className='pt-showall'
                                            onClick={() => toggleExpanded(m.symbol, 'freq')}
                                        >
                                            {ex.freq ? 'Show less' : 'Show all'}
                                        </button>
                                    </div>
                                    {ex.freq && (
                                        <table className='pt-freq'>
                                            <thead>
                                                <tr>
                                                    <th>Run length</th>
                                                    <th>Even runs</th>
                                                    <th>Odd runs</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {s.runs.map(r => (
                                                    <tr key={r.length}>
                                                        <td>{r.length} in a row</td>
                                                        <td>{r.even}</td>
                                                        <td>{r.odd}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    )}
                                </section>
                            </>
                        ) : (
                            <p className='pt-card__empty'>{emptyText(m.symbol)}</p>
                        )}
                    </article>
                );
            })}
        </div>
    );

    /* ---------------- AnalysisTool ---------------- */
    const renderAnalysis = () => {
        const m = MARKETS.find(x => x.symbol === aSymbol) ?? MARKETS[0];
        const f = feeds[m.symbol];
        const parsed = parseInt(aTicksText, 10);
        const aTicks = clamp(Number.isFinite(parsed) ? parsed : 120, 10, MAX_TICKS);
        const s = computeStats(f, aTicks);

        return (
            <div className='av'>
                <div className='av-form'>
                    <div className='av-form__row'>
                        <label className='av-field'>
                            <span>Synthetic Market</span>
                            <select value={aSymbol} onChange={e => setASymbol(e.target.value)}>
                                {MARKETS.map(x => (
                                    <option key={x.symbol} value={x.symbol}>
                                        {x.short}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='av-field'>
                            <span>Trade Type</span>
                            <select value={aType} onChange={e => {
                                const type = e.target.value as TradeType;
                                setAType(type);
                                setADigit(d => validDigit(type, d));
                            }}>
                                <option value='evenodd'>Even/Odd</option>
                                <option value='overunder'>Over/Under</option>
                                <option value='matchdiff'>Matches/Differs</option>
                                <option value='risefall'>Rise/Fall</option>
                            </select>
                        </label>
                    </div>
                    <div className='av-form__row'>
                        <label className='av-field'>
                            <span>Number of Ticks to Analyze</span>
                            <input
                                type='number'
                                min={10}
                                max={MAX_TICKS}
                                value={aTicksText}
                                onChange={e => setATicksText(e.target.value)}
                            />
                        </label>
                        {needsDigit(aType) && (
                            <label className='av-field'>
                                <span>{aType === 'overunder' ? 'Barrier' : 'Prediction'}</span>
                                <select value={aDigit} onChange={e => setADigit(Number(e.target.value))}>
                                    {digitChoices(aType).map(d => (
                                        <option key={d} value={d}>
                                            {d}
                                        </option>
                                    ))}
                                </select>
                            </label>
                        )}
                    </div>
                </div>

                {!s || !f ? (
                    <div className='av-empty'>
                        {f?.status === 'error'
                            ? `${m.name} is unavailable right now. Pick another market above.`
                            : `Loading tick history for ${m.name}…`}
                    </div>
                ) : (
                    <>
                        <div className='av-price'>
                            <LivePrice feed={f} className='av-price__value' />
                        </div>

                        <div className='av-rings'>
                            {DIGITS.map(d => (
                                <AnalysisRing
                                    key={d}
                                    digit={d}
                                    pct={s.pct[d]}
                                    rank={s.rank[d]}
                                    current={d === s.current}
                                />
                            ))}
                        </div>

                        <div className='av-box av-seq'>
                            {sequenceFor(f, aType, aDigit, 20).map(it => (
                                <span key={it.id} className={`av-seq__dot side-${it.side}`} title={`Digit ${it.digit}`}>
                                    {it.side === 'N' ? '=' : SEQ_LETTERS[aType][it.side === 'L' ? 0 : 1]}
                                </span>
                            ))}
                        </div>

                        <div className='av-box av-chart'>
                            {sidesFor(s, aType, aDigit).map((side, i) => (
                                <div key={side.label} className='av-chart__row'>
                                    <span className='av-chart__label'>{side.label}</span>
                                    <div className='av-chart__track'>
                                        <div
                                            className={`av-chart__bar ${i === 0 ? 'is-up' : 'is-down'}`}
                                            style={{ width: `${side.pct}%` }}
                                        >
                                            {Math.round(side.pct)}%
                                        </div>
                                    </div>
                                </div>
                            ))}
                        </div>

                        {onTrade && (
                            <div className='av-box av-trade'>
                                <div className='av-trade__text'>
                                    <strong>Trading Configuration</strong>
                                    <span>
                                        Buy uses your chosen buy speed with stake {cfgOf(m.symbol).stake} and{' '}
                                        {cfgOf(m.symbol).ticks} tick(s). Set up opens the full settings first.
                                    </span>
                                </div>
                                <div className='av-trade__actions'>
                                    {sidesFor(s, aType, aDigit).map((side, i) => (
                                        <div key={side.label} className='av-trade__pair'>
                                            <button
                                                type='button'
                                                className={`av-trade__btn ${i === 0 ? 'is-up' : 'is-down'}`}
                                                onPointerEnter={() =>
                                                    tradeSide(m.symbol, aType, aDigit, i as 0 | 1, false, true)
                                                }
                                                onTouchStart={() =>
                                                    tradeSide(m.symbol, aType, aDigit, i as 0 | 1, false, true)
                                                }
                                                onFocus={() => tradeSide(m.symbol, aType, aDigit, i as 0 | 1, false, true)}
                                                {...fastPress(() => tradeSide(m.symbol, aType, aDigit, i as 0 | 1, true))}
                                            >
                                                ⚡ Buy {side.label}
                                            </button>
                                            <button
                                                type='button'
                                                className='av-trade__setup'
                                                onClick={() => tradeSide(m.symbol, aType, aDigit, i as 0 | 1)}
                                            >
                                                Set up
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        <div className='av-box av-guide'>
                            <h3 className='av-guide__title'>
                                <BookIcon />
                                Trading Probability Guide
                            </h3>
                            <div className='av-guide__cols'>
                                <div>
                                    <h4>Over Probabilities</h4>
                                    <div className='av-table-wrap'>
                                        <table className='av-table'>
                                            <thead>
                                                <tr>
                                                    {DIGITS.slice(0, 9).map(b => (
                                                        <th key={b}>{b}</th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                <tr>
                                                    {DIGITS.slice(0, 9).map(b => {
                                                        const p = pctAbove(s, b);
                                                        const fair = (9 - b) * 10;
                                                        return (
                                                            <td
                                                                key={b}
                                                                className={p - fair >= 1 ? 'is-up' : p - fair <= -1 ? 'is-down' : ''}
                                                            >
                                                                {p.toFixed(1)}%
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                                <div>
                                    <h4>Under Probabilities</h4>
                                    <div className='av-table-wrap'>
                                        <table className='av-table'>
                                            <thead>
                                                <tr>
                                                    {DIGITS.slice(1).map(b => (
                                                        <th key={b}>{b}</th>
                                                    ))}
                                                </tr>
                                            </thead>
                                            <tbody>
                                                <tr>
                                                    {DIGITS.slice(1).map(b => {
                                                        const p = pctBelow(s, b);
                                                        const fair = b * 10;
                                                        return (
                                                            <td
                                                                key={b}
                                                                className={p - fair >= 1 ? 'is-up' : p - fair <= -1 ? 'is-down' : ''}
                                                            >
                                                                {p.toFixed(1)}%
                                                            </td>
                                                        );
                                                    })}
                                                </tr>
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>
                            <p className='av-guide__note'>
                                Green cells beat the fair odds for that barrier, red cells fall short.
                            </p>
                        </div>
                    </>
                )}
            </div>
        );
    };

    return (
        <div className='analysis-tool' ref={rootRef}>
            <nav className='at-tabs' aria-label='Analysis views'>
                {(
                    [
                        ['dcircle', 'DCIRCLE'],
                        ['pattern', 'Pattern'],
                        ['analysis', 'AnalysisTool'],
                    ] as [View, string][]
                ).map(([v, label]) => (
                    <button
                        key={v}
                        type='button'
                        className={`at-tab ${view === v ? 'is-active' : ''}`}
                        aria-pressed={view === v}
                        onClick={() => setView(v)}
                    >
                        {label}
                    </button>
                ))}
            </nav>

            <div key={view} className='at-view'>
                {view === 'dcircle' && renderDcircle()}
                {view === 'pattern' && renderPattern()}
                {view === 'analysis' && renderAnalysis()}
            </div>
        </div>
    );
};

export default AnalysisTool;