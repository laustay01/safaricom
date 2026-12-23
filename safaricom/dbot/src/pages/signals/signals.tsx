import React, { useEffect, useRef, useState } from 'react';
import { getPublicApi } from '../chart/deriv-public-api';
import './signals.scss';

/* ------------------------------------------------------------------ */
/* Markets and settings                                                */
/* ------------------------------------------------------------------ */

type Market = { symbol: string; name: string; group: string };

const MARKETS: Market[] = [
    { symbol: 'R_10', name: 'Volatility 10 Index', group: 'Volatility' },
    { symbol: 'R_25', name: 'Volatility 25 Index', group: 'Volatility' },
    { symbol: 'R_50', name: 'Volatility 50 Index', group: 'Volatility' },
    { symbol: 'R_75', name: 'Volatility 75 Index', group: 'Volatility' },
    { symbol: 'R_100', name: 'Volatility 100 Index', group: 'Volatility' },
    { symbol: '1HZ10V', name: 'Volatility 10 (1s) Index', group: 'Volatility (1s)' },
    { symbol: '1HZ15V', name: 'Volatility 15 (1s) Index', group: 'Volatility (1s)' },
    { symbol: '1HZ25V', name: 'Volatility 25 (1s) Index', group: 'Volatility (1s)' },
    { symbol: '1HZ30V', name: 'Volatility 30 (1s) Index', group: 'Volatility (1s)' },
    { symbol: '1HZ50V', name: 'Volatility 50 (1s) Index', group: 'Volatility (1s)' },
    { symbol: '1HZ75V', name: 'Volatility 75 (1s) Index', group: 'Volatility (1s)' },
    { symbol: '1HZ90V', name: 'Volatility 90 (1s) Index', group: 'Volatility (1s)' },
    { symbol: '1HZ100V', name: 'Volatility 100 (1s) Index', group: 'Volatility (1s)' },
];

const GROUPS = ['All', ...Array.from(new Set(MARKETS.map(m => m.group)))];
const MAX_TICKS = 1000;
const MIN_TICKS = 200; // a market needs this much history before it is scanned
const WINDOWS = [50, 200, 1000]; // short, medium and long view
const WEIGHTS = [0.25, 0.35, 0.4];
const RECENT = 10;
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const HL_TICKS = 5; // Higher/Lower is judged over 5 ticks (Deriv's minimum for tick Higher/Lower)

type TradeType = 'evenodd' | 'overunder' | 'matchdiff' | 'risefall' | 'higherlower';

// Same shape the Analysis Tools page uses to fill in Trading Configuration
export type SignalTradePreset = {
    symbol: string;
    tradeType: TradeType;
    contract: string;
    prediction: number;
    stake: string;
    duration: string;
};

type Grade = 'A+' | 'A' | 'B';
const GRADE_RANK: Record<Grade, number> = { 'A+': 3, A: 2, B: 1 };

/* ------------------------------------------------------------------ */
/* Data helpers                                                        */
/* ------------------------------------------------------------------ */

type Feed = {
    prices: number[];
    digits: number[];
    pip: number;
    status: 'loading' | 'live' | 'error';
    lastEpoch: number;
    count: number; // id of the newest tick
    updatedAt: number; // local time of the last history load, tick or failure
};

const emptyFeed = (): Feed => ({
    prices: [],
    digits: [],
    pip: 2,
    status: 'loading',
    lastEpoch: 0,
    count: 0,
    updatedAt: Date.now(),
});

const RETRY_MS = 5000; // retry a market that failed to load
const STALE_MS = 20000; // reload a live market that has stopped ticking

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

type WStats = {
    counts: number[];
    total: number;
    up: number;
    down: number;
    pairs: number;
    hlUp: number;
    hlDown: number;
    hlPairs: number;
};

const windowStats = (f: Feed, w: number): WStats => {
    const n = f.digits.length;
    const start = Math.max(0, n - w);
    const counts = new Array(10).fill(0);
    let up = 0;
    let down = 0;
    let pairs = 0;
    let hlUp = 0;
    let hlDown = 0;
    let hlPairs = 0;
    for (let i = start; i < n; i++) {
        counts[f.digits[i]] += 1;
        if (i > 0) {
            pairs += 1;
            if (f.prices[i] > f.prices[i - 1]) up += 1;
            else if (f.prices[i] < f.prices[i - 1]) down += 1;
        }
        if (i >= HL_TICKS) {
            hlPairs += 1;
            if (f.prices[i] > f.prices[i - HL_TICKS]) hlUp += 1;
            else if (f.prices[i] < f.prices[i - HL_TICKS]) hlDown += 1;
        }
    }
    return { counts, total: n - start, up, down, pairs, hlUp, hlDown, hlPairs };
};

