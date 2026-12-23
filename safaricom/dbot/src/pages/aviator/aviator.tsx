/* eslint-disable @typescript-eslint/no-explicit-any */
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { DBOT_TABS } from '@/constants/bot-contents';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { tradeOptionToBuy } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { displayNameOf, symbolOf } from '../chart/deriv-public-api';
import { publicFeed } from './aviator-feed';
import { aviatorSound } from './aviator-sound';
import './aviator.scss';

/*
 * Aviator-style accumulator trading.
 *
 * Rounds run continuously off the live accumulator quote: each tick the multiplier grows by the
 * growth rate, and the round "flies away" when the spot leaves the previous tick's barriers -
 * exactly when a real accumulator contract would be knocked out. Pressing Trade buys an
 * accumulator straight away and the flight then follows that contract's real value.
 */

type ApiResponse = Record<string, any>;
type ActiveSymbol = { symbol: string; display_name: string };
type RoundPhase = 'waiting' | 'flying' | 'crashed';
type TradePhase = 'idle' | 'buying' | 'open' | 'selling';

type MyTrade = { id: number; time: number; stake: number; multiplier?: number; payout?: number; won?: boolean };
type Toast = { id: number; kind: 'win' | 'error'; multiplier?: number; amount?: number; text?: string };
type Barriers = { high: number; low: number };

const GROWTH_RATES = [0.01, 0.02, 0.03, 0.04, 0.05];
const QUICK_STAKES = [1, 2, 5, 10];
const MIN_STAKE = 1;
const PROPOSAL_AMOUNT = 10;
const WAIT_MS = 4000;
const CRASH_HOLD_MS = 3000;
const TOAST_MS = 3000;
const WATCHDOG_MS = 4000;
const REQUEST_TIMEOUT_MS = 10000;
const MAX_STRIP = 40;
const MAX_HISTORY = 200;
// Multipliers that get a chime as the flight passes them
const MILESTONES = [2, 5, 10, 20, 50, 100];
// Seed for the glide between ticks until real tick gaps have been measured
const tickMsFor = (s: string) => (s.startsWith('1HZ') ? 1000 : 2000);
const CRYPTO_CURRENCY = /^(BTC|ETH|LTC|USDC|USDT|EUSDT|TUSDT|UST|BCH|XRP)$/i;
// Accumulators are offered on the continuous volatility indices
const ACCU_SYMBOL = /^(R_\d+|1HZ\d+V)$/;
// Every volatility index Deriv offers accumulators on, so the full list shows before the live one loads
const ALL_VOLATILITIES: ActiveSymbol[] = [
    ...[10, 25, 50, 75, 100].map(n => ({ symbol: `R_${n}`, display_name: `Volatility ${n} Index` })),
    ...[10, 15, 25, 30, 50, 75, 90, 100].map(n => ({ symbol: `1HZ${n}V`, display_name: `Volatility ${n} (1s) Index` })),
];
// Standard indices first, then the 1-second ones, each by volatility
const volatilityOrder = (s: string) => (s.startsWith('1HZ') ? 1000 : 0) + (Number(s.replace(/\D/g, '')) || 0);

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

const send = async (request: Record<string, unknown>, ms = REQUEST_TIMEOUT_MS): Promise<ApiResponse> => {
    try {
        const res = (await withTimeout(Promise.resolve().then(() => api_base.api!.send(request)), ms)) as ApiResponse;
        return res ?? { error: { code: 'EmptyResponse', message: 'Empty response' } };
    } catch (e) {
        const err = (e as any)?.error ?? e;
        return { error: { code: err?.code ?? 'Error', message: err?.message ?? 'Request failed' } };
    }
};

const roundAmount = (amount: number, currency: string) =>
    Number(amount.toFixed(CRYPTO_CURRENCY.test(currency) ? 8 : 2));

const fmtX = (m: number) => `${m.toFixed(2)}x`;
// Growth is geometric, so in-between values are interpolated in log space
const lerpLog = (a: number, b: number, t: number) => (a > 0 && b > 0 ? a * Math.pow(b / a, t) : b);
const fmtMoney = (n: number) => n.toFixed(2);
const chipTone = (m: number) => (m >= 10 ? 'pink' : m >= 2 ? 'purple' : 'blue');
const isSold = (c: ApiResponse) => Boolean(Number(c?.is_sold)) || ['sold', 'won', 'lost'].includes(String(c?.status));
const timeOf = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const barriersFrom = (p: ApiResponse): Barriers | null => {
    const details = p.contract_details ?? {};
    const high = Number(details.high_barrier);
    const low = Number(details.low_barrier);
    if (Number.isFinite(high) && Number.isFinite(low)) return { high, low };
    // Fall back to spot ± distance when the quote only carries the distance
    const spot = Number(p.spot);
    const distance = Number(details.barrier_spot_distance);
    if (Number.isFinite(spot) && Number.isFinite(distance)) return { high: spot + distance, low: spot - distance };
    return null;
};

type Signal = {
    symbol: string;
    ratio: number;
    tone: 'good' | 'neutral' | 'caution';
    title: string;
    detail: string;
    rounds: number;
    medianTicks: number;
    targetTicks: number;
    targetX: number;
    chances: Array<{ x: number; ticks: number; chance: number }>;
    marketName: string;
    growthRate: number;
    at: number;
};

const SIGNAL_MIN_ROUNDS = 20;
const SIGNAL_RECENT = 20;
const SIGNAL_TARGET_CHANCE = 0.6;
const SIGNAL_LEVELS = [1.5, 2, 3, 5];

/**
 * Reads the market's real knockout history (ticks each streak lasted at this growth rate).
 * It describes how this market has behaved; it cannot know the next round, since every tick
 * of a synthetic index is independent.
 */
