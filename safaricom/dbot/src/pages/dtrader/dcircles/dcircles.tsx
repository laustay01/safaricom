import React, { useEffect, useMemo, useState } from 'react';
import { displayNameOf, getPublicApi, symbolOf } from '../../chart/deriv-public-api';
import './dcircles.scss';

type TMarket = { symbol: string; name: string; decimals: number | null };

const TICK_WINDOWS = [100, 500, 1000];
const TAIL = 30;
const RING = 2 * Math.PI * 34; // circumference of the ring (r = 34)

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

const DCircles = ({ symbol: initialSymbol }: { symbol?: string }) => {
    const [markets, setMarkets] = useState<TMarket[]>(FALLBACK_MARKETS);
    const [symbol, setSymbol] = useState(initialSymbol || 'R_100');
    const [windowSize, setWindowSize] = useState(1000);
    const [prices, setPrices] = useState<number[]>([]);
    const [decimals, setDecimals] = useState<number | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);

    // Volatility and jump indices from the public market list
    useEffect(() => {
        let cancelled = false;
        getPublicApi()
            .send({ active_symbols: 'brief' })
            .then((res: any) => {
                const list: TMarket[] = (res?.active_symbols ?? [])
                    .filter((s: any) => s?.submarket === 'random_index' || s?.submarket === 'jump_index')
                    .map((s: any) => ({ symbol: symbolOf(s), name: displayNameOf(s), decimals: pipToDecimals(s.pip_size ?? s.pip) }))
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
        let buffer: number[] = [];

        setPrices([]);
        setDecimals(dec);
        setError('');
        setLoading(true);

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
            buffer = [...buffer, q].slice(-windowSize);
            setPrices(buffer);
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
                buffer = (res?.history?.prices ?? [])
                    .map((p: unknown) => Number(p))
                    .filter((p: number) => Number.isFinite(p))
                    .slice(-windowSize);
                setPrices(buffer);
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

    const stats = useMemo(() => {
        const digits = prices.map(p => lastDigitOf(p, decimals)).filter((d): d is number => d !== null);
        const total = digits.length;
        if (!total) return null;

        const counts = Array(10).fill(0) as number[];
        digits.forEach(d => {
            counts[d] += 1;
        });
        const pct = counts.map(c => (c / total) * 100);
        const order = [...pct.keys()].sort((a, b) => pct[b] - pct[a]);

        let rise = 0;
        let fall = 0;
        for (let i = 1; i < prices.length; i += 1) {
            if (prices[i] > prices[i - 1]) rise += 1;
            else if (prices[i] < prices[i - 1]) fall += 1;
        }
        const moves = rise + fall || 1;
        const even = digits.filter(d => d % 2 === 0).length;
        const over4 = digits.filter(d => d >= 5).length;

        return {
            total,
            pct,
            maxPct: Math.max(...pct, 1),
            most: order[0],
            second: order[1],
            least: order[9],
            secondLeast: order[8],
            current: digits[total - 1],
            price: prices[prices.length - 1],
            tail: digits.slice(-TAIL),
            evenPct: (even / total) * 100,
            overPct: (over4 / total) * 100,
            risePct: (rise / moves) * 100,
        };
    }, [prices, decimals]);

    const rankClass = (d: number) => {
        if (!stats) return '';
        if (d === stats.most) return 'is-most';
        if (d === stats.second) return 'is-second';
        if (d === stats.least) return 'is-least';
        if (d === stats.secondLeast) return 'is-second-least';
        return '';
    };

    const split = (left: string, leftPct: number, right: string, leftCls: string, rightCls: string) => (
        <div className='dcircles__split'>
            <div className='dcircles__split-labels'>
                <span>
                    {left} <b>{leftPct.toFixed(1)}%</b>
                </span>
                <span>
                    {right} <b>{(100 - leftPct).toFixed(1)}%</b>
                </span>
            </div>
            <div className='dcircles__split-bar'>
                <span className={leftCls} style={{ width: `${leftPct}%` }} />
                <span className={rightCls} style={{ width: `${100 - leftPct}%` }} />
            </div>
        </div>
    );

    return (
        <div className='dcircles'>
            <header className='dcircles__head'>
                <div>
                    <h2>DCircles</h2>
                    <p>Last-digit frequency for the last {stats?.total ?? windowSize} ticks</p>
                </div>
                <div className='dcircles__live' aria-live='polite'>
                    <span>Last price</span>
                    <strong>{stats && decimals !== null ? stats.price.toFixed(decimals) : stats?.price ?? '-'}</strong>
                </div>
            </header>

            <div className='dcircles__controls'>
                <select value={symbol} onChange={e => setSymbol(e.target.value)} aria-label='Market'>
                    {markets.map(m => (
                        <option key={m.symbol} value={m.symbol}>
                            {m.name}
                        </option>
                    ))}
                </select>
                <div className='dcircles__segmented' aria-label='Ticks analysed'>
                    {TICK_WINDOWS.map(w => (
                        <button key={w} type='button' className={windowSize === w ? 'is-active' : ''} onClick={() => setWindowSize(w)}>
                            {w} ticks
                        </button>
                    ))}
                </div>
            </div>

            {error && <p className='dcircles__error'>{error}</p>}
            {loading && !stats && <p className='dcircles__muted'>Loading ticks...</p>}

            {stats && (
                <>
                    <div className='dcircles__circles'>
                        {stats.pct.map((p, d) => {
                            const fill = (p / stats.maxPct) * RING;
                            return (
                                <div key={d} className={`dcircles__circle ${rankClass(d)}${d === stats.current ? ' is-current' : ''}`}>
                                    <svg viewBox='0 0 80 80' aria-hidden='true'>
                                        <circle className='track' cx='40' cy='40' r='34' />
                                        <circle
                                            className='arc'
                                            cx='40'
                                            cy='40'
                                            r='34'
                                            strokeDasharray={`${fill} ${RING}`}
                                            transform='rotate(-90 40 40)'
                                        />
                                    </svg>
                                    <span className='dcircles__digit'>{d}</span>
                                    <span className='dcircles__pct'>{p.toFixed(1)}%</span>
                                    <span className='dcircles__pointer' aria-hidden='true' />
                                </div>
                            );
                        })}
                    </div>

                    <div className='dcircles__legend'>
                        <span className='l-most'>Most</span>
                        <span className='l-second'>2nd most</span>
                        <span className='l-second-least'>2nd least</span>
                        <span className='l-least'>Least</span>
                        <span className='l-current'>Current digit</span>
                    </div>

                    <div className='dcircles__splits'>
                        {split('Even', stats.evenPct, 'Odd', 'is-even', 'is-odd')}
                        {split('Over 4', stats.overPct, 'Under 5', 'is-over', 'is-under')}
                        {split('Rise', stats.risePct, 'Fall', 'is-rise', 'is-fall')}
                    </div>

                    <div className='dcircles__tail' aria-label={`Last ${TAIL} digits`}>
                        {stats.tail.map((d, i) => (
                            <span key={i} className={`${d % 2 === 0 ? 'is-even' : 'is-odd'}${i === stats.tail.length - 1 ? ' is-last' : ''}`}>
                                {d}
                            </span>
                        ))}
                    </div>

                    <p className='dcircles__note'>Figures describe past ticks only. Each new tick is independent of them.</p>
                </>
            )}
        </div>
    );
};

export default DCircles;