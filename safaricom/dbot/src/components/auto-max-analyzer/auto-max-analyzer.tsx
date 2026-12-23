import React from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import ReactDOM from 'react-dom';
import { botNotification } from '@/components/bot-notification/bot-notification';
import Modal from '@/components/shared_ui/modal';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import {
    analyseVolatilities,
    BASELINE,
    bestFor,
    meetsTarget,
    rankByDualEdge,
    RECENT_WINDOW,
    TBarrierStats,
    TDualStatus,
    TMarketAnalysis,
    TRADE_NOW_TARGET,
} from './analysis';
import './auto-max-analyzer.scss';

export const AUTO_MAX_BOT_NAME = 'auto max';

const TICK_OPTIONS = [500, 1000, 2000, 5000];
const AUTO = 'auto';
/** Live mode scans every volatility again after this long */
const LIVE_INTERVAL_MS = 30_000;
/** While the browser tab is hidden, a due scan waits and checks again after this long */
const HIDDEN_RETRY_MS = 5_000;
const LIVE_PREF_KEY = 'auto_max_live';

// Stake limits for Deriv digit contracts, and quick picks in the stake box
const MIN_STAKE = 0.35;
const MAX_STAKE = 50000;
const STAKE_PRESETS = [0.35, 0.5, 1, 2, 5, 10];
// Auto Max takes its stake from the "Amount" input of the "Starts" call in its start-up section
const STAKE_PROCEDURE = 'Starts';
const STAKE_ARGUMENT = 'Amount';

type TView = 'ai' | 'dual';
/** The on-load AI signal: waiting for the first scan, showing, or closed for this load */
type TSignalState = 'waiting' | 'shown' | 'closed';

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const wholePct = (v: number) => `${Math.round(v * 100)}%`;
const shortName = (name: string) => name.replace('Volatility ', 'V');

const prefersReducedMotion = () =>
    typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const readLivePref = () => {
    try {
        return localStorage.getItem(LIVE_PREF_KEY) !== 'off';
    } catch {
        return true;
    }
};

const saveLivePref = (on: boolean) => {
    try {
        localStorage.setItem(LIVE_PREF_KEY, on ? 'on' : 'off');
    } catch {
        // Storage unavailable: live mode just isn't remembered
    }
};

const STATUS_CHIP: Record<TDualStatus, string> = { 'TRADE NOW': 'trade', WATCH: 'watch', WAIT: 'neutral' };

// ── Small icons ────────────────────────────────────────────────────────────────
const UI_ICON_PATHS = {
    pause: (
        <>
            <rect x='6' y='5' width='4' height='14' rx='1' />
            <rect x='14' y='5' width='4' height='14' rx='1' />
        </>
    ),
    play: <path d='M7 5.5v13l11-6.5z' />,
    refresh: (
        <>
            <path d='M20 5v5h-5' />
            <path d='M19.4 14.5A8 8 0 1 1 18 8.3L20 10' />
        </>
    ),
};

const UiIcon = ({ name }: { name: keyof typeof UI_ICON_PATHS }) => (
    <svg
        width='14'
        height='14'
        viewBox='0 0 24 24'
        fill={name === 'refresh' ? 'none' : 'currentColor'}
        stroke='currentColor'
        strokeWidth='2'
        strokeLinecap='round'
        strokeLinejoin='round'
        aria-hidden='true'
    >
        {UI_ICON_PATHS[name]}
    </svg>
);

const LockIcon = () => (
    <svg className='auto-max__lock-icon' width='12' height='12' viewBox='0 0 24 24' aria-hidden='true'>
        <path
            fill='currentColor'
            d='M17 9V7A5 5 0 0 0 7 7v2a3 3 0 0 0-3 3v7a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-7a3 3 0 0 0-3-3ZM9 7a3 3 0 0 1 6 0v2H9Zm4 9.73V18a1 1 0 0 1-2 0v-1.27a2 2 0 1 1 2 0Z'
        />
    </svg>
);

const StatusIcon = ({ passed }: { passed: boolean }) => (
    <svg className='auto-max__dual-icon' width='10' height='10' viewBox='0 0 10 10' fill='none' aria-hidden='true'>
        <path
            d={passed ? 'M1.8 5.3l2.1 2.1L8.2 2.9' : 'M2.6 2.6l4.8 4.8M7.4 2.6l-4.8 4.8'}
            stroke='currentColor'
            strokeWidth='1.8'
            strokeLinecap='round'
            strokeLinejoin='round'
        />
    </svg>
);

// ── Countdown pieces (pure CSS animations, so nothing re-renders every second) ─
/** Seconds already gone in the current countdown, as a negative delay so a late mount starts mid-way */
const useCountdownDelay = (at: number) =>
    React.useState(() => -(LIVE_INTERVAL_MS - Math.max(0, at - Date.now())) / 1000)[0];

const CountdownRing = ({ at }: { at: number }) => {
    const delay = useCountdownDelay(at);
    return (
        <circle
            className='auto-max-button__ring-progress'
            cx='18'
            cy='18'
            r='16'
            pathLength={100}
            style={{ animationDuration: `${LIVE_INTERVAL_MS / 1000}s`, animationDelay: `${delay}s` }}
        />
    );
};

const CountdownBar = ({ at }: { at: number }) => {
    const delay = useCountdownDelay(at);
    return (
        <span
            className='auto-max__scanbar-fill auto-max__scanbar-fill--countdown'
            style={{ animationDuration: `${LIVE_INTERVAL_MS / 1000}s`, animationDelay: `${delay}s` }}
        />
    );
};

