import React, { useEffect, useMemo, useRef, useState } from 'react';
import { displayNameOf, getPublicApi, symbolOf } from '../chart/deriv-public-api';
import './dual-edge.scss';

type TMarket = { symbol: string; name: string; decimals: number | null };
type TSide = 'A' | 'B' | 'N'; // N = neither side (equal digit / unchanged price)

const TICK_WINDOWS = [100, 500, 1000];
const RECENT = 50;
const TAIL = 30;
const STRIP = 20;
const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

// active_symbols gives pip_size as a fraction (0.01); ticks_history gives a decimal count (2)
const pipToDecimals = (pip: unknown): number | null => {
    const n = Number(pip);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n >= 1) return Math.round(n);
    return Math.max(0, Math.round(-Math.log10(n)));
};

// Uses the market's decimal places so 1234.50 gives 0, not 5
const lastDigitOf = (price: number, decimals: number | null): number | null => {
    if (!Number.isFinite(price)) return null;
    const text = decimals !== null ? price.toFixed(decimals) : String(price);
    const d = parseInt(text[text.length - 1], 10);
    return Number.isNaN(d) ? null : d;
};

const FALLBACK_MARKETS: TMarket[] = [10, 25, 50, 75, 100].flatMap(n => [
    { symbol: `R_${n}`, name: `Volatility ${n} Index`, decimals: null },
    { symbol: `1HZ${n}V`, name: `Volatility ${n} (1s) Index`, decimals: null },
]);

// Short beep for streak alerts; silently does nothing where Web Audio is unavailable
const beep = () => {
    try {
        const Ctx = window.AudioContext || (window as any).webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.15, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.25);
        osc.onended = () => ctx.close();
    } catch {
        // ignore
    }
};

type TPairStats = {
    total: number;
    a: number;
    b: number;
    n: number;
    recentA: number;
    recentB: number;
    recentTotal: number;
    streakSide: TSide | null;
    streak: number;
    longestA: number;
    longestB: number;
    tail: TSide[];
};

const summarize = (sides: TSide[]): TPairStats => {
    const count = (list: TSide[], side: TSide) => list.reduce((acc, s) => acc + (s === side ? 1 : 0), 0);
    const recent = sides.slice(-RECENT);

    let streakSide: TSide | null = null;
    let streak = 0;
    for (let i = sides.length - 1; i >= 0; i -= 1) {
        if (streakSide === null) streakSide = sides[i];
        if (sides[i] !== streakSide) break;
        streak += 1;
    }

    let longestA = 0;
    let longestB = 0;
    let run = 0;
    sides.forEach((s, i) => {
        run = i > 0 && sides[i - 1] === s ? run + 1 : 1;
        if (s === 'A') longestA = Math.max(longestA, run);
        if (s === 'B') longestB = Math.max(longestB, run);
    });

    return {
        total: sides.length,
        a: count(sides, 'A'),
        b: count(sides, 'B'),
        n: count(sides, 'N'),
        recentA: count(recent, 'A'),
        recentB: count(recent, 'B'),
        recentTotal: recent.length,
        streakSide,
        streak,
        longestA,
        longestB,
        tail: sides.slice(-TAIL),
    };
};

const pct = (part: number, total: number) => (total ? (100 * part) / total : 0);
const fmtPct = (part: number, total: number) => `${pct(part, total).toFixed(1)}%`;

type TPairCardProps = {
    title: string;
    labelA: string;
    labelB: string;
    labelN?: string;
    stats: TPairStats | null;
    alertAt: number;
    soundOn: boolean;
    children?: React.ReactNode;
};

