// DIFFBOT - Digits Market Trading Component
import React, { useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { contract_stages } from '@/constants/contract-stage';
import { tradeOptionToBuy } from '@/external/bot-skeleton/services/tradeEngine/utils/helpers';
import { useBotTrading, useTicks } from '@/hooks/useBotTrading';
import { useStore } from '@/hooks/useStore';
import { tickMsFor } from '@/pages/auto-trader/auto-trader-services';
import './diffbot.css';

// Count each digit over the analysed window, least frequent first
const analyzeDigits = digits => {
    const digitCounts = Array(10).fill(0);
    digits.forEach(d => {
        if (d >= 0 && d <= 9) digitCounts[d]++;
    });
    const total = digits.length;
    return digitCounts
        .map((count, digit) => ({
            digit,
            count,
            percentage: total > 0 ? ((count / total) * 100).toFixed(2) : 0,
            frequency: count,
        }))
        .sort((a, b) => a.count - b.count);
};

const Diffbot = observer(() => {
    // State Management
    const [market, setMarket] = useState('');
    const [selectedDigit, setSelectedDigit] = useState(5);
    const [numberOfContracts, setNumberOfContracts] = useState(1);
    const [stake, setStake] = useState(0.5);
    const [isPlacingTrades, setIsPlacingTrades] = useState(false);
    const [analysisCount, setAnalysisCount] = useState(100); // Number of ticks to analyze

    const { run_panel } = useStore();
    const { isApiReady, isAuthorized, canTrade, currency, hub, tracker, symbols, loadError, buyContract } =
        useBotTrading();

    useEffect(() => {
        if (!market && symbols[0]?.symbol) setMarket(symbols[0].symbol);
    }, [market, symbols]);

    // Live ticks from the shared stream; history and live ticks arrive together
    const snap = useTicks(hub, market);
    const window_digits = useMemo(
        () => (snap ? snap.digits.slice(-Math.max(1, Math.min(analysisCount, 1000))) : []),
        [snap, analysisCount]
    );
    const currentDigit = window_digits.length ? window_digits[window_digits.length - 1] : '--';
    const digitStats = useMemo(() => (window_digits.length ? analyzeDigits(window_digits) : []), [window_digits]);
    // Least frequent digit; ties go to the first one
    const predictedDigit = digitStats.length ? digitStats[0].digit : null;

    // Place trades - multiple contracts for the selected digit
    const placeTrades = async () => {
        if (!canTrade) {
            alert(!isAuthorized ? 'Please log in to place trades.' : 'Still connecting. Please try again in a moment.');
            return;
        }

        if (!market) {
            alert('Please select a market.');
            return;
        }

        const numContracts =
            typeof numberOfContracts === 'string' ? parseInt(numberOfContracts) || 1 : numberOfContracts;
        if (numContracts < 1) {
            alert('Number of contracts must be at least 1');
            return;
        }

        const stakeAmount = typeof stake === 'string' ? parseFloat(stake) || 0.5 : stake;
        if (stakeAmount <= 0) {
            alert('Stake must be greater than 0');
            return;
        }

        // Open run panel and set up for transactions
        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(1); // Transactions tab
        run_panel.run_id = `diffbot-${Date.now()}`;
        run_panel.setIsRunning(true);
        run_panel.setContractStage(contract_stages.STARTING);

        setIsPlacingTrades(true);

        try {
            const buy_req = tradeOptionToBuy('DIGITDIFF', {
                amount: stakeAmount,
                basis: 'stake',
                currency,
                duration: 1,
                duration_unit: 't',
                symbol: market,
                prediction: selectedDigit,
            });

            // Place all contracts in parallel on the shared socket
            const results = await Promise.all(
                Array.from({ length: numContracts }, async (_, index) => {
                    const { buy, error } = await buyContract(buy_req);
                    if (!buy) {
                        console.error(`Error placing contract ${index + 1}:`, error);
                        return { success: false, error, index };
                    }
                    return { success: true, contract_id: buy.contract_id, index };
                })
            );

            const successful = results.filter(r => r.success);
            const failed = results.filter(r => !r.success);

            // Only failures interrupt with a pop-up; successful contracts show in the run panel
            if (failed.length > 0) {
                alert(
                    `${successful.length} contracts placed successfully. ${failed.length} failed: ${failed[0].error}`
                );
            }

            // Follow every contract to settlement, then release the run panel
            await Promise.all(
                successful.map(r => tracker?.track(Number(r.contract_id), 1, tickMsFor(market)))
            );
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

    return (
        <div className='diffbot-container'>
            <div className='diffbot-header'>
                <h1>Diffbot - Digits Market Trading</h1>
                <p>Place multiple contracts for a selected digit in one run</p>
                {!isAuthorized && <p>Log in to place trades.</p>}
                {isAuthorized && !isApiReady && <p>Connecting to Deriv…</p>}
                {loadError && <p>{loadError}</p>}
            </div>

            <div className='diffbot-content'>
                <div className='diffbot-controls'>
                    <div className='control-group'>
                        <label htmlFor='market-select'>Market:</label>
                        <select
                            id='market-select'
                            value={market}
                            onChange={e => setMarket(e.target.value)}
                            disabled={isPlacingTrades}
                        >
                            <option value=''>Select Market</option>
                            {symbols.map(s => (
                                <option key={s.symbol} value={s.symbol}>
                                    {s.display_name}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className='control-group'>
                        <label htmlFor='digit-select'>Select Digit (0-9):</label>
                        <select
                            id='digit-select'
                            value={selectedDigit}
                            onChange={e => setSelectedDigit(parseInt(e.target.value))}
                            disabled={isPlacingTrades}
                        >
                            {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(digit => (
                                <option key={digit} value={digit}>
                                    {digit}
                                </option>
                            ))}
                        </select>
                    </div>

                    <div className='control-group'>
                        <label htmlFor='contracts-input'>Number of Contracts:</label>
                        <input
                            id='contracts-input'
                            type='number'
                            min='1'
                            max='10'
                            value={numberOfContracts}
                            onChange={e => setNumberOfContracts(parseInt(e.target.value) || 1)}
                            disabled={isPlacingTrades}
                        />
                    </div>

                    <div className='control-group'>
                        <label htmlFor='stake-input'>Stake per Contract:</label>
                        <input
                            id='stake-input'
                            type='number'
                            min='0.01'
                            step='0.01'
                            value={stake}
                            onChange={e => setStake(parseFloat(e.target.value) || 0.5)}
                            disabled={isPlacingTrades}
                        />
                    </div>

                    <div className='control-group'>
                        <label htmlFor='analysis-count'>Analysis Count (Ticks):</label>
                        <input
                            id='analysis-count'
                            type='number'
                            min='10'
                            max='1000'
                            value={analysisCount}
                            onChange={e => setAnalysisCount(parseInt(e.target.value) || 100)}
                            disabled={isPlacingTrades}
                        />
                    </div>

                    <div className='control-group'>
                        <label>Current Digit:</label>
                        <div className='current-digit-display'>
                            <span className={`digit-value ${currentDigit === predictedDigit ? 'predicted-digit' : ''}`}>
                                {currentDigit === '--' ? '--' : currentDigit}
                            </span>
                        </div>
                    </div>

                    <div className='control-group'>
                        <label>AI Prediction (Least Frequent):</label>
                        <div className='prediction-display'>
                            <span className='predicted-digit-value'>
                                {predictedDigit !== null ? predictedDigit : '--'}
                            </span>
                            {predictedDigit !== null && digitStats.length > 0 && (
                                <span className='prediction-info'>
                                    (Appeared {digitStats.find(s => s.digit === predictedDigit)?.count || 0} times)
                                </span>
                            )}
                        </div>
                    </div>

                    <div className='control-group'>
                        <button
                            className='use-prediction-btn'
                            onClick={() => predictedDigit !== null && setSelectedDigit(predictedDigit)}
                            disabled={predictedDigit === null || isPlacingTrades}
                        >
                            Use Predicted Digit ({predictedDigit !== null ? predictedDigit : '--'})
                        </button>
                    </div>

                    <div className='control-group'>
                        <button
                            className='place-trades-btn'
                            onClick={placeTrades}
                            disabled={isPlacingTrades || !market || numberOfContracts < 1 || stake <= 0}
                        >
                            {isPlacingTrades
                                ? 'Placing Trades...'
                                : `Place ${numberOfContracts} Contract(s) - Differs from Digit ${selectedDigit}`}
                        </button>
                    </div>
                </div>

                <div className='diffbot-info'>
                    <h3>How Diffbot Works:</h3>
                    <ul>
                        <li>Select a digit (0-9) that you want to "differ" from</li>
                        <li>Set the number of contracts to place in one run</li>
                        <li>Set the stake amount per contract</li>
                        <li>Click "Place Contracts" to place all contracts simultaneously</li>
                        <li>All contracts will target the same selected digit</li>
                        <li>
                            Each contract uses <strong>DIGITDIFF</strong> - you <strong>WIN</strong> if the result digit
                            is <strong>NOT</strong> the selected digit
                        </li>
                        <li>
                            Example: If you select digit 3, you win if result is 0,1,2,4,5,6,7,8,9 (any digit except 3)
                        </li>
                    </ul>

                    <h3 style={{ marginTop: '20px' }}>AI Analysis:</h3>
                    <ul>
                        <li>Analyzes the last N ticks (configurable) to find the least frequent digit</li>
                        <li>
                            The predicted digit (least frequent) is shown in{' '}
                            <span style={{ color: '#dc2626', fontWeight: 'bold' }}>RED</span>
                        </li>
                        <li>Current digit is highlighted in red if it matches the prediction</li>
                        <li>Click "Use Predicted Digit" to automatically select the AI-suggested digit</li>
                        <li>Analysis updates in real-time as new ticks arrive</li>
                    </ul>

                    {digitStats.length > 0 && (
                        <div className='digit-stats'>
                            <h3 style={{ marginTop: '20px' }}>Digit Frequency Analysis:</h3>
                            <div className='stats-grid'>
                                {digitStats.map(stat => (
                                    <div
                                        key={stat.digit}
                                        className={`stat-item ${stat.digit === predictedDigit ? 'least-frequent' : ''}`}
                                    >
                                        <span className='stat-digit'>{stat.digit}</span>
                                        <span className='stat-count'>{stat.count}</span>
                                        <span className='stat-percentage'>{stat.percentage}%</span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
});

export default Diffbot;
