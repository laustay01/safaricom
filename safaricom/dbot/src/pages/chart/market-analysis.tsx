import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { useStore } from '@/hooks/useStore';
import { displayNameOf, getPublicApi, symbolOf } from './deriv-public-api';
import TradeConfig from './trade-config';
import './market-analysis.scss';
type TMarket = {
    symbol: string;
    name: string;
    market: string;
    marketName: string;
    submarket: string;
    submarketName: string;
    decimals: number | null;
    isOpen: boolean;
};
type TMove = 'R' | 'F' | '=';
type TStats = {
    total: number;
    digits: number[];
    counts: number[];
    pct: number[];
    most: number;
    least: number;
    current: number | null;
    evenPct: number;
    oddPct: number;
    risePct: number;
    fallPct: number;
    flatPct: number;
    parityTail: number[];
    moveTail: TMove[];
    parityStreak: { kind: 'Even' | 'Odd'; length: number } | null;
    moveStreak: { kind: 'Rise' | 'Fall'; length: number } | null;
    overPct: number;
    underPct: number;
    equalPct: number;
    matchPct: number;
};
type TScanRow = {
    symbol: string;
    name: string;
    total: number;
    evenPct: number;
    oddPct: number;
    risePct: number;
    fallPct: number;
    most: number;
    mostPct: number;
    least: number;
    leastPct: number;
};
type TScanScope = 'volatility' | 'synthetic' | 'all';
type TSortKey = 'name' | 'evenPct' | 'oddPct' | 'risePct' | 'fallPct' | 'mostPct' | 'leastPct';
const TICK_WINDOWS = [50, 100, 500, 1000];
const SCAN_WINDOWS = [100, 500, 1000];
const TAIL_LENGTH = 20;
const SCAN_CONCURRENCY = 4;
const MARKET_NAMES: Record<string, string> = {
    synthetic_index: 'Derived',
    forex: 'Forex',
    indices: 'Stock indices',
    commodities: 'Commodities',
    cryptocurrency: 'Cryptocurrencies',
    basket_index: 'Baskets',
};
const titleCase = (code?: string) =>
    (code || '')
        .split('_')
        .filter(Boolean)
        .map(w => w[0].toUpperCase() + w.slice(1))
        .join(' ');
