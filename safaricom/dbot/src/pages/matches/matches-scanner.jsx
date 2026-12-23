// Matches Scanner: scans every market's recent ticks and suggests a digit for Matches
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { localize } from '@deriv-com/translations';
import { getPublicApi } from '../chart/deriv-public-api';
import './matches-scanner.css';

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const SCAN_TICKS = 1000;
// Recent window used for momentum in the prediction score
const RECENT_TICKS = 100;
// Markets requested at once
const BATCH_SIZE = 5;
const AUTO_INTERVALS = [15, 30, 60, 120];
const TOP_RESULTS = 6;
// A scan always lasts at least this long (5–10s), even when the data arrives sooner
const MIN_SCAN_MS = 7000;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// active_symbols/ticks give pip_size as a fraction (0.01); ticks_history gives a decimal count (2)
const pipToDecimals = pip => {
    const n = Number(pip);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n >= 1) return Math.round(n);
    return Math.max(0, Math.round(-Math.log10(n)));
};

// Fallback when the response has no pip_size: the most decimals seen in the prices
const decimalsFromPrices = prices =>
    prices.reduce((max, price) => Math.max(max, (String(price).split('.')[1] || '').length), 0);

const percentages = digits => {
    const counts = DIGITS.map(() => 0);
    digits.forEach(d => counts[d]++);
    return counts.map(c => (digits.length ? (c / digits.length) * 100 : 0));
};

/** Most/least appearing digit and a predicted digit for one market's tick prices. */
const analyse = (prices, decimals) => {
    const digits = prices
        .map(price => {
            const formatted = Number(price).toFixed(decimals);
            return parseInt(formatted[formatted.length - 1]);
        })
        .filter(d => !Number.isNaN(d));
    if (!digits.length) return null;

    const all = percentages(digits);
    const recent = percentages(digits.slice(-RECENT_TICKS));
    const order = [...DIGITS].sort((a, b) => all[b] - all[a]);
    // Prediction blends long-run frequency with recent momentum
    const score = DIGITS.map(d => all[d] * 0.6 + recent[d] * 0.4);
    const predicted = DIGITS.reduce((best, d) => (score[d] > score[best] ? d : best), 0);

    return {
        all,
        most: order[0],
        least: order[9],
        predicted,
        // Points above the 10% each digit gets by chance
        strength: score[predicted] - 10,
        recent: digits.slice(-12),
        ticks: digits.length,
    };
};

const strengthLabel = strength => {
    if (strength >= 2) return { text: localize('Strong'), tone: 'strong' };
    if (strength >= 1) return { text: localize('Moderate'), tone: 'moderate' };
    return { text: localize('Weak'), tone: 'weak' };
};

