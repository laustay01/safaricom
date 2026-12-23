import React, { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import Text from '@/components/shared_ui/text';
import { contract_stages } from '@/constants/contract-stage';
import { tradeOptionToBuy } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { observer as globalObserver } from '@/external/bot-skeleton/utils/observer';
import { useBotTrading, useTicks } from '@/hooks/useBotTrading';
import { useStore } from '@/hooks/useStore';
import { tickMsFor } from '@/pages/auto-trader/auto-trader-services';
import { isCopyTradingEnabled, replicateBuyBurst } from '@/services/v2-copy-trading.service';
import { shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import { localize } from '@deriv-com/translations';
import './speedbot.scss';

// Minimal trade types we will support initially
const TRADE_TYPES = [
    { value: 'DIGITOVER', label: 'Digits Over' },
    { value: 'DIGITUNDER', label: 'Digits Under' },
    { value: 'DIGITEVEN', label: 'Even' },
    { value: 'DIGITODD', label: 'Odd' },
    { value: 'DIGITMATCH', label: 'Matches' },
    { value: 'DIGITDIFF', label: 'Differs' },
];

const SpeedBot = observer(() => {
    const store = useStore();
    const { run_panel } = store;
    const { isApiReady, isAuthorized, canTrade, currency, hub, tracker, symbols, loadError, buyContract } =
        useBotTrading();

    const lastOutcomeWasLossRef = useRef(false);

    // Form state
    const [symbol, setSymbol] = useState<string>('');
    const [tradeType, setTradeType] = useState<string>('DIGITOVER');
    const [ticks, setTicks] = useState<string>('1');
    const [stake, setStake] = useState<string>('0.5');
    // Predictions
    const [ouPredPreLoss, setOuPredPreLoss] = useState<string>('5');
    const [ouPredPostLoss, setOuPredPostLoss] = useState<string>('7');
    const [mdPrediction, setMdPrediction] = useState<string>('5'); // for match/diff
    // Martingale/recovery
    const [martingaleMultiplier, setMartingaleMultiplier] = useState<string>('1.0');

    // Live digits from the shared tick stream
    const snap = useTicks(hub, symbol);
    const digits = useMemo(() => (snap ? snap.digits.slice(-9) : []), [snap]);
    const lastDigit = digits.length ? digits[digits.length - 1] : null;

    // Lets the run loop wait for the next tick
    const tickWaitersRef = useRef<Array<() => void>>([]);
    const releaseTickWaiters = () => {
        const waiters = tickWaitersRef.current;
        tickWaitersRef.current = [];
        waiters.forEach(resolve => resolve());
    };
    const waitForTick = () => new Promise<void>(resolve => tickWaitersRef.current.push(resolve));
    useEffect(releaseTickWaiters, [snap?.epoch]);

    const [status, setStatus] = useState<string>('');
    // UI toggles and counters
    const [altEvenOdd, setAltEvenOdd] = useState<boolean>(false);
    const [altOnLoss, setAltOnLoss] = useState<boolean>(false);
    const [consecWins, setConsecWins] = useState<number>(0);
    const [consecLosses, setConsecLosses] = useState<number>(0);

    const [is_running, setIsRunning] = useState(false);
    const stopFlagRef = useRef<boolean>(false);

    const getHintClass = (d: number) => {
        if (tradeType === 'DIGITEVEN') return d % 2 === 0 ? 'is-green' : 'is-red';
        if (tradeType === 'DIGITODD') return d % 2 !== 0 ? 'is-green' : 'is-red';
        if (tradeType === 'DIGITOVER' || tradeType === 'DIGITUNDER') {
            const activePred = lastOutcomeWasLossRef.current ? ouPredPostLoss : ouPredPreLoss;
            if (tradeType === 'DIGITOVER') {
                if (d > Number(activePred)) return 'is-green';
                if (d < Number(activePred)) return 'is-red';
                return 'is-neutral';
            }
            if (tradeType === 'DIGITUNDER') {
                if (d < Number(activePred)) return 'is-green';
                if (d > Number(activePred)) return 'is-red';
                return 'is-neutral';
            }
        }
        return '';
    };


    useEffect(() => {
        if (!symbol && symbols[0]?.symbol) setSymbol(symbols[0].symbol);
    }, [symbol, symbols]);

    useEffect(() => {
        if (loadError) setStatus(loadError);
    }, [loadError]);

    const purchaseOnce = async (amount: number) => {
        const trade_option: any = {
            amount,
            basis: 'stake',
            currency,
            duration: Number(ticks),
            duration_unit: 't',
            symbol,
        };
        // Choose prediction based on trade type and last outcome
        if (tradeType === 'DIGITOVER' || tradeType === 'DIGITUNDER') {
            trade_option.prediction = Number(lastOutcomeWasLossRef.current ? ouPredPostLoss : ouPredPreLoss);
        } else if (tradeType === 'DIGITMATCH' || tradeType === 'DIGITDIFF') {
            trade_option.prediction = Number(mdPrediction);
        }

        const buy_req = tradeOptionToBuy(tradeType, trade_option);
        const replication_id = `${Date.now()}-${Math.random()}`;
        if (!shouldUseRotTradingApi() && isCopyTradingEnabled()) {
            globalObserver.emit('replicator.prepare', {
                mode: 'parameters',
                request: buy_req,
                contract_type: tradeType,
                replication_id,
            });
            void replicateBuyBurst({
                request: buy_req,
                price: trade_option.amount,
                contract_type: tradeType,
                replication_id,
            });
        }
        // Shared socket routes Special ROT orders to the selected real account.
        const { buy, error } = await buyContract(buy_req);
        if (!buy) throw new Error(error);
        if (!shouldUseRotTradingApi() && isCopyTradingEnabled() && buy.contract_id != null) {
            globalObserver.emit('replicator.purchase', {
                mode: 'parameters',
                request: buy_req,
                contract_type: tradeType,
                primary_contract_id: buy.contract_id,
                replication_id,
            });
        }
        setStatus(`Purchased: ${buy.longcode || 'Contract'} (ID: ${buy.contract_id})`);
        return buy;
    };

    const onRun = async (once = false) => {
        if (!canTrade) {
            setStatus(!isAuthorized ? 'Please log in to place trades.' : 'Still connecting. Please try again in a moment.');
            return;
        }
        setStatus('');
        setIsRunning(true);
        stopFlagRef.current = false;
        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(1); // Transactions tab index in run panel tabs
        run_panel.run_id = `speedbot-${Date.now()}`;
        run_panel.setIsRunning(true);
        run_panel.setContractStage(contract_stages.STARTING);

        const baseStake = Number(stake);
        const martingaleNum = Number(martingaleMultiplier);
        const duration = Number(ticks);
        const isOU = tradeType === 'DIGITOVER' || tradeType === 'DIGITUNDER';
        try {
            let step = 0;
            let shownStake = baseStake;
            while (!stopFlagRef.current) {
                // Simple martingale: grow the stake after each loss, reset after a win
                const effectiveStake =
                    step > 0 ? Number((baseStake * Math.pow(martingaleNum, step)).toFixed(2)) : baseStake;
                if (effectiveStake !== shownStake) {
                    shownStake = effectiveStake;
                    setStake(effectiveStake.toString());
                }
                if (isOU) lastOutcomeWasLossRef.current = step > 0;

                const buy = await purchaseOnce(effectiveStake);

                // Don't wait for this contract to settle: its result updates martingale whenever it arrives,
                // and the next buy goes out on the next tick with whatever result is known by then
                void tracker?.track(Number(buy.contract_id), duration, tickMsFor(symbol)).then(poc => {
                    if (!poc) return;
                    const profit = Number(poc.profit ?? 0);
                    if (profit > 0) {
                        step = 0;
                        setConsecWins(prev => prev + 1);
                        setConsecLosses(0);
                    } else {
                        step = Math.min(step + 1, 50);
                        setConsecLosses(prev => prev + 1);
                        setConsecWins(0);
                    }
                });
                if (once) break;
                await waitForTick();
            }
        } catch (e: any) {
            // eslint-disable-next-line no-console
            console.error('SpeedBot run loop error', e);
            const msg = e?.message || e?.error?.message || 'Something went wrong';
            setStatus(`Error: ${msg}`);
        } finally {
            setStake(baseStake.toString());
            setIsRunning(false);
            run_panel.setIsRunning(false);
            run_panel.setHasOpenContract(false);
            run_panel.setContractStage(contract_stages.NOT_RUNNING);
        }
    };

    const onStop = () => {
        stopFlagRef.current = true;
        releaseTickWaiters();
        setIsRunning(false);
    };

    // Expose stop function globally for floating button access
    useEffect(() => {
        (window as any).speedbotStop = onStop;
        return () => {
            stopFlagRef.current = true;
            releaseTickWaiters();
            delete (window as any).speedbotStop;
        };
    }, []);

    // Allow the global Run panel button to stop SpeedBot as well.
    // When the Run panel toggles to not running while SpeedBot is running, stop SpeedBot.
    useEffect(() => {
        if (!run_panel.is_running && is_running) {
            stopFlagRef.current = true;
            releaseTickWaiters();
            setIsRunning(false);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [run_panel.is_running, is_running]);

    return (
        <div className='speedbot'>
            <div className='speedbot__container'>
                <div className='speedbot__header'>
                    <h1 className='speedbot__title'>SpeedBot</h1>
                    <p className='speedbot__subtitle'>High-speed automated trading bot</p>
                    {!isAuthorized && <p className='speedbot__subtitle'>{localize('Log in to place trades.')}</p>}
                    {isAuthorized && !isApiReady && (
                        <p className='speedbot__subtitle'>{localize('Connecting to Deriv…')}</p>
                    )}
                </div>

                <div className='speedbot__card'>
                    <div className='speedbot__row speedbot__row--wide'>
                        <div className='speedbot__field'>
                            <label htmlFor='sb-symbol'>{localize('Volatility')}</label>
                            <select
                                id='sb-symbol'
                                value={symbol}
                                onChange={e => setSymbol(e.target.value)}
                            >
                                {symbols.map(s => (
                                    <option key={s.symbol} value={s.symbol}>
                                        {s.display_name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className='speedbot__field'>
                            <label htmlFor='sb-tradeType'>{localize('Trade type')}</label>
                            <select id='sb-tradeType' value={tradeType} onChange={e => setTradeType(e.target.value)}>
                                {TRADE_TYPES.map(t => (
                                    <option key={t.value} value={t.value}>
                                        {t.label}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div className='speedbot__field'>
                            <label htmlFor='sb-ticks'>{localize('Ticks')}</label>
                            <input
                                id='sb-ticks'
                                type='number'
                                min={1}
                                max={10}
                                value={ticks}
                                onChange={e => {
                                    const value = e.target.value;
                                    setTicks(value);
                                }}
                                onFocus={e => e.target.select()}
                                onBlur={e => {
                                    const value = e.target.value;
                                    if (value === '' || value === '0' || value === '0.') {
                                        setTicks('1');
                                    } else {
                                        const numValue = Number(value);
                                        if (isNaN(numValue) || numValue < 1) {
                                            setTicks('1');
                                        } else if (numValue > 10) {
                                            setTicks('10');
                                        }
                                    }
                                }}
                            />
                        </div>
                        <div className='speedbot__field'>
                            <label htmlFor='sb-stake'>{localize('Stake')}</label>
                            <input
                                id='sb-stake'
                                type='number'
                                step='0.01'
                                min={0.35}
                                value={stake}
                                onChange={e => {
                                    const value = e.target.value;
                                    setStake(value);
                                }}
                                onFocus={e => e.target.select()}
                                onBlur={e => {
                                    const value = e.target.value;
                                    if (value === '' || value === '0' || value === '0.') {
                                        setStake('0.5');
                                    } else {
                                        const numValue = Number(value);
                                        if (isNaN(numValue) || numValue < 0.35) {
                                            setStake('0.5');
                                        }
                                    }
                                }}
                            />
                        </div>
                    </div>

                    <div className='speedbot__row speedbot__row--two speedbot__toggles'>
                        <div className='speedbot__toggle'>
                            <label>{localize('Alternate Even and Odd')}</label>
                            <label className='switch'>
                                <input
                                    type='checkbox'
                                    checked={altEvenOdd}
                                    onChange={e => setAltEvenOdd(e.target.checked)}
                                />
                                <span className='slider round'></span>
                            </label>
                        </div>
                        <div className='speedbot__toggle'>
                            <label>{localize('Alternate on Loss')}</label>
                            <label className='switch'>
                                <input
                                    type='checkbox'
                                    checked={altOnLoss}
                                    onChange={e => setAltOnLoss(e.target.checked)}
                                />
                                <span className='slider round'></span>
                            </label>
                        </div>
                    </div>

                    {/* Strategy controls */}
                    {tradeType === 'DIGITMATCH' || tradeType === 'DIGITDIFF' ? (
                        <div className='speedbot__row speedbot__row--wide'>
                            <div className='speedbot__field'>
                                <label htmlFor='sb-md-pred'>{localize('Match/Diff prediction digit')}</label>
                                <input
                                    id='sb-md-pred'
                                    type='number'
                                    min={0}
                                    max={9}
                                    value={mdPrediction}
                                    onChange={e => {
                                        const value = e.target.value;
                                        setMdPrediction(value);
                                    }}
                                    onFocus={e => e.target.select()}
                                    onBlur={e => {
                                        const value = e.target.value;
                                        if (value === '' || value === '0' || value === '0.') {
                                            setMdPrediction('5');
                                        } else {
                                            const numValue = Number(value);
                                            if (isNaN(numValue) || numValue < 0) {
                                                setMdPrediction('0');
                                            } else if (numValue > 9) {
                                                setMdPrediction('9');
                                            }
                                        }
                                    }}
                                />
                            </div>
                            <div className='speedbot__field'>
                                <label htmlFor='sb-martingale'>{localize('Martingale multiplier')}</label>
                                <input
                                    id='sb-martingale'
                                    type='number'
                                    min={1}
                                    step='0.1'
                                    value={martingaleMultiplier}
                                    onChange={e => {
                                        const value = e.target.value;
                                        setMartingaleMultiplier(value);
                                    }}
                                    onFocus={e => e.target.select()}
                                    onBlur={e => {
                                        const value = e.target.value;
                                        if (value === '' || value === '0' || value === '0.') {
                                            setMartingaleMultiplier('1.0');
                                        } else {
                                            const numValue = Number(value);
                                            if (isNaN(numValue) || numValue < 1) {
                                                setMartingaleMultiplier('1.0');
                                            }
                                        }
                                    }}
                                />
                            </div>
                            <div className='speedbot__field'></div>
                            <div className='speedbot__field'></div>
                        </div>
                    ) : (
                        <div className='speedbot__row speedbot__row--wide'>
                            <div className='speedbot__field'>
                                <label htmlFor='sb-ou-pred-pre'>{localize('Over/Under prediction (pre-loss)')}</label>
                                <input
                                    id='sb-ou-pred-pre'
                                    type='number'
                                    min={0}
                                    max={9}
                                    value={ouPredPreLoss}
                                    onChange={e => {
                                        const value = e.target.value;
                                        setOuPredPreLoss(value);
                                    }}
                                    onFocus={e => e.target.select()}
                                    onBlur={e => {
                                        const value = e.target.value;
                                        if (value === '' || value === '0' || value === '0.') {
                                            setOuPredPreLoss('5');
                                        } else {
                                            const numValue = Number(value);
                                            if (isNaN(numValue) || numValue < 0) {
                                                setOuPredPreLoss('0');
                                            } else if (numValue > 9) {
                                                setOuPredPreLoss('9');
                                            }
                                        }
                                    }}
                                />
                            </div>
                            <div className='speedbot__field'>
                                <label htmlFor='sb-ou-pred-post'>
                                    {localize('Over/Under prediction (after loss)')}
                                </label>
                                <input
                                    id='sb-ou-pred-post'
                                    type='number'
                                    min={0}
                                    max={9}
                                    value={ouPredPostLoss}
                                    onChange={e => {
                                        const value = e.target.value;
                                        setOuPredPostLoss(value);
                                    }}
                                    onFocus={e => e.target.select()}
                                    onBlur={e => {
                                        const value = e.target.value;
                                        if (value === '' || value === '0' || value === '0.') {
                                            setOuPredPostLoss('7');
                                        } else {
                                            const numValue = Number(value);
                                            if (isNaN(numValue) || numValue < 0) {
                                                setOuPredPostLoss('0');
                                            } else if (numValue > 9) {
                                                setOuPredPostLoss('9');
                                            }
                                        }
                                    }}
                                />
                            </div>
                            <div className='speedbot__field'>
                                <label htmlFor='sb-martingale'>{localize('Martingale multiplier')}</label>
                                <input
                                    id='sb-martingale'
                                    type='number'
                                    min={1}
                                    step='0.1'
                                    value={martingaleMultiplier}
                                    onChange={e => {
                                        const value = e.target.value;
                                        setMartingaleMultiplier(value);
                                    }}
                                    onFocus={e => e.target.select()}
                                    onBlur={e => {
                                        const value = e.target.value;
                                        if (value === '' || value === '0' || value === '0.') {
                                            setMartingaleMultiplier('1.0');
                                        } else {
                                            const numValue = Number(value);
                                            if (isNaN(numValue) || numValue < 1) {
                                                setMartingaleMultiplier('1.0');
                                            }
                                        }
                                    }}
                                />
                            </div>
                            <div className='speedbot__field'></div>
                        </div>
                    )}

                    <div className='speedbot__digits'>
                        {digits.map((d, idx) => (
                            <div
                                key={`${idx}-${d}`}
                                className={`speedbot__digit ${d === lastDigit ? 'is-current' : ''} ${getHintClass(d)}`}
                            >
                                {d}
                            </div>
                        ))}
                    </div>
                    {(tradeType === 'DIGITEVEN' || tradeType === 'DIGITODD') && (
                        <div className='speedbot__digits speedbot__digits--eo'>
                            {digits.map((d, idx) => {
                                const is_even = d % 2 === 0;
                                const label = is_even ? 'E' : 'O';
                                const cls = is_even ? 'is-green' : 'is-red';
                                const is_current = d === lastDigit;
                                return (
                                    <div
                                        key={`eo-${idx}-${d}`}
                                        className={`speedbot__digit ${is_current ? 'is-current' : ''} ${cls}`}
                                    >
                                        {label}
                                    </div>
                                );
                            })}
                        </div>
                    )}

                    <div className='speedbot__footer-bar'>
                        <div className='speedbot__footer-item'>
                            {localize('Total Profit/Loss:')} {Number(store?.summary_card?.profit || 0).toFixed(2)}
                        </div>
                        <div className='speedbot__footer-item'>
                            {localize('Last Digit:')} {lastDigit ?? '-'}
                        </div>
                        <div className='speedbot__footer-item'>
                            {localize('Consecutive Wins:')} {consecWins} {localize('Consecutive Losses:')}{' '}
                            {consecLosses}
                        </div>
                    </div>

                    <div className='speedbot__cta'>
                        <button className='speedbot__cta-once' onClick={() => onRun(true)} disabled={!symbol || is_running}>
                            {localize('Trade once')}
                        </button>
                        <button
                            className='speedbot__cta-auto'
                            onClick={is_running ? onStop : () => onRun()}
                            disabled={!symbol}
                        >
                            {is_running ? localize('Stop') : localize('Start auto trading')}
                        </button>
                    </div>

                    {status && (
                        <div className='speedbot__status'>
                            <Text size='xs' color={/error|fail/i.test(status) ? 'loss-danger' : 'prominent'}>
                                {status}
                            </Text>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
});

export default SpeedBot;