const pct = (n: number, t: number) => (t ? (n / t) * 100 : 0);
const sumRange = (c: number[], a: number, b: number) => {
    let s = 0;
    for (let i = a; i <= b; i++) s += c[i];
    return s;
};

/* ------------------------------------------------------------------ */
/* Signal candidates                                                   */
/* ------------------------------------------------------------------ */

type Kind = 'evenodd' | 'overunder' | 'differs' | 'risefall' | 'higherlower';
type Group = 'evenodd' | 'over' | 'under' | 'differs' | 'risefall' | 'higherlower';

type Candidate = {
    group: Group;
    kind: Kind;
    pick: string;
    contract: string;
    tradeType: TradeType;
    digit: number;
    fair: number; // what a perfectly fair market would give, in %
    horizon: number; // ticks until the contract is decided
    share: (s: WStats) => number;
    test: (f: Feed, i: number) => boolean; // did tick i win for this pick
};

const KIND_LABEL: Record<Kind, string> = {
    evenodd: 'Even / Odd',
    overunder: 'Over / Under',
    differs: 'Differs',
    risefall: 'Rise / Fall',
    higherlower: 'Higher / Lower',
};

const digitCandidate = (
    c: Omit<Candidate, 'horizon' | 'test'> & { win: (d: number) => boolean }
): Candidate => ({
    group: c.group,
    kind: c.kind,
    pick: c.pick,
    contract: c.contract,
    tradeType: c.tradeType,
    digit: c.digit,
    fair: c.fair,
    share: c.share,
    horizon: 1,
    test: (f, i) => c.win(f.digits[i]),
});

const CANDIDATES: Candidate[] = [
    digitCandidate({
        group: 'evenodd',
        kind: 'evenodd',
        pick: 'Even',
        contract: 'DIGITEVEN',
        tradeType: 'evenodd',
        digit: 0,
        fair: 50,
        share: s => pct(s.counts[0] + s.counts[2] + s.counts[4] + s.counts[6] + s.counts[8], s.total),
        win: d => d % 2 === 0,
    }),
    digitCandidate({
        group: 'evenodd',
        kind: 'evenodd',
        pick: 'Odd',
        contract: 'DIGITODD',
        tradeType: 'evenodd',
        digit: 0,
        fair: 50,
        share: s => pct(s.counts[1] + s.counts[3] + s.counts[5] + s.counts[7] + s.counts[9], s.total),
        win: d => d % 2 === 1,
    }),
    ...[1, 2, 3, 4, 5, 6].map(b =>
        digitCandidate({
            group: 'over',
            kind: 'overunder',
            pick: `Over ${b}`,
            contract: 'DIGITOVER',
            tradeType: 'overunder',
            digit: b,
            fair: (9 - b) * 10,
            share: s => pct(sumRange(s.counts, b + 1, 9), s.total),
            win: d => d > b,
        })
    ),
    ...[3, 4, 5, 6, 7, 8].map(b =>
        digitCandidate({
            group: 'under',
            kind: 'overunder',
            pick: `Under ${b}`,
            contract: 'DIGITUNDER',
            tradeType: 'overunder',
            digit: b,
            fair: b * 10,
            share: s => pct(sumRange(s.counts, 0, b - 1), s.total),
            win: d => d < b,
        })
    ),
    ...DIGITS.map(x =>
        digitCandidate({
            group: 'differs',
            kind: 'differs',
            pick: `Differs ${x}`,
            contract: 'DIGITDIFF',
            tradeType: 'matchdiff',
            digit: x,
            fair: 90,
            share: s => pct(s.total - s.counts[x], s.total),
            win: d => d !== x,
        })
    ),
    {
        group: 'risefall',
        kind: 'risefall',
        pick: 'Rise',
        contract: 'CALL',
        tradeType: 'risefall',
        digit: 0,
        fair: 50,
        horizon: 1,
        share: s => pct(s.up, s.pairs),
        test: (f, i) => f.prices[i] > f.prices[i - 1],
    },
    {
        group: 'risefall',
        kind: 'risefall',
        pick: 'Fall',
        contract: 'PUT',
        tradeType: 'risefall',
        digit: 0,
        fair: 50,
        horizon: 1,
        share: s => pct(s.down, s.pairs),
        test: (f, i) => f.prices[i] < f.prices[i - 1],
    },
    {
        group: 'higherlower',
        kind: 'higherlower',
        pick: 'Higher',
        contract: 'CALL',
        tradeType: 'higherlower',
        digit: 0,
        fair: 50,
        horizon: HL_TICKS,
        share: s => pct(s.hlUp, s.hlPairs),
        test: (f, i) => f.prices[i] > f.prices[i - HL_TICKS],
    },
    {
        group: 'higherlower',
        kind: 'higherlower',
        pick: 'Lower',
        contract: 'PUT',
        tradeType: 'higherlower',
        digit: 0,
        fair: 50,
        horizon: HL_TICKS,
        share: s => pct(s.hlDown, s.hlPairs),
        test: (f, i) => f.prices[i] < f.prices[i - HL_TICKS],
    },
];