// active_symbols gives pip_size as a fraction (0.01); ticks / ticks_history give a decimal count (2)
const pipToDecimals = (pip: unknown): number | null => {
    const n = Number(pip);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n >= 1) return Math.round(n);
    return Math.max(0, Math.round(-Math.log10(n)));
};
// Uses the market's decimal places so a price like 1234.50 gives 0, not 5
const lastDigitOf = (price: number, decimals: number | null): number | null => {
    if (!Number.isFinite(price)) return null;
    const text = decimals !== null ? price.toFixed(decimals) : String(price);
    const digit = parseInt(text[text.length - 1], 10);
    return Number.isNaN(digit) ? null : digit;
};
const fmt = (value: number) => `${value.toFixed(1)}%`;
const computeStats = (
    prices: number[],
    decimals: number | null,
    barrier: number,
    matchDigit: number
): TStats | null => {
    const digits = prices.map(p => lastDigitOf(p, decimals)).filter((d): d is number => d !== null);
    const total = digits.length;
    if (!total) return null;
    const counts = Array(10).fill(0) as number[];
    digits.forEach(d => {
        counts[d] += 1;
    });
    const pct = counts.map(c => (c / total) * 100);
    const most = counts.indexOf(Math.max(...counts));
    const least = counts.indexOf(Math.min(...counts));
    const evenCount = digits.filter(d => d % 2 === 0).length;
    const moves: TMove[] = [];
    for (let i = 1; i < prices.length; i += 1) {
        if (prices[i] > prices[i - 1]) moves.push('R');
        else if (prices[i] < prices[i - 1]) moves.push('F');
        else moves.push('=');
    }
    const moveTotal = moves.length || 1;
    const rise = moves.filter(m => m === 'R').length;
    const fall = moves.filter(m => m === 'F').length;
    // Current streaks, counted back from the latest tick
    let parityStreak: TStats['parityStreak'] = null;
    if (total) {
        const lastParity = digits[total - 1] % 2;
        let length = 0;
        for (let i = total - 1; i >= 0 && digits[i] % 2 === lastParity; i -= 1) length += 1;
        parityStreak = { kind: lastParity === 0 ? 'Even' : 'Odd', length };
    }
    let moveStreak: TStats['moveStreak'] = null;
    const lastMove = moves[moves.length - 1];
    if (lastMove === 'R' || lastMove === 'F') {
        let length = 0;
        for (let i = moves.length - 1; i >= 0 && moves[i] === lastMove; i -= 1) length += 1;
        moveStreak = { kind: lastMove === 'R' ? 'Rise' : 'Fall', length };
    }
    return {
        total,
        digits,
        counts,
        pct,
        most,
        least,
        current: digits[total - 1] ?? null,
        evenPct: (evenCount / total) * 100,
        oddPct: ((total - evenCount) / total) * 100,
        risePct: (rise / moveTotal) * 100,
        fallPct: (fall / moveTotal) * 100,
        flatPct: ((moves.length - rise - fall) / moveTotal) * 100,
        parityTail: digits.slice(-TAIL_LENGTH),
        moveTail: moves.slice(-TAIL_LENGTH),
        parityStreak,
        moveStreak,
        overPct: (digits.filter(d => d > barrier).length / total) * 100,
        underPct: (digits.filter(d => d < barrier).length / total) * 100,
        equalPct: (digits.filter(d => d === barrier).length / total) * 100,
        matchPct: (digits.filter(d => d === matchDigit).length / total) * 100,
    };
};
const MarketAnalysis = observer(({ symbol: chartSymbol, docked = false }: { symbol?: string; docked?: boolean }) => {
    const store = useStore() as any;
    const isDark = !!store?.ui?.is_dark_mode_on;
    // Only show the panel while the chart itself is on screen
    const sentinelRef = useRef<HTMLSpanElement | null>(null);
    const [chartVisible, setChartVisible] = useState(false);
    const [open, setOpen] = useState(() => docked && (typeof window === 'undefined' || window.innerWidth > 768));
    const [tab, setTab] = useState<'market' | 'all'>('market');
    const [markets, setMarkets] = useState<TMarket[]>([]);
    const [marketsError, setMarketsError] = useState('');
    const [symbol, setSymbol] = useState(chartSymbol || '');
    const [followChart, setFollowChart] = useState(true);
    const [windowSize, setWindowSize] = useState(100);
    const [prices, setPrices] = useState<number[]>([]);
    const [decimals, setDecimals] = useState<number | null>(null);
    const [streamError, setStreamError] = useState('');
    const [loading, setLoading] = useState(false);
    const [barrier, setBarrier] = useState(4);
    const [matchDigit, setMatchDigit] = useState(5);
    const [scanScope, setScanScope] = useState<TScanScope>('volatility');
    const [scanSize, setScanSize] = useState(1000);
    const [scanRows, setScanRows] = useState<TScanRow[]>([]);
    const [scanProgress, setScanProgress] = useState({ done: 0, total: 0 });
    const [scanning, setScanning] = useState(false);
    const [sortKey, setSortKey] = useState<TSortKey>('evenPct');
    const [sortDesc, setSortDesc] = useState(true);
    const scanRunRef = useRef(0);
    const active = docked ? chartVisible : open && chartVisible;
    useEffect(() => {
        if (docked) setTimeout(() => window.dispatchEvent(new Event('resize')), 60);
    }, [open, docked]);
    useEffect(() => {
        const el = sentinelRef.current;
        if (!el || typeof IntersectionObserver === 'undefined') {
            setChartVisible(true);
            return undefined;
        }
        const observer = new IntersectionObserver(entries => {
            setChartVisible(entries.some(e => e.isIntersecting));
        });
        observer.observe(el);
        return () => observer.disconnect();
    }, []);
    // Load the market list the first time the panel opens
    useEffect(() => {
        if (!active || markets.length) return undefined;
        let cancelled = false;
        (async () => {
            try {
                const res: any = await getPublicApi().send({ active_symbols: 'brief' });
                const list: TMarket[] = (res?.active_symbols ?? [])
                    .map((s: any) => ({
                        symbol: symbolOf(s),
                        name: displayNameOf(s),
                        market: s.market || '',
                        marketName: s.market_display_name || MARKET_NAMES[s.market] || titleCase(s.market),
                        submarket: s.submarket || '',
                        submarketName: s.submarket_display_name || titleCase(s.submarket),
                        decimals: pipToDecimals(s.pip_size ?? s.pip),
                        isOpen: Number(s.exchange_is_open ?? 1) !== 0 && Number(s.is_trading_suspended ?? 0) === 0,
                    }))
                    .filter((m: TMarket) => m.symbol)
                    .sort((a: TMarket, b: TMarket) =>
                        a.market === b.market ? a.name.localeCompare(b.name) : a.market === 'synthetic_index' ? -1 : 1
                    );
                if (cancelled) return;
                setMarkets(list);
                setMarketsError('');
            } catch (e: any) {
                if (!cancelled) setMarketsError(e?.error?.message || e?.message || 'Could not load markets.');
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [active, markets.length]);
    // Follow the chart's market unless the user picked another one here
    useEffect(() => {
        if (followChart && chartSymbol) setSymbol(chartSymbol);
    }, [followChart, chartSymbol]);
    // No market yet: default to Volatility 100, else the first volatility index
    useEffect(() => {
        if (symbol || !markets.length) return;
        const fallback =
            markets.find(m => m.symbol === 'R_100') ||
            markets.find(m => m.submarket === 'random_index' && m.isOpen) ||
            markets[0];
        if (fallback) setSymbol(fallback.symbol);
    }, [symbol, markets]);
    // Live tick stream for the selected market
    useEffect(() => {
        if (!active || !symbol) return undefined;
        const api = getPublicApi();
        let cancelled = false;
        let subscriptionId: string | null = null;
        let dec = markets.find(m => m.symbol === symbol)?.decimals ?? null;
        let buffer: number[] = [];
        setPrices([]);
        setDecimals(dec);
        setStreamError('');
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
            const quote = Number(data.tick.quote);
            if (!Number.isFinite(quote)) return;
            buffer = [...buffer, quote].slice(-windowSize);
            setPrices(buffer);
        });
        (async () => {
            try {
                const res: any = await api.send({
                    ticks_history: symbol,
                    count: windowSize,
                    end: 'latest',
                    style: 'ticks',
                    subscribe: 1,
                });
                subscriptionId = res?.subscription?.id || null;
                if (cancelled) {
                    if (subscriptionId) api.forget(subscriptionId);
                    return;
                }
                if (res?.pip_size !== undefined) {
                    const d = pipToDecimals(res.pip_size);
                    if (d !== null) {
                        dec = d;
                        setDecimals(d);
                    }
                }
                buffer = (res?.history?.prices ?? [])
                    .map((p: unknown) => Number(p))
                    .filter((p: number) => Number.isFinite(p))
                    .slice(-windowSize);
                setPrices(buffer);
            } catch (e: any) {
                if (!cancelled) setStreamError(e?.error?.message || e?.message || 'Could not load ticks.');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
            listener.unsubscribe();
            if (subscriptionId) api.forget(subscriptionId);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active, symbol, windowSize]);
    const stats = useMemo(
        () => computeStats(prices, decimals, barrier, matchDigit),
        [prices, decimals, barrier, matchDigit]
    );
    const selectedMarket = markets.find(m => m.symbol === symbol);
    const groupedMarkets = useMemo(() => {
        const groups = new Map<string, TMarket[]>();
        markets.forEach(m => {
            const key = `${m.marketName} - ${m.submarketName}`;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(m);
        });
        return Array.from(groups.entries());
    }, [markets]);
    const runScan = async () => {
        const runId = ++scanRunRef.current;
        const targets = markets.filter(m => {
            if (!m.isOpen) return false;
            if (scanScope === 'volatility') return m.submarket === 'random_index';
            if (scanScope === 'synthetic') return m.market === 'synthetic_index';
            return true;
        });
        setScanning(true);
        setScanRows([]);
        setScanProgress({ done: 0, total: targets.length });
        const api = getPublicApi();
        const rows: TScanRow[] = [];
        let next = 0;
        let done = 0;
        const worker = async () => {
            while (next < targets.length && runId === scanRunRef.current) {
                const m = targets[next];
                next += 1;
                try {
                    const res: any = await api.send({
                        ticks_history: m.symbol,
                        count: scanSize,
                        end: 'latest',
                        style: 'ticks',
                    });
                    const dec = pipToDecimals(res?.pip_size) ?? m.decimals;
                    const p = (res?.history?.prices ?? [])
                        .map((x: unknown) => Number(x))
                        .filter((x: number) => Number.isFinite(x));
                    const s = computeStats(p, dec, 4, 5);
                    if (s) {
                        rows.push({
                            symbol: m.symbol,
                            name: m.name,
                            total: s.total,
                            evenPct: s.evenPct,
                            oddPct: s.oddPct,
                            risePct: s.risePct,
                            fallPct: s.fallPct,
                            most: s.most,
                            mostPct: s.pct[s.most],
                            least: s.least,
                            leastPct: s.pct[s.least],
                        });
                    }
                } catch {
                    // Skip markets that fail; the rest still show
                }
                done += 1;
                if (runId === scanRunRef.current) {
                    setScanProgress({ done, total: targets.length });
                    setScanRows([...rows]);
                }
            }
        };
        await Promise.all(Array.from({ length: SCAN_CONCURRENCY }, worker));
        if (runId === scanRunRef.current) setScanning(false);
    };
    // Stop an in-progress scan when the panel closes
    useEffect(() => {
        if (!active) {
            scanRunRef.current += 1;
            setScanning(false);
        }
    }, [active]);
    const sortedRows = useMemo(() => {
        const rows = [...scanRows];
        rows.sort((a, b) => {
            const diff = sortKey === 'name' ? a.name.localeCompare(b.name) : (a[sortKey] as number) - (b[sortKey] as number);
            return sortDesc ? -diff : diff;
        });
        return rows;
    }, [scanRows, sortKey, sortDesc]);
    const onSort = (key: TSortKey) => {
        if (key === sortKey) setSortDesc(d => !d);
        else {
            setSortKey(key);
            setSortDesc(key !== 'name');
        }
    };
    const openMarket = (sym: string) => {
        setFollowChart(false);
        setSymbol(sym);
        setTab('market');
    };
    const themeClass = isDark ? 'market-analysis--dark' : 'market-analysis--light';
    const maxPct = stats ? Math.max(...stats.pct, 1) : 1;
    const sortHeader = (key: TSortKey, label: string) => (
        <th>
            <button
                type='button'
                className={`market-analysis__sort${sortKey === key ? ' is-active' : ''}`}
                onClick={() => onSort(key)}
                aria-label={`Sort by ${label}`}
            >
                {label}
                {sortKey === key ? (sortDesc ? ' \u25BE' : ' \u25B4') : ''}
            </button>
        </th>
    );
    const panel = (
        <>
            {!open && (
                <button
                    type='button'
                    className={`market-analysis__toggle ${themeClass}`}
                    onClick={() => setOpen(true)}
                    aria-label='Open market analysis'
                >
                    <span className='market-analysis__toggle-digit'>{stats?.current ?? '\u2022'}</span>
                    <span className='market-analysis__toggle-label'>Analysis</span>
                </button>
            )}
            {open && (
                <aside className={`market-analysis ${themeClass}`} aria-label='Market analysis'>
                    <header className='market-analysis__head'>
                        <div className='market-analysis__tabs' role='tablist'>
                            <button
                                type='button'
                                role='tab'
                                aria-selected={tab === 'market'}
                                className={tab === 'market' ? 'is-active' : ''}
                                onClick={() => setTab('market')}
                            >
                                This market
                            </button>
                            <button
                                type='button'
                                role='tab'
                                aria-selected={tab === 'all'}
                                className={tab === 'all' ? 'is-active' : ''}
                                onClick={() => setTab('all')}
                            >
                                All markets
                            </button>
                        </div>
                        <button
                            type='button'
                            className='market-analysis__close'
                            onClick={() => setOpen(false)}
                            aria-label='Close market analysis'
                        >
                            {'\u00D7'}
                        </button>
                    </header>
                    {marketsError && <p className='market-analysis__error'>{marketsError}</p>}
                    {tab === 'market' && (
                        <div className='market-analysis__body'>
                            <div className='market-analysis__controls'>
                                <select
                                    value={symbol}
                                    onChange={e => {
                                        setFollowChart(false);
                                        setSymbol(e.target.value);
                                    }}
                                    aria-label='Market'
                                >
                                    {!markets.length && symbol && <option value={symbol}>{symbol}</option>}
                                    {groupedMarkets.map(([group, list]) => (
                                        <optgroup key={group} label={group}>
                                            {list.map(m => (
                                                <option key={m.symbol} value={m.symbol}>
                                                    {m.name}
                                                    {m.isOpen ? '' : ' (closed)'}
                                                </option>
                                            ))}
                                        </optgroup>
                                    ))}
                                </select>
                                <div className='market-analysis__segmented' aria-label='Ticks analysed'>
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
                                <label className='market-analysis__check'>
                                    <input
                                        type='checkbox'
                                        checked={followChart}
                                        onChange={e => setFollowChart(e.target.checked)}
                                    />
                                    Follow chart
                                </label>
                            </div>
                            <TradeConfig symbol={symbol} marketName={selectedMarket?.name} />
                            {streamError && <p className='market-analysis__error'>{streamError}</p>}
                            {loading && !stats && <p className='market-analysis__muted'>Loading ticks...</p>}
                            {stats && (
                                <>
                                    <section className='market-analysis__section'>
                                        <div className='market-analysis__section-head'>
                                            <h3>Last digits</h3>
                                            <span className='market-analysis__muted'>
                                                {selectedMarket?.name || symbol} - {stats.total} ticks
                                            </span>
                                        </div>
                                        <div className='market-analysis__digits'>
                                            {stats.pct.map((p, d) => (
                                                <div
                                                    key={d}
                                                    className={[
                                                        'market-analysis__digit',
                                                        d === stats.most ? 'is-most' : '',
                                                        d === stats.least ? 'is-least' : '',
                                                        d === stats.current ? 'is-current' : '',
                                                    ].join(' ')}
                                                >
                                                    <span className='market-analysis__digit-pct'>{p.toFixed(1)}</span>
                                                    <span className='market-analysis__digit-track'>
                                                        <span
                                                            className='market-analysis__digit-bar'
                                                            style={{ height: `${Math.max(4, (p / maxPct) * 100)}%` }}
                                                        />
                                                    </span>
                                                    <span className='market-analysis__digit-num'>{d}</span>
                                                </div>
                                            ))}
                                        </div>
                                        <p className='market-analysis__legend'>
                                            <span className='dot dot--most' /> Most: {stats.most} ({fmt(stats.pct[stats.most])})
                                            <span className='dot dot--least' /> Least: {stats.least} (
                                            {fmt(stats.pct[stats.least])})
                                        </p>
                                    </section>
                                    <section className='market-analysis__section'>
                                        <div className='market-analysis__section-head'>
                                            <h3>Even / Odd</h3>
                                            {stats.parityStreak && (
                                                <span className='market-analysis__muted'>
                                                    {stats.parityStreak.kind} streak: {stats.parityStreak.length}
                                                </span>
                                            )}
                                        </div>
                                        <div className='market-analysis__split'>
                                            <span className='split split--even' style={{ flexBasis: `${stats.evenPct}%` }}>
                                                Even {fmt(stats.evenPct)}
                                            </span>
                                            <span className='split split--odd' style={{ flexBasis: `${stats.oddPct}%` }}>
                                                Odd {fmt(stats.oddPct)}
                                            </span>
                                        </div>
                                        <div className='market-analysis__tail' aria-label='Last 20 digits, even or odd'>
                                            {stats.parityTail.map((d, i) => (
                                                <span key={i} className={`chip ${d % 2 === 0 ? 'chip--even' : 'chip--odd'}`}>
                                                    {d % 2 === 0 ? 'E' : 'O'}
                                                </span>
                                            ))}
                                        </div>
                                    </section>
                                    <section className='market-analysis__section'>
                                        <div className='market-analysis__section-head'>
                                            <h3>Rise / Fall</h3>
                                            {stats.moveStreak && (
                                                <span className='market-analysis__muted'>
                                                    {stats.moveStreak.kind} streak: {stats.moveStreak.length}
                                                </span>
                                            )}
                                        </div>
                                        <div className='market-analysis__split'>
                                            <span className='split split--rise' style={{ flexBasis: `${stats.risePct}%` }}>
                                                Rise {fmt(stats.risePct)}
                                            </span>
                                            <span className='split split--fall' style={{ flexBasis: `${stats.fallPct}%` }}>
                                                Fall {fmt(stats.fallPct)}
                                            </span>
                                        </div>
                                        {stats.flatPct > 0 && (
                                            <p className='market-analysis__muted'>Unchanged: {fmt(stats.flatPct)}</p>
                                        )}
                                        <div className='market-analysis__tail' aria-label='Last 20 moves, rise or fall'>
                                            {stats.moveTail.map((m, i) => (
                                                <span
                                                    key={i}
                                                    className={`chip ${m === 'R' ? 'chip--rise' : m === 'F' ? 'chip--fall' : 'chip--flat'}`}
                                                >
                                                    {m === 'R' ? '\u2191' : m === 'F' ? '\u2193' : '='}
                                                </span>
                                            ))}
                                        </div>
                                    </section>
                                    <section className='market-analysis__section market-analysis__pair'>
                                        <div>
                                            <div className='market-analysis__section-head'>
                                                <h3>Over / Under</h3>
                                                <select
                                                    value={barrier}
                                                    onChange={e => setBarrier(Number(e.target.value))}
                                                    aria-label='Over/Under barrier'
                                                >
                                                    {Array.from({ length: 10 }, (_, d) => (
                                                        <option key={d} value={d}>
                                                            {d}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            <dl className='market-analysis__figures'>
                                                <div>
                                                    <dt>Over {barrier}</dt>
                                                    <dd>{fmt(stats.overPct)}</dd>
                                                </div>
                                                <div>
                                                    <dt>Under {barrier}</dt>
                                                    <dd>{fmt(stats.underPct)}</dd>
                                                </div>
                                                <div>
                                                    <dt>Equal</dt>
                                                    <dd>{fmt(stats.equalPct)}</dd>
                                                </div>
                                            </dl>
                                        </div>
                                        <div>
                                            <div className='market-analysis__section-head'>
                                                <h3>Matches / Differs</h3>
                                                <select
                                                    value={matchDigit}
                                                    onChange={e => setMatchDigit(Number(e.target.value))}
                                                    aria-label='Matches/Differs digit'
                                                >
                                                    {Array.from({ length: 10 }, (_, d) => (
                                                        <option key={d} value={d}>
                                                            {d}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            <dl className='market-analysis__figures'>
                                                <div>
                                                    <dt>Matches {matchDigit}</dt>
                                                    <dd>{fmt(stats.matchPct)}</dd>
                                                </div>
                                                <div>
                                                    <dt>Differs {matchDigit}</dt>
                                                    <dd>{fmt(100 - stats.matchPct)}</dd>
                                                </div>
                                            </dl>
                                        </div>
                                    </section>
                                </>
                            )}
                        </div>
                    )}
                    {tab === 'all' && (
                        <div className='market-analysis__body'>
                            <div className='market-analysis__controls'>
                                <select
                                    value={scanScope}
                                    onChange={e => setScanScope(e.target.value as TScanScope)}
                                    disabled={scanning}
                                    aria-label='Markets to scan'
                                >
                                    <option value='volatility'>Volatility indices</option>
                                    <option value='synthetic'>All derived indices</option>
                                    <option value='all'>Every open market</option>
                                </select>
                                <div className='market-analysis__segmented' aria-label='Ticks per market'>
                                    {SCAN_WINDOWS.map(w => (
                                        <button
                                            key={w}
                                            type='button'
                                            className={scanSize === w ? 'is-active' : ''}
                                            onClick={() => setScanSize(w)}
                                            disabled={scanning}
                                        >
                                            {w}
                                        </button>
                                    ))}
                                </div>
                                <button
                                    type='button'
                                    className='market-analysis__primary'
                                    onClick={runScan}
                                    disabled={scanning || !markets.length}
                                >
                                    {scanning ? `Scanning ${scanProgress.done}/${scanProgress.total}` : 'Scan markets'}
                                </button>
                            </div>
                            {!scanRows.length && !scanning && (
                                <p className='market-analysis__muted'>
                                    Scan to compare even/odd, rise/fall and digit frequencies across markets. Select a
                                    row to open that market.
                                </p>
                            )}
                            {sortedRows.length > 0 && (
                                <div className='market-analysis__table-wrap'>
                                    <table className='market-analysis__table'>
                                        <thead>
                                            <tr>
                                                {sortHeader('name', 'Market')}
                                                {sortHeader('evenPct', 'Even')}
                                                {sortHeader('oddPct', 'Odd')}
                                                {sortHeader('risePct', 'Rise')}
                                                {sortHeader('fallPct', 'Fall')}
                                                {sortHeader('mostPct', 'Most')}
                                                {sortHeader('leastPct', 'Least')}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {sortedRows.map(r => (
                                                <tr
                                                    key={r.symbol}
                                                    onClick={() => openMarket(r.symbol)}
                                                    tabIndex={0}
                                                    onKeyDown={e => {
                                                        if (e.key === 'Enter') openMarket(r.symbol);
                                                    }}
                                                >
                                                    <td>{r.name}</td>
                                                    <td>{r.evenPct.toFixed(1)}</td>
                                                    <td>{r.oddPct.toFixed(1)}</td>
                                                    <td>{r.risePct.toFixed(1)}</td>
                                                    <td>{r.fallPct.toFixed(1)}</td>
                                                    <td>
                                                        <b>{r.most}</b> {r.mostPct.toFixed(1)}
                                                    </td>
                                                    <td>
                                                        <b>{r.least}</b> {r.leastPct.toFixed(1)}
                                                    </td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}
                    <footer className='market-analysis__foot'>
                        Figures describe past ticks only. Each new tick is independent of them.
                    </footer>
                </aside>
            )}
        </>
    );
    return (
        <>
            <span ref={sentinelRef} className='market-analysis__sentinel' aria-hidden='true' />
            {docked ? (<div className={'market-analysis-dock ' + (open ? 'is-open ' : 'is-collapsed ') + themeClass}>{panel}</div>) : chartVisible && typeof document !== 'undefined' ? createPortal(panel, document.body) : null}
        </>
    );
});
export default MarketAnalysis;