const PairCard = ({ title, labelA, labelB, labelN, stats, alertAt, soundOn, children }: TPairCardProps) => {
    const aPct = stats ? pct(stats.a, stats.total) : 0;
    const bPct = stats ? pct(stats.b, stats.total) : 0;
    const leader = stats && stats.a !== stats.b ? (stats.a > stats.b ? 'A' : 'B') : null;
    const streakLabel =
        stats?.streakSide === 'A' ? labelA : stats?.streakSide === 'B' ? labelB : labelN || 'Neither';
    const alerting = !!stats && alertAt > 0 && stats.streakSide !== 'N' && stats.streak >= alertAt;

    // Beep once when a streak first reaches the alert length
    const firedRef = useRef(false);
    useEffect(() => {
        if (!alerting) {
            firedRef.current = false;
            return;
        }
        if (!firedRef.current) {
            firedRef.current = true;
            if (soundOn) beep();
        }
    }, [alerting, soundOn]);

    return (
        <section className={`dual-edge__pair${alerting ? ' dual-edge__pair--alert' : ''}`}>
            <header className='dual-edge__pair-head'>
                <div className='dual-edge__pair-title'>
                    <h3>{title}</h3>
                    {alerting && (
                        <span className='dual-edge__badge'>
                            {stats?.streak} × {streakLabel}
                        </span>
                    )}
                </div>
                {children}
            </header>

            <div className='dual-edge__sides'>
                <div className={`dual-edge__side dual-edge__side--a${leader === 'A' ? ' dual-edge__side--lead' : ''}`}>
                    <span className='dual-edge__side-label'>{labelA}</span>
                    <strong className='dual-edge__side-pct'>{stats ? fmtPct(stats.a, stats.total) : '—'}</strong>
                    <span className='dual-edge__side-sub'>
                        Last {stats?.recentTotal ?? 0}: {stats ? fmtPct(stats.recentA, stats.recentTotal) : '—'}
                    </span>
                    <span className='dual-edge__side-sub'>Longest run: {stats ? stats.longestA : '—'}</span>
                </div>
                <div className={`dual-edge__side dual-edge__side--b${leader === 'B' ? ' dual-edge__side--lead' : ''}`}>
                    <span className='dual-edge__side-label'>{labelB}</span>
                    <strong className='dual-edge__side-pct'>{stats ? fmtPct(stats.b, stats.total) : '—'}</strong>
                    <span className='dual-edge__side-sub'>
                        Last {stats?.recentTotal ?? 0}: {stats ? fmtPct(stats.recentB, stats.recentTotal) : '—'}
                    </span>
                    <span className='dual-edge__side-sub'>Longest run: {stats ? stats.longestB : '—'}</span>
                </div>
            </div>

            <div className='dual-edge__split' aria-hidden='true'>
                <div className='dual-edge__split-a' style={{ width: `${aPct}%` }} />
                <div className='dual-edge__split-n' style={{ width: `${Math.max(0, 100 - aPct - bPct)}%` }} />
                <div className='dual-edge__split-b' style={{ width: `${bPct}%` }} />
            </div>

            <div className='dual-edge__meta'>
                <span>
                    Streak: <strong>{stats && stats.streak ? `${stats.streak} × ${streakLabel}` : '—'}</strong>
                </span>
                {labelN && stats ? (
                    <span>
                        {labelN}: <strong>{fmtPct(stats.n, stats.total)}</strong>
                    </span>
                ) : null}
            </div>

            <div className='dual-edge__tail'>
                {(stats?.tail ?? []).map((side, i) => (
                    <span
                        key={i}
                        className={`dual-edge__dot dual-edge__dot--${side.toLowerCase()}`}
                        title={side === 'A' ? labelA : side === 'B' ? labelB : labelN || 'Neither'}
                    />
                ))}
            </div>
        </section>
    );
};

const DigitPicker = ({ value, onChange }: { value: number; onChange: (d: number) => void }) => (
    <div className='dual-edge__barrier'>
        {DIGITS.map(d => (
            <button key={d} type='button' className={value === d ? 'is-active' : ''} onClick={() => onChange(d)}>
                {d}
            </button>
        ))}
    </div>
);