type Signal = {
    key: string;
    symbol: string;
    market: string;
    marketGroup: string;
    cand: Candidate;
    grade: Grade;
    strength: number;
    score: number;
    edges: number[];
    shares: number[];
    recent: { digit: number; win: boolean }[];
};

type LogEntry = {
    id: number;
    time: number;
    symbol: string;
    market: string;
    pick: string;
    grade: Grade;
    cand: Candidate;
    firedCount: number;
    result: 'win' | 'loss' | null;
    digit: number | null;
};

const scanFeed = (m: Market, f: Feed): Signal[] => {
    if (f.status !== 'live' || f.digits.length < MIN_TICKS) return [];
    const stats = WINDOWS.map(w => windowStats(f, w));
    const n = f.digits.length;
    const best: Partial<Record<Group, Signal>> = {};

    CANDIDATES.forEach(cand => {
        const shares = stats.map(s => cand.share(s));
        const edges = shares.map(sh => sh - cand.fair);
        if (!edges.every(e => e > 0)) return; // must lean the same way in every window

        const strength = edges.reduce((acc, e, i) => acc + e * WEIGHTS[i], 0);

        const recent: Signal['recent'] = [];
        for (let i = Math.max(cand.horizon, n - RECENT); i < n; i++) {
            recent.push({ digit: f.digits[i], win: cand.test(f, i) });
        }
        const recentShare = pct(recent.filter(r => r.win).length, recent.length);
        const momentum = recentShare >= cand.fair;

        let grade: Grade | null = null;
        if (strength >= 5 && momentum) grade = 'A+';
        else if (strength >= 3.5) grade = 'A';
        else if (strength >= 2) grade = 'B';
        if (!grade) return;

        const sig: Signal = {
            key: `${m.symbol}|${cand.pick}`,
            symbol: m.symbol,
            market: m.name,
            marketGroup: m.group,
            cand,
            grade,
            strength,
            score: Math.max(1, Math.min(99, Math.round(50 + strength * 6))),
            edges,
            shares,
            recent,
        };
        const current = best[cand.group];
        if (!current || sig.strength > current.strength) best[cand.group] = sig;
    });

    return Object.values(best) as Signal[];
};

const fmtAge = (ms: number) => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

const hashAngle = (key: string) => {
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) % 360;
    return h;
};

/* ------------------------------------------------------------------ */
/* Component                                                           */
/* ------------------------------------------------------------------ */

type AlertLevel = 'off' | Grade;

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


type Toast = { id: number; sig: Signal; time: number };

const ALERT_KEY = 'vip_signal_alert_level';
const TOAST_LIFE = 8000;

const readAlertLevel = (): AlertLevel => {
    try {
        const v = window.localStorage.getItem(ALERT_KEY);
        if (v === 'off' || v === 'A+' || v === 'A' || v === 'B') return v;
    } catch {
        // storage blocked
    }
    return 'A';
};

