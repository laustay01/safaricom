import React from 'react';
import { Localize } from '@deriv-com/translations';
import { useStore } from '@/hooks/useStore';
import { generateDerivApiInstance, V2GetActiveToken } from '@/external/bot-skeleton/services/api/appId';
import { api_base } from '@/external/bot-skeleton';
import { ensureRotTradingApiReady, shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import { getAppId, getSocketURL } from '@/components/shared/utils/config/config';
import { contract_stages } from '@/constants/contract-stage';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import { isCopyTradingEnabled, replicateBuyBurst } from '@/services/v2-copy-trading.service';
import './tradeview-bot.scss';

type TCandle = {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
};

type TTick = {
    time: number;
    price: number;
};

const SYMBOLS = [
    { value: 'R_10', label: 'Volatility 10 Index' },
    { value: 'R_25', label: 'Volatility 25 Index' },
    { value: 'R_50', label: 'Volatility 50 Index' },
    { value: 'R_75', label: 'Volatility 75 Index' },
    { value: 'R_100', label: 'Volatility 100 Index' },
];

const MAX_CANDLES = 90;
const TIMEFRAME_OPTIONS = [1, 2, 3, 5, 10, 15];
const CANDLE_WIDTH = 8;
const CANDLE_GAP = 6;

const calcEmaSeries = (values: number[], period: number) => {
    if (!values.length) return [];
    const k = 2 / (period + 1);
    const ema: number[] = [values[0]];
    for (let i = 1; i < values.length; i += 1) {
        ema.push(values[i] * k + ema[i - 1] * (1 - k));
    }
    return ema;
};

const calcRsi = (values: number[], period = 14) => {
    if (values.length <= period) return 50;
    let gains = 0;
    let losses = 0;
    for (let i = values.length - period; i < values.length; i += 1) {
        const diff = values[i] - values[i - 1];
        if (diff > 0) gains += diff;
        if (diff < 0) losses += Math.abs(diff);
    }
    if (losses === 0) return 100;
    const rs = gains / losses;
    return 100 - 100 / (1 + rs);
};

const TradeviewBot = () => {
    const { client, run_panel, transactions } = useStore();
    const [symbol, setSymbol] = React.useState('R_10');
    const [timeframeMinutes, setTimeframeMinutes] = React.useState(1);
    const [ticks, setTicks] = React.useState<TTick[]>([]);
    const [lastPrice, setLastPrice] = React.useState<number | null>(null);
    const [isConnected, setIsConnected] = React.useState(false);
    const wsRef = React.useRef<WebSocket | null>(null);
    const tradeApiRef = React.useRef<any>(null);
    const isAuthorizingRef = React.useRef(false);
    const hasOpenContractRef = React.useRef(false);
    const noSignalCyclesRef = React.useRef(0);
    const chartRef = React.useRef<HTMLDivElement | null>(null);
    const snapBackTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const autoLoopRef = React.useRef<ReturnType<typeof setInterval> | null>(null);

    const [isAiOrbOpen, setIsAiOrbOpen] = React.useState(false);
    const [isAutoTrading, setIsAutoTrading] = React.useState(false);
    const [autoStatus, setAutoStatus] = React.useState('Idle');
    const [stake, setStake] = React.useState(0.35);
    const [minConfidence, setMinConfidence] = React.useState(62);
    const [maxConsecutiveLosses, setMaxConsecutiveLosses] = React.useState(3);
    const [maxSessionLoss, setMaxSessionLoss] = React.useState(4);
    const [stats, setStats] = React.useState({
        trades: 0,
        wins: 0,
        losses: 0,
        pnl: 0,
        consecutiveLosses: 0,
    });

    React.useEffect(() => {
        const ws = new WebSocket(`wss://${getSocketURL()}/websockets/v3?app_id=${getAppId()}`);
        wsRef.current = ws;

        ws.onopen = () => {
            setIsConnected(true);
            ws.send(
                JSON.stringify({
                    ticks_history: symbol,
                    count: 10000,
                    end: 'latest',
                    style: 'ticks',
                    subscribe: 1,
                })
            );
        };

        ws.onmessage = event => {
            try {
                const data = JSON.parse(event.data);
                if (data.error) return;

                if (data.history?.prices && data.history?.times) {
                    const prices: number[] = data.history.prices.map((p: string | number) => Number(p));
                    const times: number[] = data.history.times.map((t: string | number) => Number(t));

                    const mergedTicks = prices.map((price, i) => ({
                        price,
                        time: times[i],
                    }));
                    setTicks(mergedTicks);
                    setLastPrice(prices[prices.length - 1] ?? null);
                    return;
                }

                if (data.tick) {
                    const price = Number(data.tick.quote);
                    const epoch = Number(data.tick.epoch);
                    setLastPrice(price);
                    setTicks(prev => [...prev, { price, time: epoch }]);
                }
            } catch {
                // ignore malformed events
            }
        };

        ws.onclose = () => setIsConnected(false);
        ws.onerror = () => setIsConnected(false);

        return () => {
            ws.close();
        };
    }, [symbol, timeframeMinutes]);

    const candles = React.useMemo(() => {
        if (!ticks.length) return [];
        const tfSec = Math.max(1, timeframeMinutes) * 60;
        const list: TCandle[] = [];
        for (let i = 0; i < ticks.length; i += 1) {
            const tick = ticks[i];
            const bucket = Math.floor(tick.time / tfSec) * tfSec;
            const last = list[list.length - 1];
            if (!last || last.time !== bucket) {
                list.push({ time: bucket, open: tick.price, high: tick.price, low: tick.price, close: tick.price });
            } else {
                last.high = Math.max(last.high, tick.price);
                last.low = Math.min(last.low, tick.price);
                last.close = tick.price;
            }
        }
        return list.slice(-MAX_CANDLES);
    }, [ticks, timeframeMinutes]);

    const ranges = React.useMemo(() => {
        if (!candles.length) return { min: 0, max: 1 };
        let min = Number.POSITIVE_INFINITY;
        let max = Number.NEGATIVE_INFINITY;
        candles.forEach(c => {
            min = Math.min(min, c.low);
            max = Math.max(max, c.high);
        });
        if (min === max) max = min + 1;
        return { min, max };
    }, [candles]);

    const mapY = (price: number) => ((ranges.max - price) / (ranges.max - ranges.min)) * 100;
    const chartInnerWidth = Math.max(1000, candles.length * (CANDLE_WIDTH + CANDLE_GAP));

    const closeSeries = React.useMemo(() => candles.map(c => c.close), [candles]);
    const ema9Series = React.useMemo(() => calcEmaSeries(closeSeries, 9), [closeSeries]);
    const ema21Series = React.useMemo(() => calcEmaSeries(closeSeries, 21), [closeSeries]);

    const buildLinePath = React.useCallback(
        (series: number[]) => {
            if (!series.length) return '';
            return series
                .map((v, i) => {
                    const x = i * (CANDLE_WIDTH + CANDLE_GAP) + CANDLE_WIDTH / 2;
                    const y = (mapY(v) / 100) * 420;
                    return `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
                })
                .join(' ');
        },
        [mapY]
    );

    const ai = React.useMemo(() => {
        const closes = candles.map(c => c.close);
        if (closes.length < 35) {
            return {
                verdict: 'Collecting data...',
                strength: 'Low',
                reasons: ['Need at least 35 candles for stable MACD/EMA/RSI analysis.'],
                macd: 0,
                signal: 0,
                histogram: [],
                rsi: 50,
                emaFast: null as number | null,
                emaSlow: null as number | null,
                confidence: 0,
                direction: 'WAIT' as 'RISE' | 'FALL' | 'WAIT',
            };
        }

        const ema9 = calcEmaSeries(closes, 9);
        const ema21 = calcEmaSeries(closes, 21);
        const ema12 = calcEmaSeries(closes, 12);
        const ema26 = calcEmaSeries(closes, 26);
        const macdLine = closes.map((_, i) => (ema12[i] ?? 0) - (ema26[i] ?? 0));
        const signalLine = calcEmaSeries(macdLine, 9);
        const hist = macdLine.map((m, i) => m - (signalLine[i] ?? 0));
        const rsi = calcRsi(closes, 14);

        const last = closes.length - 1;
        const macd = macdLine[last] ?? 0;
        const signal = signalLine[last] ?? 0;
        const histNow = hist[last] ?? 0;
        const histPrev = hist[last - 1] ?? histNow;
        const emaFast = ema9[last] ?? null;
        const emaSlow = ema21[last] ?? null;
        const price = closes[last];

        const bullishCount =
            (price > (emaFast ?? price) ? 1 : 0) +
            ((emaFast ?? price) > (emaSlow ?? price) ? 1 : 0) +
            (macd > signal ? 1 : 0) +
            (histNow > histPrev ? 1 : 0) +
            (rsi > 50 && rsi < 75 ? 1 : 0);

        const bearishCount =
            (price < (emaFast ?? price) ? 1 : 0) +
            ((emaFast ?? price) < (emaSlow ?? price) ? 1 : 0) +
            (macd < signal ? 1 : 0) +
            (histNow < histPrev ? 1 : 0) +
            (rsi < 50 && rsi > 25 ? 1 : 0);

        const reasons: string[] = [];
        if (price > (emaFast ?? price)) reasons.push('Price above EMA9 (short-term bullish momentum).');
        if (price < (emaFast ?? price)) reasons.push('Price below EMA9 (short-term bearish momentum).');
        if ((emaFast ?? price) > (emaSlow ?? price)) reasons.push('EMA9 above EMA21 (trend support for rise).');
        if ((emaFast ?? price) < (emaSlow ?? price)) reasons.push('EMA9 below EMA21 (trend support for fall).');
        reasons.push(`MACD ${macd >= signal ? 'above' : 'below'} signal (${macd.toFixed(3)} vs ${signal.toFixed(3)}).`);
        reasons.push(`RSI at ${rsi.toFixed(1)} (${rsi > 70 ? 'overbought' : rsi < 30 ? 'oversold' : 'neutral zone'}).`);

        let verdict = 'Wait / Mixed';
        let strength = 'Medium';
        let confidence = 45;
        let direction: 'RISE' | 'FALL' | 'WAIT' = 'WAIT';
        if (bullishCount >= 4 && bullishCount > bearishCount) {
            verdict = 'Strong Rise Bias';
            strength = 'High';
            confidence = 65 + bullishCount * 6;
            direction = 'RISE';
        } else if (bearishCount >= 4 && bearishCount > bullishCount) {
            verdict = 'Strong Fall Bias';
            strength = 'High';
            confidence = 65 + bearishCount * 6;
            direction = 'FALL';
        } else if (bullishCount > bearishCount) {
            verdict = 'Mild Rise Bias';
            confidence = 52 + bullishCount * 5;
            direction = 'RISE';
        } else if (bearishCount > bullishCount) {
            verdict = 'Mild Fall Bias';
            confidence = 52 + bearishCount * 5;
            direction = 'FALL';
        }

        if ((rsi > 74 && direction === 'RISE') || (rsi < 26 && direction === 'FALL')) {
            confidence -= 16;
            reasons.push('Momentum is stretched (RSI extreme), reducing confidence.');
        }
        confidence = Math.max(5, Math.min(99, confidence));

        return {
            verdict,
            strength,
            confidence,
            direction,
            reasons,
            macd,
            signal,
            histogram: hist.slice(-30),
            rsi,
            emaFast,
            emaSlow,
        };
    }, [candles]);

    const stopAutoTrader = React.useCallback((reason = 'Stopped') => {
        if (autoLoopRef.current) {
            clearInterval(autoLoopRef.current);
            autoLoopRef.current = null;
        }
        run_panel?.setHasOpenContract(false);
        run_panel?.setIsRunning(false);
        run_panel?.setContractStage(contract_stages.CONTRACT_CLOSED);
        hasOpenContractRef.current = false;
        noSignalCyclesRef.current = 0;
        setAutoStatus(reason);
        setIsAutoTrading(false);
    }, [run_panel]);

    const ensureTradeApiAuthorized = React.useCallback(async () => {
        if (tradeApiRef.current) return tradeApiRef.current;
        if (isAuthorizingRef.current) return null;

        isAuthorizingRef.current = true;
        try {
            if (shouldUseRotTradingApi()) {
                await ensureRotTradingApiReady();
                if (!api_base.api || !api_base.is_authorized) {
                    throw new Error('Selected real account is not authorized.');
                }
                tradeApiRef.current = api_base.api;
                return api_base.api;
            }

            const api = generateDerivApiInstance();
            const token = V2GetActiveToken();
            if (!token) {
                setAutoStatus('No auth token. Please login first.');
                return null;
            }
            await api.authorize(token);
            tradeApiRef.current = api;
            return api;
        } catch {
            setAutoStatus('Authorization failed. Retry after reconnect/login.');
            return null;
        } finally {
            isAuthorizingRef.current = false;
        }
    }, []);

    const executeAutoTrade = React.useCallback(
        async (direction: 'RISE' | 'FALL') => {
            if (hasOpenContractRef.current) return;
            const api = await ensureTradeApiAuthorized();
            if (!api) return;

            hasOpenContractRef.current = true;
            const tradeType = direction === 'RISE' ? 'CALL' : 'PUT';
            const currency = client?.currency || 'USD';
            setAutoStatus(`Entering ${direction} on ${symbol}...`);

            try {
                const buyReq = {
                    buy: '1',
                    price: Math.max(0.35, Number(stake) || 0.35),
                    parameters: {
                        amount: Math.max(0.35, Number(stake) || 0.35),
                        basis: 'stake',
                        contract_type: tradeType,
                        currency,
                        duration: 1,
                        duration_unit: 't',
                        symbol,
                    },
                };

                const replication_id = `${Date.now()}-${Math.random()}`;
                const stakePrice = Math.max(0.35, Number(stake) || 0.35);
                if (!shouldUseRotTradingApi() && isCopyTradingEnabled()) {
                    globalObserver.emit('replicator.prepare', {
                        mode: 'parameters',
                        request: buyReq,
                        contract_type: tradeType,
                        replication_id,
                    });
                    void replicateBuyBurst({
                        request: buyReq,
                        price: stakePrice,
                        contract_type: tradeType,
                        replication_id,
                    });
                }

                const { buy, error } = await api.buy(buyReq);
                if (error || !buy?.contract_id) throw new Error(error?.message || 'Buy failed');
                if (!shouldUseRotTradingApi() && isCopyTradingEnabled()) {
                    globalObserver.emit('replicator.purchase', {
                        mode: 'parameters',
                        request: buyReq,
                        contract_type: tradeType,
                        primary_contract_id: buy.contract_id,
                        replication_id,
                    });
                }
                run_panel?.setHasOpenContract(true);
                run_panel?.setContractStage(contract_stages.PURCHASE_SENT);
                transactions?.onBotContractEvent?.({
                    contract_id: buy.contract_id,
                    transaction_ids: { buy: buy.transaction_id },
                    buy_price: buy.buy_price,
                    currency,
                    contract_type: tradeType,
                    underlying: symbol,
                    date_start: Math.floor(Date.now() / 1000),
                    status: 'open',
                });

                const pocResp = await api.send({
                    proposal_open_contract: 1,
                    contract_id: buy.contract_id,
                    subscribe: 1,
                });
                if (pocResp?.error) throw new Error(pocResp.error.message || 'POC subscribe failed');

                const settled: any = await new Promise(resolve => {
                    const onMsg = (evt: MessageEvent) => {
                        try {
                            const data = JSON.parse(evt.data);
                            if (data?.msg_type !== 'proposal_open_contract') return;
                            const poc = data.proposal_open_contract;
                            if (String(poc?.contract_id) !== String(buy.contract_id)) return;
                            if (poc?.is_sold || poc?.status === 'sold') {
                                api.connection?.removeEventListener('message', onMsg);
                                transactions?.onBotContractEvent?.(poc);
                                resolve(poc);
                            }
                        } catch {
                            // ignore malformed
                        }
                    };
                    api.connection?.addEventListener('message', onMsg);
                });

                const profit = Number(settled?.profit || 0);
                setStats(prev => {
                    const win = profit > 0;
                    return {
                        trades: prev.trades + 1,
                        wins: prev.wins + (win ? 1 : 0),
                        losses: prev.losses + (win ? 0 : 1),
                        pnl: prev.pnl + profit,
                        consecutiveLosses: win ? 0 : prev.consecutiveLosses + 1,
                    };
                });
                setAutoStatus(
                    `${direction} settled: ${profit >= 0 ? '+' : ''}${profit.toFixed(2)} ${currency}. Monitoring next setup...`
                );
                run_panel?.setHasOpenContract(false);
                run_panel?.setContractStage(contract_stages.CONTRACT_CLOSED);
            } catch {
                setAutoStatus('Trade failed. AI paused for safety.');
                stopAutoTrader('Trade failed. Auto-trader stopped.');
            } finally {
                hasOpenContractRef.current = false;
            }
        },
        [client?.currency, ensureTradeApiAuthorized, run_panel, stake, stopAutoTrader, symbol, transactions]
    );

    React.useEffect(() => {
        if (!isAutoTrading) return;

        autoLoopRef.current = setInterval(() => {
            if (hasOpenContractRef.current) return;

            if (stats.consecutiveLosses >= maxConsecutiveLosses) {
                stopAutoTrader('Stopped: max consecutive losses reached.');
                return;
            }
            if (stats.pnl <= -Math.abs(maxSessionLoss)) {
                stopAutoTrader('Stopped: max session loss reached.');
                return;
            }

            if (ai.direction === 'WAIT' || ai.confidence < minConfidence) {
                noSignalCyclesRef.current += 1;
                setAutoStatus(`Scanning... confidence ${ai.confidence.toFixed(0)}% (waiting for cleaner setup)`);
                if (noSignalCyclesRef.current >= 12) {
                    stopAutoTrader('Stopped: market unclear, no safe recovery zone.');
                }
                return;
            }

            noSignalCyclesRef.current = 0;
            void executeAutoTrade(ai.direction);
        }, 2500);

        return () => {
            if (autoLoopRef.current) {
                clearInterval(autoLoopRef.current);
                autoLoopRef.current = null;
            }
        };
    }, [
        ai.confidence,
        ai.direction,
        executeAutoTrade,
        isAutoTrading,
        maxConsecutiveLosses,
        maxSessionLoss,
        minConfidence,
        stats.consecutiveLosses,
        stats.pnl,
        stopAutoTrader,
    ]);

    const scrollToLiveEdge = React.useCallback((smooth = false) => {
        const chart = chartRef.current;
        if (!chart) return;
        chart.scrollTo({
            left: chart.scrollWidth,
            behavior: smooth ? 'smooth' : 'auto',
        });
    }, []);

    React.useEffect(() => {
        scrollToLiveEdge(false);
    }, [symbol, timeframeMinutes, scrollToLiveEdge]);

    React.useEffect(() => {
        scrollToLiveEdge(true);
    }, [candles.length, scrollToLiveEdge]);

    React.useEffect(() => {
        return () => {
            if (snapBackTimerRef.current) {
                clearTimeout(snapBackTimerRef.current);
            }
        };
    }, []);

    const onChartScroll = React.useCallback(() => {
        if (snapBackTimerRef.current) {
            clearTimeout(snapBackTimerRef.current);
        }
        snapBackTimerRef.current = setTimeout(() => {
            scrollToLiveEdge(true);
        }, 1800);
    }, [scrollToLiveEdge]);

    return (
        <div className='tradeview-bot'>
            <div className='tradeview-bot__header'>
                <h2>
                    <Localize i18n_default_text='Tradeview Bot' />
                </h2>
                <div className='tradeview-bot__controls'>
                    <select value={symbol} onChange={e => setSymbol(e.target.value)}>
                        {SYMBOLS.map(s => (
                            <option key={s.value} value={s.value}>
                                {s.label}
                            </option>
                        ))}
                    </select>
                    <select value={timeframeMinutes} onChange={e => setTimeframeMinutes(Number(e.target.value))}>
                        {TIMEFRAME_OPTIONS.map(tf => (
                            <option key={tf} value={tf}>
                                {tf}m
                            </option>
                        ))}
                    </select>
                </div>
            </div>

            <div className='tradeview-bot__meta'>
                <span className={isConnected ? 'ok' : 'bad'}>{isConnected ? 'Live' : 'Disconnected'}</span>
                <span>Price: {lastPrice ? lastPrice.toFixed(5) : '--'}</span>
                <span>Candles: {candles.length}</span>
            </div>

            <div className='tradeview-bot__ai'>
                <div className='tradeview-bot__ai-head'>
                    <strong>AI Tick Decision Assistant</strong>
                    <span
                        className={`tradeview-bot__badge ${
                            ai.verdict.includes('Rise') ? 'rise' : ai.verdict.includes('Fall') ? 'fall' : 'wait'
                        }`}
                    >
                        {ai.verdict} ({ai.strength})
                    </span>
                </div>
                <div className='tradeview-bot__ai-metrics'>
                    <span>EMA9: {ai.emaFast ? ai.emaFast.toFixed(3) : '--'}</span>
                    <span>EMA21: {ai.emaSlow ? ai.emaSlow.toFixed(3) : '--'}</span>
                    <span>MACD: {ai.macd.toFixed(3)}</span>
                    <span>Signal: {ai.signal.toFixed(3)}</span>
                    <span>RSI: {ai.rsi.toFixed(1)}</span>
                    <span>Confidence: {ai.confidence.toFixed(0)}%</span>
                </div>
                <div className='tradeview-bot__macd'>
                    {ai.histogram.map((v, i) => (
                        <div
                            key={`${i}-${v}`}
                            className={`tradeview-bot__macd-bar ${v >= 0 ? 'rise' : 'fall'}`}
                            style={{ height: `${Math.min(100, Math.max(8, Math.abs(v) * 250))}%` }}
                            title={v.toFixed(4)}
                        />
                    ))}
                </div>
                <ul className='tradeview-bot__reasons'>
                    {ai.reasons.slice(0, 4).map(reason => (
                        <li key={reason}>{reason}</li>
                    ))}
                </ul>
            </div>

            <div className='tradeview-bot__chart' ref={chartRef} onScroll={onChartScroll}>
                <div className='tradeview-bot__chart-inner' style={{ width: `${chartInnerWidth}px` }}>
                    <svg
                        className='tradeview-bot__overlay'
                        viewBox={`0 0 ${chartInnerWidth} 420`}
                        preserveAspectRatio='none'
                    >
                        <path d={buildLinePath(ema9Series)} className='tradeview-bot__line tradeview-bot__line--ema9' />
                        <path
                            d={buildLinePath(ema21Series)}
                            className='tradeview-bot__line tradeview-bot__line--ema21'
                        />
                    </svg>
                    <div className='tradeview-bot__scan-line' />
                    <div className='tradeview-bot__candles-row'>
                        {candles.map(candle => {
                            const isRise = candle.close >= candle.open;
                            const bodyTop = mapY(Math.max(candle.open, candle.close));
                            const bodyBottom = mapY(Math.min(candle.open, candle.close));
                            const wickTop = mapY(candle.high);
                            const wickBottom = mapY(candle.low);
                            return (
                                <div className='tradeview-bot__candle' key={candle.time}>
                                    <div
                                        className={`tradeview-bot__wick ${isRise ? 'rise' : 'fall'}`}
                                        style={{ top: `${wickTop}%`, height: `${Math.max(wickBottom - wickTop, 1)}%` }}
                                    />
                                    <div
                                        className={`tradeview-bot__body ${isRise ? 'rise' : 'fall'}`}
                                        style={{ top: `${bodyTop}%`, height: `${Math.max(bodyBottom - bodyTop, 0.8)}%` }}
                                    />
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>

            <button
                className={`tradeview-bot__orb ${isAutoTrading ? 'active' : ''}`}
                type='button'
                onClick={() => setIsAiOrbOpen(v => !v)}
                aria-label='Tradeview AI Auto Trader'
            >
                <span className='tradeview-bot__orb-ring' />
                <span className='tradeview-bot__orb-core'>AI</span>
            </button>

            {isAiOrbOpen && (
                <div className='tradeview-bot__orb-panel'>
                    <div className='tradeview-bot__orb-title'>Tradeview AI Auto Trader</div>
                    <div className='tradeview-bot__orb-grid'>
                        <label>
                            Stake
                            <input
                                type='number'
                                min={0.35}
                                step={0.01}
                                value={stake}
                                onChange={e => setStake(Number(e.target.value))}
                                disabled={isAutoTrading}
                            />
                        </label>
                        <label>
                            Min Confidence %
                            <input
                                type='number'
                                min={45}
                                max={95}
                                step={1}
                                value={minConfidence}
                                onChange={e => setMinConfidence(Number(e.target.value))}
                                disabled={isAutoTrading}
                            />
                        </label>
                        <label>
                            Max Consecutive Losses
                            <input
                                type='number'
                                min={1}
                                max={8}
                                step={1}
                                value={maxConsecutiveLosses}
                                onChange={e => setMaxConsecutiveLosses(Number(e.target.value))}
                                disabled={isAutoTrading}
                            />
                        </label>
                        <label>
                            Max Session Loss
                            <input
                                type='number'
                                min={1}
                                step={0.5}
                                value={maxSessionLoss}
                                onChange={e => setMaxSessionLoss(Number(e.target.value))}
                                disabled={isAutoTrading}
                            />
                        </label>
                    </div>
                    <div className='tradeview-bot__orb-stats'>
                        <span>Trades: {stats.trades}</span>
                        <span>Wins: {stats.wins}</span>
                        <span>Losses: {stats.losses}</span>
                        <span>P/L: {stats.pnl.toFixed(2)}</span>
                    </div>
                    <div className='tradeview-bot__orb-status'>{autoStatus}</div>
                    <div className='tradeview-bot__orb-actions'>
                        {!isAutoTrading ? (
                            <button
                                type='button'
                                onClick={() => {
                                    setStats({ trades: 0, wins: 0, losses: 0, pnl: 0, consecutiveLosses: 0 });
                                    noSignalCyclesRef.current = 0;
                                    run_panel?.toggleDrawer(true);
                                    run_panel?.setActiveTabIndex(1);
                                    if (run_panel) run_panel.run_id = `tradeview-ai-${Date.now()}`;
                                    run_panel?.setIsRunning(true);
                                    run_panel?.setContractStage(contract_stages.STARTING);
                                    setAutoStatus('AI started. Monitoring candles and indicators...');
                                    setIsAutoTrading(true);
                                }}
                            >
                                Start Auto Trader
                            </button>
                        ) : (
                            <button type='button' className='stop' onClick={() => stopAutoTrader('Stopped by user')}>
                                Stop
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
};

export default TradeviewBot;