/** "18s" until the next automatic scan; only this tiny piece re-renders each second */
const SecondsLeft = ({ at }: { at: number }) => {
    const [now, setNow] = React.useState(() => Date.now());
    React.useEffect(() => {
        const id = window.setInterval(() => setNow(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, []);
    return <>{Math.max(0, Math.ceil((at - now) / 1000))}s</>;
};

/**
 * Slides rows to their new place when the ranking order changes (FLIP technique).
 * Positions are measured inside the table, so scrolling never causes a false move.
 */
const useFlipRows = (order: string, active: boolean) => {
    const nodes = React.useRef(new Map<string, HTMLElement>());
    const callbacks = React.useRef(new Map<string, (el: HTMLElement | null) => void>());
    const positions = React.useRef(new Map<string, number>());

    const register = (key: string) => {
        let callback = callbacks.current.get(key);
        if (!callback) {
            callback = (el: HTMLElement | null) => {
                if (el) nodes.current.set(key, el);
                else nodes.current.delete(key);
            };
            callbacks.current.set(key, callback);
        }
        return callback;
    };

    React.useLayoutEffect(() => {
        const next = new Map<string, number>();
        nodes.current.forEach((el, key) => next.set(key, el.offsetTop));
        if (!prefersReducedMotion()) {
            next.forEach((top, key) => {
                const before = positions.current.get(key);
                const el = nodes.current.get(key);
                if (before === undefined || before === top || !el?.animate) return;
                el.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'translateY(0)' }], {
                    duration: 450,
                    easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
                });
            });
        }
        positions.current = next;
    }, [order, active]);

    return register;
};

// ── Data pieces ────────────────────────────────────────────────────────────────
/**
 * One progress bar: fills from 0% to the share of digits above the barrier, with a line at the
 * trade-now minimum (70% for Over 2, 50% for Over 4). Green with a tick once it reaches the line.
 */
const DualBar = ({ label, stats }: { label: string; stats: TBarrierStats }) => {
    const target = TRADE_NOW_TARGET[stats.barrier];
    const passed = meetsTarget(stats);
    const value = pct(stats.pctAll);
    return (
        <span
            className={`auto-max__dual-bar auto-max__dual-bar--${passed ? 'pass' : 'miss'}`}
            title={`${label}: ${value} · last ${RECENT_WINDOW} ticks: ${pct(stats.pctRecent)} · minimum ${wholePct(target)}`}
        >
            <span className='auto-max__dual-label'>{label}</span>
            <span className='auto-max__dual-track' aria-hidden='true'>
                <span className='auto-max__dual-rail'>
                    <span
                        className='auto-max__dual-fill'
                        style={{ width: `${Math.min(100, Math.max(0, stats.pctAll * 100))}%` }}
                    />
                </span>
                <span className='auto-max__dual-target' style={{ left: `${target * 100}%` }} />
            </span>
            <span className='auto-max__dual-value'>
                {/* Keyed by the value so it pops when a new scan changes it */}
                <span key={value} className='auto-max__dual-num'>
                    {value}
                </span>
                <StatusIcon passed={passed} />
                <span className='auto-max__sr-only'>{passed ? ' meets the minimum' : ' below the minimum'}</span>
            </span>
        </span>
    );
};

const SignalChip = ({ stats }: { stats: TBarrierStats }) => (
    <span className={`auto-max__chip auto-max__chip--${stats.signal.toLowerCase()}`}>{stats.signal}</span>
);

const PercentCell = ({ stats }: { stats: TBarrierStats }) => {
    const above = stats.pctAll >= BASELINE[stats.barrier];
    return (
        <span className='auto-max__pct-cell'>
            <span className='auto-max__pct-line'>
                <span className={`auto-max__pct ${above ? 'auto-max__pct--up' : 'auto-max__pct--down'}`}>
                    {pct(stats.pctAll)}
                </span>
                <SignalChip stats={stats} />
            </span>
            <span className='auto-max__pct-sub'>
                last {RECENT_WINDOW}: {pct(stats.pctRecent)}
            </span>
        </span>
    );
};

const PickCard = ({
    title,
    market,
    stats,
}: {
    title: string;
    market: TMarketAnalysis | null;
    stats: TBarrierStats | null;
}) => (
    <div className='auto-max__pick'>
        <span className='auto-max__pick-label'>{title}</span>
        {market && stats ? (
            <>
                <span key={pct(stats.pctAll)} className='auto-max__pick-value'>
                    {pct(stats.pctAll)}
                </span>
                <span className='auto-max__pick-market' title={market.name}>
                    {market.name}
                </span>
                <span className='auto-max__pick-meta'>
                    <SignalChip stats={stats} />
                </span>
            </>
        ) : (
            <span className='auto-max__pick-market'>—</span>
        )}
    </div>
);

// ── Bot Builder helpers ────────────────────────────────────────────────────────
/** The Blockly workspace and its market block (the SYMBOL_LIST dropdown in the trade parameters) */
const getMarketBlock = () => {
    const workspace = (window as any).Blockly?.derivWorkspace;
    const block = workspace?.getAllBlocks?.().find((b: any) => b.type === 'trade_definition_market');
    return { workspace, block };
};

const MARKET_FIELDS = ['MARKET_LIST', 'SUBMARKET_LIST', 'SYMBOL_LIST'];

/** Turns the market block's three dropdowns on or off. This state is not saved into the bot file. */
const setMarketFieldsEnabled = (block: any, enabled: boolean) => {
    MARKET_FIELDS.forEach(name => block?.getField?.(name)?.setEnabled?.(enabled));
};