const DualEdge = () => {
    const [markets, setMarkets] = useState<TMarket[]>(FALLBACK_MARKETS);
    const [symbol, setSymbol] = useState('R_100');
    const [windowSize, setWindowSize] = useState(1000);
    const [prices, setPrices] = useState<number[]>([]);
    const [decimals, setDecimals] = useState<number | null>(null);
    const [barrier, setBarrier] = useState(4);
    const [matchDigit, setMatchDigit] = useState(5);
    const [alertAt, setAlertAt] = useState(5);
    const [soundOn, setSoundOn] = useState(false);
    const [paused, setPaused] = useState(false);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);

    const pausedRef = useRef(paused);
    const bufferRef = useRef<number[]>([]);

    // Resuming shows everything that arrived while paused
    useEffect(() => {
        pausedRef.current = paused;
        if (!paused) setPrices(bufferRef.current);
    }, [paused]);

    // Volatility and jump indices from the public market list
    useEffect(() => {
        let cancelled = false;
        getPublicApi()
            .send({ active_symbols: 'brief' })
            .then((res: any) => {
                const list: TMarket[] = (res?.active_symbols ?? [])
                    .filter((s: any) => s?.submarket === 'random_index' || s?.submarket === 'jump_index')
                    .map((s: any) => ({
                        symbol: symbolOf(s),
                        name: displayNameOf(s),
                        decimals: pipToDecimals(s.pip_size ?? s.pip),
                    }))
                    .filter((m: TMarket) => m.symbol);
                if (!cancelled && list.length) setMarkets(list);
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, []);

    // History + live ticks for the selected market
    useEffect(() => {
        const api = getPublicApi();
        let cancelled = false;
        let subId: string | null = null;
        let dec = markets.find(m => m.symbol === symbol)?.decimals ?? null;

        bufferRef.current = [];
        setPrices([]);
        setDecimals(dec);
        setError('');
        setLoading(true);

        const publish = () => {
            if (!pausedRef.current) setPrices(bufferRef.current);
        };

        const listener = api.onMessage().subscribe(({ data }: { data: any }) => {
            if (cancelled || data?.msg_type !== 'tick' || data.tick?.symbol !== symbol) return;
            if (data.tick.pip_size !== undefined) {
                const d = pipToDecimals(data.tick.pip_size);
                if (d !== null && d !== dec) {
                    dec = d;
                    setDecimals(d);
                }
            }
            const q = Number(data.tick.quote);
            if (!Number.isFinite(q)) return;
            bufferRef.current = [...bufferRef.current, q].slice(-windowSize);
            publish();
        });

        api.send({ ticks_history: symbol, count: windowSize, end: 'latest', style: 'ticks', subscribe: 1 })
            .then((res: any) => {
                subId = res?.subscription?.id || null;
                if (cancelled) {
                    if (subId) api.forget(subId);
                    return;
                }
                const d = pipToDecimals(res?.pip_size);
                if (d !== null) {
                    dec = d;
                    setDecimals(d);
                }
                bufferRef.current = (res?.history?.prices ?? [])
                    .map((p: unknown) => Number(p))
                    .filter((p: number) => Number.isFinite(p))
                    .slice(-windowSize);
                publish();
            })
            .catch((e: any) => {
                if (!cancelled) setError(e?.error?.message || e?.message || 'Could not load ticks.');
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
            listener.unsubscribe();
            if (subId) api.forget(subId);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [symbol, windowSize]);

    const digits = useMemo(
        () => prices.map(p => lastDigitOf(p, decimals)).filter((d): d is number => d !== null),
        [prices, decimals]
    );

    const evenOdd = useMemo(
        () => (digits.length ? summarize(digits.map(d => (d % 2 === 0 ? 'A' : 'B'))) : null),
        [digits]
    );

    const overUnder = useMemo(
        () => (digits.length ? summarize(digits.map(d => (d > barrier ? 'A' : d < barrier ? 'B' : 'N'))) : null),
        [digits, barrier]
    );

    const matchesDiffers = useMemo(
        () => (digits.length ? summarize(digits.map(d => (d === matchDigit ? 'A' : 'B'))) : null),
        [digits, matchDigit]
    );

    const riseFall = useMemo(() => {
        if (prices.length < 2) return null;
        const sides: TSide[] = [];
        for (let i = 1; i < prices.length; i += 1) {
            sides.push(prices[i] > prices[i - 1] ? 'A' : prices[i] < prices[i - 1] ? 'B' : 'N');
        }
        return summarize(sides);
    }, [prices]);

    const distribution = useMemo(() => {
        const counts = DIGITS.map(() => 0);
        digits.forEach(d => {
            counts[d] += 1;
        });
        const max = Math.max(...counts);
        const min = Math.min(...counts);
        return { counts, max, min, total: digits.length };
    }, [digits]);

    const lastPrice = prices.length ? prices[prices.length - 1] : null;
    const lastDigit = digits.length ? digits[digits.length - 1] : null;
    const marketName = markets.find(m => m.symbol === symbol)?.name ?? symbol;
    const recentDigits = digits.slice(-STRIP);
    const cardProps = { alertAt, soundOn };

    return (
        <div className='dual-edge'>
            <div className='dual-edge__inner'>
                <div className='dual-edge__hero'>
                    <div>
                        <h2 className='dual-edge__title'>Dual Edge</h2>
                        <p className='dual-edge__subtitle'>
                            Both sides of each contract pair, side by side, from live {marketName} ticks.
                        </p>
                    </div>
                    <div className='dual-edge__live'>
                        <span className='dual-edge__live-label'>
                            <span className={`dual-edge__live-dot${paused ? ' is-paused' : ''}`} />{' '}
                            {paused ? 'Paused' : 'Live'}
                        </span>
                        <strong className='dual-edge__live-price'>
                            {lastPrice !== null ? (decimals !== null ? lastPrice.toFixed(decimals) : lastPrice) : '—'}
                        </strong>
                        <span className='dual-edge__live-digit'>Last digit: {lastDigit ?? '—'}</span>
                    </div>
                </div>

                <div className='dual-edge__controls'>
                    <label className='dual-edge__control'>
                        <span>Market</span>
                        <select value={symbol} onChange={e => setSymbol(e.target.value)}>
                            {markets.map(m => (
                                <option key={m.symbol} value={m.symbol}>
                                    {m.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <div className='dual-edge__control'>
                        <span>Ticks</span>
                        <div className='dual-edge__segmented'>
                            {TICK_WINDOWS.map(w => (
                                <button
                                    key={w}
                                    type='button'
                                    className={windowSize === w ? 'is-active' : ''}
                                    onClick={() => setWindowSize(w)}
                                >
                                    {w}
                                </button>
                            ))}
                        </div>
                    </div>
                    <label className='dual-edge__control dual-edge__control--small'>
                        <span>Streak alert (0 = off)</span>
                        <input
                            type='number'
                            min={0}
                            max={50}
                            value={alertAt}
                            onChange={e => setAlertAt(Math.max(0, Math.min(50, Number(e.target.value) || 0)))}
                        />
                    </label>
                    <div className='dual-edge__control'>
                        <span>Options</span>
                        <div className='dual-edge__segmented'>
                            <button
                                type='button'
                                className={soundOn ? 'is-active' : ''}
                                onClick={() => setSoundOn(v => !v)}
                                aria-pressed={soundOn}
                            >
                                {soundOn ? 'Sound on' : 'Sound off'}
                            </button>
                            <button
                                type='button'
                                className={paused ? 'is-active' : ''}
                                onClick={() => setPaused(v => !v)}
                                aria-pressed={paused}
                            >
                                {paused ? 'Resume' : 'Pause'}
                            </button>
                        </div>
                    </div>
                </div>

                {error && <div className='dual-edge__error'>{error}</div>}
                {loading && !prices.length && !error && <div className='dual-edge__loading'>Loading ticks…</div>}

                <div className='dual-edge__overview'>
                    <section className='dual-edge__pair dual-edge__pair--wide'>
                        <header className='dual-edge__pair-head'>
                            <div className='dual-edge__pair-title'>
                                <h3>Digit distribution</h3>
                                <span className='dual-edge__hint'>
                                    {distribution.total} ticks · fair share 10% each
                                </span>
                            </div>
                        </header>
                        <div className='dual-edge__dist'>
                            {DIGITS.map(d => {
                                const c = distribution.counts[d];
                                const p = pct(c, distribution.total);
                                const isMax = distribution.total > 0 && c === distribution.max;
                                const isMin = distribution.total > 0 && c === distribution.min;
                                return (
                                    <div
                                        key={d}
                                        className={`dual-edge__dist-col${isMax ? ' is-max' : ''}${isMin ? ' is-min' : ''}${
                                            d === lastDigit ? ' is-current' : ''
                                        }`}
                                        title={`Digit ${d}: ${c} times`}
                                    >
                                        <span className='dual-edge__dist-pct'>{p.toFixed(1)}%</span>
                                        <div className='dual-edge__dist-track'>
                                            <div className='dual-edge__dist-fair' />
                                            <div
                                                className='dual-edge__dist-bar'
                                                style={{ height: `${Math.min(100, p * 5)}%` }}
                                            />
                                        </div>
                                        <span className='dual-edge__dist-digit'>{d}</span>
                                    </div>
                                );
                            })}
                        </div>
                        <div className='dual-edge__strip' aria-label='Most recent digits, newest last'>
                            {recentDigits.map((d, i) => (
                                <span
                                    key={`${digits.length - recentDigits.length + i}`}
                                    className={`dual-edge__chip ${d % 2 === 0 ? 'is-even' : 'is-odd'}${
                                        i === recentDigits.length - 1 ? ' is-latest' : ''
                                    }`}
                                >
                                    {d}
                                </span>
                            ))}
                        </div>
                    </section>
                </div>

                <div className='dual-edge__grid'>
                    <PairCard title='Even / Odd' labelA='Even' labelB='Odd' stats={evenOdd} {...cardProps} />

                    <PairCard
                        title='Over / Under'
                        labelA={`Over ${barrier}`}
                        labelB={`Under ${barrier}`}
                        labelN={`Equal ${barrier}`}
                        stats={overUnder}
                        {...cardProps}
                    >
                        <DigitPicker value={barrier} onChange={setBarrier} />
                    </PairCard>

                    <PairCard
                        title='Matches / Differs'
                        labelA={`Matches ${matchDigit}`}
                        labelB={`Differs ${matchDigit}`}
                        stats={matchesDiffers}
                        {...cardProps}
                    >
                        <DigitPicker value={matchDigit} onChange={setMatchDigit} />
                    </PairCard>

                    <PairCard
                        title='Rise / Fall'
                        labelA='Rise'
                        labelB='Fall'
                        labelN='Unchanged'
                        stats={riseFall}
                        {...cardProps}
                    />
                </div>

                <p className='dual-edge__note'>
                    Figures describe past ticks only. Synthetic indices are generated randomly, so these percentages and
                    streaks do not predict the next tick.
                </p>
            </div>
        </div>
    );
};

export default DualEdge;
