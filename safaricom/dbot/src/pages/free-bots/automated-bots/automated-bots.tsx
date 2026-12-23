import React, { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { api_base } from '@/external/bot-skeleton';
import { contract_stages } from '@/constants/contract-stage';
import { useStore } from '@/hooks/useStore';
import { BOTS, call, familyOf, legLabel, startBot, TBot, TRound, TRunStats, TSpeed } from './bots';
import './automated-bots.scss';

type TMarket = { symbol: string; name: string };

// Used until the live market list loads (or if it can't)
const DEFAULT_MARKETS: TMarket[] = [10, 25, 50, 75, 100].flatMap(n => [
    { symbol: `R_${n}`, name: `Volatility ${n} Index` },
    { symbol: `1HZ${n}V`, name: `Volatility ${n} (1s) Index` },
]);

const EMPTY_STATS: TRunStats = { rounds: 0, wins: 0, losses: 0, profit: 0, stake: 0 };

const AutomatedBots = observer(() => {
    const store = useStore() as any;
    const { client, run_panel, transactions } = store || {};
    const loginid: string = client?.loginid || '';
    const currency: string = client?.currency || 'USD';
    const isLoggedIn = !!(client?.is_logged_in ?? loginid);
    const isDemo = client?.is_virtual ?? /^VR/i.test(loginid);

    const [kind, setKind] = useState<'solo' | 'combo'>('solo');
    const [speed, setSpeed] = useState<TSpeed>('normal');
    const [view, setView] = useState<'list' | 'config'>('list');
    const [botId, setBotId] = useState(BOTS[0].id);
    const bot = BOTS.find(b => b.id === botId) || BOTS[0];

    const [markets, setMarkets] = useState<TMarket[]>(DEFAULT_MARKETS);
    const [symbol, setSymbol] = useState('R_100');
    const [stake, setStake] = useState('1');
    const [ticks, setTicks] = useState(String(bot.ticks));
    const [martingale, setMartingale] = useState('1');
    const [maxSteps, setMaxSteps] = useState('3');
    const [takeProfit, setTakeProfit] = useState('5');
    const [stopLoss, setStopLoss] = useState('10');

    const [running, setRunning] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [status, setStatus] = useState('');
    const [stats, setStats] = useState<TRunStats>(EMPTY_STATS);
    const [rows, setRows] = useState<TRound[]>([]);
    const runRef = useRef<{ stop: () => void } | null>(null);

    // Live list of volatility indices from the app's connection
    useEffect(() => {
        const api = (api_base as any)?.api;
        if (!api) return;
        call(() => api.send({ active_symbols: 'brief' })).then(res => {
            const list: TMarket[] = (res?.active_symbols ?? [])
                .filter((s: any) => s?.submarket === 'random_index')
                .map((s: any) => ({
                    symbol: s.underlying_symbol || s.symbol,
                    name: s.underlying_symbol_name || s.display_name || s.underlying_symbol || s.symbol,
                }))
                .filter((m: TMarket) => m.symbol);
            if (list.length) setMarkets(list);
        });
    }, []);

    // Stop when leaving the page
    useEffect(() => () => runRef.current?.stop(), []);

    // The run panel's own Stop button also stops the bot
    useEffect(() => {
        if (running && !stopping && run_panel && run_panel.is_running === false) stop();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [run_panel?.is_running, running, stopping]);

    // Clicking a bot opens its trade configuration
    const openBot = (id: string) => {
        if (running && id !== botId) return;
        const next = BOTS.find(b => b.id === id);
        if (!next) return;
        if (id !== botId) {
            setBotId(id);
            setTicks(String(next.ticks));
            setRows([]);
            setStats(EMPTY_STATS);
            setStatus('');
        }
        setView('config');
    };

    const resetRunPanel = () => {
        try {
            run_panel?.setIsRunning(false);
            run_panel?.setHasOpenContract(false);
            run_panel?.setContractStage(contract_stages.NOT_RUNNING);
        } catch {
            /* optional */
        }
    };

    const start = () => {
        const api = (api_base as any)?.api;
        if (!api || !isLoggedIn) {
            setStatus('Log in to run a bot.');
            return;
        }
        const cfg = {
            symbol,
            displayName: markets.find(m => m.symbol === symbol)?.name || symbol,
            currency,
            stake: Number(stake),
            ticks: Math.round(Number(ticks)),
            martingale: Number(martingale),
            maxSteps: Math.round(Number(maxSteps)),
            takeProfit: Number(takeProfit) || 0,
            stopLoss: Number(stopLoss) || 0,
        };
        if (!(cfg.stake >= 0.35)) return setStatus('Stake must be at least 0.35.');
        if (!(cfg.ticks >= 1 && cfg.ticks <= 10)) return setStatus('Ticks must be between 1 and 10.');
        if (!(cfg.martingale >= 1)) return setStatus('Martingale must be 1 or more (1 = same stake every round).');
        if (!(cfg.maxSteps >= 0 && cfg.maxSteps <= 10)) return setStatus('Max steps must be between 0 and 10.');

        setRows([]);
        setStats({ ...EMPTY_STATS, stake: cfg.stake });
        setStatus(`Running ${bot.name} (${speed === 'fast' ? 'fast' : 'normal'} speed) on ${cfg.displayName}`);
        setRunning(true);
        setStopping(false);
        try {
            run_panel?.toggleDrawer(true);
            run_panel?.setActiveTabIndex(1);
            if (run_panel) run_panel.run_id = `auto-${bot.id}-${Date.now()}`;
            run_panel?.setIsRunning(true);
            run_panel?.setContractStage(contract_stages.STARTING);
        } catch {
            /* optional */
        }

        runRef.current = startBot(api, bot, cfg, {
            onContract: poc => {
                try {
                    transactions?.onBotContractEvent?.(poc);
                    const sold = Boolean(Number(poc?.is_sold));
                    run_panel?.setHasOpenContract(!sold);
                    run_panel?.setContractStage(sold ? contract_stages.CONTRACT_CLOSED : contract_stages.PURCHASE_SENT);
                } catch {
                    /* optional */
                }
            },
            onRound: r => setRows(list => [r, ...list].slice(0, 12)),
            onStats: s => setStats(s),
            onEnd: reason => {
                runRef.current = null;
                setRunning(false);
                setStopping(false);
                setStatus(reason);
                resetRunPanel();
            },
        }, speed);
    };

    const stop = () => {
        if (!runRef.current) return;
        runRef.current.stop();
        setStopping(true);
        setStatus('Stopping after the current round...');
    };

    const visibleBots = BOTS.filter(b => b.kind === kind);
    const disabled = running;

    const accountBadge = (
        <span className={`automated-bots__account ${isDemo ? 'is-demo' : 'is-real'}`}>
            {isLoggedIn ? `${isDemo ? 'Demo' : 'Real'} ${loginid}` : 'Not logged in'}
        </span>
    );

    const speedToggle = (
        <div className='automated-bots__switch automated-bots__switch--speed' role='radiogroup' aria-label='Bot speed'>
            {(['normal', 'fast'] as const).map(s => (
                <button
                    key={s}
                    type='button'
                    role='radio'
                    aria-checked={speed === s}
                    className={speed === s ? 'is-active' : ''}
                    onClick={() => setSpeed(s)}
                    disabled={running}
                >
                    {s === 'normal' ? 'Normal speed' : '\u26A1 Fast speed'}
                </button>
            ))}
        </div>
    );

    const legChips = (b: TBot) => (
        <span className='automated-bots__legs'>
            {b.legs.map((l, i) => (
                <span key={i}>{legLabel(l)}</span>
            ))}
        </span>
    );

    /* ---------------- bot list ---------------- */
    if (view === 'list') {
        return (
            <div className='automated-bots'>
                <div className='automated-bots__top'>
                    <div className='automated-bots__switches'>
                        <div className='automated-bots__switch' role='tablist' aria-label='Bot type'>
                            {(['solo', 'combo'] as const).map(k => (
                                <button
                                    key={k}
                                    type='button'
                                    role='tab'
                                    aria-selected={kind === k}
                                    className={kind === k ? 'is-active' : ''}
                                    onClick={() => setKind(k)}
                                >
                                    {k === 'solo' ? 'Solo' : 'Combo'}
                                    <span className='automated-bots__count'>{BOTS.filter(b => b.kind === k).length}</span>
                                </button>
                            ))}
                        </div>
                        {speedToggle}
                    </div>
                    {accountBadge}
                </div>

                <p className='automated-bots__intro'>
                    {kind === 'solo'
                        ? 'Solo bots trade one contract type every round.'
                        : 'Combo bots mix contract types: alternating, buying a pair together, or switching after a loss.'}{' '}
                    {speed === 'fast'
                        ? 'Fast speed trades on every tick without waiting for the last result.'
                        : 'Normal speed waits for each result before the next trade.'}{' '}
                    Select a bot to set it up.
                </p>

                {running && (
                    <button type='button' className='automated-bots__running' onClick={() => setView('config')}>
                        {bot.name} is running - open it
                    </button>
                )}

                <div className='automated-bots__grid'>
                    {visibleBots.map(b => (
                        <button
                            key={b.id}
                            type='button'
                            className={`automated-bots__card fam-${familyOf(b)}${running && b.id === botId ? ' is-running' : ''}`}
                            onClick={() => openBot(b.id)}
                            disabled={running && b.id !== botId}
                        >
                            <span className='automated-bots__card-top'>
                                <span className='automated-bots__card-name'>{b.name}</span>
                                {speed === 'fast' && <span className='automated-bots__fast'>{'\u26A1'}</span>}
                            </span>
                            {legChips(b)}
                            <span className='automated-bots__card-desc'>{b.description}</span>
                            <span className='automated-bots__card-cta'>Set up bot</span>
                        </button>
                    ))}
                </div>
            </div>
        );
    }

    /* ---------------- trade configuration ---------------- */
    return (
        <div className='automated-bots'>
            <div className='automated-bots__top'>
                <button
                    type='button'
                    className='automated-bots__back'
                    onClick={() => setView('list')}
                    title={running ? 'The bot keeps running while you browse' : undefined}
                >
                    {'\u2190'} Back to automated bots
                </button>
                {accountBadge}
            </div>

            <section className={`automated-bots__panel fam-${familyOf(bot)}`} aria-label={`${bot.name} settings`}>
                <div className='automated-bots__panel-head'>
                    <div>
                        <span className='automated-bots__kind-tag'>{bot.kind === 'solo' ? 'Solo' : 'Combo'}</span>
                        <h3>{bot.name}</h3>
                        <p>{bot.description}</p>
                    </div>
                    {legChips(bot)}
                </div>

                <div className='automated-bots__speed-row'>
                    <span>Speed</span>
                    {speedToggle}
                </div>

                <div className='automated-bots__fields'>
                    <label className='is-wide'>
                        <span>Market</span>
                        <select value={symbol} onChange={e => setSymbol(e.target.value)} disabled={disabled}>
                            {markets.map(m => (
                                <option key={m.symbol} value={m.symbol}>
                                    {m.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label>
                        <span>Stake ({currency})</span>
                        <input type='number' min={0.35} step={0.01} value={stake} onChange={e => setStake(e.target.value)} disabled={disabled} />
                    </label>
                    <label>
                        <span>Ticks</span>
                        <input type='number' min={1} max={10} value={ticks} onChange={e => setTicks(e.target.value)} disabled={disabled} />
                    </label>
                    <label>
                        <span>Martingale</span>
                        <input type='number' min={1} step={0.1} value={martingale} onChange={e => setMartingale(e.target.value)} disabled={disabled} />
                    </label>
                    <label>
                        <span>Max steps</span>
                        <input type='number' min={0} max={10} value={maxSteps} onChange={e => setMaxSteps(e.target.value)} disabled={disabled} />
                    </label>
                    <label>
                        <span>Take profit</span>
                        <input type='number' min={0} step={0.01} value={takeProfit} onChange={e => setTakeProfit(e.target.value)} disabled={disabled} />
                    </label>
                    <label>
                        <span>Stop loss</span>
                        <input type='number' min={0} step={0.01} value={stopLoss} onChange={e => setStopLoss(e.target.value)} disabled={disabled} />
                    </label>
                </div>

                <div className='automated-bots__actions'>
                    {running ? (
                        <button type='button' className='automated-bots__stop' onClick={stop} disabled={stopping}>
                            {stopping ? 'Stopping...' : 'Stop bot'}
                        </button>
                    ) : (
                        <button type='button' className='automated-bots__start' onClick={start} disabled={!isLoggedIn}>
                            Start {bot.name}
                        </button>
                    )}
                    {status && <span className='automated-bots__status'>{status}</span>}
                </div>

                <dl className='automated-bots__stats'>
                    <div>
                        <dt>Rounds</dt>
                        <dd>{stats.rounds}</dd>
                    </div>
                    <div>
                        <dt>Won</dt>
                        <dd className='is-up'>{stats.wins}</dd>
                    </div>
                    <div>
                        <dt>Lost</dt>
                        <dd className='is-down'>{stats.losses}</dd>
                    </div>
                    <div>
                        <dt>Profit</dt>
                        <dd className={stats.profit > 0 ? 'is-up' : stats.profit < 0 ? 'is-down' : ''}>
                            {stats.profit.toFixed(2)}
                        </dd>
                    </div>
                    <div>
                        <dt>Next stake</dt>
                        <dd>{(stats.stake || Number(stake) || 0).toFixed(2)}</dd>
                    </div>
                </dl>

                {rows.length > 0 && (
                    <ul className='automated-bots__rounds'>
                        {rows.map(r => (
                            <li key={r.round} className={r.profit > 0 ? 'is-up' : r.profit < 0 ? 'is-down' : ''}>
                                <span>#{r.round}</span>
                                <span>{r.legs}</span>
                                <span>{r.stake.toFixed(2)}</span>
                                <span>
                                    {r.profit >= 0 ? '+' : ''}
                                    {r.profit.toFixed(2)}
                                </span>
                                {r.note && <small>{r.note}</small>}
                            </li>
                        ))}
                    </ul>
                )}

                <p className='automated-bots__note'>
                    Bots place real trades on the account shown above. Results on these markets are random, so test on
                    a demo account first and always set a stop loss.
                </p>
            </section>
        </div>
    );
});

export default AutomatedBots;