/** The number block holding Auto Max's stake: the "Amount" input of the "Starts" call, or null if this bot has none */
const getStakeBlock = () => {
    const workspace = (window as any).Blockly?.derivWorkspace;
    const call = workspace
        ?.getAllBlocks?.()
        .find((b: any) => b.type === 'procedures_callnoreturn' && b.getProcedureCall?.() === STAKE_PROCEDURE);
    const index: number = call?.arguments?.indexOf?.(STAKE_ARGUMENT) ?? -1;
    const target = index >= 0 ? call.getInputTargetBlock?.(`ARG${index}`) : null;
    return target?.getField?.('NUM') ? target : null;
};

/** Brings Bot Builder's view to the market block and blinks the given blocks so the changes are easy to spot */
const revealInBuilder = (blocks: any[]) => {
    // Give the Bot Builder tab a moment to come to the front before scrolling
    window.setTimeout(() => {
        const { workspace, block } = getMarketBlock();
        if (!workspace || !block) return;
        try {
            workspace.centerOnBlock?.(block.id);
            [block, ...blocks].forEach(b => b?.blink?.());
        } catch {
            // Scrolling to the blocks is only a convenience; the changes are already made
        }
    }, 300);
};

const BoltIcon = () => (
    <svg width='12' height='12' viewBox='0 0 24 24' aria-hidden='true'>
        <path fill='currentColor' d='M13 2 4 14h7l-1 8 9-12h-7z' />
    </svg>
);

/** One "O2 73.1% ✓" figure in the signal */
const SignalStat = ({ label, stats }: { label: string; stats: TBarrierStats }) => {
    const passed = meetsTarget(stats);
    return (
        <span className={classNames('auto-max-signal__stat', { 'auto-max-signal__stat--pass': passed })}>
            {label} {pct(stats.pctAll)}
            <StatusIcon passed={passed} />
        </span>
    );
};

