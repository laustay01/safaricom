// XENON HYPERBOT - Over/Under Trading Component
import React, { useEffect, useMemo, useRef,useState } from 'react';
import { observer } from 'mobx-react-lite';
import { contract_stages } from '@/constants/contract-stage';
import { tradeOptionToBuy } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { useBotTrading, useTicks } from '@/hooks/useBotTrading';
import { useStore } from '@/hooks/useStore';
import { tickMsFor } from '@/pages/auto-trader/auto-trader-services';
import { localize } from '@deriv-com/translations';
import './hyperbot.css';

const MAX_ANALYSIS_TICKS = 1000; // the shared tick stream keeps the last 1000 ticks

const Hyperbot = observer(() => {
    // State Management
    const [market, setMarket] = useState('');
    const [ticks, setTicks] = useState(1000);
    const [threshold, setThreshold] = useState(5);
    const [predictions, setPredictions] = useState([]);
    const [defaultStake, setDefaultStake] = useState(0.5);
    const [useDefaultStake, setUseDefaultStake] = useState(true);
    const [isPlacingTrades, setIsPlacingTrades] = useState(false);
    const [isAutoTradingGlobal, setIsAutoTradingGlobal] = useState(false);
    const [enableEntryPoint, setEnableEntryPoint] = useState(false);
    const [entryPointDigit, setEntryPointDigit] = useState(5);
    const [lockEntryPoint, setLockEntryPoint] = useState(false);

    // Refs
    const autoTradingInterval = useRef(null);
    const isAutoTrading = useRef(false);
    const isProcessingTrade = useRef(false);
    const entryPointMet = useRef(false);
    const enableEntryPointRef = useRef(enableEntryPoint);
    const entryPointDigitRef = useRef(entryPointDigit);

    // Keep refs in sync with state for tick handler
    useEffect(() => {
        enableEntryPointRef.current = enableEntryPoint;
    }, [enableEntryPoint]);

    useEffect(() => {
        entryPointDigitRef.current = entryPointDigit;
    }, [entryPointDigit]);

    const { run_panel } = useStore();
    const { isApiReady, isAuthorized, canTrade, currency, hub, tracker, symbols, loadError, buyContract } =
        useBotTrading();

    // Latest values for the auto-trading interval
    const tradingRef = useRef({ canTrade, tracker, buyContract });
    tradingRef.current = { canTrade, tracker, buyContract };

    useEffect(() => {
        if (!market && symbols[0]?.symbol) setMarket(symbols[0].symbol);
    }, [market, symbols]);

    // Stop auto trading when leaving the page
    useEffect(
        () => () => {
            isAutoTrading.current = false;
            if (autoTradingInterval.current) {
                clearInterval(autoTradingInterval.current);
                autoTradingInterval.current = null;
            }
            isProcessingTrade.current = false;
        },
        []
    );

    // Update predictions when default stake changes
    useEffect(() => {
        if (useDefaultStake) {
            setPredictions(prev => prev.map(p => ({ ...p, stake: defaultStake })));
        }
    }, [defaultStake, useDefaultStake]);

    // Update predictions when threshold changes - recalculate contract types
    useEffect(() => {
        const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
        setPredictions(prev =>
            prev
                .map(p => {
                    // FIXED LOGIC: Recalculate contract types when threshold changes
                    // - Digits UNDER threshold → DIGITOVER (win if result > digit)
                    // - Digits OVER threshold → DIGITUNDER (win if result < digit)
                    // - Digit EQUALS threshold → Remove (cannot trade)
                    if (p.digit < thresh) {
                        return { ...p, contractType: 'DIGITOVER' };
                    } else if (p.digit > thresh) {
                        return { ...p, contractType: 'DIGITUNDER' };
                    } else {
                        // Digit equals threshold - remove it
                        return null;
                    }
                })
                .filter(p => p !== null)
        );
    }, [threshold]);

    // Live ticks from the shared stream (history + live, kept in step and restarted if it stalls)
    const snap = useTicks(hub, market);
    const lastEpochRef = useRef(0);
    const tickCount = Math.min(typeof ticks === 'string' ? parseInt(ticks) || 0 : ticks, MAX_ANALYSIS_TICKS);
    const analysedDigits = useMemo(
        () => (snap && tickCount > 0 ? snap.digits.slice(-tickCount) : []),
        [snap, tickCount]
    );
    const currentDigit = snap?.digits.length ? snap.digits[snap.digits.length - 1] : '--';

    // Check the entry point once per new tick
    useEffect(() => {
        if (!snap?.digits.length || snap.epoch === lastEpochRef.current) return;
        const isFirstLoad = lastEpochRef.current === 0;
        lastEpochRef.current = snap.epoch;
        if (isFirstLoad || !enableEntryPointRef.current) return;

        const digit = snap.digits[snap.digits.length - 1];
        const expectedDigit =
            typeof entryPointDigitRef.current === 'number'
                ? entryPointDigitRef.current
                : parseInt(String(entryPointDigitRef.current)) || 5;
        if (digit === expectedDigit && !entryPointMet.current) {
            entryPointMet.current = true;
            console.log(`✅ Entry point digit ${digit} matched. Trading can proceed.`);
        }
    }, [snap]);

    useEffect(() => {
        lastEpochRef.current = 0;
    }, [market]);

    // Over/under statistics for the analysed window
    const { overUnderStats, recentOverUnder } = useMemo(() => {
        const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
        let over = 0,
            under = 0,
            equal = 0;
        const recent = [];

        analysedDigits.forEach(digit => {
            if (digit > thresh) {
                over++;
                recent.push('O');
            } else if (digit < thresh) {
                under++;
                recent.push('U');
            } else {
                equal++;
                recent.push('=');
            }
        });

        const total = analysedDigits.length || 1;
        return {
            overUnderStats: {
                over,
                under,
                equal,
                overPct: (over / total) * 100,
                underPct: (under / total) * 100,
                equalPct: (equal / total) * 100,
            },
            // Keep last 20 for display
            recentOverUnder: recent.slice(-20),
        };
    }, [analysedDigits, threshold]);

    // Update prediction stake
    const updatePredictionStake = (digit, stake) => {
        setPredictions(prev => prev.map(p => (p.digit === digit ? { ...p, stake } : p)));
    };

    // Toggle prediction for a digit
    const togglePrediction = digit => {
        const existing = predictions.find(p => p.digit === digit);
        if (existing?.enabled) {
            setPredictions(prev => prev.filter(p => p.digit !== digit));
        } else {
            if (predictions.length >= 10) {
                alert('Maximum 10 predictions allowed');
                return;
            }
            const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
            // FIXED LOGIC:
            // - Digits UNDER threshold → DIGITOVER (win if result > digit)
            //   Example: digit=1, threshold=5 → DIGITOVER barrier=1 → Win if result > 1
            // - Digits OVER threshold → DIGITUNDER (win if result < digit)
            //   Example: digit=6, threshold=5 → DIGITUNDER barrier=6 → Win if result < 6
            const contractType = digit < thresh ? 'DIGITOVER' : digit > thresh ? 'DIGITUNDER' : null;

            if (!contractType) {
                alert(
                    `Digit ${digit} equals threshold ${thresh}. Please select digits that are above or below the threshold.`
                );
                return;
            }

            setPredictions(prev => [
                ...prev,
                {
                    id: Date.now() + digit,
                    digit,
                    contractType,
                    stake: defaultStake,
                    enabled: true,
                },
            ]);
        }
    };

    // Select digits that are over threshold
    const selectOverDigits = () => {
        const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
        const overDigits = [];
        for (let i = thresh + 1; i <= 9; i++) {
            overDigits.push(i);
        }

        if (overDigits.length === 0) {
            alert(`No digits are over threshold ${thresh}`);
            return;
        }

        // FIXED: Digits OVER threshold use DIGITUNDER contracts (win if result < digit)
        // Example: Threshold=5, select digits 6,7,8,9
        //   - Digit 6: DIGITUNDER barrier=6 → Win if result < 6 (e.g., result=4 → 4<6 → WIN ✓)
        //   - Digit 7: DIGITUNDER barrier=7 → Win if result < 7 (e.g., result=4 → 4<7 → WIN ✓)
        //   - Digit 8: DIGITUNDER barrier=8 → Win if result < 8 (e.g., result=4 → 4<8 → WIN ✓)
        //   - Digit 9: DIGITUNDER barrier=9 → Win if result < 9 (e.g., result=4 → 4<9 → WIN ✓)
        const newPredictions = overDigits.map(digit => ({
            id: Date.now() + digit,
            digit,
            contractType: 'DIGITUNDER',
            stake: defaultStake,
            enabled: true,
        }));

        // Remove existing predictions for these digits and add new ones
        setPredictions(prev => {
            const filtered = prev.filter(p => !overDigits.includes(p.digit));
            return [...filtered, ...newPredictions];
        });
    };

    // Select digits that are under threshold
    const selectUnderDigits = () => {
        const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
        const underDigits = [];
        for (let i = 0; i < thresh; i++) {
            underDigits.push(i);
        }

        if (underDigits.length === 0) {
            alert(`No digits are under threshold ${thresh}`);
            return;
        }

        // FIXED: Digits UNDER threshold use DIGITOVER contracts (win if result > digit)
        // Example: Threshold=5, select digits 1,2,3,4
        //   - Digit 1: DIGITOVER barrier=1 → Win if result > 1 (e.g., result=5 → 5>1 → WIN ✓)
        //   - Digit 2: DIGITOVER barrier=2 → Win if result > 2 (e.g., result=5 → 5>2 → WIN ✓)
        //   - Digit 3: DIGITOVER barrier=3 → Win if result > 3 (e.g., result=5 → 5>3 → WIN ✓)
        //   - Digit 4: DIGITOVER barrier=4 → Win if result > 4 (e.g., result=5 → 5>4 → WIN ✓)
        const newPredictions = underDigits.map(digit => ({
            id: Date.now() + digit,
            digit,
            contractType: 'DIGITOVER',
            stake: defaultStake,
            enabled: true,
        }));

        // Remove existing predictions for these digits and add new ones
        setPredictions(prev => {
            const filtered = prev.filter(p => !underDigits.includes(p.digit));
            return [...filtered, ...newPredictions];
        });
    };

    const buildBuyRequest = prediction =>
        // The barrier is the SELECTED DIGIT, not the threshold:
        // - digits UNDER threshold use DIGITOVER (win if result > digit)
        // - digits OVER threshold use DIGITUNDER (win if result < digit)
        tradeOptionToBuy(prediction.contractType, {
            amount: prediction.stake,
            basis: 'stake',
            currency,
            duration: 1,
            duration_unit: 't',
            symbol: market,
            prediction: prediction.digit,
        });

    // Buys every enabled prediction in parallel and follows each contract until it settles
    const placeBatch = async enabledPredictions => {
        const { buyContract: buy, tracker: contractTracker } = tradingRef.current;
        const results = await Promise.all(
            enabledPredictions.map(async prediction => {
                const { buy: purchase, error } = await buy(buildBuyRequest(prediction));
                if (!purchase) {
                    console.error(
                        `Error placing trade for digit ${prediction.digit} (${prediction.contractType}):`,
                        error
                    );
                    return { success: false, digit: prediction.digit, error };
                }
                return { success: true, digit: prediction.digit, contract_id: purchase.contract_id };
            })
        );
        const settled = Promise.all(
            results
                .filter(r => r.success)
                .map(r => contractTracker?.track(Number(r.contract_id), 1, tickMsFor(market)))
        );
        return { results, settled };
    };

    // Place trades once
    const placeTradesOnce = async () => {
        if (!canTrade) {
            alert(!isAuthorized ? 'Please log in to place trades.' : 'Still connecting. Please try again in a moment.');
            return;
        }

        const enabledPredictions = predictions.filter(p => p.enabled);
        if (enabledPredictions.length === 0) {
            alert('Please select at least one digit to trade');
            return;
        }

        if (!market) {
            alert('Please select a market.');
            return;
        }

        const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
        if (isNaN(thresh) || thresh < 0 || thresh > 9) {
            alert('Please set a valid threshold (0-9)');
            return;
        }

        // Open run panel and set up for transactions
        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(1); // Transactions tab
        run_panel.run_id = `hyperbot-${Date.now()}`;
        run_panel.setIsRunning(true);
        run_panel.setContractStage(contract_stages.STARTING);

        setIsPlacingTrades(true);

        try {
            const { results, settled } = await placeBatch(enabledPredictions);
            const successful = results.filter(r => r.success);
            const failed = results.filter(r => !r.success);

            // Only failures interrupt with a pop-up; successful trades show in the run panel
            if (failed.length > 0) {
                alert(`${successful.length} trades placed successfully. ${failed.length} failed: ${failed[0].error}`);
            }

            await settled;
        } catch (error) {
            console.error('Error placing trades:', error);
            alert(`Error placing trades: ${error.message || 'Unknown error'}`);
        } finally {
            run_panel.setHasOpenContract(false);
            run_panel.setIsRunning(false);
            run_panel.setContractStage(contract_stages.NOT_RUNNING);
            setIsPlacingTrades(false);
        }
    };

    // Start auto trading
    const startAutoTrading = async () => {
        if (!canTrade) {
            alert(!isAuthorized ? 'Please log in to place trades.' : 'Still connecting. Please try again in a moment.');
            return;
        }

        const enabledPredictions = predictions.filter(p => p.enabled);
        if (enabledPredictions.length === 0) {
            alert('Please select at least one digit to trade');
            return;
        }

        if (!market) {
            alert('Please select a market.');
            return;
        }

        const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
        if (isNaN(thresh) || thresh < 0 || thresh > 9) {
            alert('Please set a valid threshold (0-9)');
            return;
        }

        // Ensure refs are synced with current state values BEFORE starting
        enableEntryPointRef.current = enableEntryPoint;
        const entryDigitValue = typeof entryPointDigit === 'string' ? parseInt(entryPointDigit) || 5 : entryPointDigit;
        entryPointDigitRef.current = entryDigitValue;

        // Open run panel and set up for transactions
        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(1); // Transactions tab
        run_panel.run_id = `hyperbot-auto-${Date.now()}`;
        run_panel.setIsRunning(true);
        run_panel.setContractStage(contract_stages.STARTING);

        setIsAutoTradingGlobal(true);
        isAutoTrading.current = true;
        isProcessingTrade.current = false;

        // Reset entry point - must wait for the digit to appear
        entryPointMet.current = false;

        const tradeInterval = async () => {
            if (!isAutoTrading.current || !autoTradingInterval.current || isProcessingTrade.current) {
                return;
            }

            // Wait for the tick handler to see the entry point digit
            if (enableEntryPointRef.current && !entryPointMet.current) return;

            if (!tradingRef.current.canTrade) {
                stopAutoTradingFunction();
                alert('Connection lost. Auto trading stopped.');
                return;
            }

            isProcessingTrade.current = true;
            try {
                const { results } = await placeBatch(enabledPredictions);
                const failed = results.filter(r => !r.success);
                if (failed.length === results.length) {
                    stopAutoTradingFunction();
                    alert(`Auto trading stopped: ${failed[0]?.error || 'all trades failed'}`);
                    return;
                }

                // If lock entry point is enabled, reset entry point after trade
                if (lockEntryPoint && enableEntryPointRef.current) {
                    entryPointMet.current = false;
                }
            } catch (error) {
                console.error('Auto trading error:', error);
            } finally {
                isProcessingTrade.current = false;
            }
        };

        // Start interval (will check entry point on each iteration), and trade straight away
        autoTradingInterval.current = setInterval(tradeInterval, 500);
        void tradeInterval();
    };

    // Stop auto trading
    const stopAutoTradingFunction = () => {
        isAutoTrading.current = false;
        if (autoTradingInterval.current) {
            clearInterval(autoTradingInterval.current);
            autoTradingInterval.current = null;
        }
        isProcessingTrade.current = false;

        // Open contracts keep being tracked until they close

        setIsAutoTradingGlobal(false);

        run_panel.setIsRunning(false);
        run_panel.setContractStage(contract_stages.NOT_RUNNING);
    };

    const enabledCount = predictions.filter(p => p.enabled).length;
    const totalStake = predictions
        .filter(p => p.enabled)
        .reduce((sum, p) => {
            const stake = p.stake;
            if (stake == null) return sum;
            const stakeValue = typeof stake === 'number' ? stake : parseFloat(String(stake));
            return sum + (isNaN(stakeValue) ? 0 : stakeValue);
        }, 0);

    return (
        <div className='hyperbot-container'>
            {/* Header with Title */}
            <div className='hyperbot-header'>
                <div className='hyperbot-title'>
                    <h2>{localize('XENON HYPERBOT - Over/Under Trading')}</h2>
                    {!isAuthorized && <p>{localize('Log in to place trades.')}</p>}
                    {isAuthorized && !isApiReady && <p>{localize('Connecting to Deriv…')}</p>}
                    {loadError && <p>{loadError}</p>}
                </div>

                {/* Controls */}
                <div className='hyperbot-controls'>
                    <div className='control-group'>
                        <label>{localize('Market')}:</label>
                        <select value={market} onChange={e => setMarket(e.target.value)} disabled={isPlacingTrades}>
                            {symbols.map(symbol => (
                                <option key={symbol.symbol} value={symbol.symbol}>
                                    {symbol.display_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className='control-group'>
                        <label>{localize('Ticks')}:</label>
                        <input
                            type='number'
                            value={ticks}
                            onChange={e => {
                                const value = e.target.value;
                                if (value === '') setTicks('');
                                else {
                                    const num = parseInt(value);
                                    if (!isNaN(num) && num >= 1 && num <= MAX_ANALYSIS_TICKS) {
                                        setTicks(num);
                                    }
                                }
                            }}
                            onBlur={e => {
                                if (e.target.value === '' || parseInt(e.target.value) < 1) {
                                    setTicks(1000);
                                }
                            }}
                            min={1}
                            max={MAX_ANALYSIS_TICKS}
                            placeholder='1000'
                            disabled={isPlacingTrades}
                        />
                    </div>

                    <div className='control-group'>
                        <label>{localize('Threshold')}:</label>
                        <input
                            type='number'
                            value={threshold}
                            onChange={e => {
                                const value = e.target.value;
                                if (value === '') setThreshold('');
                                else {
                                    const num = parseInt(value);
                                    if (!isNaN(num) && num >= 0 && num <= 9) {
                                        setThreshold(num);
                                    }
                                }
                            }}
                            onBlur={e => {
                                if (
                                    e.target.value === '' ||
                                    parseInt(e.target.value) < 0 ||
                                    parseInt(e.target.value) > 9
                                ) {
                                    setThreshold(5);
                                }
                            }}
                            min={0}
                            max={9}
                            placeholder='5'
                            disabled={isPlacingTrades}
                        />
                    </div>

                    <div className='control-group'>
                        <span className='current-digit current-digit-purple'>{currentDigit}</span>
                    </div>
                </div>
            </div>

            {/* Over/Under Analysis */}
            <div className='over-under-analysis'>
                <div className='ou-stats-container'>
                    <div className='ou-stat-card ou-stat-under'>
                        <div className='ou-stat-title'>Under</div>
                        <div className='ou-stat-value'>
                            {overUnderStats.under}{' '}
                            <span className='ou-stat-pct'>({overUnderStats.underPct.toFixed(1)}%)</span>
                        </div>
                        <div className='ou-barline'>
                            <div
                                className='ou-fill ou-fill-under'
                                style={{ width: `${overUnderStats.underPct}%` }}
                            ></div>
                        </div>
                    </div>
                    <div className='ou-stat-card ou-stat-equal'>
                        <div className='ou-stat-title'>Equal</div>
                        <div className='ou-stat-value'>
                            {overUnderStats.equal}{' '}
                            <span className='ou-stat-pct'>({overUnderStats.equalPct.toFixed(1)}%)</span>
                        </div>
                        <div className='ou-barline'>
                            <div
                                className='ou-fill ou-fill-equal'
                                style={{ width: `${overUnderStats.equalPct}%` }}
                            ></div>
                        </div>
                    </div>
                    <div className='ou-stat-card ou-stat-over'>
                        <div className='ou-stat-title'>Over</div>
                        <div className='ou-stat-value'>
                            {overUnderStats.over}{' '}
                            <span className='ou-stat-pct'>({overUnderStats.overPct.toFixed(1)}%)</span>
                        </div>
                        <div className='ou-barline'>
                            <div className='ou-fill ou-fill-over' style={{ width: `${overUnderStats.overPct}%` }}></div>
                        </div>
                    </div>
                </div>

                {/* Recent Sequence */}
                <div className='ou-sequence'>
                    <div className='ou-sequence-header'>
                        <span>Recent U/=/O</span>
                    </div>
                    <div className='ou-chips'>
                        {recentOverUnder.map((chip, index) => (
                            <div
                                key={index}
                                className={`ou-chip ${chip === 'U' ? 'under' : chip === 'O' ? 'over' : 'equal'}`}
                            >
                                {chip}
                            </div>
                        ))}
                    </div>
                </div>

                {/* Action Buttons */}
                <div className='action-buttons-row'>
                    <button
                        className='action-button green-button'
                        onClick={selectOverDigits}
                        disabled={isPlacingTrades || predictions.length >= 10}
                    >
                        {localize('Select Over Digits')}
                    </button>
                    <button
                        className='action-button red-button'
                        onClick={selectUnderDigits}
                        disabled={isPlacingTrades || predictions.length >= 10}
                    >
                        {localize('Select Under Digits')}
                    </button>
                </div>
            </div>

            {/* Predictions Section */}
            <div className='predictions-section'>
                <h3>
                    {localize('Predictions')} ({enabledCount}/10 Active)
                </h3>

                {/* Stake Control */}
                <div className='stake-control'>
                    <div className='toggle-container'>
                        <span className='toggle-label'>{localize('Use Default Stake')}:</span>
                        <label className='toggle-switch'>
                            <input
                                type='checkbox'
                                checked={useDefaultStake}
                                onChange={e => setUseDefaultStake(e.target.checked)}
                                disabled={isPlacingTrades}
                            />
                            <span className='slider'></span>
                        </label>
                    </div>

                    <div className='default-stake-input'>
                        <label>{localize('Default Stake')}:</label>
                        <input
                            type='number'
                            value={defaultStake}
                            onChange={e => setDefaultStake(e.target.value === '' ? '' : parseFloat(e.target.value))}
                            step={0.01}
                            disabled={isPlacingTrades}
                        />
                    </div>
                </div>

                {/* Entry Point Control */}
                <div className='stake-control'>
                    <div className='toggle-container'>
                        <span className='toggle-label'>{localize('Entry Point')}:</span>
                        <label className='toggle-switch'>
                            <input
                                type='checkbox'
                                checked={enableEntryPoint}
                                onChange={e => {
                                    const checked = e.target.checked;
                                    setEnableEntryPoint(checked);
                                    enableEntryPointRef.current = checked;
                                    if (!checked) {
                                        entryPointMet.current = false;
                                    } else {
                                        // Reset entry point when enabling to wait for fresh digit
                                        entryPointMet.current = false;
                                        console.log(
                                            `Entry point enabled. Waiting for digit: ${entryPointDigitRef.current}`
                                        );
                                    }
                                }}
                                disabled={isPlacingTrades || isAutoTradingGlobal}
                            />
                            <span className='slider'></span>
                        </label>
                    </div>

                    {enableEntryPoint && (
                        <div className='default-stake-input'>
                            <label>{localize('Wait for Digit')}:</label>
                            <input
                                type='number'
                                value={entryPointDigit}
                                onChange={e => {
                                    const value = e.target.value;
                                    if (value === '') {
                                        setEntryPointDigit('');
                                        entryPointDigitRef.current = 5; // Default to 5 if empty
                                    } else {
                                        const num = parseInt(value, 10);
                                        if (!isNaN(num) && num >= 0 && num <= 9) {
                                            // Always store as number in state
                                            setEntryPointDigit(num);
                                            entryPointDigitRef.current = num;
                                            entryPointMet.current = false; // Reset when digit changes
                                            console.log(
                                                `📝 Entry point digit changed to ${num} (type: ${typeof num}). Waiting for this digit...`
                                            );
                                        }
                                    }
                                }}
                                onBlur={e => {
                                    const value = e.target.value;
                                    const num = parseInt(value, 10);
                                    if (value === '' || isNaN(num) || num < 0 || num > 9) {
                                        // Reset to default
                                        setEntryPointDigit(5);
                                        entryPointDigitRef.current = 5;
                                        console.log(`📝 Entry point digit reset to default: 5`);
                                    } else {
                                        // Ensure state and ref are both numbers
                                        setEntryPointDigit(num);
                                        entryPointDigitRef.current = num;
                                        console.log(`📝 Entry point digit set to: ${num} (type: ${typeof num})`);
                                    }
                                }}
                                min={0}
                                max={9}
                                placeholder='5'
                                disabled={isPlacingTrades || isAutoTradingGlobal}
                            />
                        </div>
                    )}

                    {enableEntryPoint && (
                        <div className='toggle-container'>
                            <span className='toggle-label lock-entry-label'>{localize('Lock Entry Point')}:</span>
                            <label className='toggle-switch lock-entry-switch'>
                                <input
                                    type='checkbox'
                                    checked={lockEntryPoint}
                                    onChange={e => setLockEntryPoint(e.target.checked)}
                                    disabled={isPlacingTrades || isAutoTradingGlobal}
                                />
                                <span className='slider lock-entry-slider'></span>
                            </label>
                        </div>
                    )}
                </div>

                {/* Predictions Table - Digit Selection like Matches Bot */}
                <table className='predictions-table'>
                    <tbody>
                        <tr className='prediction-row'>
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit => {
                                const prediction = predictions.find(p => p.digit === digit);
                                const isEnabled = prediction?.enabled || false;
                                const thresh = typeof threshold === 'string' ? parseInt(threshold) || 5 : threshold;
                                const isOverThreshold = digit > thresh;
                                const isUnderThreshold = digit < thresh;
                                const isEqualThreshold = digit === thresh;

                                return (
                                    <td
                                        key={digit}
                                        className={`prediction-cell ${isEnabled ? 'selected' : ''} ${isEqualThreshold ? 'disabled-digit' : ''}`}
                                    >
                                        <div className='prediction-cell-content'>
                                            <label className='checkbox-wrapper'>
                                                <input
                                                    type='checkbox'
                                                    className='prediction-checkbox'
                                                    checked={isEnabled}
                                                    onChange={e => {
                                                        if (e.target.checked) {
                                                            if (isEqualThreshold) {
                                                                alert(
                                                                    `Digit ${digit} equals threshold ${thresh}. Please select digits that are above or below the threshold.`
                                                                );
                                                                return;
                                                            }
                                                            if (predictions.length >= 10) {
                                                                alert('Maximum 10 predictions allowed');
                                                                return;
                                                            }
                                                            togglePrediction(digit);
                                                        } else {
                                                            setPredictions(prev => prev.filter(p => p.digit !== digit));
                                                        }
                                                    }}
                                                    disabled={isPlacingTrades || isEqualThreshold}
                                                />
                                            </label>
                                            <div className='prediction-number'>{digit}</div>
                                            {isEnabled && prediction && (
                                                <div className='prediction-type-badge'>
                                                    {prediction.contractType === 'DIGITOVER' ? 'O' : 'U'}
                                                </div>
                                            )}
                                        </div>
                                    </td>
                                );
                            })}
                        </tr>
                        <tr className='stake-row'>
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit => {
                                const prediction = predictions.find(p => p.digit === digit);
                                const isEnabled = prediction?.enabled || false;

                                return (
                                    <td key={digit} className={`stake-cell ${isEnabled ? 'selected' : ''}`}>
                                        <input
                                            type='number'
                                            className='stake-input-box'
                                            value={prediction?.stake || defaultStake}
                                            onChange={e => {
                                                if (prediction) {
                                                    updatePredictionStake(
                                                        digit,
                                                        e.target.value === '' ? '' : parseFloat(e.target.value)
                                                    );
                                                }
                                            }}
                                            step={0.01}
                                            disabled={!isEnabled || useDefaultStake || isPlacingTrades}
                                            placeholder='0.35'
                                        />
                                    </td>
                                );
                            })}
                        </tr>
                    </tbody>
                </table>

                {/* Predictions Footer */}
                <div className='predictions-footer'>
                    <p>
                        Total Stake: <span className='total-stake'>${totalStake.toFixed(2)}</span>
                    </p>
                    <p className='footer-hint'>
                        Threshold: {threshold} | Select digits to trade Over/Under. Digits equal to threshold cannot be
                        selected.
                    </p>
                </div>
            </div>

            {/* Trading Controls */}
            <div className='trading-controls'>
                <button
                    className='trade-button trade-once'
                    onClick={placeTradesOnce}
                    disabled={isPlacingTrades || isAutoTradingGlobal || enabledCount === 0}
                >
                    {isPlacingTrades ? localize('Placing Trades...') : localize('Trade Once')}
                </button>

                {isAutoTradingGlobal ? (
                    <button className='trade-button stop-auto' onClick={stopAutoTradingFunction}>
                        {localize('Stop Auto Trading')}
                    </button>
                ) : (
                    <button
                        className='trade-button auto-trade'
                        onClick={startAutoTrading}
                        disabled={isPlacingTrades || enabledCount === 0}
                    >
                        {localize('Start Auto Trading')}
                    </button>
                )}
            </div>
        </div>
    );
});

export default Hyperbot;