const buildSignal = (
    history: number[],
    g: number,
    maxTicks: number,
    symbol: string,
    marketName: string
): Signal | null => {
    const done = history.slice(0, -1); // last entry is the streak still running
    if (done.length < SIGNAL_MIN_ROUNDS) return null;
    const n = done.length;
    const sorted = [...done].sort((a, b) => a - b);
    const mean = done.reduce((s, v) => s + v, 0) / n;
    const medianTicks = sorted[Math.floor(n / 2)];
    const survival = (ticks: number) => done.filter(s => s >= ticks).length / n;

    const cap = maxTicks > 0 ? maxTicks : 1000;
    let targetTicks = 1;
    while (targetTicks < cap && survival(targetTicks + 1) >= SIGNAL_TARGET_CHANCE) targetTicks++;
    const targetX = Math.max(1.01, Math.pow(1 + g, targetTicks));

    const chances = SIGNAL_LEVELS.map(x => {
        const ticks = Math.ceil(Math.log(x) / Math.log(1 + g));
        return { x, ticks, chance: ticks > cap ? 0 : survival(ticks) };
    });

    const recent = done.slice(-SIGNAL_RECENT);
    const recentMean = recent.reduce((s, v) => s + v, 0) / recent.length;
    const ratio = mean > 0 ? recentMean / mean : 1;

    let tone: Signal['tone'] = 'neutral';
    let title = 'Neutral';
    let detail = `Recent rounds are lasting about as long as usual (${recentMean.toFixed(0)} vs ${mean.toFixed(0)} ticks on average).`;
    if (ratio >= 1.15) {
        tone = 'good';
        title = 'Calm market';
        detail = `Recent rounds are lasting longer than usual (${recentMean.toFixed(0)} vs ${mean.toFixed(0)} ticks on average).`;
    } else if (ratio <= 0.85) {
        tone = 'caution';
        title = 'Choppy market';
        detail = `Recent rounds are knocking out sooner than usual (${recentMean.toFixed(0)} vs ${mean.toFixed(0)} ticks on average). Consider a lower target or growth rate.`;
    }

    return {
        symbol,
        ratio,
        tone,
        title,
        detail,
        rounds: n,
        medianTicks,
        targetTicks,
        targetX,
        chances,
        marketName,
        growthRate: g,
        at: Date.now(),
    };
};

// Calmest markets first: tone, then how much longer recent rounds last than usual, then 2x chance
const TONE_RANK: Record<Signal['tone'], number> = { good: 0, neutral: 1, caution: 2 };
const rankSignals = (a: Signal, b: Signal) =>
    TONE_RANK[a.tone] - TONE_RANK[b.tone] ||
    b.ratio - a.ratio ||
    (b.chances.find(c => c.x === 2)?.chance ?? 0) - (a.chances.find(c => c.x === 2)?.chance ?? 0);

// Side-view propeller plane facing right; the propeller spins via CSS
const Plane = () => (
    <g className='av-plane__bob'>
        <path
            className='av-plane__body'
            d='M14 26c6-6 18-9 34-9h20c6 0 11 3 14 7l3 4-3 4c-3 4-8 7-14 7H44c-14 0-24-4-30-9z'
        />
        <path className='av-plane__wing' d='M40 28l-12 22h10l20-22z' />
        <path className='av-plane__wing' d='M42 24l-8-14h8l14 14z' />
        <path className='av-plane__body' d='M8 14h6l10 12H12z' />
        <path className='av-plane__wing' d='M6 26h16l-2 5H8z' />
        <path className='av-plane__window' d='M58 21h12c3 0 5 2 6 4H58z' />
        <circle className='av-plane__hub' cx='86' cy='28' r='3' />
        <ellipse className='av-plane__prop' cx='87' cy='28' rx='2' ry='14' />
    </g>
);

const Propeller = () => (
    <svg className='av-waiting__prop' viewBox='0 0 40 40' aria-hidden>
        <circle cx='20' cy='20' r='3.5' />
        <path d='M20 17c-2-6-1-13 2-15 2 3 1 10-2 15z' />
        <path d='M20 17c-2-6-1-13 2-15 2 3 1 10-2 15z' transform='rotate(120 20 20)' />
        <path d='M20 17c-2-6-1-13 2-15 2 3 1 10-2 15z' transform='rotate(240 20 20)' />
    </svg>
);

type TAviatorProps = { onLogin?: () => void };