const AutoMaxAnalyzer = observer(() => {
    const { run_panel, dashboard } = useStore();

    const [isOpen, setIsOpen] = React.useState(false);
    const [isAnalysing, setIsAnalysing] = React.useState(false);
    const [results, setResults] = React.useState<TMarketAnalysis[]>([]);
    const [error, setError] = React.useState('');
    const [progress, setProgress] = React.useState({ done: 0, total: 0 });
    const [tickCount, setTickCount] = React.useState(1000);
    // 'auto' follows the AI's best market after every analysis; otherwise a fixed volatility symbol
    const [choice, setChoice] = React.useState<string>(AUTO);
    // A row clicked in the tables; it only picks the market for the Use button and never changes the bot by itself
    const [picked, setPicked] = React.useState<string | null>(null);
    const [view, setView] = React.useState<TView>('ai');
    const [applied, setApplied] = React.useState('');
    const [updatedAt, setUpdatedAt] = React.useState<Date | null>(null);
    // Market locked into the bot by "Use in bot". While set, nothing here or in Bot Builder can change it.
    const [lockedSymbol, setLockedSymbol] = React.useState<string | null>(null);
    // Live mode re-scans automatically; nextScanAt is when the next automatic scan is due
    const [isLive, setIsLive] = React.useState(readLivePref);
    const [nextScanAt, setNextScanAt] = React.useState<number | null>(null);
    // The AI signal that pops up once per load, and the stake box it opens
    const [signalState, setSignalState] = React.useState<TSignalState>('waiting');
    const [stakeFor, setStakeFor] = React.useState<TMarketAnalysis | null>(null);
    const [stakeInput, setStakeInput] = React.useState('');
    const [stakeError, setStakeError] = React.useState('');

    const runId = React.useRef(0);
    const choiceRef = React.useRef(choice);
    choiceRef.current = choice;
    const lockedRef = React.useRef(lockedSymbol);
    lockedRef.current = lockedSymbol;
    const isLiveRef = React.useRef(isLive);
    isLiveRef.current = isLive;
    const tickCountRef = React.useRef(tickCount);
    tickCountRef.current = tickCount;

    /** Sets the bot's market. Returns true only when the market block was actually changed. */
    const applyMarket = React.useCallback(
        (market: TMarketAnalysis | null, prefix = ''): boolean => {
            if (!market) return false;
            if (lockedRef.current && market.symbol !== lockedRef.current) {
                setApplied('The bot market is locked. Unlock it to change it.');
                return false;
            }
            if (run_panel.is_running) {
                setApplied('Stop the bot to change its market.');
                return false;
            }
            const { block: marketBlock } = getMarketBlock();
            if (!marketBlock) {
                setApplied('Could not find the market block in the bot.');
                return false;
            }
            try {
                // Auto Max already trades the random_index submarket, so every analysed symbol is a valid option
                marketBlock.setFieldValue(market.symbol, 'SYMBOL_LIST');
                setApplied(`${prefix}Bot market set to ${market.name}.`);
                return true;
            } catch {
                setApplied('Could not change the bot market. Set it in the trade parameters block.');
                return false;
            }
        },
        [run_panel]
    );

    /**
     * An explicit pick by the user. Any market can be picked, even while one is locked: the lock then
     * moves to the new market, so the AI and the Bot Builder dropdowns still can't change it.
     * Returns true when the bot's market was set.
     */
    const switchMarket = (market: TMarketAnalysis | null, prefix = '', lock = !!lockedRef.current): boolean => {
        if (!market) return false;
        const previous = lockedRef.current;
        if (lock) lockedRef.current = market.symbol;
        if (!applyMarket(market, prefix)) {
            lockedRef.current = previous;
            return false;
        }
        setChoice(market.symbol);
        setPicked(null);
        if (lock) setLockedSymbol(market.symbol);
        return true;
    };

    /**
     * "Use in bot": sets and locks the market, closes this popup and opens Bot Builder with the market block
     * in view. Works for every market. If the market could not be set, the popup stays open so its message shows.
     */
    const sendToBotBuilder = (market: TMarketAnalysis | null, prefix = '') => {
        if (!market || !switchMarket(market, prefix, true)) return;
        setIsOpen(false);
        setSignalState('closed');
        dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER);
        botNotification(`${prefix}Bot market set to ${market.name} and locked. Unlock it from the Auto Max button.`);
        revealInBuilder([]);
    };

    // ── AI signal → stake box ──
    const openStake = (market: TMarketAnalysis) => {
        const current = Number(getStakeBlock()?.getFieldValue('NUM'));
        setStakeInput(Number.isFinite(current) && current > 0 ? String(current) : '1');
        setStakeError('');
        setStakeFor(market);
    };

    const closeStake = () => {
        setStakeFor(null);
        setStakeError('');
    };

    /** Done: puts the signalled market and the entered stake into the bot, then closes everything */
    const confirmStake = () => {
        const market = stakeFor;
        if (!market) return;
        const amount = Math.round(Number(stakeInput) * 100) / 100;
        if (!stakeInput.trim() || !Number.isFinite(amount) || amount < MIN_STAKE || amount > MAX_STAKE) {
            setStakeError(`Enter a stake from ${MIN_STAKE} to ${MAX_STAKE}.`);
            return;
        }
        if (run_panel.is_running) {
            setStakeError('Stop the bot first, then set the market and stake.');
            return;
        }
        const stakeBlock = getStakeBlock();
        if (!stakeBlock) {
            setStakeError("Couldn't find the stake in this bot. Set it in the Starts block instead.");
            return;
        }
        if (!switchMarket(market, '', true)) {
            setStakeError("Couldn't set the market. Check the bot's trade parameters block.");
            return;
        }
        try {
            stakeBlock.setFieldValue(String(amount), 'NUM');
        } catch {
            setStakeError(`Market set, but the stake couldn't be changed. Set ${amount} in the Starts block.`);
            return;
        }
        closeStake();
        setSignalState('closed');
        setIsOpen(false);
        dashboard.setActiveTab(DBOT_TABS.BOT_BUILDER);
        botNotification(`Market set to ${market.name}, stake ${amount}. The market is locked.`);
        revealInBuilder([stakeBlock]);
    };

    const analyse = React.useCallback(
        async (count: number) => {
            const id = ++runId.current;
            setIsAnalysing(true);
            setNextScanAt(null);
            setError('');
            setApplied('');
            setProgress({ done: 0, total: 0 });
            try {
                const data = await analyseVolatilities(count, (done, total) => {
                    if (runId.current === id) setProgress({ done, total });
                });
                if (runId.current !== id) return;
                setResults(data);
                setUpdatedAt(new Date());
                // The first successful scan after Auto Max loads pops up the AI signal
                setSignalState(state => (state === 'waiting' ? 'shown' : state));

                // After every scan, Auto keeps the bot on the AI's best volatility and a manual pick is re-applied.
                // Skipped while the market is locked or the bot is running, so a live scan never disturbs a run.
                if (!lockedRef.current && !run_panel.is_running) {
                    const current = choiceRef.current;
                    const manual = current !== AUTO ? data.find(r => r.symbol === current) : undefined;
                    if (current !== AUTO && !manual) setChoice(AUTO);
                    applyMarket(manual ?? data[0] ?? null, manual ? '' : 'AI auto pick: ');
                }
            } catch (e) {
                if (runId.current === id) setError((e as Error)?.message || 'Analysis failed. Please try again.');
            } finally {
                if (runId.current === id) {
                    setIsAnalysing(false);
                    if (isLiveRef.current) setNextScanAt(Date.now() + LIVE_INTERVAL_MS);
                }
            }
        },
        [applyMarket, run_panel]
    );

    // Analyse in the background as soon as Auto Max is loaded, so the button can show the best pick
    React.useEffect(() => {
        analyse(tickCount);
        return () => {
            runId.current += 1;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Live mode: scan again when the countdown runs out. A due scan waits while the browser tab is hidden.
    React.useEffect(() => {
        if (!isLive || nextScanAt === null) return undefined;
        const id = window.setTimeout(
            () => {
                if (document.hidden) {
                    setNextScanAt(Date.now() + HIDDEN_RETRY_MS);
                    return;
                }
                analyse(tickCountRef.current);
            },
            Math.max(0, nextScanAt - Date.now())
        );
        return () => window.clearTimeout(id);
    }, [isLive, nextScanAt, analyse]);

    // While locked, the market dropdowns in Bot Builder are read-only, and a market change that slips
    // through anyway (for example Undo) is put back. Loading another bot clears the lock.
    // The listener reads the locked market from a ref, so switching to another locked market never fights it.
    const isLocked = !!lockedSymbol;
    React.useEffect(() => {
        if (!isLocked) return undefined;
        const { workspace, block } = getMarketBlock();
        if (!workspace || !block) {
            setLockedSymbol(null);
            return undefined;
        }
        const lockedBlockId = block.id;
        setMarketFieldsEnabled(block, false);

        const keepLocked = (event: any) => {
            if (event?.isUiEvent) return;
            const target = lockedRef.current;
            if (!target) return;
            const current = workspace.getBlockById(lockedBlockId);
            if (!current) {
                // The bot was reloaded or replaced, so the lock no longer applies
                setLockedSymbol(null);
                return;
            }
            if (current.getFieldValue('SYMBOL_LIST') !== target) {
                try {
                    current.setFieldValue(target, 'SYMBOL_LIST');
                } catch {
                    // Leave it; the lock bar still shows which market was locked
                }
            }
        };
        workspace.addChangeListener(keepLocked);

        return () => {
            workspace.removeChangeListener(keepLocked);
            setMarketFieldsEnabled(workspace.getBlockById(lockedBlockId), true);
        };
    }, [isLocked]);

    const top = results[0] ?? null;
    const bestOver2 = React.useMemo(() => bestFor(results, 'over2'), [results]);
    const bestOver4 = React.useMemo(() => bestFor(results, 'over4'), [results]);
    const dualRanked = React.useMemo(() => rankByDualEdge(results), [results]);
    const tradeNow = dualRanked.filter(row => row.status === 'TRADE NOW');
    // Ranking puts TRADE NOW markets first, so the lead is the best one to trade (or the closest if none qualify)
    const lead = dualRanked[0] ?? null;
    const leadIsTrade = lead?.status === 'TRADE NOW';
    const pickedMarket = picked ? (results.find(r => r.symbol === picked) ?? null) : null;
    const selectedMarket =
        pickedMarket ?? (choice === AUTO ? top : (results.find(r => r.symbol === choice) ?? top));
    const sortedByName = React.useMemo(
        () => [...results].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
        [results]
    );
    const lockedName = lockedSymbol ? (results.find(r => r.symbol === lockedSymbol)?.name ?? lockedSymbol) : '';

    const flipAi = useFlipRows(results.map(r => r.symbol).join('|'), isOpen && view === 'ai');
    const flipDual = useFlipRows(dualRanked.map(r => r.market.symbol).join('|'), isOpen && view === 'dual');

    // The Volatility list sets the bot market straight away, for any market
    const onChooseVolatility = (value: string) => {
        if (value === AUTO) {
            // Auto hands the market back to the AI, so it also releases a lock
            setChoice(AUTO);
            setPicked(null);
            lockedRef.current = null;
            setLockedSymbol(null);
            applyMarket(top, 'AI auto pick: ');
            return;
        }
        switchMarket(results.find(r => r.symbol === value) ?? null);
    };

    const onChangeTicks = (count: number) => {
        setTickCount(count);
        analyse(count);
    };

    const toggleLive = () => {
        const next = !isLive;
        setIsLive(next);
        saveLivePref(next);
        // A running scan schedules the next one itself when it finishes
        if (!isAnalysing) setNextScanAt(next ? Date.now() + LIVE_INTERVAL_MS : null);
    };

    // Any row can be picked; the button below then uses that market in the bot
    const selectRow = (symbol: string) => setPicked(symbol);

    const unlockMarket = () => {
        lockedRef.current = null;
        setLockedSymbol(null);
        setApplied('Market unlocked. The AI can change it again.');
    };

    const applyToBot = () => sendToBotBuilder(selectedMarket, choice === AUTO && !pickedMarket ? 'AI auto pick: ' : '');

    const progressPct = progress.total ? (progress.done / progress.total) * 100 : 0;
    const hasTradeNow = tradeNow.length > 0;
    const showCountdown = isLive && !isAnalysing && nextScanAt !== null;

    let buttonStatus: React.ReactNode = 'Over 2 / Over 4';
    if (isAnalysing) buttonStatus = 'Scanning…';
    else if (lockedSymbol)
        buttonStatus = (
            <>
                <LockIcon /> {shortName(lockedName)} locked
            </>
        );
    else if (hasTradeNow) buttonStatus = `TRADE NOW · ${shortName(tradeNow[0].market.name)}`;
    else if (top) buttonStatus = `${shortName(top.name)} · O2 ${pct(top.over2.pctAll)}`;

    // The signal suggests the best TRADE NOW market, or the AI's pick when none qualifies. It follows live scans
    // while it is showing, and only appears on Bot Builder while the bot is stopped.
    const signalMarket = tradeNow[0]?.market ?? top;
    const showSignal =
        signalState === 'shown' &&
        !!signalMarket &&
        !isOpen &&
        !stakeFor &&
        !run_panel.is_running &&
        dashboard.active_tab === DBOT_TABS.BOT_BUILDER;

    return (
        <>
            <button
                type='button'
                className={classNames('auto-max-button', {
                    'auto-max-button--busy': isAnalysing,
                    'auto-max-button--trade': hasTradeNow && !isAnalysing,
                    // Out of the way while the popup is open, so it never covers the popup on small screens
                    'auto-max-button--hidden': isOpen,
                })}
                onClick={() => setIsOpen(true)}
                aria-label='Open Auto Max AI scanner'
                aria-hidden={isOpen}
                tabIndex={isOpen ? -1 : undefined}
            >
                <span className='auto-max-button__badge'>
                    <svg className='auto-max-button__ring' viewBox='0 0 36 36' aria-hidden='true'>
                        <circle className='auto-max-button__ring-track' cx='18' cy='18' r='16' pathLength={100} />
                        {isAnalysing && (
                            <circle className='auto-max-button__ring-spin' cx='18' cy='18' r='16' pathLength={100} />
                        )}
                        {showCountdown && nextScanAt !== null && <CountdownRing key={nextScanAt} at={nextScanAt} />}
                    </svg>
                    <span className='auto-max-button__ai'>AI</span>
                </span>
                <span className='auto-max-button__text'>
                    <strong>
                        Auto Max
                        {isLive && <span className='auto-max-button__live' aria-hidden='true' />}
                    </strong>
                    <small className={classNames({ 'auto-max-button__trade-text': hasTradeNow && !isAnalysing })}>
                        {buttonStatus}
                    </small>
                </span>
            </button>

            <Modal
                title='Auto Max AI'
                is_open={isOpen}
                toggleModal={() => setIsOpen(false)}
                width='560px'
                has_close_icon
                className='auto-max-modal'
            >
                <Modal.Body>
                    <div className='auto-max'>
                        <div className='auto-max__head'>
                            <div className={classNames('auto-max__status', { 'auto-max__status--live': isLive })}>
                                <span className='auto-max__live'>
                                    <span className='auto-max__live-dot' />
                                    {isLive ? 'LIVE' : 'PAUSED'}
                                </span>
                                <span className='auto-max__status-text' aria-live='polite'>
                                    {isAnalysing && `Scanning ${progress.done}/${progress.total || '…'} volatilities`}
                                    {!isAnalysing && !updatedAt && 'Waiting for the first scan'}
                                    {!isAnalysing && updatedAt && (
                                        <>
                                            Updated {updatedAt.toLocaleTimeString()}
                                            {showCountdown && nextScanAt !== null && (
                                                <>
                                                    {' '}
                                                    · next in <SecondsLeft key={nextScanAt} at={nextScanAt} />
                                                </>
                                            )}
                                        </>
                                    )}
                                </span>
                                <button
                                    type='button'
                                    className='auto-max__icon-btn'
                                    onClick={toggleLive}
                                    aria-label={isLive ? 'Pause automatic scans' : 'Resume automatic scans'}
                                    title={isLive ? 'Pause automatic scans' : 'Resume automatic scans'}
                                >
                                    <UiIcon name={isLive ? 'pause' : 'play'} />
                                </button>
                                <button
                                    type='button'
                                    className={classNames('auto-max__icon-btn', {
                                        'auto-max__icon-btn--spin': isAnalysing,
                                    })}
                                    onClick={() => analyse(tickCount)}
                                    disabled={isAnalysing}
                                    aria-label='Scan now'
                                    title='Scan now'
                                >
                                    <UiIcon name='refresh' />
                                </button>
                                <span className='auto-max__scanbar' aria-hidden='true'>
                                    {isAnalysing && (
                                        <span
                                            className='auto-max__scanbar-fill auto-max__scanbar-fill--scan'
                                            style={{ width: `${Math.max(progressPct, 8)}%` }}
                                        />
                                    )}
                                    {showCountdown && nextScanAt !== null && (
                                        <CountdownBar key={nextScanAt} at={nextScanAt} />
                                    )}
                                </span>
                            </div>

                            <div className='auto-max__controls'>
                                <label className='auto-max__field'>
                                    <span>Ticks</span>
                                    <select
                                        value={tickCount}
                                        disabled={isAnalysing}
                                        onChange={e => onChangeTicks(Number(e.target.value))}
                                    >
                                        {TICK_OPTIONS.map(n => (
                                            <option key={n} value={n}>
                                                {n}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <label className='auto-max__field auto-max__field--grow'>
                                    <span>Volatility</span>
                                    <select
                                        value={choice}
                                        disabled={!results.length}
                                        onChange={e => onChooseVolatility(e.target.value)}
                                    >
                                        <option value={AUTO}>
                                            {top ? `Auto · AI best (${top.name})` : 'Auto · AI best'}
                                        </option>
                                        {sortedByName.map(r => (
                                            <option key={r.symbol} value={r.symbol}>
                                                {r.name}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>

                            {lockedSymbol && (
                                <div className='auto-max__lock' role='status'>
                                    <span className='auto-max__lock-badge'>
                                        <LockIcon />
                                    </span>
                                    <span className='auto-max__lock-text'>
                                        <strong>Locked: {lockedName}</strong>
                                        <small>The AI can&apos;t change it. Pick any market here to switch.</small>
                                    </span>
                                    <button
                                        type='button'
                                        className='auto-max__btn auto-max__btn--small'
                                        onClick={unlockMarket}
                                    >
                                        Unlock
                                    </button>
                                </div>
                            )}

                            {error && <div className='auto-max__error'>{error}</div>}
                        </div>

                        <div className='auto-max__body'>
                            {results.length === 0 && !error && (
                                <div className='auto-max__skeleton' aria-hidden='true'>
                                    {[0, 1, 2, 3, 4].map(i => (
                                        <span key={i} className='auto-max__skeleton-row' />
                                    ))}
                                </div>
                            )}

                            {results.length > 0 && (
                                <>
                                    <div className='auto-max__picks'>
                                        <PickCard title='AI pick' market={top} stats={top?.over2 ?? null} />
                                        <PickCard
                                            title='Best Over 2'
                                            market={bestOver2}
                                            stats={bestOver2?.over2 ?? null}
                                        />
                                        <PickCard
                                            title='Best Over 4'
                                            market={bestOver4}
                                            stats={bestOver4?.over4 ?? null}
                                        />
                                    </div>

                                    <div className='auto-max__tabs' role='tablist' data-view={view}>
                                        <button
                                            type='button'
                                            role='tab'
                                            aria-selected={view === 'ai'}
                                            className={classNames('auto-max__tab', {
                                                'auto-max__tab--active': view === 'ai',
                                            })}
                                            onClick={() => setView('ai')}
                                        >
                                            AI ranking
                                        </button>
                                        <button
                                            type='button'
                                            role='tab'
                                            aria-selected={view === 'dual'}
                                            className={classNames('auto-max__tab', {
                                                'auto-max__tab--active': view === 'dual',
                                            })}
                                            onClick={() => setView('dual')}
                                        >
                                            Dual edge
                                            {hasTradeNow && (
                                                <span
                                                    key={tradeNow.length}
                                                    className='auto-max__tab-count'
                                                    aria-label={`${tradeNow.length} TRADE NOW`}
                                                >
                                                    {tradeNow.length}
                                                </span>
                                            )}
                                        </button>
                                    </div>

                                    {view === 'dual' && (
                                        <div key='dual' className='auto-max__view'>
                                            {lead && (
                                                <div
                                                    className={classNames('auto-max__trade-banner', {
                                                        'auto-max__trade-banner--none': !leadIsTrade,
                                                    })}
                                                >
                                                    <div className='auto-max__trade-banner-head'>
                                                        <span className='auto-max__trade-banner-text'>
                                                            <span
                                                                className={`auto-max__chip auto-max__chip--${STATUS_CHIP[lead.status]}`}
                                                            >
                                                                {lead.status}
                                                            </span>
                                                            <strong>{lead.market.name}</strong>
                                                            <small>
                                                                {leadIsTrade
                                                                    ? tradeNow.length > 1
                                                                        ? `Best of ${tradeNow.length} markets that meet both targets.`
                                                                        : 'Over 2 and Over 4 both meet their minimum.'
                                                                    : 'Closest market. None meets both minimums yet.'}
                                                            </small>
                                                        </span>
                                                        {leadIsTrade && (
                                                            <button
                                                                type='button'
                                                                className='auto-max__btn auto-max__btn--primary auto-max__btn--small'
                                                                disabled={run_panel.is_running}
                                                                onClick={() => sendToBotBuilder(lead.market)}
                                                            >
                                                                Use in bot
                                                            </button>
                                                        )}
                                                    </div>
                                                    <span className='auto-max__dual-bars auto-max__dual-bars--lead'>
                                                        <DualBar label='Over 2' stats={lead.market.over2} />
                                                        <DualBar label='Over 4' stats={lead.market.over4} />
                                                    </span>
                                                </div>
                                            )}
                                            <p className='auto-max__hint'>
                                                The line is the minimum: {wholePct(TRADE_NOW_TARGET[2])} for Over 2,{' '}
                                                {wholePct(TRADE_NOW_TARGET[4])} for Over 4. <strong>TRADE NOW</strong>{' '}
                                                means both bars reach it, <strong>WATCH</strong> means one does.
                                            </p>
                                            <div className='auto-max__table' role='table'>
                                                <div
                                                    className='auto-max__row auto-max__row--dual auto-max__row--head'
                                                    role='row'
                                                >
                                                    <span>#</span>
                                                    <span>Market</span>
                                                    <span>Over 2 · Over 4</span>
                                                </div>
                                                {dualRanked.map((row, i) => (
                                                    <button
                                                        type='button'
                                                        role='row'
                                                        key={row.market.symbol}
                                                        ref={flipDual(row.market.symbol)}
                                                        style={{ '--i': i } as React.CSSProperties}
                                                        className={classNames(
                                                            'auto-max__row auto-max__row--dual auto-max__row--enter',
                                                            {
                                                                'auto-max__row--trade': row.status === 'TRADE NOW',
                                                                'auto-max__row--selected':
                                                                    selectedMarket?.symbol === row.market.symbol,
                                                            }
                                                        )}
                                                        aria-selected={selectedMarket?.symbol === row.market.symbol}
                                                        onClick={() => selectRow(row.market.symbol)}
                                                    >
                                                        <span className='auto-max__rank'>{i + 1}</span>
                                                        <span className='auto-max__market'>
                                                            <span className='auto-max__radio' aria-hidden='true' />
                                                            <span className='auto-max__market-stack'>
                                                                <span className='auto-max__market-name'>
                                                                    {row.market.name}
                                                                </span>
                                                                <span
                                                                    className={`auto-max__chip auto-max__chip--${STATUS_CHIP[row.status]}`}
                                                                >
                                                                    {row.status}
                                                                </span>
                                                            </span>
                                                        </span>
                                                        <span className='auto-max__dual-bars'>
                                                            <DualBar label='Over 2' stats={row.market.over2} />
                                                            <DualBar label='Over 4' stats={row.market.over4} />
                                                        </span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}

                                    {view === 'ai' && (
                                        <div key='ai' className='auto-max__view'>
                                            <div className='auto-max__table' role='table'>
                                                <div className='auto-max__row auto-max__row--head' role='row'>
                                                    <span>Market</span>
                                                    <span>Over 2</span>
                                                    <span>Over 4</span>
                                                    <span>AI score</span>
                                                </div>
                                                {results.map((r, i) => (
                                                    <button
                                                        type='button'
                                                        role='row'
                                                        key={r.symbol}
                                                        ref={flipAi(r.symbol)}
                                                        style={{ '--i': i } as React.CSSProperties}
                                                        className={classNames('auto-max__row auto-max__row--enter', {
                                                            'auto-max__row--selected': selectedMarket?.symbol === r.symbol,
                                                        })}
                                                        aria-selected={selectedMarket?.symbol === r.symbol}
                                                        onClick={() => selectRow(r.symbol)}
                                                    >
                                                        <span className='auto-max__market'>
                                                            <span className='auto-max__radio' aria-hidden='true' />
                                                            <span className='auto-max__market-stack'>
                                                                {i === 0 && <span className='auto-max__ai-tag'>AI</span>}
                                                                <span className='auto-max__market-name'>{r.name}</span>
                                                                <small>Last digit {r.lastDigit ?? '-'}</small>
                                                            </span>
                                                        </span>
                                                        <PercentCell stats={r.over2} />
                                                        <PercentCell stats={r.over4} />
                                                        <span className='auto-max__score'>
                                                            <span className='auto-max__score-bar'>
                                                                <span style={{ width: `${r.combinedScore}%` }} />
                                                            </span>
                                                            {Math.round(r.combinedScore)}
                                                        </span>
                                                    </button>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        {results.length > 0 && (
                            <div className='auto-max__foot'>
                                <button
                                    type='button'
                                    className='auto-max__btn auto-max__btn--primary'
                                    disabled={!selectedMarket || run_panel.is_running}
                                    onClick={applyToBot}
                                    title={selectedMarket ? `Use ${selectedMarket.name} in bot` : undefined}
                                >
                                    {selectedMarket ? `Use ${selectedMarket.name} in bot` : 'Select a market'}
                                </button>
                                {applied ? (
                                    <span className='auto-max__note' title={applied}>
                                        {applied}
                                    </span>
                                ) : (
                                    run_panel.is_running && (
                                        <span className='auto-max__note'>Stop the bot to change its market.</span>
                                    )
                                )}
                            </div>
                        )}

                        <p className='auto-max__disclaimer'>
                            Fair odds: Over 2 {pct(BASELINE[2])}, Over 4 {pct(BASELINE[4])}. Past ticks only, not a
                            guarantee.
                        </p>
                    </div>
                </Modal.Body>
            </Modal>

            {/* Rendered on <body> so the signal and the stake box sit above every panel of the app */}
            {ReactDOM.createPortal(
                <>
                    {showSignal && signalMarket && (
                        <div
                            className={classNames('auto-max-signal', { 'auto-max-signal--trade': hasTradeNow })}
                            role='status'
                            aria-live='polite'
                        >
                            <button
                                type='button'
                                className='auto-max-signal__body'
                                onClick={() => openStake(signalMarket)}
                            >
                                <span className='auto-max-signal__top'>
                                    <span className='auto-max-signal__bolt'>
                                        <BoltIcon />
                                    </span>
                                    AI signal
                                    <span className={`auto-max__chip auto-max__chip--${hasTradeNow ? 'trade' : 'good'}`}>
                                        {hasTradeNow ? 'TRADE NOW' : 'AI PICK'}
                                    </span>
                                </span>
                                <strong key={signalMarket.symbol} className='auto-max-signal__market'>
                                    {signalMarket.name}
                                </strong>
                                <span className='auto-max-signal__meta'>
                                    <SignalStat label='O2' stats={signalMarket.over2} />
                                    <SignalStat label='O4' stats={signalMarket.over4} />
                                </span>
                                <span className='auto-max-signal__cta'>Tap to set your stake</span>
                            </button>
                            <button
                                type='button'
                                className='auto-max-signal__close'
                                onClick={() => setSignalState('closed')}
                                aria-label='Dismiss signal'
                            >
                                ✕
                            </button>
                        </div>
                    )}

                    {stakeFor && (
                        <div
                            className='rot-modal-overlay'
                            onMouseDown={e => {
                                if (e.target === e.currentTarget) closeStake();
                            }}
                        >
                            <form
                                className='rot-modal auto-max-stake'
                                role='dialog'
                                aria-modal='true'
                                aria-label='Set stake'
                                onSubmit={e => {
                                    e.preventDefault();
                                    confirmStake();
                                }}
                                onKeyDown={e => {
                                    if (e.key === 'Escape') {
                                        e.preventDefault();
                                        closeStake();
                                    }
                                }}
                            >
                                <div className='rot-modal__header'>
                                    <h2 className='rot-modal__title'>Set stake</h2>
                                    <button
                                        type='button'
                                        className='rot-modal__close'
                                        onClick={closeStake}
                                        aria-label='Close'
                                    >
                                        ✕
                                    </button>
                                </div>

                                <div className='rot-modal__body'>
                                    <div className='auto-max-stake__market'>
                                        <span className='auto-max-stake__market-line'>
                                            <strong>{stakeFor.name}</strong>
                                            {meetsTarget(stakeFor.over2) && meetsTarget(stakeFor.over4) && (
                                                <span className='auto-max__chip auto-max__chip--trade'>TRADE NOW</span>
                                            )}
                                        </span>
                                        <small>
                                            Over 2 {pct(stakeFor.over2.pctAll)} · Over 4 {pct(stakeFor.over4.pctAll)}
                                        </small>
                                    </div>

                                    <label className='rot-modal__label' htmlFor='auto-max-stake-input'>
                                        Stake
                                    </label>
                                    <input
                                        id='auto-max-stake-input'
                                        type='number'
                                        min={MIN_STAKE}
                                        max={MAX_STAKE}
                                        step='0.01'
                                        inputMode='decimal'
                                        autoFocus
                                        placeholder={`From ${MIN_STAKE}`}
                                        value={stakeInput}
                                        onChange={e => {
                                            setStakeInput(e.target.value);
                                            if (stakeError) setStakeError('');
                                        }}
                                        className='rot-modal__input rot-modal__input--number'
                                    />
                                    {stakeError && (
                                        <span className='rot-modal__error' role='alert'>
                                            {stakeError}
                                        </span>
                                    )}

                                    <div className='rot-modal__presets'>
                                        {STAKE_PRESETS.map(v => (
                                            <button
                                                key={v}
                                                type='button'
                                                className={classNames('rot-modal__preset', {
                                                    'auto-max-stake__preset--active': Number(stakeInput) === v,
                                                })}
                                                onClick={() => {
                                                    setStakeError('');
                                                    setStakeInput(String(v));
                                                }}
                                            >
                                                {v}
                                            </button>
                                        ))}
                                    </div>
                                    <small className='auto-max-stake__note'>
                                        Done puts this market and stake into the bot and locks the market.
                                    </small>
                                </div>

                                <div className='rot-modal__footer'>
                                    <button
                                        type='button'
                                        className='rot-modal__btn rot-modal__btn--secondary'
                                        onClick={closeStake}
                                    >
                                        Cancel
                                    </button>
                                    <button type='submit' className='rot-modal__btn rot-modal__btn--primary'>
                                        Done
                                    </button>
                                </div>
                            </form>
                        </div>
                    )}
                </>,
                document.body
            )}
        </>
    );
});

export default AutoMaxAnalyzer;