// onUseMarket (optional): what "Use on this market" does; falls back to onApply (switch market + digit)
const MatchesScanner = ({ symbols, activeMarket, disabled, onApply, onUseMarket, onLoadBot, loadingBot }) => {
    const [results, setResults] = useState([]);
    const [scanning, setScanning] = useState(false);
    const [progress, setProgress] = useState({ done: 0, total: 0, current: '' });
    const [error, setError] = useState(null);
    const [lastScan, setLastScan] = useState(null);
    const [selected, setSelected] = useState(null);
    const [auto, setAuto] = useState(false);
    const [autoApply, setAutoApply] = useState(false);
    const [intervalSec, setIntervalSec] = useState(30);
    const [countdown, setCountdown] = useState(30);
    const [showAll, setShowAll] = useState(true); // rank every volatility market, best to least
    const [elapsed, setElapsed] = useState(0); // ms into the current scan, drives the progress bar

    const scanningRef = useRef(false);
    const mounted = useRef(true);
    // Latest values for the async scan, so it never applies from a stale snapshot
    const latest = useRef({});
    latest.current = { autoApply, auto, disabled, onApply };

    useEffect(
        () => () => {
            mounted.current = false;
        },
        []
    );

    const scan = useCallback(async () => {
        if (scanningRef.current || !symbols.length) return;
        scanningRef.current = true;
        setScanning(true);
        setError(null);
        setProgress({ done: 0, total: symbols.length, current: symbols[0].display_name });
        const startedAt = Date.now();
        setElapsed(0);
        const clock = setInterval(() => setElapsed(Date.now() - startedAt), 100);

        const api = getPublicApi();
        const found = [];
        for (let i = 0; i < symbols.length; i += BATCH_SIZE) {
            const batch = symbols.slice(i, i + BATCH_SIZE);
            setProgress(p => ({ ...p, current: batch.map(s => s.display_name).join(' · ') }));
            // eslint-disable-next-line no-await-in-loop
            const batchResults = await Promise.all(
                batch.map(async s => {
                    try {
                        const response = await api.send({
                            ticks_history: s.symbol,
                            count: SCAN_TICKS,
                            end: 'latest',
                            style: 'ticks',
                        });
                        const prices = response?.history?.prices || [];
                        const decimals = pipToDecimals(response?.pip_size) ?? decimalsFromPrices(prices);
                        const analysis = analyse(prices, decimals);
                        return analysis && { ...analysis, symbol: s.symbol, name: s.display_name };
                    } catch (e) {
                        return null;
                    }
                })
            );
            if (!mounted.current) return clearInterval(clock);
            found.push(...batchResults.filter(Boolean));
            setProgress(p => ({ ...p, done: Math.min(p.total, i + batch.length) }));
        }

        // Keep analysing for the full scan time
        const remaining = MIN_SCAN_MS - (Date.now() - startedAt);
        if (remaining > 0) {
            setProgress(p => ({ ...p, current: localize('Analysing digit patterns…') }));
            await wait(remaining);
        }
        clearInterval(clock);
        if (!mounted.current) return;

        found.sort((a, b) => b.strength - a.strength);
        setResults(found);
        setSelected(found[0]?.symbol ?? null);
        setLastScan(new Date());
        if (!found.length) setError(localize('Could not read any market. Check your connection and try again.'));
        scanningRef.current = false;
        setScanning(false);

        const { autoApply: should_apply, auto: is_auto, disabled: is_busy, onApply: apply } = latest.current;
        if (found[0] && is_auto && should_apply && !is_busy) apply(found[0].symbol, found[0].predicted, true);
    }, [symbols]);

    // Scan all markets once as soon as the tab's market list arrives, so the cards show without a click
    const initialScanDone = useRef(false);
    useEffect(() => {
        if (initialScanDone.current || !symbols.length) return;
        initialScanDone.current = true;
        scan();
    }, [symbols, scan]);

    // Auto mode: scan now, then again every interval (the countdown pauses while a scan runs)
    useEffect(() => {
        if (!auto) return undefined;
        scan();
        setCountdown(intervalSec);
        const timer = setInterval(() => {
            if (scanningRef.current) return;
            setCountdown(c => {
                if (c <= 1) {
                    scan();
                    return intervalSec;
                }
                return c - 1;
            });
        }, 1000);
        return () => clearInterval(timer);
    }, [auto, intervalSec, scan]);

    const best = results.find(r => r.symbol === selected) || results[0];
    // Progress follows whichever is slower: the data or the scan clock
    const pct = progress.total ? Math.min(progress.done / progress.total, elapsed / MIN_SCAN_MS) * 100 : 0;
    const strength = best ? strengthLabel(best.strength) : null;

    return (
        <section className={`mxs ${scanning ? 'mxs--scanning' : ''}`}>
            <div className='mxs__head'>
                <div className='mxs__title'>
                    <span className='mxs__radar' aria-hidden='true'>
                        <span className='mxs__radar-sweep' />
                        <span className='mxs__radar-dot' />
                    </span>
                    <div>
                        <h3>{localize('Matches Scanner')}</h3>
                        <p className='mxs__sub'>
                            {scanning
                                ? localize('Scanning {{done}}/{{total}} markets…', {
                                      done: progress.done,
                                      total: progress.total,
                                  })
                                : lastScan
                                  ? localize('Last scan {{time}} · {{count}} markets · {{ticks}} ticks each', {
                                        time: lastScan.toLocaleTimeString(),
                                        count: results.length,
                                        ticks: SCAN_TICKS,
                                    })
                                  : localize('Scan all volatility markets and rank them from best to least')}
                        </p>
                    </div>
                </div>

                <div className='mxs__controls'>
                    <label className='mxs__switch'>
                        <input type='checkbox' checked={auto} onChange={e => setAuto(e.target.checked)} />
                        <span className='mxs__switch-track' />
                        <span>{localize('Auto scan')}</span>
                    </label>
                    <select
                        value={intervalSec}
                        onChange={e => setIntervalSec(Number(e.target.value))}
                        aria-label={localize('Auto scan interval')}
                    >
                        {AUTO_INTERVALS.map(s => (
                            <option key={s} value={s}>
                                {localize('Every {{s}}s', { s })}
                            </option>
                        ))}
                    </select>
                    <label className='mxs__switch'>
                        <input
                            type='checkbox'
                            checked={autoApply}
                            onChange={e => setAutoApply(e.target.checked)}
                            disabled={!auto}
                        />
                        <span className='mxs__switch-track' />
                        <span>{localize('Auto apply')}</span>
                    </label>
                    <button
                        type='button'
                        className='mxs__scan-btn'
                        onClick={scan}
                        disabled={scanning || !symbols.length}
                    >
                        <span className='mxs__scan-btn-ring' aria-hidden='true' />
                        {scanning ? localize('Scanning…') : localize('Scan markets')}
                    </button>
                </div>
            </div>

            {/* Progress / auto countdown */}
            <div className='mxs__progress' aria-hidden='true'>
                {scanning ? (
                    <span className='mxs__progress-fill' style={{ transform: `scaleX(${pct / 100})` }} />
                ) : (
                    auto && (
                        <span
                            className='mxs__progress-fill mxs__progress-fill--countdown'
                            style={{ transform: `scaleX(${countdown / intervalSec})` }}
                        />
                    )
                )}
            </div>
            {scanning && <p className='mxs__current'>{progress.current}</p>}
            {!scanning && auto && <p className='mxs__current'>{localize('Next scan in {{s}}s', { s: countdown })}</p>}

            {error && <div className='mxs__error'>{error}</div>}

            {/* Result cards: most, least, prediction */}
            <div className='mxs__cards'>
                <div className='mxs-card mxs-card--most'>
                    <span className='mxs-card__label'>{localize('Most appearing')}</span>
                    <DigitDisplay digit={best?.most} rolling={scanning} />
                    <span className='mxs-card__meta'>{best ? `${best.all[best.most].toFixed(1)}%` : '--'}</span>
                </div>
                <div className='mxs-card mxs-card--least'>
                    <span className='mxs-card__label'>{localize('Least appearing')}</span>
                    <DigitDisplay digit={best?.least} rolling={scanning} />
                    <span className='mxs-card__meta'>{best ? `${best.all[best.least].toFixed(1)}%` : '--'}</span>
                </div>
                <div className='mxs-card mxs-card--predict'>
                    <span className='mxs-card__label'>{localize('Prediction digit')}</span>
                    <DigitDisplay digit={best?.predicted} rolling={scanning} big />
                    <span className='mxs-card__meta'>
                        {best ? (
                            <>
                                <span className={`mxs-tone mxs-tone--${strength.tone}`}>{strength.text}</span>{' '}
                                {best.name}
                            </>
                        ) : (
                            localize('Press Scan markets')
                        )}
                    </span>
                    {best && (
                        <button
                            type='button'
                            className='mxs-card__apply'
                            onClick={() => (onUseMarket || onApply)(best.symbol, best.predicted)}
                            disabled={disabled}
                        >
                            {best.symbol === activeMarket
                                ? localize('Use digit {{d}}', { d: best.predicted })
                                : localize('Use on this market')}
                        </button>
                    )}
                </div>
            </div>

            {/* Ranked markets */}
            {results.length > 0 && !scanning && (
                <div className='mxs__list'>
                    <div className='mxs__list-head'>
                        <span>
                            {showAll
                                ? localize('All {{count}} volatility markets · best to least', { count: results.length })
                                : localize('Top {{count}} markets', { count: Math.min(TOP_RESULTS, results.length) })}
                        </span>
                        <div className='mxs__view' role='group' aria-label={localize('Results shown')}>
                            <button
                                type='button'
                                className={showAll ? 'is-on' : ''}
                                aria-pressed={showAll}
                                onClick={() => setShowAll(true)}
                            >
                                {localize('All markets')}
                            </button>
                            <button
                                type='button'
                                className={!showAll ? 'is-on' : ''}
                                aria-pressed={!showAll}
                                onClick={() => setShowAll(false)}
                            >
                                {localize('Top {{count}}', { count: TOP_RESULTS })}
                            </button>
                        </div>
                    </div>
                    {showAll && (
                        <div className='mxs-grid'>
                            {results.map((r, index) => {
                                const tone = strengthLabel(r.strength);
                                return (
                                    <div
                                        key={`${r.symbol}-${lastScan?.getTime()}`}
                                        className={`mxs-market ${r.symbol === best?.symbol ? 'mxs-market--active' : ''}`}
                                        style={{ animationDelay: `${Math.min(index, 12) * 50}ms` }}
                                    >
                                        <button
                                            type='button'
                                            className='mxs-market__head'
                                            onClick={() => setSelected(r.symbol)}
                                        >
                                            <span className='mxs-row__rank'>#{index + 1}</span>
                                            <span className='mxs-row__name'>{r.name}</span>
                                            <span className={`mxs-row__strength mxs-tone mxs-tone--${tone.tone}`}>
                                                {tone.text} {r.strength >= 0 ? '+' : ''}
                                                {r.strength.toFixed(2)}
                                            </span>
                                        </button>
                                        <div className='mxs-market__digits'>
                                            {DIGITS.map(d => (
                                                <span
                                                    key={d}
                                                    className={`mxs-market__digit ${d === r.most ? 'is-most' : ''} ${
                                                        d === r.least ? 'is-least' : ''
                                                    } ${d === r.predicted ? 'is-predicted' : ''}`}
                                                >
                                                    <b>{d}</b>
                                                    <small>{r.all[d].toFixed(1)}%</small>
                                                </span>
                                            ))}
                                        </div>
                                        {onLoadBot && (
                                            <button
                                                type='button'
                                                className='mxs-market__load'
                                                onClick={() => onLoadBot(r.symbol, r.predicted)}
                                                disabled={loadingBot}
                                            >
                                                {loadingBot
                                                    ? localize('Loading…')
                                                    : localize('Load bot · digit {{d}}', { d: r.predicted })}
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                    {!showAll && results.slice(0, TOP_RESULTS).map((r, index) => {
                        const max = Math.max(...r.all);
                        const tone = strengthLabel(r.strength);
                        return (
                            <button
                                type='button'
                                key={`${r.symbol}-${lastScan?.getTime()}`}
                                className={`mxs-row ${r.symbol === best?.symbol ? 'mxs-row--active' : ''}`}
                                style={{ animationDelay: `${Math.min(index, 12) * 70}ms` }}
                                onClick={() => setSelected(r.symbol)}
                            >
                                <span className='mxs-row__rank'>{index + 1}</span>
                                <span className='mxs-row__name'>{r.name}</span>
                                <span className='mxs-row__bars' aria-hidden='true'>
                                    {DIGITS.map(d => (
                                        <span
                                            key={d}
                                            className={`mxs-row__bar ${d === r.most ? 'is-most' : ''} ${
                                                d === r.least ? 'is-least' : ''
                                            } ${d === r.predicted ? 'is-predicted' : ''}`}
                                            style={{
                                                transform: `scaleY(${Math.max(0.08, r.all[d] / max)})`,
                                                transitionDelay: `${Math.min(index, 12) * 70 + d * 25}ms`,
                                            }}
                                        />
                                    ))}
                                </span>
                                <span
                                    className={`mxs-row__strength mxs-tone mxs-tone--${tone.tone}`}
                                    title={localize('Points above the 10% chance level')}
                                >
                                    {tone.text} {r.strength >= 0 ? '+' : ''}
                                    {r.strength.toFixed(2)}
                                </span>
                                <span className='mxs-row__digits'>
                                    <span className='is-most'>{r.most}</span>
                                    <span className='is-least'>{r.least}</span>
                                    <span className='is-predicted'>{r.predicted}</span>
                                </span>
                            </button>
                        );
                    })}
                    <div className='mxs__list-legend'>
                        <span className='is-most'>{localize('Most')}</span>
                        <span className='is-least'>{localize('Least')}</span>
                        <span className='is-predicted'>{localize('Prediction')}</span>
                    </div>
                </div>
            )}

            <p className='mxs__note'>
                {localize(
                    'Last digits on these markets are random. The prediction is the digit that has appeared most often lately, not a guaranteed result.'
                )}
            </p>
        </section>
    );
};

/** A digit that rolls through 0-9 while scanning and pops in when the result arrives. */
const DigitDisplay = ({ digit, rolling, big = false }) => (
    <span className={`mxs-digit ${big ? 'mxs-digit--big' : ''}`}>
        {rolling ? (
            <span className='mxs-digit__reel' aria-hidden='true'>
                {[...DIGITS, 0].map((d, i) => (
                    <span key={i}>{d}</span>
                ))}
            </span>
        ) : (
            <span key={digit ?? 'none'} className='mxs-digit__value'>
                {digit ?? '–'}
            </span>
        )}
    </span>
);

export default MatchesScanner;