const Signals: React.FC<{
    onTrade?: (preset: SignalTradePreset, opts?: { buyNow?: boolean; prepare?: boolean }) => void;
}> = ({ onTrade }) => {
    const feedsRef = useRef<Record<string, Feed>>({});
    const signalsRef = useRef<Signal[]>([]);
    const firstSeenRef = useRef<Map<string, number>>(new Map());
    const logRef = useRef<LogEntry[]>([]);
    const logIdRef = useRef(0);
    const lastScanRef = useRef(0);
    const audioRef = useRef<AudioContext | null>(null);
    const soundRef = useRef(false);
    const dirtyRef = useRef(false);
    const [, setVersion] = useState(0);

    const [kindFilter, setKindFilter] = useState<'all' | Kind>('all');
    const [minGrade, setMinGrade] = useState<Grade>('B');
    const [groupFilter, setGroupFilter] = useState('All');
    const [sound, setSound] = useState(false);
    const [alertLevel, setAlertLevelState] = useState<AlertLevel>(readAlertLevel);
    const [desktop, setDesktop] = useState(
        typeof Notification !== 'undefined' && Notification.permission === 'granted'
    );
    const alertLevelRef = useRef<AlertLevel>(alertLevel);
    const desktopRef = useRef(desktop);
    const toastsRef = useRef<Toast[]>([]);
    const toastIdRef = useRef(0);
    const liveBeforeRef = useRef<Set<string>>(new Set()); // markets already scanned once
    const [stake, setStake] = useState('0.5');
    const [ticks, setTicks] = useState('1');

    soundRef.current = sound;
    alertLevelRef.current = alertLevel;
    desktopRef.current = desktop;

    const setAlertLevel = (v: AlertLevel) => {
        setAlertLevelState(v);
        try {
            window.localStorage.setItem(ALERT_KEY, v);
        } catch {
            // storage blocked
        }
    };

    const toggleDesktop = async () => {
        if (typeof Notification === 'undefined') return;
        if (desktop) {
            setDesktop(false);
            return;
        }
        const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
        setDesktop(perm === 'granted');
    };

    const dismissToast = (id: number) => {
        toastsRef.current = toastsRef.current.filter(t => t.id !== id);
        setVersion(v => v + 1);
    };

    const beep = () => {
        const ctx = audioRef.current;
        if (!ctx) return;
        try {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.type = 'sine';
            osc.frequency.value = 880;
            gain.gain.setValueAtTime(0.0001, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.02);
            gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
            osc.connect(gain).connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + 0.26);
        } catch {
            // audio not available
        }
    };

    const toggleSound = () => {
        if (!sound && !audioRef.current) {
            const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
            if (Ctx) audioRef.current = new Ctx();
        }
        setSound(v => !v);
    };

    /* ---------------- Scan all markets ---------------- */
    const rescan = () => {
        const feeds = feedsRef.current;
        const all = MARKETS.flatMap(m => (feeds[m.symbol] ? scanFeed(m, feeds[m.symbol]) : []));
        all.sort((a, b) => GRADE_RANK[b.grade] - GRADE_RANK[a.grade] || b.strength - a.strength);

        const now = Date.now();
        const keys = new Set(all.map(s => s.key));
        let alertNow = false;
        const level = alertLevelRef.current;

        all.forEach(sig => {
            if (!firstSeenRef.current.has(sig.key)) {
                firstSeenRef.current.set(sig.key, now);
                // Alert for new signals at or above the chosen grade (not for the ones found on first load)
                if (liveBeforeRef.current.has(sig.symbol) && level !== 'off' && GRADE_RANK[sig.grade] >= GRADE_RANK[level]) {
                    alertNow = true;
                    toastIdRef.current += 1;
                    toastsRef.current = [{ id: toastIdRef.current, sig, time: now }, ...toastsRef.current].slice(0, 3);
                    if (desktopRef.current && document.hidden && typeof Notification !== 'undefined') {
                        try {
                            new Notification(`${sig.grade} signal: ${sig.cand.pick}`, {
                                body: `${sig.market} · score ${sig.score}`,
                                tag: sig.key,
                            });
                        } catch {
                            // notifications blocked
                        }
                    }
                }
                logIdRef.current += 1;
                logRef.current.unshift({
                    id: logIdRef.current,
                    time: now,
                    symbol: sig.symbol,
                    market: sig.market,
                    pick: sig.cand.pick,
                    grade: sig.grade,
                    cand: sig.cand,
                    firedCount: feeds[sig.symbol].count,
                    result: null,
                    digit: null,
                });
            }
        });
        Array.from(firstSeenRef.current.keys()).forEach(k => {
            if (!keys.has(k)) firstSeenRef.current.delete(k);
        });

        // Check each logged signal against the tick that came right after it
        logRef.current.forEach(entry => {
            if (entry.result) return;
            const f = feeds[entry.symbol];
            const target = entry.firedCount + entry.cand.horizon;
            if (!f || f.count < target) return;
            const idx = f.digits.length - 1 - (f.count - target);
            if (idx < entry.cand.horizon) return;
            const won = entry.cand.test(f, idx);
            entry.result = won ? 'win' : 'loss';
            entry.digit = f.digits[idx];
        });
        logRef.current = logRef.current.slice(0, 60);

        signalsRef.current = all;
        lastScanRef.current = now;
        toastsRef.current = toastsRef.current.filter(t => now - t.time < TOAST_LIFE);
        liveBeforeRef.current = new Set(
            MARKETS.filter(m => feeds[m.symbol]?.status === 'live' && feeds[m.symbol].digits.length >= MIN_TICKS).map(
                m => m.symbol
            )
        );
        if (alertNow) {
            if (soundRef.current) beep();
            try {
                navigator.vibrate?.(120);
            } catch {
                // vibration not supported
            }
        }
    };

    /* ---------------- Live ticks (shared public connection) ---------------- */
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
            if (epoch && epoch <= feed.lastEpoch) return;
            const price = Number(data.tick.quote);
            if (!Number.isFinite(price)) return;

            if (data.tick.pip_size !== undefined) feed.pip = toDecimals(data.tick.pip_size, feed.pip);
            feed.lastEpoch = epoch || feed.lastEpoch;
            feed.updatedAt = Date.now();
            feed.prices.push(price);
            feed.digits.push(lastDigit(price, feed.pip));
            feed.count += 1;
            if (feed.prices.length > MAX_TICKS) {
                feed.prices.splice(0, feed.prices.length - MAX_TICKS);
                feed.digits.splice(0, feed.digits.length - MAX_TICKS);
            }
            dirtyRef.current = true;
        });

        const inFlight = new Set<string>();

        const loadHistory = (m: Market, subscribe: boolean) => {
            inFlight.add(m.symbol);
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
                    inFlight.delete(m.symbol);
                    const pip = toDecimals(res?.pip_size);
                    const prices: number[] = (res?.history?.prices ?? [])
                        .map((p: unknown) => Number(p))
                        .filter((p: number) => Number.isFinite(p));
                    const times: number[] = (res?.history?.times ?? []).map((t: unknown) => Number(t) || 0);
                    // On a reload, keep counting tick ids from where the old feed stopped so the log still resolves
                    const old = feedsRef.current[m.symbol];
                    const count =
                        old?.status === 'live' && old.lastEpoch
                            ? old.count + times.filter(t => t > old.lastEpoch).length
                            : prices.length;
                    feedsRef.current[m.symbol] = {
                        prices,
                        digits: prices.map(p => lastDigit(p, pip)),
                        pip,
                        status: 'live',
                        lastEpoch: times[times.length - 1] || 0,
                        count,
                        updatedAt: Date.now(),
                    };
                    dirtyRef.current = true;
                })
                .catch((e: any) => {
                    if (cancelled) return;
                    if (subscribe && e?.error?.code === 'AlreadySubscribed') {
                        loadHistory(m, false);
                        return;
                    }
                    inFlight.delete(m.symbol);
                    const old = feedsRef.current[m.symbol] ?? emptyFeed();
                    // A live feed that fails to reload keeps its data; a market that never loaded shows as failed
                    feedsRef.current[m.symbol] = {
                        ...old,
                        status: old.status === 'live' ? 'live' : 'error',
                        updatedAt: Date.now(),
                    };
                    dirtyRef.current = true;
                });
        };

        MARKETS.forEach(m => {
            if (!feedsRef.current[m.symbol]) feedsRef.current[m.symbol] = emptyFeed();
            loadHistory(m, true);
        });

        const timer = window.setInterval(() => {
            // Retry markets that failed and reload ones whose stream went quiet
            const t = Date.now();
            MARKETS.forEach(m => {
                const f = feedsRef.current[m.symbol];
                if (!f || inFlight.has(m.symbol)) return;
                const age = t - f.updatedAt;
                if ((f.status === 'error' && age > RETRY_MS) || (f.status === 'live' && age > STALE_MS)) {
                    if (f.status === 'error') f.status = 'loading';
                    f.updatedAt = t;
                    loadHistory(m, true);
                }
            });

            if (dirtyRef.current) {
                dirtyRef.current = false;
                rescan();
            }
            setVersion(v => v + 1); // also keeps the "active for" timers moving
        }, 1000);

        return () => {
            cancelled = true;
            window.clearInterval(timer);
            listener.unsubscribe();
            subIds.forEach(id => api.forget(id));
            audioRef.current?.close?.();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /* ---------------- Derived view data ---------------- */
    const feeds = feedsRef.current;
    const now = Date.now();
    const liveCount = MARKETS.filter(m => feeds[m.symbol]?.status === 'live').length;
    const errorCount = MARKETS.filter(m => feeds[m.symbol]?.status === 'error').length;
    const all = signalsRef.current;
    const visible = all.filter(
        s =>
            GRADE_RANK[s.grade] >= GRADE_RANK[minGrade] &&
            (kindFilter === 'all' || s.cand.kind === kindFilter) &&
            (groupFilter === 'All' || s.marketGroup === groupFilter)
    );
    const topCount = all.filter(s => s.grade === 'A+').length;
    const resolved = logRef.current.filter(e => e.result);
    const wins = resolved.filter(e => e.result === 'win').length;
    const hitRate = resolved.length ? Math.round((wins / resolved.length) * 100) : null;
    const top = all[0];

    const trade = (sig: Signal, buyNow = false, prepare = false) => {
        if (!onTrade) return;
        const t = Math.min(Math.max(parseInt(ticks, 10) || 1, sig.cand.horizon), 10);
        onTrade({
            symbol: sig.symbol,
            tradeType: sig.cand.tradeType,
            contract: sig.cand.contract,
            prediction: sig.cand.digit,
            stake,
            duration: String(t),
        }, { buyNow, prepare });
    };

    const KIND_FILTERS: ['all' | Kind, string][] = [
        ['all', 'All'],
        ['evenodd', 'Even / Odd'],
        ['overunder', 'Over / Under'],
        ['differs', 'Differs'],
        ['risefall', 'Rise / Fall'],
        ['higherlower', 'Higher / Lower'],
    ];

    return (
        <div className='vip'>
            {/* ---------------- Alerts ---------------- */}
            <div className='vip-toasts' aria-live='polite'>
                {toastsRef.current.map(t => {
                    const gradeCls = t.sig.grade === 'A+' ? 'ap' : t.sig.grade.toLowerCase();
                    return (
                        <div key={t.id} className={`vip-toast grade-${gradeCls}`} role='status'>
                            <span className={`vip-grade grade-${gradeCls}`}>{t.sig.grade}</span>
                            <div className='vip-toast__text'>
                                <strong>{t.sig.cand.pick}</strong>
                                <span>
                                    {t.sig.market.replace(' Index', '').replace('Volatility', 'Vol')} · {t.sig.score}
                                </span>
                            </div>
                            {onTrade && (
                                <div className='vip-toast__actions'>
                                    <button
                                        type='button'
                                        className='vip-toast__buy'
                                        onPointerEnter={() => trade(t.sig, false, true)}
                                        onTouchStart={() => trade(t.sig, false, true)}
                                        {...fastPress(() => {
                                            trade(t.sig, true);
                                            dismissToast(t.id);
                                        })}
                                    >
                                        ⚡ Buy
                                    </button>
                                    <button
                                        type='button'
                                        className='vip-toast__setup'
                                        aria-label='Set up this trade'
                                        title='Set up this trade'
                                        onClick={() => {
                                            trade(t.sig);
                                            dismissToast(t.id);
                                        }}
                                    >
                                        ⚙
                                    </button>
                                </div>
                            )}
                            <button
                                type='button'
                                className='vip-toast__close'
                                aria-label='Dismiss alert'
                                onClick={() => dismissToast(t.id)}
                            >
                                ×
                            </button>
                        </div>
                    );
                })}
            </div>

            {/* ---------------- Hero ---------------- */}
            <section className='vip-hero'>
                <div className='vip-radar' aria-hidden='true'>
                    <span className='vip-radar__ring vip-radar__ring--1' />
                    <span className='vip-radar__ring vip-radar__ring--2' />
                    <span className='vip-radar__ring vip-radar__ring--3' />
                    <span className='vip-radar__sweep' />
                    {all.slice(0, 12).map((s, i) => {
                        const angle = (hashAngle(s.key) * Math.PI) / 180;
                        const r = 18 + (i % 3) * 12;
                        return (
                            <span
                                key={s.key}
                                className={`vip-radar__blip grade-${s.grade === 'A+' ? 'ap' : s.grade.toLowerCase()}`}
                                style={{ left: `${50 + r * Math.cos(angle)}%`, top: `${50 + r * Math.sin(angle)}%` }}
                            />
                        );
                    })}
                </div>

                <div className='vip-hero__text'>
                    <span className='vip-hero__badge'>VIP</span>
                    <h2>Master Class Signal Scanner</h2>
                    <p>
                        Scans all {MARKETS.length} volatility indices every second and only shows a signal when the short
                        (50), medium (200) and long (1000 tick) views all lean the same way.
                    </p>
                </div>

                <div className='vip-stats'>
                    <div className='vip-stat'>
                        <span>Markets live</span>
                        <strong>
                            {liveCount}/{MARKETS.length}
                        </strong>
                    </div>
                    <div className='vip-stat'>
                        <span>Active signals</span>
                        <strong>{all.length}</strong>
                    </div>
                    <div className='vip-stat vip-stat--gold'>
                        <span>A+ signals</span>
                        <strong>{topCount}</strong>
                    </div>
                    <div className='vip-stat'>
                        <span>Signal hit rate</span>
                        <strong>{hitRate === null ? '—' : `${hitRate}%`}</strong>
                        <small>{resolved.length} checked</small>
                    </div>
                </div>
            </section>

            {top && (
                <button type='button' className='vip-top' onClick={() => trade(top)} disabled={!onTrade}>
                    <span className={`vip-grade grade-${top.grade === 'A+' ? 'ap' : top.grade.toLowerCase()}`}>
                        {top.grade}
                    </span>
                    <span className='vip-top__label'>Top signal now</span>
                    <strong className='vip-top__pick'>{top.cand.pick}</strong>
                    <span className='vip-top__market'>{top.market}</span>
                    <span className='vip-top__score'>Score {top.score}</span>
                    {onTrade && <span className='vip-top__cta'>Set up trade ▶</span>}
                </button>
            )}

            {/* ---------------- Controls ---------------- */}
            <section className='vip-controls'>
                <div className='vip-chips' role='group' aria-label='Contract type'>
                    {KIND_FILTERS.map(([k, label]) => (
                        <button
                            key={k}
                            type='button'
                            className={kindFilter === k ? 'is-active' : ''}
                            aria-pressed={kindFilter === k}
                            onClick={() => setKindFilter(k)}
                        >
                            {label}
                        </button>
                    ))}
                </div>

                <div className='vip-controls__row'>
                    <label className='vip-field'>
                        <span>Minimum grade</span>
                        <select value={minGrade} onChange={e => setMinGrade(e.target.value as Grade)}>
                            <option value='B'>B and above</option>
                            <option value='A'>A and above</option>
                            <option value='A+'>A+ only</option>
                        </select>
                    </label>
                    <label className='vip-field'>
                        <span>Markets</span>
                        <select value={groupFilter} onChange={e => setGroupFilter(e.target.value)}>
                            {GROUPS.map(g => (
                                <option key={g} value={g}>
                                    {g}
                                </option>
                            ))}
                        </select>
                    </label>
                    {onTrade && (
                        <>
                            <label className='vip-field vip-field--small'>
                                <span>Stake</span>
                                <input
                                    type='number'
                                    min={0.35}
                                    step={0.01}
                                    value={stake}
                                    onChange={e => setStake(e.target.value)}
                                />
                            </label>
                            <label className='vip-field vip-field--small'>
                                <span>Ticks</span>
                                <input
                                    type='number'
                                    min={1}
                                    max={10}
                                    value={ticks}
                                    onChange={e => setTicks(e.target.value)}
                                />
                            </label>
                        </>
                    )}
                    <label className='vip-field'>
                        <span>Signal alerts</span>
                        <select value={alertLevel} onChange={e => setAlertLevel(e.target.value as AlertLevel)}>
                            <option value='A+'>A+ signals</option>
                            <option value='A'>A and A+</option>
                            <option value='B'>Every signal</option>
                            <option value='off'>Off</option>
                        </select>
                    </label>
                    <button
                        type='button'
                        className={`vip-sound ${sound ? 'is-on' : ''}`}
                        onClick={toggleSound}
                        aria-pressed={sound}
                    >
                        {sound ? '🔔 Sound on' : '🔕 Sound off'}
                    </button>
                    {typeof Notification !== 'undefined' && (
                        <button
                            type='button'
                            className={`vip-sound ${desktop ? 'is-on' : ''}`}
                            onClick={toggleDesktop}
                            aria-pressed={desktop}
                        >
                            {desktop ? '🖥 Desktop on' : '🖥 Desktop off'}
                        </button>
                    )}
                </div>
            </section>

            <div className='vip-body'>
            <div className='vip-main'>
            {/* ---------------- Signal cards ---------------- */}
            {visible.length ? (
                <section className='vip-grid'>
                    {visible.map(sig => {
                        const gradeCls = sig.grade === 'A+' ? 'ap' : sig.grade.toLowerCase();
                        const since = firstSeenRef.current.get(sig.key) ?? now;
                        return (
                            <article key={sig.key} className={`vip-card grade-${gradeCls}`}>
                                <header className='vip-card__head'>
                                    <span className={`vip-grade grade-${gradeCls}`}>{sig.grade}</span>
                                    <div className='vip-card__title'>
                                        <strong>{sig.market}</strong>
                                        <span>{KIND_LABEL[sig.cand.kind]}</span>
                                    </div>
                                    <span className='vip-card__age'>Active {fmtAge(now - since)}</span>
                                </header>

                                <div className='vip-card__pick'>
                                    <span className='vip-card__pick-label'>Signal</span>
                                    <strong>{sig.cand.pick}</strong>
                                </div>

                                <div className='vip-meter' aria-label={`Score ${sig.score} out of 99`}>
                                    <div className='vip-meter__head'>
                                        <span>Score</span>
                                        <strong>{sig.score}</strong>
                                    </div>
                                    <div className='vip-meter__track'>
                                        <i style={{ width: `${sig.score}%` }} />
                                    </div>
                                </div>

                                <div className='vip-windows'>
                                    {WINDOWS.map((w, i) => (
                                        <div key={w} className='vip-window'>
                                            <span>{w} ticks</span>
                                            <strong>{sig.shares[i].toFixed(1)}%</strong>
                                            <small>
                                                +{sig.edges[i].toFixed(1)} vs fair {sig.cand.fair}%
                                            </small>
                                        </div>
                                    ))}
                                </div>

                                <div className='vip-recent'>
                                    <span className='vip-recent__label'>Last {sig.recent.length} ticks for this pick</span>
                                    <div className='vip-recent__row'>
                                        {sig.recent.map((r, i) => (
                                            <span key={i} className={`vip-dot ${r.win ? 'is-win' : 'is-loss'}`}>
                                                {r.digit}
                                            </span>
                                        ))}
                                    </div>
                                </div>

                                {onTrade && (
                                    <div className='vip-actions'>
                                        <button
                                            type='button'
                                            className='vip-trade'
                                            onPointerEnter={() => trade(sig, false, true)}
                                            onTouchStart={() => trade(sig, false, true)}
                                            onFocus={() => trade(sig, false, true)}
                                            {...fastPress(() => trade(sig, true))}
                                        >
                                            ⚡ Buy {sig.cand.pick}
                                        </button>
                                        <button type='button' className='vip-setup' onClick={() => trade(sig)}>
                                            Set up
                                        </button>
                                    </div>
                                )}
                            </article>
                        );
                    })}
                </section>
            ) : (
                <section className='vip-empty'>
                    <span className='vip-empty__pulse' aria-hidden='true' />
                    <strong>
                        {liveCount ? 'Scanning…' : errorCount ? 'Reconnecting to markets…' : 'Loading markets…'}
                    </strong>
                    <p>
                        {liveCount
                            ? 'No signal meets your filters right now. New ticks are checked every second.'
                            : errorCount
                              ? `Could not load ${errorCount} of ${MARKETS.length} markets. Retrying every few seconds.`
                              : 'Fetching tick history for all markets.'}
                    </p>
                </section>
            )}

            </div>

            {/* ---------------- Signal log ---------------- */}
            <aside className='vip-side'>
            <section className='vip-log'>
                <div className='vip-log__head'>
                    <h3>Signal log</h3>
                    <span>Checked on the next tick ({HL_TICKS} ticks for Higher / Lower)</span>
                </div>
                {logRef.current.length ? (
                    <div className='vip-log__scroll'>
                        <table>
                            <thead>
                                <tr>
                                    <th>Time</th>
                                    <th>Market</th>
                                    <th>Signal</th>
                                    <th>Grade</th>
                                    <th>Result</th>
                                </tr>
                            </thead>
                            <tbody>
                                {logRef.current.slice(0, 20).map(e => (
                                    <tr key={e.id}>
                                        <td>{new Date(e.time).toLocaleTimeString()}</td>
                                        <td>{e.market}</td>
                                        <td>
                                            <strong>{e.pick}</strong>
                                        </td>
                                        <td>
                                            <span
                                                className={`vip-grade vip-grade--sm grade-${
                                                    e.grade === 'A+' ? 'ap' : e.grade.toLowerCase()
                                                }`}
                                            >
                                                {e.grade}
                                            </span>
                                        </td>
                                        <td>
                                            {e.result === null ? (
                                                <span className='vip-result is-wait'>Waiting</span>
                                            ) : (
                                                <span className={`vip-result is-${e.result}`}>
                                                    {e.result === 'win' ? 'Won' : 'Lost'}
                                                    {e.cand.horizon === 1 && e.cand.kind !== 'risefall'
                                                        ? ` · digit ${e.digit}`
                                                        : ''}
                                                </span>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                ) : (
                    <p className='vip-log__empty'>Signals will be listed here as soon as they appear.</p>
                )}
            </section>
            </aside>
            </div>

            <p className='vip-note'>
                Signals describe how past ticks have leaned. Every tick on these markets is random, so no signal is a
                guarantee; the hit rate above shows how they have actually done.
                {lastScanRef.current ? ` Last scan ${new Date(lastScanRef.current).toLocaleTimeString()}.` : ''}
            </p>
        </div>
    );
};

export default Signals;