const Aviator: React.FC<TAviatorProps> = observer(({ onLogin }) => {
    const { isAuthorized, authData, connectionStatus } = useApiBase();
    const isApiReady = connectionStatus === CONNECTION_STATUS.OPENED && !!api_base?.api;
    const { transactions, dashboard } = useStore();
    const isTabActive = dashboard.active_tab === DBOT_TABS.AVIATOR;
    // Market data comes from a public socket, so it works whether or not you're logged in
    const [isFeedOpen, setIsFeedOpen] = useState(publicFeed.isOpen);
    useEffect(() => {
        const offStatus = publicFeed.onStatus(setIsFeedOpen);
        const release = publicFeed.acquire();
        setIsFeedOpen(publicFeed.isOpen);
        return () => {
            offStatus();
            release();
        };
    }, []);

    const [symbols, setSymbols] = useState<ActiveSymbol[]>(ALL_VOLATILITIES);
    const [symbol, setSymbol] = useState('1HZ100V');
    const [growthRate, setGrowthRate] = useState(0.03);
    const [stake, setStake] = useState<number | ''>(1);
    const [takeProfitOn, setTakeProfitOn] = useState(false);
    const [takeProfitX, setTakeProfitX] = useState<number | ''>(2);
    const [spot, setSpot] = useState<number | null>(null);
    const [quoteInfo, setQuoteInfo] = useState<{ maxPayout?: number; maxTicks?: number }>({});
    const [ticksStayedIn, setTicksStayedIn] = useState<number[]>([]);
    const [proposalError, setProposalError] = useState('');
    const [round, setRound] = useState<{ id: number; phase: RoundPhase }>({ id: 1, phase: 'waiting' });
    const [points, setPoints] = useState<number[]>([]);
    const [trade, setTrade] = useState<{ phase: TradePhase; contractId: number | null; buyPrice: number; payout: number }>(
        { phase: 'idle', contractId: null, buyPrice: 0, payout: 0 }
    );
    const [myTrades, setMyTrades] = useState<MyTrade[]>([]);
    const [observedRounds, setObservedRounds] = useState<number[]>([]);
    const [toasts, setToasts] = useState<Toast[]>([]);
    const [sideTab, setSideTab] = useState<'mine' | 'rounds'>('mine');
    const [isMuted, setIsMuted] = useState(aviatorSound.muted);
    const [isMusicOn, setIsMusicOn] = useState(aviatorSound.musicOn);
    const [signals, setSignals] = useState<Signal[] | null>(null);
    const [isScanning, setIsScanning] = useState(false);
    const [signalNote, setSignalNote] = useState('');

    const currency =
        (authData as any)?.currency || (api_base.account_info as { currency?: string } | undefined)?.currency || 'USD';
    const stakeValue = stake === '' ? 0 : roundAmount(Number(stake), currency);

    const roundRef = useRef(round);
    const pointsRef = useRef<number[]>([]);
    const growthRef = useRef(growthRate);
    growthRef.current = growthRate;
    const contractIdRef = useRef<number | null>(null);
    const latestBarrierRef = useRef<Barriers | null>(null);
    const prevBarrierRef = useRef<Barriers | null>(null);
    const lastSpotTimeRef = useRef(0);
    const watchdogRef = useRef<ReturnType<typeof setTimeout>>();
    const toastIdRef = useRef(0);

    // Each real tick starts a glide from where the flight is drawn now to that tick, lasting about
    // one tick, so the climb looks continuous but never runs ahead of the market
    const glideRef = useRef({ index: 0, value: 1, fromIndex: 0, fromValue: 1, startedAt: 0, duration: 1 });
    const lastPointAtRef = useRef(0);
    const tickMsRef = useRef(tickMsFor(symbol));
    const milestoneRef = useRef(0);
    const lineRef = useRef<SVGPathElement>(null);
    const areaRef = useRef<SVGPathElement>(null);
    const planeRef = useRef<SVGSVGElement>(null);
    const liveXRef = useRef<HTMLElement>(null);

    const setRoundPhase = useCallback((phase: RoundPhase, nextRound = false) => {
        const next = { id: roundRef.current.id + (nextRound ? 1 : 0), phase };
        roundRef.current = next;
        setRound(next);
    }, []);

    const resetPoints = useCallback((values: number[]) => {
        pointsRef.current = values;
        const start = values[0] ?? 1;
        glideRef.current = { index: 0, value: start, fromIndex: 0, fromValue: start, startedAt: 0, duration: 1 };
        lastPointAtRef.current = 0;
        milestoneRef.current = 0;
        setPoints(values);
    }, []);

    const pushPoint = useCallback((m: number) => {
        const next = [...pointsRef.current, m];
        pointsRef.current = next;
        const now = performance.now();
        const gap = now - lastPointAtRef.current;
        if (lastPointAtRef.current && gap < 4000) {
            tickMsRef.current = tickMsRef.current * 0.6 + Math.min(Math.max(gap, 200), 3000) * 0.4;
        }
        lastPointAtRef.current = now;
        const glide = glideRef.current;
        glideRef.current = {
            ...glide,
            fromIndex: glide.index,
            fromValue: glide.value,
            startedAt: now,
            duration: tickMsRef.current,
        };
        setPoints(next);
    }, []);

    const pushToast = useCallback((toast: Omit<Toast, 'id'>) => {
        const id = ++toastIdRef.current;
        setToasts(prev => [...prev.slice(-2), { ...toast, id }]);
        setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), TOAST_MS);
    }, []);

    const crash = useCallback(() => {
        if (roundRef.current.phase !== 'flying') return;
        clearTimeout(watchdogRef.current);
        watchdogRef.current = undefined;
        const final = pointsRef.current.at(-1) ?? 1;
        setObservedRounds(prev => [final, ...prev].slice(0, MAX_STRIP));
        setRoundPhase('crashed');
    }, [setRoundPhase]);

    const reportContract = useCallback(
        (poc: ApiResponse) => {
            try {
                void transactions.onBotContractEvent(poc as any);
            } catch {
                // Reports are best-effort; the result is already shown here
            }
        },
        [transactions]
    );

    const applyContract = useCallback(
        (poc: ApiResponse) => {
            const id = Number(poc.contract_id);
            if (!id || id !== contractIdRef.current) return;
            const buy = Number(poc.buy_price) || 0;
            const bid = Number(poc.bid_price);

            if (isSold(poc)) {
                contractIdRef.current = null;
                clearTimeout(watchdogRef.current);
                watchdogRef.current = undefined;
                const sell = Number(poc.sell_price ?? bid) || 0;
                const won = poc.status === 'won' || Number(poc.profit) > 0;
                const multiplier = buy > 0 ? sell / buy : 0;
                setTrade({ phase: 'idle', contractId: null, buyPrice: 0, payout: 0 });
                setMyTrades(prev =>
                    prev.map(t => (t.id === id ? { ...t, won, multiplier, payout: won ? sell : 0 } : t))
                );
                reportContract(poc);
                if (won) {
                    pushToast({ kind: 'win', multiplier, amount: sell });
                    aviatorSound.cashout();
                } else {
                    crash();
                }
                return;
            }

            if (buy > 0 && Number.isFinite(bid)) {
                setTrade(prev => (prev.contractId === id ? { ...prev, payout: bid } : prev));
                const m = bid / buy;
                if (roundRef.current.phase === 'flying' && m !== pointsRef.current.at(-1)) pushPoint(m);
            }
        },
        [crash, pushPoint, pushToast, reportContract]
    );
    const applyRef = useRef(applyContract);
    applyRef.current = applyContract;

    // If the quote says the contract is out but its update is late, ask for it directly
    const armWatchdog = useCallback(() => {
        if (watchdogRef.current) return;
        watchdogRef.current = setTimeout(async () => {
            watchdogRef.current = undefined;
            const id = contractIdRef.current;
            if (!id) return;
            const res = await send({ proposal_open_contract: 1, contract_id: id });
            if (res.proposal_open_contract) applyRef.current(res.proposal_open_contract);
        }, WATCHDOG_MS);
    }, []);

    const handleQuote = useCallback(
        (p: ApiResponse) => {
            const details = p.contract_details ?? {};
            const spotNow = Number(p.spot);
            const spotTime = Number(p.spot_time);
            setProposalError('');
            if (Number.isFinite(spotNow)) setSpot(spotNow);
            setQuoteInfo({ maxPayout: Number(details.maximum_payout), maxTicks: Number(details.maximum_ticks) });

            const prev = prevBarrierRef.current;
            latestBarrierRef.current = barriersFrom(p);

            if (spotTime && spotTime <= lastSpotTimeRef.current) return;
            if (spotTime) lastSpotTimeRef.current = spotTime;

            // The first quote carries the whole streak history (last entry = streak in progress);
            // later ones carry only the current streak, which drops back when the market knocks out
            const streak = details.ticks_stayed_in;
            if (Array.isArray(streak) && streak.length) {
                setTicksStayedIn(history => {
                    if (streak.length > 1) return streak.slice(-MAX_HISTORY);
                    const now = Number(streak[0]);
                    const running = history.at(-1);
                    if (running === undefined) return [now];
                    if (now === 0 || now < running) return [...history, now].slice(-MAX_HISTORY);
                    return [...history.slice(0, -1), now];
                });
            }

            if (roundRef.current.phase !== 'flying') return;

            prevBarrierRef.current = latestBarrierRef.current;
            const breached = !!prev && Number.isFinite(spotNow) && (spotNow >= prev.high || spotNow <= prev.low);

            // While your contract is open its real value drives the flight
            if (contractIdRef.current) {
                if (breached) armWatchdog();
                return;
            }
            if (breached) crash();
            else pushPoint((pointsRef.current.at(-1) ?? 1) * (1 + growthRef.current));
        },
        [armWatchdog, crash, pushPoint]
    );
    const quoteRef = useRef(handleQuote);
    quoteRef.current = handleQuote;

    const startFlight = useCallback(() => {
        resetPoints([1]);
        prevBarrierRef.current = latestBarrierRef.current;
        setRoundPhase('flying');
    }, [resetPoints, setRoundPhase]);

    // Round loop: countdown -> flight -> fly-away -> countdown
    useEffect(() => {
        if (round.phase === 'waiting') {
            const timer = setTimeout(startFlight, WAIT_MS);
            return () => clearTimeout(timer);
        }
        if (round.phase === 'crashed') {
            const timer = setTimeout(() => setRoundPhase('waiting', true), CRASH_HOLD_MS);
            return () => clearTimeout(timer);
        }
        return undefined;
    }, [round.id, round.phase, startFlight, setRoundPhase]);

    // A new market or growth rate starts a fresh round
    const firstRender = useRef(true);
    useEffect(() => {
        if (firstRender.current) {
            firstRender.current = false;
            return;
        }
        if (contractIdRef.current) return;
        resetPoints([]);
        tickMsRef.current = tickMsFor(symbol);
        lastSpotTimeRef.current = 0;
        latestBarrierRef.current = null;
        setRoundPhase('waiting', true);
    }, [symbol, growthRate, resetPoints, setRoundPhase]);

    const hasOpenTrade = trade.phase === 'open' || trade.phase === 'selling';

    // Sound follows every round: whoosh on take-off, engine while flying, crash on fly-away.
    // Browsers need a click before audio can start, and it never plays from a hidden tab or window.
    const [soundReady, setSoundReady] = useState(aviatorSound.isUnlocked);
    const enableSound = useCallback(async () => {
        const ok = await aviatorSound.unlock();
        setSoundReady(ok);
    }, []);

    const prevPhaseRef = useRef<RoundPhase>(round.phase);
    useEffect(() => {
        const prev = prevPhaseRef.current;
        prevPhaseRef.current = round.phase;
        if (!isTabActive || document.hidden) return;
        if (round.phase === 'flying' && prev !== 'flying') aviatorSound.takeoff();
        if (round.phase === 'crashed' && prev === 'flying') aviatorSound.crash();
    }, [round.phase, isTabActive]);

    useEffect(() => {
        const audible = round.phase === 'flying' && isTabActive && soundReady;
        const sync = () => {
            if (audible && !document.hidden) {
                aviatorSound.startEngine();
                aviatorSound.setMultiplier(pointsRef.current.at(-1) ?? 1);
            } else {
                aviatorSound.stopEngine();
            }
        };
        sync();
        document.addEventListener('visibilitychange', sync);
        return () => document.removeEventListener('visibilitychange', sync);
    }, [round.phase, isTabActive, soundReady]);

    useEffect(() => {
        aviatorSound.setMultiplier(points.at(-1) ?? 1);
    }, [points]);

    // A beep for each of the last three seconds before take-off
    useEffect(() => {
        if (round.phase !== 'waiting' || !isTabActive) return undefined;
        const timers = [3, 2, 1].map(s =>
            setTimeout(() => {
                if (!document.hidden) aviatorSound.countdown();
            }, WAIT_MS - s * 1000)
        );
        return () => timers.forEach(clearTimeout);
    }, [round.id, round.phase, isTabActive]);

    // Background music runs through every phase while the tab is in view
    useEffect(() => {
        const sync = () => {
            if (isMusicOn && isTabActive && soundReady && !document.hidden) aviatorSound.startMusic();
            else aviatorSound.stopMusic();
        };
        sync();
        document.addEventListener('visibilitychange', sync);
        return () => document.removeEventListener('visibilitychange', sync);
    }, [isMusicOn, isTabActive, soundReady]);

    useEffect(
        () => () => {
            aviatorSound.stopEngine();
            aviatorSound.stopMusic();
            clearTimeout(watchdogRef.current);
        },
        []
    );

    // Ticks land every second or two; between them the flight glides, so the multiplier, curve and
    // plane climb smoothly. Drawn straight to the DOM each frame to keep React out of the 60fps loop.
    // A layout effect so the first frame is in place before the flight is painted.
    useLayoutEffect(() => {
        if (round.phase !== 'flying' || !isTabActive) return undefined;
        const W = 400;
        const H = 220;
        let frame = 0;
        let angle = 0;
        let shown = '';

        const draw = (now: number) => {
            frame = requestAnimationFrame(draw);
            const pts = pointsRef.current;
            if (!pts.length) return;
            const last = pts.length - 1;
            const glide = glideRef.current;
            const f = Math.min(1, Math.max(0, (now - glide.startedAt) / glide.duration));
            glide.index = glide.fromIndex + (last - glide.fromIndex) * f;
            glide.value = lerpLog(glide.fromValue, pts[last], f);
            const { index, value } = glide;
            const whole = Math.min(Math.floor(index), last);

            let top = value;
            for (let i = 0; i <= whole; i++) top = Math.max(top, pts[i]);
            const span = Math.max(index, 14);
            const maxM = Math.max(1.5, top) * 1.15;
            const px = (i: number) => 8 + (i / span) * (W * 0.8);
            const py = (m: number) => H - 8 - ((Math.max(m, 1) - 1) / (maxM - 1)) * (H * 0.72);
            const valueAt = (i: number) => {
                if (i >= whole) return lerpLog(pts[whole], value, index > whole ? (i - whole) / (index - whole) : 1);
                const k = Math.floor(i);
                return lerpLog(pts[k], pts[k + 1], i - k);
            };

            // Several samples per tick so the curve bends smoothly instead of in straight segments
            let line = `M${px(0).toFixed(1)},${py(pts[0]).toFixed(1)}`;
            const samples = Math.ceil(index * 4);
            for (let s = 1; s <= samples; s++) {
                const i = Math.min((s / samples) * index, index);
                line += `L${px(i).toFixed(1)},${py(valueAt(i)).toFixed(1)}`;
            }
            const lx = px(index);
            const ly = py(value);
            lineRef.current?.setAttribute('d', line);
            areaRef.current?.setAttribute('d', `${line} L${lx.toFixed(1)},${H} L8,${H} Z`);

            // The nose follows the curve half a tick back, eased so it doesn't twitch on each tick
            const back = Math.max(0, index - 0.5);
            const slope = (Math.atan2(ly - py(valueAt(back)), lx - px(back)) * 180) / Math.PI;
            angle += (Math.max(-25, Math.min(0, slope * 0.6)) - angle) * 0.15;
            const plane = planeRef.current;
            if (plane) {
                plane.style.left = `${(lx / W) * 100}%`;
                plane.style.top = `${(ly / H) * 100}%`;
                plane.style.transform = `translate(-12%, -88%) rotate(${angle.toFixed(2)}deg)`;
            }

            const text = fmtX(value);
            if (text !== shown && liveXRef.current) {
                liveXRef.current.textContent = text;
                shown = text;
            }

            let reached = milestoneRef.current;
            while (reached < MILESTONES.length && value >= MILESTONES[reached]) reached++;
            if (reached > milestoneRef.current) {
                milestoneRef.current = reached;
                aviatorSound.milestone();
            }
        };

        draw(performance.now());
        return () => cancelAnimationFrame(frame);
    }, [round.phase, isTabActive]);

    // Markets
    useEffect(() => {
        if (!isFeedOpen) return;
        let cancelled = false;
        void (async () => {
            // Always ask the public feed: the app's cached list can be partial
            const res = await publicFeed.send({ active_symbols: 'brief' });
            if (cancelled) return;
            const list: Array<Record<string, unknown>> = res.active_symbols ?? [];
            // The public API names markets `underlying_symbol`; the legacy list uses `symbol`
            const live = list
                .filter(item => ACCU_SYMBOL.test(symbolOf(item)))
                .map(item => ({ symbol: symbolOf(item), display_name: displayNameOf(item) }));
            if (!live.length) return;
            // Keep the known ones and add any new volatility index Deriv lists
            const merged = new Map(ALL_VOLATILITIES.map(s => [s.symbol, s]));
            live.forEach(s => merged.set(s.symbol, s));
            const all = [...merged.values()].sort((a, b) => volatilityOrder(a.symbol) - volatilityOrder(b.symbol));
            setSymbols(all);
        })();
        return () => {
            cancelled = true;
        };
    }, [isFeedOpen]);

    // Live accumulator quote drives the rounds
    useEffect(() => {
        if (!isFeedOpen || !symbol) return;
        let cancelled = false;
        let streamId: string | null = null;

        const offMessage = publicFeed.onMessage((data: ApiResponse) => {
            if (cancelled || data?.msg_type !== 'proposal' || !data.proposal) return;
            const id = data.subscription?.id;
            const echo = data.echo_req ?? {};
            if (streamId ? id !== streamId : echo.underlying_symbol !== symbol || echo.contract_type !== 'ACCU') return;
            quoteRef.current(data.proposal);
        });

        void (async () => {
            const res = await publicFeed.send({
                proposal: 1,
                subscribe: 1,
                amount: PROPOSAL_AMOUNT,
                basis: 'stake',
                contract_type: 'ACCU',
                currency,
                underlying_symbol: symbol,
                growth_rate: growthRate,
            });
            const id = res.subscription?.id as string | undefined;
            if (cancelled) {
                if (id) void publicFeed.send({ forget: id });
                return;
            }
            if (res.error) {
                // A dropped connection resubscribes by itself when the feed reopens
                if (res.error.code !== 'Disconnected' && res.error.code !== 'NotConnected') {
                    setProposalError(res.error.message || 'Accumulators are unavailable for this market.');
                }
                return;
            }
            if (id) streamId = id;
            if (res.proposal) quoteRef.current(res.proposal);
        })();

        return () => {
            cancelled = true;
            offMessage();
            if (streamId) void publicFeed.send({ forget: streamId });
        };
    }, [isFeedOpen, symbol, growthRate, currency]);

    // Contract updates for your open trade
    useEffect(() => {
        if (!isApiReady) return;
        const sub = api_base.api.onMessage?.().subscribe(({ data }: { data: ApiResponse }) => {
            if (data?.msg_type === 'proposal_open_contract' && data.proposal_open_contract) {
                applyRef.current(data.proposal_open_contract);
            }
        });
        return () => sub?.unsubscribe?.();
    }, [isApiReady]);

    const onTrade = async () => {
        void enableSound();
        if (!isAuthorized) {
            pushToast({ kind: 'error', text: 'Log in to trade.' });
            return;
        }
        if (!isApiReady) {
            pushToast({ kind: 'error', text: 'Connecting to the server, try again in a moment.' });
            return;
        }
        if (stakeValue < MIN_STAKE) {
            pushToast({ kind: 'error', text: `Minimum stake is ${fmtMoney(MIN_STAKE)} ${currency}.` });
            return;
        }
        const x = Number(takeProfitX);
        if (takeProfitOn && !(x > 1)) {
            pushToast({ kind: 'error', text: 'Auto cash out must be above 1.00x.' });
            return;
        }

        aviatorSound.bet();
        setTrade({ phase: 'buying', contractId: null, buyPrice: 0, payout: 0 });
        const take_profit = takeProfitOn ? roundAmount(stakeValue * (x - 1), currency) : 0;
        // The shared helper sends `symbol` or `underlying_symbol` to suit the session's API version
        const res = await send(
            tradeOptionToBuy('ACCU', {
                amount: stakeValue,
                basis: 'stake',
                currency,
                symbol,
                growth_rate: growthRate,
                ...(take_profit > 0 ? { limit_order: { take_profit } } : {}),
            })
        );

        if (res.error || !res.buy?.contract_id) {
            setTrade({ phase: 'idle', contractId: null, buyPrice: 0, payout: 0 });
            pushToast({ kind: 'error', text: res.error?.message || 'Trade failed. Please try again.' });
            return;
        }

        const id = Number(res.buy.contract_id);
        const buyPrice = Number(res.buy.buy_price) || stakeValue;
        contractIdRef.current = id;
        setTrade({ phase: 'open', contractId: id, buyPrice, payout: buyPrice });
        setMyTrades(prev => [{ id, time: Date.now(), stake: buyPrice }, ...prev].slice(0, 50));

        // Your trade takes off now: the flight restarts at 1.00x and follows the contract
        resetPoints([1]);
        prevBarrierRef.current = latestBarrierRef.current;
        if (roundRef.current.phase !== 'flying') setRoundPhase('flying', roundRef.current.phase === 'crashed');
        // Already flying means no phase change, so play the take-off for the restart here
        else aviatorSound.takeoff();

        const poc = await send({ proposal_open_contract: 1, contract_id: id, subscribe: 1 });
        if (poc.proposal_open_contract) {
            applyRef.current(poc.proposal_open_contract);
            reportContract(poc.proposal_open_contract);
        }
    };

    const onCashOut = async () => {
        const id = trade.contractId;
        if (!id || trade.phase !== 'open') return;
        setTrade(prev => ({ ...prev, phase: 'selling' }));
        const res = await send({ sell: id, price: 0 });
        if (res.error) {
            pushToast({ kind: 'error', text: res.error.message || 'Cash out failed.' });
            if (contractIdRef.current === id) setTrade(prev => ({ ...prev, phase: 'open' }));
        }
        const latest = await send({ proposal_open_contract: 1, contract_id: id });
        if (latest.proposal_open_contract) applyRef.current(latest.proposal_open_contract);
    };

    // Scan every volatility index at the chosen growth rate: one quote each carries its round history
    const onGetSignal = async () => {
        if (isScanning) return;
        if (!publicFeed.isOpen) {
            setSignalNote('Still connecting to the live market. Try again in a moment.');
            return;
        }
        setIsScanning(true);
        setSignalNote('');
        const g = growthRate;
        const results = await Promise.all(
            symbols.map(async s => {
                const res = await publicFeed.send({
                    proposal: 1,
                    amount: PROPOSAL_AMOUNT,
                    basis: 'stake',
                    contract_type: 'ACCU',
                    currency,
                    underlying_symbol: s.symbol,
                    growth_rate: g,
                });
                const details = res.proposal?.contract_details;
                if (res.error || !Array.isArray(details?.ticks_stayed_in)) return null;
                return buildSignal(
                    details.ticks_stayed_in.map(Number),
                    g,
                    Number(details.maximum_ticks) || 0,
                    s.symbol,
                    s.display_name
                );
            })
        );
        const ranked = results.filter((r): r is Signal => !!r).sort(rankSignals);
        setSignals(ranked.length ? ranked : null);
        setSignalNote(ranked.length ? '' : 'Could not read round history right now. Please try again.');
        setIsScanning(false);
    };

    const pickSignal = (s: Signal) => {
        if (settingsLocked) return;
        setSymbol(s.symbol);
        setTakeProfitOn(true);
        setTakeProfitX(Number(s.targetX.toFixed(2)));
    };

    // Signals are worked out for one growth rate
    useEffect(() => {
        setSignals(null);
        setSignalNote('');
    }, [growthRate]);

    const toggleMute = () => {
        void enableSound();
        aviatorSound.setMuted(!isMuted);
        setIsMuted(!isMuted);
    };

    const toggleMusic = () => {
        void enableSound();
        aviatorSound.setMusicOn(!isMusicOn);
        setIsMusicOn(!isMusicOn);
    };

    const current = points.at(-1) ?? 1;
    const tickCount = Math.max(points.length - 1, 0);
    const profit = hasOpenTrade ? trade.payout - trade.buyPrice : 0;
    const settingsLocked = trade.phase !== 'idle';

    const seedRounds = useMemo(
        () =>
            ticksStayedIn
                .slice(0, -1) // the last entry is the streak still in progress
                .reverse()
                .map(n => Math.pow(1 + growthRate, n)),
        [ticksStayedIn, growthRate]
    );
    const strip = [...observedRounds, ...seedRounds].slice(0, MAX_STRIP);
    const marketName = symbols.find(s => s.symbol === symbol)?.display_name ?? symbol;

    let action: React.ReactNode;
    if (trade.phase === 'open' || trade.phase === 'selling') {
        action = (
            <button
                type='button'
                className='av-trade__action av-trade__action--cashout'
                onClick={onCashOut}
                disabled={trade.phase === 'selling'}
            >
                <span>{trade.phase === 'selling' ? 'Cashing out…' : 'Cash Out'}</span>
                <strong>
                    {fmtMoney(trade.payout)} <small>{currency}</small>
                </strong>
            </button>
        );
    } else {
        action = (
            <button
                type='button'
                className='av-trade__action av-trade__action--trade'
                onClick={onTrade}
                disabled={trade.phase === 'buying' || !!proposalError}
            >
                <span>{trade.phase === 'buying' ? 'Placing trade…' : 'Trade'}</span>
                <strong>
                    {fmtMoney(stakeValue)} <small>{currency}</small>
                </strong>
            </button>
        );
    }

    return (
        <div className='aviator' onPointerDown={() => void enableSound()}>
            {/* .aviator is the size container; the grid inside reacts to the space the tab really gets */}
            <div className='aviator__layout'>
            <header className='av-header'>
                <span className='av-header__brand'>Aviator</span>
                <span className='av-header__sub'>Accumulators</span>
                <div className='av-header__right'>
                    {!isAuthorized && onLogin && (
                        <button type='button' className='av-header__login' onClick={onLogin}>
                            Log in
                        </button>
                    )}
                    <button
                        type='button'
                        className='av-header__icon'
                        onClick={toggleMusic}
                        aria-label={isMusicOn ? 'Turn music off' : 'Turn music on'}
                        title={isMusicOn ? 'Music on' : 'Music off'}
                    >
                        <svg viewBox='0 0 24 24' width='18' height='18' aria-hidden>
                            <path fill='currentColor' d='M12 3v10.55A4 4 0 1 0 14 17V7h4V3z' />
                            {!isMusicOn && <path stroke='currentColor' strokeWidth='2' d='M4 4l16 16' />}
                        </svg>
                    </button>
                    <button
                        type='button'
                        className='av-header__icon'
                        onClick={toggleMute}
                        aria-label={isMuted ? 'Turn sound on' : 'Turn sound off'}
                        title={isMuted ? 'Sound off' : 'Sound on'}
                    >
                        <svg viewBox='0 0 24 24' width='18' height='18' aria-hidden>
                            <path fill='currentColor' d='M4 9h4l5-4v14l-5-4H4z' />
                            {isMuted ? (
                                <path
                                    fill='currentColor'
                                    d='M16 9.4l1.4-1.4 2.1 2.1 2.1-2.1 1.4 1.4-2.1 2.1 2.1 2.1-1.4 1.4-2.1-2.1-2.1 2.1-1.4-1.4 2.1-2.1z'
                                />
                            ) : (
                                <path
                                    fill='currentColor'
                                    d='M16 8.5a5 5 0 0 1 0 7l-1.2-1.2a3.3 3.3 0 0 0 0-4.6zM18.5 6a8.5 8.5 0 0 1 0 12l-1.2-1.2a6.8 6.8 0 0 0 0-9.6z'
                                />
                            )}
                        </svg>
                    </button>
                </div>
            </header>

            <aside className='av-side'>
                <div className='av-side__tabs'>
                    <button
                        type='button'
                        className={sideTab === 'mine' ? 'is-active' : ''}
                        onClick={() => setSideTab('mine')}
                    >
                        My Trades
                    </button>
                    <button
                        type='button'
                        className={sideTab === 'rounds' ? 'is-active' : ''}
                        onClick={() => setSideTab('rounds')}
                    >
                        Previous rounds
                    </button>
                </div>
                {sideTab === 'mine' ? (
                    <div className='av-table'>
                        <div className='av-table__head'>
                            <span>Time</span>
                            <span>Stake</span>
                            <span>X</span>
                            <span>Payout</span>
                        </div>
                        {myTrades.length ? (
                            myTrades.map(t => (
                                <div
                                    key={t.id}
                                    className={`av-table__row${t.won ? ' is-won' : ''}${t.won === false ? ' is-lost' : ''}`}
                                >
                                    <span>{timeOf(t.time)}</span>
                                    <span>{fmtMoney(t.stake)}</span>
                                    <span>
                                        {t.won ? (
                                            <em className={`av-chip av-chip--${chipTone(t.multiplier ?? 1)}`}>
                                                {fmtX(t.multiplier ?? 1)}
                                            </em>
                                        ) : t.won === false ? (
                                            '—'
                                        ) : (
                                            '…'
                                        )}
                                    </span>
                                    <span>{t.won ? fmtMoney(t.payout ?? 0) : t.won === false ? '0.00' : ''}</span>
                                </div>
                            ))
                        ) : (
                            <p className='av-table__empty'>
                                {isAuthorized ? 'Your trades will appear here.' : 'Log in to trade. You can watch live rounds now.'}
                            </p>
                        )}
                    </div>
                ) : (
                    <div className='av-side__rounds'>
                        {strip.length ? (
                            strip.map((m, i) => (
                                <span key={i} className={`av-chip av-chip--${chipTone(m)}`}>
                                    {fmtX(m)}
                                </span>
                            ))
                        ) : (
                            <p className='av-table__empty'>Loading…</p>
                        )}
                    </div>
                )}
            </aside>

            <main className='av-main'>
                <div className='av-strip' aria-label='Previous rounds'>
                    {strip.map((m, i) => (
                        <span key={i} className={`av-chip av-chip--${chipTone(m)}`}>
                            {fmtX(m)}
                        </span>
                    ))}
                </div>

                <div className={`av-scene av-scene--${round.phase}`}>
                    <div className='av-scene__axis-x' />
                    <div className='av-scene__axis-y' />
                    <svg className='av-scene__svg' viewBox='0 0 400 220' preserveAspectRatio='none' aria-hidden>
                        <defs>
                            <linearGradient id='av-area' x1='0' y1='0' x2='0' y2='1'>
                                <stop offset='0%' stopColor='#e50539' stopOpacity='0.6' />
                                <stop offset='100%' stopColor='#e50539' stopOpacity='0.08' />
                            </linearGradient>
                        </defs>
                        {round.phase === 'flying' && (
                            <>
                                <path ref={areaRef} fill='url(#av-area)' />
                                <path
                                    ref={lineRef}
                                    fill='none'
                                    stroke='#e50539'
                                    strokeWidth='3'
                                    vectorEffect='non-scaling-stroke'
                                />
                            </>
                        )}
                    </svg>
                    {/* Positioned every frame by the flight loop; the crash fly-away is a CSS animation */}
                    {points.length > 0 && round.phase !== 'waiting' && (
                        <svg ref={planeRef} className='av-plane' viewBox='0 0 92 56' aria-hidden>
                            <Plane />
                        </svg>
                    )}

                    <div className='av-scene__center'>
                        {round.phase === 'waiting' && (
                            <div className='av-waiting' key={round.id}>
                                <Propeller />
                                <span>Waiting for next round</span>
                                <div className='av-waiting__bar'>
                                    <i style={{ animationDuration: `${WAIT_MS}ms` }} />
                                </div>
                            </div>
                        )}
                        {round.phase === 'flying' && (
                            <>
                                {/* Text is written by the flight loop as the multiplier glides */}
                                <strong className='av-x' ref={liveXRef} />
                                <span className='av-growth'>
                                    +{Math.round(growthRate * 100)}% per tick · tick {tickCount}
                                </span>
                                {hasOpenTrade && (
                                    <span className={`av-live${profit >= 0 ? '' : ' is-down'}`}>
                                        Payout {fmtMoney(trade.payout)} {currency} · Profit {profit >= 0 ? '+' : ''}
                                        {fmtMoney(profit)}
                                    </span>
                                )}
                            </>
                        )}
                        {round.phase === 'crashed' && (
                            <>
                                <span className='av-flew'>Flew away!</span>
                                <strong className='av-x av-x--crashed'>{fmtX(current)}</strong>
                            </>
                        )}
                    </div>

                    <div className='av-toasts'>
                        {toasts.map(t =>
                            t.kind === 'win' ? (
                                <div key={t.id} className='av-toast av-toast--win'>
                                    <div>
                                        <small>You have cashed out!</small>
                                        <strong>{fmtX(t.multiplier ?? 1)}</strong>
                                    </div>
                                    <div className='av-toast__win'>
                                        <small>Win, {currency}</small>
                                        <strong>{fmtMoney(t.amount ?? 0)}</strong>
                                    </div>
                                </div>
                            ) : (
                                <div key={t.id} className='av-toast av-toast--error'>
                                    {t.text}
                                </div>
                            )
                        )}
                    </div>

                    {!soundReady && !isMuted && (
                        <button type='button' className='av-scene__sound' onClick={() => void enableSound()}>
                            <svg viewBox='0 0 24 24' width='16' height='16' aria-hidden>
                                <path fill='currentColor' d='M4 9h4l5-4v14l-5-4H4z' />
                                <path
                                    fill='currentColor'
                                    d='M16 8.5a5 5 0 0 1 0 7l-1.2-1.2a3.3 3.3 0 0 0 0-4.6zM18.5 6a8.5 8.5 0 0 1 0 12l-1.2-1.2a6.8 6.8 0 0 0 0-9.6z'
                                />
                            </svg>
                            Tap for sound
                        </button>
                    )}

                    <span className='av-scene__market'>
                        {marketName}
                        {spot !== null && <b>{spot}</b>}
                    </span>
                    {!isFeedOpen ? (
                        <span className='av-scene__error'>Connecting to live market…</span>
                    ) : (
                        proposalError && <span className='av-scene__error'>{proposalError}</span>
                    )}
                </div>

                <section className={`av-trade av-trade--${trade.phase}`} aria-label='Trade accumulators'>
                    <div className='av-trade__settings'>
                        <label className='av-field'>
                            <span>Volatility index</span>
                            <select
                                value={symbol}
                                onChange={e => setSymbol(e.target.value)}
                                disabled={settingsLocked}
                            >
                                {[
                                    { label: 'Volatility indices', items: symbols.filter(s => !s.symbol.startsWith('1HZ')) },
                                    { label: 'Volatility (1s) indices', items: symbols.filter(s => s.symbol.startsWith('1HZ')) },
                                ].map(group => (
                                    <optgroup key={group.label} label={group.label}>
                                        {group.items.map(s => (
                                            <option key={s.symbol} value={s.symbol}>
                                                {s.display_name}
                                            </option>
                                        ))}
                                    </optgroup>
                                ))}
                            </select>
                        </label>
                        <div className='av-field'>
                            <span>Growth rate</span>
                            <div className='av-rates' role='radiogroup' aria-label='Growth rate'>
                                {GROWTH_RATES.map(r => (
                                    <button
                                        key={r}
                                        type='button'
                                        role='radio'
                                        aria-checked={r === growthRate}
                                        className={r === growthRate ? 'is-active' : ''}
                                        onClick={() => setGrowthRate(r)}
                                        disabled={settingsLocked}
                                    >
                                        {Math.round(r * 100)}%
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>

                    <div className='av-trade__row'>
                        <div className='av-trade__controls'>
                            <span className='av-trade__label'>Stake ({currency})</span>
                            <div className='av-trade__stake'>
                                <button
                                    type='button'
                                    onClick={() => setStake(Math.max(MIN_STAKE, roundAmount(stakeValue - 1, currency)))}
                                    disabled={settingsLocked}
                                    aria-label='Decrease stake'
                                >
                                    −
                                </button>
                                <input
                                    type='number'
                                    inputMode='decimal'
                                    min={MIN_STAKE}
                                    step='0.5'
                                    value={stake}
                                    onChange={e => setStake(e.target.value === '' ? '' : Number(e.target.value))}
                                    disabled={settingsLocked}
                                    aria-label='Stake'
                                />
                                <button
                                    type='button'
                                    onClick={() => setStake(roundAmount(stakeValue + 1, currency))}
                                    disabled={settingsLocked}
                                    aria-label='Increase stake'
                                >
                                    +
                                </button>
                            </div>
                            <div className='av-trade__quick'>
                                {QUICK_STAKES.map(v => (
                                    <button key={v} type='button' onClick={() => setStake(v)} disabled={settingsLocked}>
                                        {fmtMoney(v)}
                                    </button>
                                ))}
                            </div>
                        </div>
                        {action}
                    </div>

                    <div className='av-trade__footer'>
                        <div className='av-trade__auto'>
                            <label className='av-switch'>
                                <span>Auto cash out</span>
                                <input
                                    type='checkbox'
                                    checked={takeProfitOn}
                                    onChange={e => setTakeProfitOn(e.target.checked)}
                                    disabled={settingsLocked}
                                />
                                <i />
                            </label>
                            <div className='av-trade__x'>
                                <input
                                    type='number'
                                    min='1.01'
                                    step='0.1'
                                    value={takeProfitX}
                                    onChange={e => setTakeProfitX(e.target.value === '' ? '' : Number(e.target.value))}
                                    disabled={settingsLocked || !takeProfitOn}
                                    aria-label='Auto cash out multiplier'
                                />
                                <span>x</span>
                            </div>
                        </div>
                        <dl className='av-trade__facts'>
                            <div>
                                <dt>Growth</dt>
                                <dd>{Math.round(growthRate * 100)}% / tick</dd>
                            </div>
                            <div>
                                <dt>Max ticks</dt>
                                <dd>{quoteInfo.maxTicks || '—'}</dd>
                            </div>
                            <div>
                                <dt>Max payout</dt>
                                <dd>{quoteInfo.maxPayout ? `${quoteInfo.maxPayout} ${currency}` : '—'}</dd>
                            </div>
                        </dl>
                    </div>
                </section>

                <section className='av-signal' aria-label='Prediction and signal'>
                    <button
                        type='button'
                        className='av-signal__button'
                        onClick={() => void onGetSignal()}
                        disabled={isScanning}
                    >
                        <svg viewBox='0 0 24 24' width='20' height='20' aria-hidden>
                            <path
                                fill='currentColor'
                                d='M3 17h2v4H3zm4-4h2v8H7zm4-4h2v12h-2zm4 3h2v9h-2zm4-7h2v16h-2z'
                            />
                        </svg>
                        {isScanning
                            ? `Analysing ${symbols.length} volatilities…`
                            : signals
                              ? 'Refresh prediction & signal'
                              : `Get prediction & signal · all ${symbols.length} volatilities`}
                    </button>

                    {signalNote && <p className='av-signal__note'>{signalNote}</p>}

                    {signals && signals[0] && (
                        <>
                            <div className={`av-signal__card av-signal__card--${signals[0].tone}`}>
                                <span className='av-signal__badge'>Best right now</span>
                                <div className='av-signal__head'>
                                    <span className='av-signal__dot' />
                                    <div>
                                        <strong>
                                            {signals[0].marketName} · {signals[0].title}
                                        </strong>
                                        <small>
                                            {Math.round(signals[0].growthRate * 100)}% growth · analysed{' '}
                                            {timeOf(signals[0].at)}
                                        </small>
                                    </div>
                                </div>
                                <p className='av-signal__detail'>{signals[0].detail}</p>

                                <div className='av-signal__target'>
                                    <div>
                                        <small>Suggested auto cash out</small>
                                        <strong>{fmtX(signals[0].targetX)}</strong>
                                        <small>
                                            {signals[0].targetTicks} ticks · reached in{' '}
                                            {Math.round(SIGNAL_TARGET_CHANCE * 100)}%+ of past rounds
                                        </small>
                                    </div>
                                    <button
                                        type='button'
                                        onClick={() => pickSignal(signals[0])}
                                        disabled={settingsLocked}
                                    >
                                        Use
                                    </button>
                                </div>

                                <div className='av-signal__chances'>
                                    {signals[0].chances.map(c => (
                                        <div key={c.x}>
                                            <span>{fmtX(c.x)}</span>
                                            <div className='av-signal__bar'>
                                                <i style={{ width: `${Math.round(c.chance * 100)}%` }} />
                                            </div>
                                            <b>{Math.round(c.chance * 100)}%</b>
                                        </div>
                                    ))}
                                </div>
                            </div>

                            <div className='av-signal__list'>
                                <div className='av-signal__list-head'>
                                    <span>Volatility</span>
                                    <span>Signal</span>
                                    <span>Target</span>
                                    <span>Hits 2x</span>
                                    <span />
                                </div>
                                {signals.map(s => (
                                    <div
                                        key={s.symbol}
                                        className={`av-signal__row av-signal__row--${s.tone}${
                                            s.symbol === symbol ? ' is-current' : ''
                                        }`}
                                    >
                                        <span className='av-signal__name'>{s.marketName}</span>
                                        <span className='av-signal__tone'>
                                            <i />
                                            {s.title}
                                        </span>
                                        <span>{fmtX(s.targetX)}</span>
                                        <span>{Math.round((s.chances.find(c => c.x === 2)?.chance ?? 0) * 100)}%</span>
                                        <button
                                            type='button'
                                            onClick={() => pickSignal(s)}
                                            disabled={settingsLocked}
                                            aria-label={`Use ${s.marketName} with ${fmtX(s.targetX)} auto cash out`}
                                        >
                                            {s.symbol === symbol ? 'Selected' : 'Use'}
                                        </button>
                                    </div>
                                ))}
                            </div>

                            <p className='av-signal__disclaimer'>
                                Ranked from each market's last ~200 rounds at {Math.round(growthRate * 100)}% growth.
                                "Use" switches to that volatility and sets its auto cash out. Past rounds don't predict
                                the next one: every tick is independent, so treat this as a guide, not a guarantee.
                            </p>
                        </>
                    )}
                </section>
            </main>
            </div>
        </div>
    );
});

export default Aviator;
