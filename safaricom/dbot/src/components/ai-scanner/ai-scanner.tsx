import React from 'react';
import { observer } from 'mobx-react-lite';
import Modal from '@/components/shared_ui/modal';
import { useStore } from '@/hooks/useStore';
import { DBOT_TABS } from '@/constants/bot-contents';
import { displayNameOf, getPublicApi, symbolOf } from '@/pages/chart/deriv-public-api';
import { save_types } from '@/external/bot-skeleton/constants/save-type';
import { load } from '@/external/bot-skeleton/scratch/utils';
import { fetchXmlWithCache } from '@/utils/freebots-cache';
import { DEFAULT_ENTRY_PARAMS, ENTRY_TEMPLATE_FILE, HIDDEN_TABS, PROFILES, SCAN_MODES } from './constants';
import {
    computeQuality,
    fmtQuality,
    getLastDigit,
    getPipDecimals,
    parseFiniteNumber,
    parseNumberInput,
} from './scoring';
import { applyAiSignalTemplate, normalizeEntryParams } from './template';
import { TEntryParams, TScanSignal, TStopReason } from './types';
import './ai-scanner.scss';
const BUTTON_SIZE = 64;

const AiScannerButton = observer(() => {
    const { dashboard, run_panel, transactions } = useStore();
    const { active_tab, setActiveTab, setPendingFreeBot } = dashboard;

    const [isEntryScannerOpen, setIsEntryScannerOpen] = React.useState(false);
    const [isDeepScanning, setIsDeepScanning] = React.useState(false);
    const [isLoadingBot, setIsLoadingBot] = React.useState(false);
    const [status, setStatus] = React.useState('Ready to scan markets');
    const [signal, setSignal] = React.useState<TScanSignal | null>(null);
    const [progress, setProgress] = React.useState({ current: 0, total: 0, market: '' });
    const [tickCount, setTickCount] = React.useState(3000);
    const [scanMode, setScanMode] = React.useState(0);
    const [showParamsPopup, setShowParamsPopup] = React.useState(false);
    const [entryParams, setEntryParams] = React.useState<TEntryParams>(DEFAULT_ENTRY_PARAMS);
    const [isScanCompleted, setIsScanCompleted] = React.useState(false);

    // ── Draggable position ──────────────────────────────────────────────────
    const [pos, setPos] = React.useState(() => ({
        x: window.innerWidth - BUTTON_SIZE - 20,
        y: window.innerHeight - BUTTON_SIZE - 110,
    }));
    const isDragging = React.useRef(false);
    const hasDragged = React.useRef(false);
    const dragOffset = React.useRef({ x: 0, y: 0 });

    React.useEffect(() => {
        const clamp = (v: number, max: number) => Math.max(0, Math.min(max, v));

        const onMove = (clientX: number, clientY: number) => {
            if (!isDragging.current) return;
            hasDragged.current = true;
            setPos({
                x: clamp(clientX - dragOffset.current.x, window.innerWidth - BUTTON_SIZE),
                y: clamp(clientY - dragOffset.current.y, window.innerHeight - BUTTON_SIZE),
            });
        };

        const onMouseMove = (e: MouseEvent) => onMove(e.clientX, e.clientY);
        const onTouchMove = (e: TouchEvent) => {
            // Never block page/tabs scrolling unless the AI button is actively being dragged.
            if (!isDragging.current || e.touches.length === 0) return;
            e.preventDefault();
            onMove(e.touches[0].clientX, e.touches[0].clientY);
        };
        const onEnd = () => {
            isDragging.current = false;
        };

        window.addEventListener('mousemove', onMouseMove);
        window.addEventListener('mouseup', onEnd);
        window.addEventListener('touchmove', onTouchMove, { passive: false });
        window.addEventListener('touchend', onEnd);
        return () => {
            window.removeEventListener('mousemove', onMouseMove);
            window.removeEventListener('mouseup', onEnd);
            window.removeEventListener('touchmove', onTouchMove);
            window.removeEventListener('touchend', onEnd);
        };
    }, []);

    const startDrag = (clientX: number, clientY: number) => {
        isDragging.current = true;
        hasDragged.current = false;
        dragOffset.current = { x: clientX - pos.x, y: clientY - pos.y };
    };

    const shouldShow = !HIDDEN_TABS.includes(active_tab);

    const openModal = () => {
        if (hasDragged.current) return; // ignore click after drag
        setIsEntryScannerOpen(true);
    };

    const closeModal = () => {
        setIsEntryScannerOpen(false);
        setShowParamsPopup(false);
    };

    const deepScan = React.useCallback(async () => {
        // Market data is on the public channel, so scanning works without a logged-in account
        const api = getPublicApi();

        setIsDeepScanning(true);
        setSignal(null);
        setShowParamsPopup(false);
        setProgress({ current: 0, total: 0, market: '' });
        setStopReason('idle');
        setStatus('Loading synthetic random index markets...');
        setIsScanCompleted(false);

        try {
            const activeSymbolsResp: any = await api.send({ active_symbols: 'brief' });
            const activeSymbols: any[] = activeSymbolsResp?.active_symbols ?? [];

            // New API names the fields underlying_symbol / underlying_symbol_name; legacy uses symbol / display_name
            const randomIndexMarkets = activeSymbols
                .filter(s => s?.submarket === 'random_index')
                .map(s => ({ symbol: symbolOf(s), display_name: displayNameOf(s) }))
                .filter(s => s.symbol);
            if (!randomIndexMarkets.length) {
                setStatus('No random index markets found.');
                return;
            }

            const count = Math.min(Math.max(Math.floor(tickCount || 500), 100), 5000);
            const modeConfig = SCAN_MODES[scanMode];
            const profilesToTry = PROFILES.filter(
                p =>
                    (p.contractType === 'DIGITOVER' && p.initialPrediction === modeConfig.overPred) ||
                    (p.contractType === 'DIGITUNDER' && p.initialPrediction === modeConfig.underPred)
            );

            let best: TScanSignal | null = null;

            setProgress({ current: 0, total: randomIndexMarkets.length, market: '' });

            for (let i = 0; i < randomIndexMarkets.length; i += 1) {
                const m = randomIndexMarkets[i];
                setProgress({ current: i + 1, total: randomIndexMarkets.length, market: m?.display_name ?? '' });
                setStatus(`Scanning ${m.display_name} (${i + 1}/${randomIndexMarkets.length})...`);

                try {
                    const ticksResp: any = await api.send({
                        ticks_history: m.symbol,
                        count,
                        end: 'latest',
                        style: 'ticks',
                    });

                    const prices: number[] = (ticksResp?.history?.prices ?? [])
                        .map((p: unknown) => parseFiniteNumber(p))
                        .filter((p: number | null) => p !== null) as number[];

                    if (prices.length < 100) continue;

                    // Prices arrive as numbers, so trailing zeros are lost; prefer the pip_size the server reports
                    const pip = Number(ticksResp?.pip_size);
                    const decimals =
                        Number.isFinite(pip) && pip > 0
                            ? pip >= 1
                                ? Math.round(pip)
                                : Math.round(-Math.log10(pip))
                            : Math.max(...prices.slice(-50).map(getPipDecimals));
                    const digits: number[] = prices
                        .map(p => getLastDigit(p, decimals))
                        .filter((d: number | null) => d !== null) as number[];

                    if (digits.length < 100) continue;

                    for (const profile of profilesToTry) {
                        for (let entryDigit = 0; entryDigit <= 9; entryDigit += 1) {
                            const metrics = computeQuality(digits, profile, entryDigit);
                            if (
                                metrics.sampleSize < 18 ||
                                metrics.recentSampleSize < 8 ||
                                metrics.validationWinRate < 0.45
                            )
                                continue;

                            const candidate: TScanSignal = {
                                symbol: m.symbol,
                                marketName: m.display_name,
                                profile,
                                entryPointDigit: entryDigit,
                                winRate: metrics.winRate,
                                sampleSize: metrics.sampleSize,
                                qualityScore: metrics.qualityScore,
                                confidenceScore: metrics.confidenceScore,
                                recentWinRate: metrics.recentWinRate,
                                validationWinRate: metrics.validationWinRate,
                                recentSampleSize: metrics.recentSampleSize,
                            };

                            const replace =
                                !best ||
                                candidate.qualityScore > best.qualityScore ||
                                (candidate.qualityScore === best.qualityScore &&
                                    candidate.confidenceScore > best.confidenceScore) ||
                                (candidate.qualityScore === best.qualityScore &&
                                    candidate.confidenceScore === best.confidenceScore &&
                                    candidate.winRate > best.winRate) ||
                                (candidate.qualityScore === best.qualityScore &&
                                    candidate.confidenceScore === best.confidenceScore &&
                                    candidate.winRate === best.winRate &&
                                    candidate.sampleSize > best.sampleSize);

                            if (replace) best = candidate;
                        }
                    }
                } catch {
                    // Ignore per-market failures, keep scanning
                }
            }

            if (!best) {
                setStatus('No valid signal found. Increase ticks or scan again.');
                return;
            }

            setSignal(best);
            setIsScanCompleted(true);
            setStatus(
                `Best market: ${best.marketName} | ${best.profile.label} | Entry ${best.entryPointDigit} | Quality ${fmtQuality(
                    best.qualityScore
                )}`
            );
        } catch {
            setStatus('Deep scan failed. Please try again.');
        } finally {
            setIsDeepScanning(false);
        }
    }, [tickCount, scanMode]);

    const openPopupIfReady = () => {
        if (!signal) {
            setStatus('Scan first to get best market and entry point.');
            return;
        }
        setShowParamsPopup(true);
    };

    const watcherRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
    const runParamsRef = React.useRef<TEntryParams | null>(null);
    const [isContinuousRunning, setIsContinuousRunning] = React.useState(false);
    const [stopReason, setStopReason] = React.useState<TStopReason>('idle');

    const stopBot = React.useCallback(() => {
        setIsContinuousRunning(false);
        if (watcherRef.current) {
            clearInterval(watcherRef.current);
            watcherRef.current = null;
        }
        if (run_panel.is_running) {
            run_panel.onStopBotClick();
        }
        setStopReason('manual');
        setStatus('⛔ Stopped manually by user.');
    }, [run_panel]);

    const loadBot = React.useCallback(
        async (shouldRun: boolean) => {
            if (!signal) {
                setStatus('Scan first to get best market and entry point.');
                return;
            }

            const workspace = (window as any).Blockly?.derivWorkspace;
            if (shouldRun && !workspace) {
                setStatus('Blockly workspace not ready. Open Bot Builder once, then try again.');
                return;
            }

            setIsLoadingBot(true);
            try {
                let templateXml: string | null = null;
                try {
                    const res = await fetch(`/xml/${encodeURIComponent(ENTRY_TEMPLATE_FILE)}`, { cache: 'no-store' });
                    if (res.ok) templateXml = await res.text();
                } catch {
                    // fall through to cached version as last resort
                }
                if (!templateXml) templateXml = await fetchXmlWithCache(ENTRY_TEMPLATE_FILE);
                if (!templateXml) {
                    setStatus(`Could not load template: ${ENTRY_TEMPLATE_FILE}`);
                    return;
                }

                const normalizedParams = normalizeEntryParams(entryParams);
                const filledXml = applyAiSignalTemplate(templateXml, signal, normalizedParams);
                const botName = `AI Scanner - ${signal.marketName} - ${signal.profile.label}`;

                if (workspace) {
                    const result: any = await load({
                        block_string: filledXml,
                        file_name: botName,
                        workspace,
                        from: save_types.LOCAL,
                        drop_event: {},
                        strategy_id: null,
                        showIncompatibleStrategyDialog: false,
                    });
                    if (result?.error) {
                        setStatus(`Could not load bot: ${result.error}`);
                        return;
                    }
                    workspace.strategy_to_load = filledXml;
                } else {
                    // Workspace not mounted yet: hand off to Bot Builder, which loads it once ready
                    setPendingFreeBot({ name: botName, xml: filledXml });
                }

                setShowParamsPopup(false);
                setIsEntryScannerOpen(false);
                setStatus(`Loaded: ${signal.marketName} | ${signal.profile.label} | Entry ${signal.entryPointDigit}`);

                if (!shouldRun) {
                    setActiveTab(DBOT_TABS.BOT_BUILDER);
                    return;
                }

                if (!run_panel.is_running) {
                    run_panel.clearStat();
                    runParamsRef.current = normalizedParams;
                    await run_panel.onRunButtonClick();
                    setIsContinuousRunning(true);
                    setStopReason('running');
                    setStatus(
                        `▶ Bot running — ${signal.marketName} | ${signal.profile.label} | Entry digit: ${signal.entryPointDigit}`
                    );

                    if (watcherRef.current) clearInterval(watcherRef.current);
                    watcherRef.current = setInterval(() => {
                        if (!run_panel.is_running) {
                            setIsContinuousRunning(false);
                            if (watcherRef.current) {
                                clearInterval(watcherRef.current);
                                watcherRef.current = null;
                            }

                            try {
                                const params = runParamsRef.current;
                                const { won_contracts, total_profit } = transactions.statistics as any;
                                const effectiveStopLoss = params && params.stopLoss > 0 ? params.stopLoss : null;
                                const targetWins = params ? params.numberOfWins : null;

                                if (effectiveStopLoss !== null && total_profit <= -effectiveStopLoss) {
                                    setStopReason('stoploss');
                                    setStatus(
                                        `🔴 Stop Loss Hit — Total profit: ${Number(total_profit).toFixed(2)} | Stop loss limit: ${effectiveStopLoss}`
                                    );
                                } else if (targetWins !== null && won_contracts >= targetWins) {
                                    setStopReason('session');
                                    setStatus(
                                        `✅ Session Completed — ${won_contracts} wins reached out of target ${targetWins}`
                                    );
                                } else {
                                    setStopReason('manual');
                                    setStatus(
                                        `⛔ Bot stopped — Wins: ${won_contracts ?? 0} | Profit: ${Number(total_profit ?? 0).toFixed(2)}`
                                    );
                                }
                            } catch {
                                setStopReason('manual');
                                setStatus('⛔ Bot stopped.');
                            }
                        }
                    }, 1500);
                }
            } catch {
                setStatus('Could not load scanner bot. Try again.');
            } finally {
                setIsLoadingBot(false);
            }
        },
        [entryParams, run_panel, signal, transactions, setActiveTab, setPendingFreeBot]
    );

    React.useEffect(() => {
        return () => {
            if (watcherRef.current) {
                clearInterval(watcherRef.current);
                watcherRef.current = null;
            }
        };
    }, []);

    if (!shouldShow) {
        return null;
    }

    const currentMode = SCAN_MODES[scanMode];
    const progressPct = progress.total ? Math.min(100, (progress.current / progress.total) * 100) : 0;

    return (
        <>
            <button
                className='ai-scanner-button'
                style={{ left: pos.x, top: pos.y }}
                type='button'
                aria-label='AI Scanner'
                onClick={openModal}
                onMouseDown={e => startDrag(e.clientX, e.clientY)}
                onTouchStart={e => startDrag(e.touches[0].clientX, e.touches[0].clientY)}
            >
                <div className='ai-scanner-button__main'>
                    <span className='ai-scanner-button__bubbles' aria-hidden='true'>
                        {Array.from({ length: 7 }, (_, i) => (
                            <span key={i} className='ai-scanner-button__bubble' />
                        ))}
                    </span>
                    <span className='ai-scanner-button__ai-text'>AI</span>
                </div>
                <div className='ai-scanner-button__status-dot' aria-hidden='true' />
            </button>

            <Modal
                title='Entry Scanner'
                is_open={isEntryScannerOpen}
                toggleModal={closeModal}
                width='560px'
                has_close_icon
                className='entry-scanner-modal'
            >
                <Modal.Body>
                    <div className='entry-scanner'>
                        <div className='entry-scanner__hero'>
                            <div className='entry-scanner__hero-content'>
                                <span className='entry-scanner__badge'>
                                    <svg width='10' height='10' viewBox='0 0 10 10' fill='none'>
                                        <circle cx='5' cy='5' r='4' stroke='rgba(255,255,255,0.6)' strokeWidth='1.5' />
                                        <circle cx='5' cy='5' r='2' fill='rgba(255,255,255,0.8)' />
                                    </svg>
                                    RECOVERY ENGINE
                                </span>
                                <h2 className='entry-scanner__hero-title'>Digits Scanner</h2>
                                <p className='entry-scanner__hero-sub'>
                                    Scans Over {currentMode.overPred} and Under {currentMode.underPred} with recovery
                                    confirmation.
                                </p>
                            </div>
                            <div className='entry-scanner__hero-icon'>
                                <svg viewBox='0 0 80 80' fill='none' xmlns='http://www.w3.org/2000/svg'>
                                    <circle cx='40' cy='40' r='32' stroke='rgba(255,255,255,0.1)' strokeWidth='1.5' />
                                    <circle cx='40' cy='40' r='22' stroke='rgba(255,255,255,0.2)' strokeWidth='1.5' />
                                    <circle cx='40' cy='40' r='12' stroke='rgba(255,255,255,0.3)' strokeWidth='1.5' />
                                    <circle cx='40' cy='40' r='5' fill='rgba(99,179,237,0.85)' />
                                    <path
                                        d='M18 30V18H30'
                                        stroke='rgba(99,179,237,0.8)'
                                        strokeWidth='2.5'
                                        strokeLinecap='round'
                                    />
                                    <path
                                        d='M50 18H62V30'
                                        stroke='rgba(99,179,237,0.8)'
                                        strokeWidth='2.5'
                                        strokeLinecap='round'
                                    />
                                    <path
                                        d='M62 50V62H50'
                                        stroke='rgba(99,179,237,0.8)'
                                        strokeWidth='2.5'
                                        strokeLinecap='round'
                                    />
                                    <path
                                        d='M30 62H18V50'
                                        stroke='rgba(99,179,237,0.8)'
                                        strokeWidth='2.5'
                                        strokeLinecap='round'
                                    />
                                    <circle
                                        cx='40'
                                        cy='40'
                                        r='28'
                                        stroke='rgba(99,179,237,0.35)'
                                        strokeWidth='1'
                                        strokeDasharray='4 3'
                                    />
                                </svg>
                            </div>
                        </div>

                        <div className='entry-scanner__tabs'>
                            {SCAN_MODES.map((mode, idx) => (
                                <button
                                    key={mode.label}
                                    type='button'
                                    className={`entry-scanner__tab${scanMode === idx ? ' entry-scanner__tab--active' : ''}`}
                                    onClick={() => {
                                        setScanMode(idx);
                                        setSignal(null);
                                        setIsScanCompleted(false);
                                        setStatus('Ready to scan markets');
                                        setProgress({ current: 0, total: 0, market: '' });
                                    }}
                                    disabled={isDeepScanning}
                                >
                                    {mode.label}
                                </button>
                            ))}
                        </div>

                        <div className='entry-scanner__params'>
                            <div className='entry-scanner__param'>
                                <span className='entry-scanner__param-label'>SCAN DEPTH</span>
                                <input
                                    className='entry-scanner__param-input'
                                    type='number'
                                    min={100}
                                    max={5000}
                                    value={tickCount}
                                    onChange={e => setTickCount(Number(e.target.value))}
                                    disabled={isDeepScanning}
                                />
                            </div>
                            <div className='entry-scanner__param'>
                                <span className='entry-scanner__param-label'>MODE</span>
                                <span className='entry-scanner__param-value'>{currentMode.modeCode}</span>
                            </div>
                            <div className='entry-scanner__param entry-scanner__param--ticks'>
                                <span className='entry-scanner__param-label'>TICKS</span>
                                <span className='entry-scanner__param-value'>{tickCount}</span>
                            </div>
                        </div>

                        <div className='entry-scanner__fields'>
                            <div className='entry-scanner__field-box'>
                                <span className='entry-scanner__field-label'>SELECTED MARKET</span>
                                <span className='entry-scanner__field-value'>
                                    {isScanCompleted && signal ? signal.marketName : 'Scan to find the best market'}
                                </span>
                            </div>
                            <div className='entry-scanner__field-box'>
                                <span className='entry-scanner__field-label'>TRADE TYPE</span>
                                <span className='entry-scanner__field-value'>
                                    {isScanCompleted && signal ? signal.profile.label : 'Waiting for scan'}
                                </span>
                            </div>
                        </div>

                        {isScanCompleted && signal && (
                            <div className='entry-scanner__results'>
                                <div className='entry-scanner__result'>
                                    <span className='entry-scanner__field-label'>ENTRY DIGIT</span>
                                    <span className='entry-scanner__result-value'>{signal.entryPointDigit}</span>
                                </div>
                                <div className='entry-scanner__result'>
                                    <span className='entry-scanner__field-label'>WIN RATE</span>
                                    <span className='entry-scanner__result-value'>{fmtQuality(signal.winRate)}</span>
                                </div>
                                <div className='entry-scanner__result'>
                                    <span className='entry-scanner__field-label'>RECENT</span>
                                    <span className='entry-scanner__result-value'>
                                        {fmtQuality(signal.recentWinRate)}
                                    </span>
                                </div>
                                <div className='entry-scanner__result'>
                                    <span className='entry-scanner__field-label'>QUALITY</span>
                                    <span className='entry-scanner__result-value'>
                                        {fmtQuality(signal.qualityScore)}
                                    </span>
                                </div>
                                <div className='entry-scanner__result'>
                                    <span className='entry-scanner__field-label'>CONFIDENCE</span>
                                    <span className='entry-scanner__result-value'>
                                        {fmtQuality(signal.confidenceScore)}
                                    </span>
                                </div>
                                <div className='entry-scanner__result'>
                                    <span className='entry-scanner__field-label'>SAMPLES</span>
                                    <span className='entry-scanner__result-value'>{signal.sampleSize}</span>
                                </div>
                            </div>
                        )}

                        {progress.total > 0 && (
                            <div className='entry-scanner__progress'>
                                <div className='entry-scanner__progress-head'>
                                    <span>{progress.market || 'Scanning market...'}</span>
                                    <strong>
                                        {progress.current}/{progress.total}
                                    </strong>
                                </div>
                                <div className='entry-scanner__progress-track'>
                                    <div
                                        className='entry-scanner__progress-fill'
                                        style={{ width: `${progressPct}%` }}
                                    />
                                </div>
                            </div>
                        )}

                        <div className={`entry-scanner__status-log entry-scanner__status-log--${stopReason}`}>
                            {!isDeepScanning && (
                                <svg
                                    className='entry-scanner__status-icon'
                                    width='14'
                                    height='14'
                                    viewBox='0 0 14 14'
                                    fill='none'
                                >
                                    <circle cx='7' cy='7' r='6' stroke='currentColor' strokeWidth='1.5' opacity='0.5' />
                                    <circle cx='7' cy='7' r='3' fill='currentColor' opacity='0.7' />
                                </svg>
                            )}
                            <span>{status}</span>
                        </div>

                        <div className='entry-scanner__actions'>
                            <button
                                type='button'
                                className={`entry-scanner__scan-btn${isDeepScanning ? ' entry-scanner__scan-btn--loading' : ''}`}
                                onClick={deepScan}
                                disabled={isDeepScanning}
                            >
                                {isDeepScanning ? 'Scanning Markets...' : 'Deep Scan Markets'}
                            </button>

                            <button
                                type='button'
                                className='entry-scanner__load-btn'
                                onClick={openPopupIfReady}
                                disabled={!signal || isDeepScanning || isContinuousRunning}
                            >
                                <svg width='14' height='14' viewBox='0 0 14 14' fill='none'>
                                    <path
                                        d='M2 3h10M2 7h7M2 11h5'
                                        stroke='currentColor'
                                        strokeWidth='1.5'
                                        strokeLinecap='round'
                                    />
                                    <path
                                        d='M10 9l2 2-2 2'
                                        stroke='currentColor'
                                        strokeWidth='1.5'
                                        strokeLinecap='round'
                                        strokeLinejoin='round'
                                    />
                                </svg>
                                Load Scan
                            </button>
                        </div>

                        {isContinuousRunning && (
                            <button type='button' className='entry-scanner__stop-btn' onClick={stopBot}>
                                Stop Bot
                            </button>
                        )}

                        {showParamsPopup && (
                            <div className='entry-scanner__popup-overlay' onClick={() => setShowParamsPopup(false)}>
                                <div className='entry-scanner__popup' onClick={e => e.stopPropagation()}>
                                    <div className='entry-scanner__popup-header'>
                                        <h3>Scanner Parameters</h3>
                                    </div>

                                    <div className='entry-scanner__popup-body'>
                                        <label className='entry-scanner__field'>
                                            <span>Stake</span>
                                            <input
                                                type='number'
                                                min={0.35}
                                                step={0.01}
                                                value={entryParams.stake}
                                                onChange={e => {
                                                    const parsed = parseNumberInput(e.target.value);
                                                    if (parsed !== null) {
                                                        setEntryParams(p => ({ ...p, stake: parsed }));
                                                    }
                                                }}
                                                disabled={isLoadingBot}
                                            />
                                        </label>

                                        <label className='entry-scanner__field'>
                                            <span>Martingale</span>
                                            <input
                                                type='number'
                                                min={1}
                                                step={0.1}
                                                value={entryParams.martingale}
                                                onChange={e => {
                                                    const parsed = parseNumberInput(e.target.value);
                                                    if (parsed !== null) {
                                                        setEntryParams(p => ({ ...p, martingale: parsed }));
                                                    }
                                                }}
                                                disabled={isLoadingBot}
                                            />
                                        </label>

                                        <label className='entry-scanner__field'>
                                            <span>Number of Wins</span>
                                            <input
                                                type='number'
                                                min={1}
                                                step={1}
                                                value={entryParams.numberOfWins}
                                                onChange={e => {
                                                    const parsed = parseNumberInput(e.target.value);
                                                    if (parsed !== null) {
                                                        setEntryParams(p => ({ ...p, numberOfWins: parsed }));
                                                    }
                                                }}
                                                disabled={isLoadingBot}
                                            />
                                        </label>

                                        <label className='entry-scanner__field'>
                                            <span>Stop Loss</span>
                                            <input
                                                type='number'
                                                min={1}
                                                step={1}
                                                value={entryParams.stopLoss}
                                                onChange={e => {
                                                    const parsed = parseNumberInput(e.target.value);
                                                    if (parsed !== null) {
                                                        setEntryParams(p => ({ ...p, stopLoss: parsed }));
                                                    }
                                                }}
                                                disabled={isLoadingBot}
                                            />
                                        </label>

                                        <label className='entry-scanner__toggle'>
                                            <span>Use Martingale</span>
                                            <input
                                                type='checkbox'
                                                checked={entryParams.useMartingale}
                                                onChange={e =>
                                                    setEntryParams(p => ({ ...p, useMartingale: e.target.checked }))
                                                }
                                                disabled={isLoadingBot}
                                            />
                                        </label>
                                    </div>

                                    <div className='entry-scanner__popup-actions'>
                                        <button
                                            type='button'
                                            className='entry-scanner__popup-cancel'
                                            onClick={() => setShowParamsPopup(false)}
                                            disabled={isLoadingBot}
                                        >
                                            Cancel
                                        </button>

                                        <button
                                            type='button'
                                            className='entry-scanner__popup-cancel'
                                            onClick={() => loadBot(false)}
                                            disabled={isLoadingBot}
                                        >
                                            {isLoadingBot ? 'Loading...' : 'Load Bot'}
                                        </button>

                                        <button
                                            type='button'
                                            className='entry-scanner__popup-run'
                                            onClick={() => loadBot(true)}
                                            disabled={isLoadingBot}
                                        >
                                            {isLoadingBot ? 'Loading...' : 'Load and Run'}
                                        </button>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </Modal.Body>
            </Modal>
        </>
    );
});

export default AiScannerButton;
