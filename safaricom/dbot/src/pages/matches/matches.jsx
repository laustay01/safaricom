// INSIDER MATCHES GAME CHANGER Component
import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { observer } from 'mobx-react-lite';
import { localize } from '@deriv-com/translations';
import {
    generateDerivApiInstance,
    V2GetActiveToken,
} from '@/external/bot-skeleton/services/api/appId';
import { api_base } from '@/external/bot-skeleton';
import { save_types } from '@/external/bot-skeleton/constants/save-type';
import { load } from '@/external/bot-skeleton/scratch/utils';
import { contract_stages } from '@/constants/contract-stage';
import { DBOT_TABS } from '@/constants/bot-contents';
import { useStore } from '@/hooks/useStore';
import { fetchXmlWithCache } from '@/utils/freebots-cache';
import { rememberMatchesPurchase } from '@/utils/special-rot-ui-outcomes';
import { ensureRotTradingApiReady, shouldUseRotTradingApi } from '@/utils/ensure-rot-trading-api';
import { displayNameOf, getPublicApi, symbolOf } from '../chart/deriv-public-api';
import MatchesScanner from './matches-scanner';
import './matches.css';

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
const STREAM_LENGTH = 24;
const HISTORY_LENGTH = 30;
// Give up waiting for a contract result after this long (1-tick contracts normally settle in ~2s)
const SETTLE_TIMEOUT_MS = 60000;
const EMPTY_SESSION = { trades: 0, wins: 0, losses: 0, profit: 0 };
// Bot advertised at the top of the page (same file as the Free Bots card)
const AD_BOT = { name: 'elitetrader.site matches', file: 'enilasor-matches-2.xml' };
const MIN_BOT_STAKE = 0.35;

const childrenOf = (el, tag, name) =>
    Array.from(el?.children || []).filter(c => c.tagName === tag && (!name || c.getAttribute('name') === name));

/** Writes the page's signal and settings into the bot's XML: market, prediction digit, stake, TP and SL. */
const injectBotSettings = (xml, { symbol, digit, stake, takeProfit, stopLoss }) => {
    const doc = new DOMParser().parseFromString(xml, 'text/xml');
    if (doc.getElementsByTagName('parsererror').length) return xml;
    const fields = Array.from(doc.getElementsByTagName('field'));

    // Number inside the first `set <name> to <number>` block
    const setVarNum = (name, value) => {
        const varField = fields.find(
            f =>
                f.getAttribute('name') === 'VAR' &&
                f.textContent === name &&
                f.parentElement?.getAttribute('type') === 'variables_set'
        );
        const [value_el] = childrenOf(varField?.parentElement, 'value', 'VALUE');
        const [shadow] = childrenOf(value_el, 'shadow');
        const [num] = childrenOf(shadow, 'field', 'NUM');
        if (num) num.textContent = String(value);
    };

    if (symbol) {
        const symbolField = fields.find(f => f.getAttribute('name') === 'SYMBOL_LIST');
        if (symbolField) symbolField.textContent = symbol;
    }
    if (digit !== undefined && digit !== null) setVarNum('prediction', digit);
    if (stake >= MIN_BOT_STAKE) setVarNum('Win amount', stake); // the bot's stake reads from Win amount
    // 0 means "no limit" on this page; the bot would stop after one trade, so keep its own value then
    if (takeProfit > 0) setVarNum('Take profit', takeProfit);
    if (stopLoss > 0) setVarNum('stop loss', stopLoss);

    return new XMLSerializer().serializeToString(doc);
};

// active_symbols/ticks give pip_size as a fraction (0.01); ticks_history gives a decimal count (2)
const pipToDecimals = pip => {
    const n = Number(pip);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n >= 1) return Math.round(n);
    return Math.max(0, Math.round(-Math.log10(n)));
};

// Resolves true once `check()` passes, false if it hasn't within `timeout_ms`
const waitFor = (check, timeout_ms) =>
    new Promise(resolve => {
        const started = Date.now();
        const poll = () => {
            if (check()) return resolve(true);
            if (Date.now() - started >= timeout_ms) return resolve(false);
            setTimeout(poll, 100);
        };
        poll();
    });

const toInt = (value, fallback) => (typeof value === 'string' ? parseInt(value) || fallback : value);
const toMoney = value => Math.round((parseFloat(value) || 0) * 100) / 100;
const pickDigits = (stats, mode) => (mode === 'most' ? stats.slice(0, 5) : stats.slice(-5)).map(s => s.digit);
const buildPredictions = (digits, stake) =>
    digits.map((digit, index) => ({ id: Date.now() + index, digit, stake, enabled: true }));

/** Whether the last N digits all fall in the most (or least) appearing group. */
const isEntryMet = (stats, recent, n, condition) => {
    if (stats.length < 10 || recent.length < n) return false;
    const lastN = recent.slice(-n);
    const most = pickDigits(stats, 'most');
    const least = pickDigits(stats, 'least');
    const allMost = lastN.every(d => most.includes(d));
    const allLeast = lastN.every(d => least.includes(d));
    if (condition === 'both') return allMost || allLeast;
    return condition === 'most' ? allMost : allLeast;
};

const Toggle = ({ checked, onChange, disabled }) => (
    <label className='mx-toggle'>
        <input type='checkbox' checked={checked} onChange={e => onChange(e.target.checked)} disabled={disabled} />
        <span className='mx-toggle__track' />
    </label>
);

const Matches = observer(() => {
    const { dashboard } = useStore();
    const { active_tab, setActiveTab, setPendingFreeBot } = dashboard;
    const [isLoadingAdBot, setIsLoadingAdBot] = useState(false);
    const [adStake, setAdStake] = useState(0.5); // stake written into the bot, chosen before loading
    // "Use on this market" popup: { symbol, digit, stake, takeProfit, stopLoss, error } while open
    const [botPopup, setBotPopup] = useState(null);
    // Matches runs as its own tab and inside the Hybrid Bots tab
    const is_matches_tab = active_tab === DBOT_TABS.MATCHES_TOOL || active_tab === DBOT_TABS.MATCHES;
    // State Management
    const [market, setMarket] = useState('');
    const [ticks, setTicks] = useState(1000);
    const [currentDigit, setCurrentDigit] = useState('--');
    const [digitStats, setDigitStats] = useState([]);
    const [stream, setStream] = useState([]);
    const [symbols, setSymbols] = useState([]);
    const [predictions, setPredictions] = useState([]);
    const [defaultStake, setDefaultStake] = useState(0.5);
    const [useDefaultStake, setUseDefaultStake] = useState(true);
    const [isPlacingTrades, setIsPlacingTrades] = useState(false);
    const [alternatingMode, setAlternatingMode] = useState(false);
    const [alternatingModeState, setAlternatingModeState] = useState('most');
    const [takeProfit, setTakeProfit] = useState(5);
    const [stopLoss, setStopLoss] = useState(10);
    const [enableEntryPoint, setEnableEntryPoint] = useState(true);
    const [lastNDigits, setLastNDigits] = useState(5);
    const [entryCondition, setEntryCondition] = useState('most');
    const [whatToTrade, setWhatToTrade] = useState('most');
    const [predictionMode, setPredictionMode] = useState('most');
    const [martingale, setMartingale] = useState(false);
    const [martingaleMultiplier, setMartingaleMultiplier] = useState(2);
    const [martingaleMaxSteps, setMartingaleMaxSteps] = useState(3);
    const [maxRounds, setMaxRounds] = useState(0);
    const [session, setSession] = useState(EMPTY_SESSION);
    const [history, setHistory] = useState([]);
    const [autoInfo, setAutoInfo] = useState({ rounds: 0, profit: 0, step: 0 });
    const [notice, setNotice] = useState(null);
    const [isLive, setIsLive] = useState(false);

    // Refs
    const recentDigits = useRef([]);
    const allDigits = useRef([]);
    const tickSubscription = useRef(null);
    const tickListener = useRef(null);
    const tickGeneration = useRef(0);
    const pipSize = useRef(4);
    const autoTradingInterval = useRef(null);
    const contractSubscriptions = useRef([]);
    const profitLoss = useRef(0);
    const isAutoTrading = useRef(false);
    const entryConditionMet = useRef(false);
    const isProcessingTrade = useRef(false);
    const isAuthorized = useRef(false);
    const alternatingRef = useRef('most');
    const martingaleStep = useRef(0);
    const roundsDone = useRef(0);
    const noticeTimer = useRef(null);
    // Latest render values, read by the auto-trading loop so it never works from a stale snapshot
    const latest = useRef({});

    // Store and API setup
    const store = useStore();
    const { run_panel, client, transactions } = store || {};
    const { registerBotListeners, unregisterBotListeners } = run_panel || {};
    const currency = client?.currency || 'USD';

    // API instances
    const apiRef = useRef(null);
    const [account_currency, setAccountCurrency] = useState(currency);
    const [isAutoTradingGlobal, setIsAutoTradingGlobal] = useState(false);

    latest.current = {
        predictions,
        digitStats,
        defaultStake,
        useDefaultStake,
        takeProfit,
        stopLoss,
        enableEntryPoint,
        lastNDigits,
        entryCondition,
        whatToTrade,
        predictionMode,
        alternatingMode,
        martingale,
        martingaleMultiplier,
        martingaleMaxSteps,
        maxRounds,
        market,
        symbols,
        account_currency,
    };

    const showNotice = (text, type = 'info') => {
        setNotice({ text, type });
        clearTimeout(noticeTimer.current);
        noticeTimer.current = setTimeout(() => setNotice(null), 6000);
    };

    // Initialize API and load symbols
    useEffect(() => {
        if (!is_matches_tab) return;

        const init = async () => {
            let api;
            if (shouldUseRotTradingApi()) {
                try {
                    await ensureRotTradingApiReady();
                    api = api_base.api;
                    if (!api || !api_base.is_authorized) throw new Error('Real trading connection is not ready.');
                    isAuthorized.current = true;
                } catch (error) {
                    showNotice(error?.message || 'Select and authorize a real account before trading on Special ROT.', 'error');
                    return;
                }
            } else {
                api = generateDerivApiInstance();
                isAuthorized.current = false;
            }
            apiRef.current = api;

            // Load symbols - Volatility Index markets only (public market data, no login needed)
            try {
                const { active_symbols } = await getPublicApi().send({ active_symbols: 'brief' });
                const syn = (active_symbols || [])
                    .filter(s => s?.submarket === 'random_index')
                    .map(s => ({ symbol: symbolOf(s), display_name: displayNameOf(s) }))
                    .filter(s => s.symbol && (/volatility/i.test(s.display_name) || /^(R_|1HZ)/.test(s.symbol)))
                    // Order by volatility level, e.g. 10, 10 (1s), 25, ... 100
                    .sort((a, b) => {
                        const level = name => parseFloat(name.match(/\d+/)?.[0]) || 0;
                        return level(a.display_name) - level(b.display_name) || a.display_name.localeCompare(b.display_name);
                    });
                setSymbols(syn);
                if (syn[0]?.symbol) {
                    setMarket(prev => prev || syn[0].symbol);
                }
            } catch (e) {
                console.error('Error loading symbols:', e);
            }
        };

        init();
        if (registerBotListeners) registerBotListeners();

        return () => {
            if (unregisterBotListeners) unregisterBotListeners();
            stopTicks();
            isAutoTrading.current = false;
            if (autoTradingInterval.current) {
                clearInterval(autoTradingInterval.current);
                autoTradingInterval.current = null;
            }
            clearTimeout(noticeTimer.current);
            contractSubscriptions.current.forEach(sub => {
                try {
                    if (sub && typeof sub.unsubscribe === 'function') {
                        sub.unsubscribe();
                    }
                } catch (e) {
                    console.error('Error unsubscribing contract:', e);
                }
            });
            contractSubscriptions.current = [];
        };
    }, [active_tab]);

    // Update predictions when default stake changes
    useEffect(() => {
        if (useDefaultStake) {
            setPredictions(prev => prev.map(p => ({ ...p, stake: defaultStake })));
        }
    }, [defaultStake, useDefaultStake]);

    // Auto-update predictions in alternating mode
    useEffect(() => {
        if (alternatingMode && digitStats.length > 0 && !isPlacingTrades && !isAutoTradingGlobal) {
            selectDigits(alternatingModeState);
        }
    }, [alternatingMode, alternatingModeState]);

    // Update entry point predictions
    useEffect(() => {
        if (enableEntryPoint && digitStats.length > 0) {
            if (entryCondition === 'both') {
                setPredictionMode('least');
                selectDigits('least');
            } else if (whatToTrade === 'opposite') {
                const mode = entryCondition === 'most' ? 'least' : 'most';
                setPredictionMode(mode);
                selectDigits(mode);
            } else {
                const mode = whatToTrade === 'most' || whatToTrade === 'least' ? whatToTrade : 'most';
                setPredictionMode(mode);
                selectDigits(mode);
            }
        }
    }, [enableEntryPoint, whatToTrade, entryCondition]);

    // Subscribe to ticks
    useEffect(() => {
        if (!is_matches_tab) return;
        if (market && ticks) {
            subscribeToTicks();
            return stopTicks;
        }
    }, [market, ticks, active_tab]);

    const stopTicks = () => {
        tickGeneration.current++;
        tickListener.current?.unsubscribe();
        tickListener.current = null;
        if (tickSubscription.current) getPublicApi().forget(tickSubscription.current);
        tickSubscription.current = null;
        setIsLive(false);
    };

    const subscribeToTicks = async () => {
        const api = getPublicApi();
        const subscribedMarket = market;

        // Clean up existing subscription
        stopTicks();
        const generation = tickGeneration.current;
        allDigits.current = [];
        recentDigits.current = [];
        setStream([]);

        const tickCount = typeof ticks === 'string' ? parseInt(ticks) : ticks;
        if (!tickCount || tickCount < 1) {
            console.warn('Invalid tick count:', tickCount);
            return;
        }

        const lastDigitOf = price => {
            const formatted = Number(price).toFixed(pipSize.current ?? 4);
            return parseInt(formatted[formatted.length - 1]);
        };

        // Listen for streaming ticks
        tickListener.current = api.onMessage().subscribe(({ data }) => {
            if (data?.msg_type !== 'tick' || data?.tick?.symbol !== subscribedMarket) return;
            const decimals = pipToDecimals(data.tick.pip_size);
            if (decimals !== null) pipSize.current = decimals;
            const digit = lastDigitOf(data.tick.quote);
            if (Number.isNaN(digit)) return;

            setCurrentDigit(digit);
            setIsLive(true);
            allDigits.current.push(digit);
            recentDigits.current.push(digit);
            if (recentDigits.current.length > 10) {
                recentDigits.current = recentDigits.current.slice(-10);
            }

            if (tickCount && allDigits.current.length > tickCount) {
                allDigits.current = allDigits.current.slice(-tickCount);
            }

            setStream(allDigits.current.slice(-STREAM_LENGTH));
            analyzeDigits(allDigits.current);
        });

        try {
            // Historical ticks for initial analysis, plus the live stream
            const historyResponse = await api.send({
                ticks_history: subscribedMarket,
                count: Math.min(tickCount, 5000),
                end: 'latest',
                style: 'ticks',
                subscribe: 1,
            });
            const subId = historyResponse?.subscription?.id || null;
            if (generation !== tickGeneration.current) {
                if (subId) api.forget(subId);
                return;
            }
            tickSubscription.current = subId;

            const decimals = pipToDecimals(historyResponse?.pip_size);
            if (decimals !== null) pipSize.current = decimals;

            const digits = (historyResponse?.history?.prices || [])
                .map(lastDigitOf)
                .filter(d => !Number.isNaN(d));
            if (digits.length) {
                allDigits.current = [...digits, ...allDigits.current].slice(-tickCount);
                setStream(allDigits.current.slice(-STREAM_LENGTH));
                analyzeDigits(allDigits.current);
            }
        } catch (e) {
            console.error('Error subscribing to ticks:', e?.error?.message || e);
        }
    };

    // Analyze digits and calculate statistics (sorted most -> least appearing)
    const analyzeDigits = digits => {
        const counts = DIGITS.map(() => 0);
        const lastSeen = DIGITS.map(() => -1);
        digits.forEach((digit, index) => {
            counts[digit]++;
            lastSeen[digit] = index;
        });

        const stats = DIGITS.map(digit => ({
            digit,
            count: counts[digit],
            percentage: (counts[digit] / digits.length) * 100,
            // Ticks since this digit last appeared (null if not in the window)
            gap: lastSeen[digit] < 0 ? null : digits.length - 1 - lastSeen[digit],
        }));

        stats.sort((a, b) => b.count - a.count);
        setDigitStats(stats);
    };

    // Select digits based on mode
    const selectDigits = mode => {
        setPredictions(buildPredictions(pickDigits(digitStats, mode), defaultStake));
    };

    const selectSingle = digit => {
        setPredictions(buildPredictions([digit], defaultStake));
        setPredictionMode('custom');
    };

    // Update prediction stake
    const updatePredictionStake = (id, stake) => {
        setPredictions(prev => prev.map(p => (p.id === id ? { ...p, stake } : p)));
    };

    // Authorize if needed
    const authorizeIfNeeded = async () => {
        if (isAuthorized.current || !apiRef.current) return;
        if (shouldUseRotTradingApi()) {
            await ensureRotTradingApiReady();
            apiRef.current = api_base.api;
            isAuthorized.current = Boolean(api_base.is_authorized);
            if (!isAuthorized.current) throw new Error('Selected real account is not authorized.');
            return;
        }
        const token = V2GetActiveToken();
        if (!token) throw new Error(localize('Please log in to place trades'));
        const { authorize, error } = await apiRef.current.authorize(token);
        if (error) throw error;
        isAuthorized.current = true;
        setAccountCurrency(authorize?.currency || currency);
    };

    const recordSettlement = (contract_id, profit) => {
        const won = profit > 0;
        setSession(prev => ({
            trades: prev.trades + 1,
            wins: prev.wins + (won ? 1 : 0),
            losses: prev.losses + (won ? 0 : 1),
            profit: prev.profit + profit,
        }));
        setHistory(prev =>
            prev.map(h => (h.contract_id === contract_id ? { ...h, status: won ? 'won' : 'lost', profit } : h))
        );
    };

    /**
     * Buys one DIGITMATCH contract and follows it until it settles.
     * Resolves with the contract's profit, or null if it could not be bought or never settled.
     */
    const buyMatch = async (digit, stake) => {
        const api = apiRef.current;
        const { market: symbol, symbols: syms, account_currency: acc_currency } = latest.current;
        const curr = acc_currency || currency;
        const symbol_display = syms.find(s => s.symbol === symbol)?.display_name || symbol;

        try {
            const { buy, error } = await api.buy({
                buy: '1',
                price: stake,
                parameters: {
                    amount: stake,
                    basis: 'stake',
                    contract_type: 'DIGITMATCH',
                    currency: curr,
                    duration: 1,
                    duration_unit: 't',
                    symbol,
                    barrier: digit.toString(),
                },
            });
            if (error) throw error;
            if (!buy?.contract_id) throw new Error('No contract ID returned');

            const contract_id = buy.contract_id;
            rememberMatchesPurchase(contract_id, 'DIGITMATCH', buy.transaction_id);
            setHistory(prev =>
                [
                    { contract_id, time: Date.now(), digit, stake, symbol: symbol_display, status: 'open', profit: 0 },
                    ...prev,
                ].slice(0, HISTORY_LENGTH)
            );

            // Add to transactions panel immediately
            try {
                transactions?.onBotContractEvent?.({
                    contract_id,
                    transaction_ids: { buy: buy.transaction_id },
                    buy_price: buy.buy_price,
                    currency: curr,
                    contract_type: 'DIGITMATCH',
                    underlying: symbol,
                    display_name: symbol_display,
                    date_start: Math.floor(Date.now() / 1000),
                    status: 'open',
                });
            } catch (e) {
                console.error('Error adding to transactions:', e);
            }

            if (run_panel) {
                run_panel.setHasOpenContract(true);
                run_panel.setContractStage(contract_stages.PURCHASE_SENT);
            }

            return await new Promise(resolve => {
                let done = false;
                const finish = profit => {
                    if (done) return;
                    done = true;
                    clearTimeout(timeout);
                    api.connection?.removeEventListener('message', onMsg);
                    resolve(profit);
                };
                const onContract = poc => {
                    if (String(poc?.contract_id || '') !== String(contract_id)) return;
                    transactions?.onBotContractEvent?.(poc);
                    if (!(poc?.is_sold || poc?.status === 'sold' || poc?.status === 'won' || poc?.status === 'lost'))
                        return;
                    const profit = toMoney(
                        poc.profit ?? parseFloat(poc.sell_price || 0) - parseFloat(poc.buy_price || 0)
                    );
                    recordSettlement(contract_id, profit);
                    if (run_panel) {
                        run_panel.setContractStage(contract_stages.CONTRACT_CLOSED);
                        run_panel.setHasOpenContract(false);
                    }
                    finish(profit);
                };
                // Listen before subscribing so a fast settlement can't slip past
                const onMsg = evt => {
                    try {
                        const data = JSON.parse(evt.data);
                        if (data?.msg_type === 'proposal_open_contract') onContract(data.proposal_open_contract);
                    } catch (e) {
                        // Ignore parse errors
                    }
                };
                const timeout = setTimeout(() => finish(null), SETTLE_TIMEOUT_MS);
                api.connection?.addEventListener('message', onMsg);
                contractSubscriptions.current.push({ unsubscribe: () => finish(null) });

                api.send({ proposal_open_contract: 1, contract_id, subscribe: 1 })
                    .then(res => {
                        if (res?.error) throw res.error;
                        if (res?.proposal_open_contract) onContract(res.proposal_open_contract);
                    })
                    .catch(e => console.error('Error subscribing to contract:', e));
            });
        } catch (error) {
            console.error(`Error placing trade for digit ${digit}:`, error);
            showNotice(`${localize('Trade on digit')} ${digit} ${localize('failed')}: ${error?.message || error}`, 'error');
            return null;
        }
    };

    const stakeFor = prediction => {
        const { useDefaultStake: use_default, defaultStake: default_stake } = latest.current;
        return toMoney(use_default ? default_stake : prediction.stake);
    };

    const startRunPanel = run_id => {
        if (!run_panel) return;
        run_panel.toggleDrawer(true);
        run_panel.setActiveTabIndex(1); // Transactions tab
        run_panel.run_id = run_id;
        run_panel.setIsRunning(true);
        run_panel.setContractStage(contract_stages.STARTING);
    };

    // Place trades once
    const placeTradesOnce = async () => {
        if (!apiRef.current) return showNotice(localize('Not connected yet, please try again.'), 'error');
        const enabledPredictions = predictions.filter(p => p.enabled && stakeFor(p) > 0);
        if (enabledPredictions.length === 0) return showNotice(localize('Select at least one digit with a stake.'));
        if (!market) return showNotice(localize('Please select a market.'));

        startRunPanel(`matches-${Date.now()}`);
        setIsPlacingTrades(true);

        try {
            await authorizeIfNeeded();
            const settled = enabledPredictions.map(p => buyMatch(p.digit, stakeFor(p)));
            // Release the button once all buys are sent; results arrive in the background
            setIsPlacingTrades(false);
            const results = await Promise.all(settled);
            const placed = results.filter(r => r !== null);
            if (placed.length) {
                const net = placed.reduce((sum, p) => sum + p, 0);
                showNotice(
                    `${placed.length} ${localize('trade(s) settled')}: ${net >= 0 ? '+' : ''}${net.toFixed(2)}`,
                    net > 0 ? 'success' : 'error'
                );
            }
            if (run_panel && !isAutoTrading.current) {
                run_panel.setIsRunning(false);
                run_panel.setContractStage(contract_stages.NOT_RUNNING);
            }
        } catch (error) {
            console.error('Error placing trades:', error);
            showNotice(error?.message || localize('Error placing trades'), 'error');
            if (run_panel) {
                run_panel.setIsRunning(false);
                run_panel.setContractStage(contract_stages.NOT_RUNNING);
            }
        } finally {
            setIsPlacingTrades(false);
        }
    };

    // Which digits the next auto round should trade, and whether they replace the current selection
    const nextRoundDigits = () => {
        const s = latest.current;
        if (s.alternatingMode) {
            const mode = alternatingRef.current;
            alternatingRef.current = mode === 'most' ? 'least' : 'most';
            setAlternatingModeState(alternatingRef.current);
            return pickDigits(s.digitStats, mode);
        }
        if (s.enableEntryPoint && s.entryCondition === 'both') {
            const lastN = recentDigits.current.slice(-toInt(s.lastNDigits, 1));
            const most = pickDigits(s.digitStats, 'most');
            return pickDigits(s.digitStats, lastN.every(d => most.includes(d)) ? 'least' : 'most');
        }
        if (s.enableEntryPoint && s.whatToTrade === 'opposite') {
            return pickDigits(s.digitStats, s.entryCondition === 'most' ? 'least' : 'most');
        }
        if (s.predictionMode !== 'custom') {
            return pickDigits(s.digitStats, s.predictionMode === 'least' ? 'least' : 'most');
        }
        return null;
    };

    // Start auto trading
    const startAutoTrading = async () => {
        if (predictions.filter(p => p.enabled).length === 0)
            return showNotice(localize('Select at least one digit with a stake.'));

        startRunPanel(`matches-auto-${Date.now()}`);
        setIsAutoTradingGlobal(true);
        isAutoTrading.current = true;
        profitLoss.current = 0;
        martingaleStep.current = 0;
        roundsDone.current = 0;
        alternatingRef.current = alternatingModeState;
        setAutoInfo({ rounds: 0, profit: 0, step: 0 });

        try {
            await authorizeIfNeeded();
        } catch (error) {
            showNotice(error?.message || localize('Please log in to place trades'), 'error');
            stopAutoTradingFunction();
            return;
        }

        const tradeInterval = async () => {
            if (!isAutoTrading.current || !autoTradingInterval.current || isProcessingTrade.current) {
                return;
            }
            const s = latest.current;

            // Check take profit / stop loss / round limit
            const tp = parseFloat(s.takeProfit);
            const sl = parseFloat(s.stopLoss);
            if (tp > 0 && profitLoss.current >= tp) {
                showNotice(`${localize('Take profit reached')}: +${profitLoss.current.toFixed(2)}`, 'success');
                return stopAutoTradingFunction();
            }
            if (sl > 0 && profitLoss.current <= -sl) {
                showNotice(`${localize('Stop loss reached')}: ${profitLoss.current.toFixed(2)}`, 'error');
                return stopAutoTradingFunction();
            }
            const max_rounds = toInt(s.maxRounds, 0);
            if (max_rounds > 0 && roundsDone.current >= max_rounds) {
                showNotice(`${localize('Finished')} ${max_rounds} ${localize('rounds')}`);
                return stopAutoTradingFunction();
            }

            // Check entry condition
            if (s.enableEntryPoint) {
                const met = isEntryMet(
                    s.digitStats,
                    recentDigits.current,
                    toInt(s.lastNDigits, 1),
                    s.entryCondition
                );
                if (!met) {
                    entryConditionMet.current = false;
                    return;
                }
                // Still met from the last round: wait for it to reset before trading again
                if (entryConditionMet.current) return;
                entryConditionMet.current = true;
            }

            isProcessingTrade.current = true;
            try {
                const digits = nextRoundDigits();
                let round = s.predictions.filter(p => p.enabled);
                if (digits) {
                    round = buildPredictions(digits, s.defaultStake);
                    setPredictions(round);
                }

                const factor = s.martingale ? Math.pow(parseFloat(s.martingaleMultiplier) || 1, martingaleStep.current) : 1;
                const orders = round
                    .map(p => ({ digit: p.digit, stake: toMoney(stakeFor(p) * factor) }))
                    .filter(o => o.stake > 0);
                if (!orders.length || !apiRef.current) return;

                const results = await Promise.all(orders.map(o => buyMatch(o.digit, o.stake)));
                const settled = results.filter(r => r !== null);
                if (!settled.length) return;

                const round_profit = settled.reduce((sum, p) => sum + p, 0);
                profitLoss.current += round_profit;
                roundsDone.current += 1;
                if (s.martingale) {
                    const max_steps = toInt(s.martingaleMaxSteps, 0);
                    martingaleStep.current =
                        round_profit < 0 && martingaleStep.current < max_steps ? martingaleStep.current + 1 : 0;
                }
                setAutoInfo({ rounds: roundsDone.current, profit: profitLoss.current, step: martingaleStep.current });
            } finally {
                isProcessingTrade.current = false;
            }
        };

        entryConditionMet.current = false;
        // Start the interval first: tradeInterval bails out while autoTradingInterval is unset,
        // which used to skip the immediate first trade
        autoTradingInterval.current = setInterval(tradeInterval, 500);
        await tradeInterval();
    };

    // Stop auto trading. Open contracts keep reporting their results.
    const stopAutoTradingFunction = () => {
        isAutoTrading.current = false;
        if (autoTradingInterval.current) {
            clearInterval(autoTradingInterval.current);
            autoTradingInterval.current = null;
        }
        entryConditionMet.current = false;
        setIsAutoTradingGlobal(false);

        if (run_panel) {
            run_panel.setIsRunning(false);
            run_panel.setHasOpenContract(false);
            run_panel.setContractStage(contract_stages.NOT_RUNNING);
        }
    };

    // Toggle prediction
    const togglePrediction = digit => {
        if (predictions.some(p => p.digit === digit)) {
            setPredictions(prev => prev.filter(p => p.digit !== digit));
        } else {
            setPredictions(prev => [...prev, { id: Date.now() + digit, digit, stake: defaultStake, enabled: true }]);
        }
        setPredictionMode('custom');
    };

    // Switch to the scanner's market and select its predicted digit
    const applyScanResult = (symbol, digit, is_auto = false) => {
        if (symbol !== market) setMarket(symbol);
        setPredictions(buildPredictions([digit], defaultStake));
        setPredictionMode('custom');
        if (!is_auto) {
            const name = symbols.find(s => s.symbol === symbol)?.display_name || symbol;
            showNotice(localize('Scanner: digit {{digit}} selected on {{name}}', { digit, name }), 'success');
        }
    };

    // The signal the bot will trade: the first selected digit, else the hottest digit
    const adBotSettings = () => ({
        symbol: market,
        digit: predictions.find(p => p.enabled)?.digit ?? digitStats[0]?.digit,
        stake: toMoney(adStake),
        takeProfit: toMoney(takeProfit),
        stopLoss: toMoney(stopLoss),
    });

    // Hand the advertised bot, with this page's signal and settings, to the Bot Builder.
    // `signal` overrides the market/digit, e.g. from a scanner row.
    const loadAdBot = async (signal = {}) => {
        if (toMoney(adStake) < MIN_BOT_STAKE) {
            return showNotice(localize('Bot stake must be at least {{min}}.', { min: MIN_BOT_STAKE }), 'error');
        }
        setIsLoadingAdBot(true);
        try {
            const xml = await fetchXmlWithCache(AD_BOT.file);
            if (!xml) throw new Error(localize('Bot file not found'));
            setPendingFreeBot({ name: AD_BOT.name, xml: injectBotSettings(xml, { ...adBotSettings(), ...signal }) });
            setActiveTab(DBOT_TABS.BOT_BUILDER);
        } catch (error) {
            showNotice(`${localize('Could not load the bot')}: ${error?.message || error}`, 'error');
        } finally {
            setIsLoadingAdBot(false);
        }
    };

    // "Use on this market": switch the page to the scanner's market and digit, then ask for the
    // bot's stake / take profit / stop loss before loading and running it
    const openBotPopup = (symbol, digit) => {
        applyScanResult(symbol, digit, true);
        setBotPopup({
            symbol,
            digit,
            stake: toMoney(adStake) >= MIN_BOT_STAKE ? toMoney(adStake) : MIN_BOT_STAKE,
            takeProfit: toMoney(takeProfit),
            stopLoss: toMoney(stopLoss),
            error: '',
        });
    };

    const updateBotPopup = changes => setBotPopup(prev => (prev ? { ...prev, ...changes, error: '' } : prev));

    const closeBotPopup = () => {
        if (!isLoadingAdBot) setBotPopup(null);
    };

    // Load the bot with the popup's market, digit, stake, TP and SL into Bot Builder, then start it
    const loadAndRunAdBot = async () => {
        if (!botPopup) return;
        const { symbol, digit } = botPopup;
        const stake = toMoney(botPopup.stake);
        const tp = toMoney(botPopup.takeProfit);
        const sl = toMoney(botPopup.stopLoss);
        const fail = message => setBotPopup(prev => (prev ? { ...prev, error: message } : prev));

        if (stake < MIN_BOT_STAKE) return fail(localize('Stake must be at least {{min}}.', { min: MIN_BOT_STAKE }));
        // 0 would make the bot stop after its first trade (see injectBotSettings)
        if (!(tp > 0)) return fail(localize('Enter a take profit above 0.'));
        if (!(sl > 0)) return fail(localize('Enter a stop loss above 0.'));
        if (!client?.is_logged_in) return fail(localize('Log in to your Deriv account to run the bot.'));
        // Loading a new bot over a running one would swap its blocks mid-trade
        if (run_panel?.is_running) return fail(localize('A bot is already running. Stop it first.'));

        setIsLoadingAdBot(true);
        try {
            const xml = await fetchXmlWithCache(AD_BOT.file);
            if (!xml) throw new Error(localize('Bot file not found'));
            const filled_xml = injectBotSettings(xml, { symbol, digit, stake, takeProfit: tp, stopLoss: sl });
            setAdStake(stake); // the bot bar and the next popup start from this stake

            const workspace = window.Blockly?.derivWorkspace;
            if (workspace) {
                const result = await load({
                    block_string: filled_xml,
                    file_name: AD_BOT.name,
                    workspace,
                    from: save_types.LOCAL,
                    drop_event: {},
                    strategy_id: null,
                    showIncompatibleStrategyDialog: false,
                });
                if (result?.error) throw new Error(result.error);
                workspace.strategy_to_load = filled_xml;
                dashboard.setLoadedFreeBotName?.(AD_BOT.name);
            } else {
                // Workspace not created yet: Bot Builder loads the hand-off once it's ready
                setPendingFreeBot({ name: AD_BOT.name, xml: filled_xml });
                setActiveTab(DBOT_TABS.BOT_BUILDER);
                const is_loaded = await waitFor(() => !dashboard.pending_free_bot, 15000);
                if (!is_loaded) throw new Error(localize('Bot Builder took too long to load the bot'));
            }

            setBotPopup(null);
            // Show the bot and its run panel while it trades
            setActiveTab(DBOT_TABS.BOT_BUILDER);
            // The bot's take profit / stop loss compare against total profit, which adds up across
            // runs until cleared: start this run from zero so the new limits apply to it alone
            run_panel?.clearStat?.();
            await run_panel?.onRunButtonClick?.();
            const name = symbols.find(s => s.symbol === symbol)?.display_name || symbol;
            showNotice(localize('Bot running on {{name}} · digit {{digit}}', { name, digit }), 'success');
        } catch (error) {
            fail(`${localize('Could not load the bot')}: ${error?.message || error}`);
        } finally {
            setIsLoadingAdBot(false);
        }
    };

    const resetSession = () => {
        setSession(EMPTY_SESSION);
        setHistory(prev => prev.filter(h => h.status === 'open'));
    };

    const busy = isPlacingTrades || isAutoTradingGlobal;
    const enabledCount = predictions.filter(p => p.enabled).length;
    const totalStake = predictions
        .filter(p => p.enabled)
        .reduce((sum, p) => sum + (useDefaultStake ? parseFloat(defaultStake) || 0 : parseFloat(p.stake) || 0), 0);
    const selectedDigits = predictions.filter(p => p.enabled).map(p => p.digit);
    const statsByDigit = {};
    digitStats.forEach((stat, rank) => {
        statsByDigit[stat.digit] = { ...stat, rank };
    });
    const maxPct = Math.max(...digitStats.map(s => s.percentage), 0.0001);
    const hottest = digitStats[0]?.digit;
    const coldest = digitStats[digitStats.length - 1]?.digit;
    const lastN = toInt(lastNDigits, 1);
    const entryMet = isEntryMet(digitStats, recentDigits.current, lastN, entryCondition);
    const winRate = session.trades ? (session.wins / session.trades) * 100 : 0;
    const curr = account_currency || currency;
    const signed = n => `${n > 0 ? '+' : ''}${n.toFixed(2)}`;
    const adSignal = adBotSettings();

    return (
        <div className='matches-container mx'>
            {/* Header */}
            <header className='mx-header'>
                <div className='mx-header__title'>
                    <h2>{localize('Matches Game Changer')}</h2>
                    <span className={`mx-live ${isLive ? 'mx-live--on' : ''}`}>
                        <span className='mx-live__dot' />
                        {isLive ? localize('LIVE') : localize('Connecting')}
                    </span>
                </div>
                <div className='mx-header__controls'>
                    <label className='mx-field'>
                        <span>{localize('Market')}</span>
                        <select value={market} onChange={e => setMarket(e.target.value)} disabled={busy}>
                            {symbols.map(symbol => (
                                <option key={symbol.symbol} value={symbol.symbol}>
                                    {symbol.display_name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className='mx-field mx-field--narrow'>
                        <span>{localize('Ticks analysed')}</span>
                        <input
                            type='number'
                            value={ticks}
                            onChange={e => {
                                const value = e.target.value;
                                if (value === '') setTicks('');
                                else {
                                    const num = parseInt(value);
                                    if (!isNaN(num) && num >= 1 && num <= 5000) setTicks(num);
                                }
                            }}
                            onBlur={e => {
                                if (e.target.value === '' || parseInt(e.target.value) < 1) setTicks(1000);
                            }}
                            min={1}
                            max={5000}
                            disabled={busy}
                        />
                    </label>
                    <div className='mx-current' key={stream.length + String(currentDigit)}>
                        <span className='mx-current__label'>{localize('Last digit')}</span>
                        <span
                            className={`mx-current__digit ${
                                selectedDigits.includes(currentDigit) ? 'mx-current__digit--hit' : ''
                            }`}
                        >
                            {currentDigit}
                        </span>
                    </div>
                </div>
            </header>

            {/* Bot ad */}
            <section className='mx-ad'>
                <div className='mx-ad__text'>
                    <span className='mx-ad__tag'>{localize('BOT')}</span>
                    <p>{localize('Load this bot to use the signal')}</p>
                    <strong>{AD_BOT.name}</strong>
                    <span className='mx-ad__signal'>
                        {localize('Signal')}: {localize('digit')} {adSignal.digit ?? '--'} ·{' '}
                        {symbols.find(s => s.symbol === adSignal.symbol)?.display_name || adSignal.symbol || '--'} · TP{' '}
                        {adSignal.takeProfit.toFixed(2)} · SL {adSignal.stopLoss.toFixed(2)}
                    </span>
                </div>
                <div className='mx-ad__actions'>
                    <label className='mx-field mx-field--inline'>
                        <span>
                            {localize('Bot stake')} ({curr})
                        </span>
                        <input
                            type='number'
                            value={adStake}
                            onChange={e => setAdStake(e.target.value === '' ? '' : parseFloat(e.target.value))}
                            step={0.01}
                            min={MIN_BOT_STAKE}
                            disabled={isLoadingAdBot}
                        />
                    </label>
                    <button type='button' className='mx-ad__btn' onClick={() => loadAdBot()} disabled={isLoadingAdBot}>
                        {isLoadingAdBot ? localize('Loading...') : localize('Load bot')}
                    </button>
                </div>
            </section>

            {notice && <div className={`mx-notice mx-notice--${notice.type}`}>{notice.text}</div>}

            <MatchesScanner
                symbols={symbols}
                activeMarket={market}
                disabled={busy}
                onApply={applyScanResult}
                onUseMarket={openBotPopup}
                onLoadBot={(symbol, digit) => loadAdBot({ symbol, digit })}
                loadingBot={isLoadingAdBot}
            />

            {/* Rendered on <body> so no transformed/overflow-hidden parent can clip it; the `mx`
                class brings the page's colour tokens and input styles along */}
            {botPopup &&
                createPortal(
                    <div
                        className='mx mx-modal'
                        onMouseDown={e => {
                            if (e.target === e.currentTarget) closeBotPopup();
                        }}
                        onKeyDown={e => {
                            if (e.key === 'Escape') closeBotPopup();
                        }}
                    >
                        <form
                            className='mx-modal__card'
                            role='dialog'
                            aria-modal='true'
                            aria-labelledby='mx-bot-popup-title'
                            onSubmit={e => {
                                e.preventDefault();
                                loadAndRunAdBot();
                            }}
                        >
                            <div className='mx-modal__head'>
                                <h3 id='mx-bot-popup-title'>{localize('Run the bot on this signal')}</h3>
                                <button
                                    type='button'
                                    className='mx-modal__close'
                                    onClick={closeBotPopup}
                                    disabled={isLoadingAdBot}
                                    aria-label={localize('Close')}
                                >
                                    ✕
                                </button>
                            </div>

                            <div className='mx-modal__signal'>
                                <span>
                                    {localize('Market')}
                                    <strong>
                                        {symbols.find(s => s.symbol === botPopup.symbol)?.display_name || botPopup.symbol}
                                    </strong>
                                </span>
                                <span>
                                    {localize('Prediction digit')}
                                    <strong className='mx-modal__digit'>{botPopup.digit}</strong>
                                </span>
                            </div>

                            <div className='mx-modal__fields'>
                                <label className='mx-field'>
                                    <span>
                                        {localize('Stake')} ({curr})
                                    </span>
                                    <input
                                        type='number'
                                        inputMode='decimal'
                                        value={botPopup.stake}
                                        onChange={e =>
                                            updateBotPopup({ stake: e.target.value === '' ? '' : parseFloat(e.target.value) })
                                        }
                                        step={0.01}
                                        min={MIN_BOT_STAKE}
                                        disabled={isLoadingAdBot}
                                        autoFocus
                                        required
                                    />
                                </label>
                                <label className='mx-field'>
                                    <span>
                                        {localize('Take profit')} ({curr})
                                    </span>
                                    <input
                                        type='number'
                                        inputMode='decimal'
                                        value={botPopup.takeProfit}
                                        onChange={e =>
                                            updateBotPopup({
                                                takeProfit: e.target.value === '' ? '' : parseFloat(e.target.value),
                                            })
                                        }
                                        step={0.01}
                                        min={0.01}
                                        disabled={isLoadingAdBot}
                                        required
                                    />
                                </label>
                                <label className='mx-field'>
                                    <span>
                                        {localize('Stop loss')} ({curr})
                                    </span>
                                    <input
                                        type='number'
                                        inputMode='decimal'
                                        value={botPopup.stopLoss}
                                        onChange={e =>
                                            updateBotPopup({
                                                stopLoss: e.target.value === '' ? '' : parseFloat(e.target.value),
                                            })
                                        }
                                        step={0.01}
                                        min={0.01}
                                        disabled={isLoadingAdBot}
                                        required
                                    />
                                </label>
                            </div>

                            <p className='mx-modal__hint'>
                                {localize('The bot stops when its profit reaches the take profit or its loss reaches the stop loss.')}
                            </p>

                            {botPopup.error && (
                                <p className='mx-modal__error' role='alert'>
                                    {botPopup.error}
                                </p>
                            )}

                            <div className='mx-modal__actions'>
                                <button
                                    type='button'
                                    className='mx-btn mx-btn--ghost'
                                    onClick={closeBotPopup}
                                    disabled={isLoadingAdBot}
                                >
                                    {localize('Cancel')}
                                </button>
                                <button type='submit' className='mx-ad__btn mx-modal__run' disabled={isLoadingAdBot}>
                                    {isLoadingAdBot ? localize('Loading…') : localize('Load & run')}
                                </button>
                            </div>
                        </form>
                    </div>,
                    document.body
                )}

            {/* Session stats */}
            <section className='mx-stats'>
                <div className='mx-stat'>
                    <span>{localize('Trades')}</span>
                    <strong>{session.trades}</strong>
                </div>
                <div className='mx-stat mx-stat--win'>
                    <span>{localize('Won')}</span>
                    <strong>{session.wins}</strong>
                </div>
                <div className='mx-stat mx-stat--loss'>
                    <span>{localize('Lost')}</span>
                    <strong>{session.losses}</strong>
                </div>
                <div className='mx-stat'>
                    <span>{localize('Win rate')}</span>
                    <strong>{winRate.toFixed(1)}%</strong>
                </div>
                <div className={`mx-stat ${session.profit >= 0 ? 'mx-stat--win' : 'mx-stat--loss'}`}>
                    <span>
                        {localize('Net P/L')} ({curr})
                    </span>
                    <strong>{signed(session.profit)}</strong>
                </div>
                <button type='button' className='mx-link' onClick={resetSession} disabled={!session.trades}>
                    {localize('Reset')}
                </button>
            </section>

            {/* Digit distribution */}
            <section className='mx-card'>
                <div className='mx-card__head'>
                    <h3>{localize('Digit distribution')}</h3>
                    <div className='mx-legend'>
                        <span className='mx-legend__most'>{localize('Most appearing')}</span>
                        <span className='mx-legend__least'>{localize('Least appearing')}</span>
                    </div>
                </div>
                <div className='mx-bars'>
                    {DIGITS.map(digit => {
                        const stat = statsByDigit[digit];
                        const pct = stat?.percentage ?? 0;
                        const isMost = stat && stat.rank < 5;
                        const isSelected = selectedDigits.includes(digit);
                        return (
                            <button
                                type='button'
                                key={digit}
                                className={`mx-bar ${isMost ? 'mx-bar--most' : 'mx-bar--least'} ${
                                    isSelected ? 'mx-bar--selected' : ''
                                } ${currentDigit === digit ? 'mx-bar--current' : ''}`}
                                onClick={() => togglePrediction(digit)}
                                disabled={busy}
                                title={localize('Click to add or remove this digit')}
                            >
                                <span className='mx-bar__pct'>{stat ? `${pct.toFixed(1)}%` : '--'}</span>
                                <span className='mx-bar__track'>
                                    <span className='mx-bar__fill' style={{ height: `${Math.max(4, (pct / maxPct) * 100)}%` }} />
                                    {digit === hottest && <span className='mx-bar__tag'>{localize('HOT')}</span>}
                                    {digit === coldest && (
                                        <span className='mx-bar__tag mx-bar__tag--cold'>{localize('COLD')}</span>
                                    )}
                                </span>
                                <span className='mx-bar__digit'>{digit}</span>
                                <span className='mx-bar__gap' title={localize('Ticks since last seen')}>
                                    {stat?.gap == null ? '—' : `${stat.gap}t`}
                                </span>
                            </button>
                        );
                    })}
                </div>
                <p className='mx-hint'>
                    {localize('Bars scale to the most frequent digit. The small number under each digit is how many ticks ago it last appeared. Click a bar to select it.')}
                </p>

                {/* Live digit stream */}
                <div className='mx-stream'>
                    <span className='mx-stream__label'>{localize('Recent ticks')}</span>
                    <div className='mx-stream__chips'>
                        {stream.map((digit, index) => (
                            <span
                                key={`${stream.length}-${index}`}
                                className={`mx-chip ${selectedDigits.includes(digit) ? 'mx-chip--hit' : ''} ${
                                    index === stream.length - 1 ? 'mx-chip--latest' : ''
                                }`}
                            >
                                {digit}
                            </span>
                        ))}
                    </div>
                </div>

                <div className='mx-quick'>
                    <button
                        type='button'
                        className='mx-btn mx-btn--most'
                        onClick={() => {
                            selectDigits('most');
                            setPredictionMode('most');
                        }}
                        disabled={busy || !digitStats.length}
                    >
                        {localize('Most appearing 5')}
                    </button>
                    <button
                        type='button'
                        className='mx-btn mx-btn--least'
                        onClick={() => {
                            selectDigits('least');
                            setPredictionMode('least');
                        }}
                        disabled={busy || !digitStats.length}
                    >
                        {localize('Least appearing 5')}
                    </button>
                    <button
                        type='button'
                        className='mx-btn mx-btn--ghost'
                        onClick={() => selectSingle(hottest)}
                        disabled={busy || hottest === undefined}
                    >
                        {localize('Hottest only')}
                    </button>
                    <button
                        type='button'
                        className='mx-btn mx-btn--ghost'
                        onClick={() => selectSingle(coldest)}
                        disabled={busy || coldest === undefined}
                    >
                        {localize('Coldest only')}
                    </button>
                    <button
                        type='button'
                        className='mx-btn mx-btn--ghost'
                        onClick={() => {
                            setPredictions([]);
                            setPredictionMode('custom');
                        }}
                        disabled={busy || !predictions.length}
                    >
                        {localize('Clear')}
                    </button>
                </div>
            </section>

            {/* Predictions */}
            <section className='mx-card'>
                <div className='mx-card__head'>
                    <h3>
                        {localize('Predictions')}{' '}
                        <span className='mx-badge'>
                            {enabledCount}/10 {localize('active')}
                        </span>
                    </h3>
                    <div className='mx-inline'>
                        <span>{localize('Same stake for all')}</span>
                        <Toggle checked={useDefaultStake} onChange={setUseDefaultStake} disabled={busy} />
                        <label className='mx-field mx-field--inline'>
                            <span>{localize('Stake')}</span>
                            <input
                                type='number'
                                value={defaultStake}
                                onChange={e => setDefaultStake(e.target.value === '' ? '' : parseFloat(e.target.value))}
                                step={0.01}
                                min={0}
                                disabled={busy}
                            />
                        </label>
                    </div>
                </div>

                <div className='mx-picker'>
                    {DIGITS.map(digit => {
                        const prediction = predictions.find(p => p.digit === digit);
                        const isEnabled = !!prediction?.enabled;
                        return (
                            <div key={digit} className={`mx-pick ${isEnabled ? 'mx-pick--on' : ''}`}>
                                <button
                                    type='button'
                                    className='mx-pick__digit'
                                    onClick={() => togglePrediction(digit)}
                                    disabled={busy}
                                    aria-pressed={isEnabled}
                                >
                                    {digit}
                                </button>
                                <input
                                    type='number'
                                    className='mx-pick__stake'
                                    value={isEnabled ? prediction.stake : ''}
                                    placeholder={String(defaultStake)}
                                    onChange={e =>
                                        prediction &&
                                        updatePredictionStake(
                                            prediction.id,
                                            e.target.value === '' ? '' : parseFloat(e.target.value)
                                        )
                                    }
                                    step={0.01}
                                    min={0}
                                    disabled={!isEnabled || useDefaultStake || busy}
                                    aria-label={`${localize('Stake for digit')} ${digit}`}
                                />
                            </div>
                        );
                    })}
                </div>

                <div className='mx-total'>
                    <span>
                        {localize('Total stake per round')}:{' '}
                        <strong>
                            {totalStake.toFixed(2)} {curr}
                        </strong>
                    </span>
                    {!useDefaultStake && (
                        <span className='mx-hint'>{localize('Edit each digit’s stake under its number.')}</span>
                    )}
                </div>
            </section>

            {/* Strategy */}
            <section className='mx-card'>
                <div className='mx-card__head'>
                    <h3>{localize('Auto trading strategy')}</h3>
                </div>
                <div className='mx-settings'>
                    <div className='mx-setting'>
                        <div className='mx-setting__head'>
                            <div>
                                <strong>{localize('Alternating mode')}</strong>
                                <p>{localize('Switch between most and least appearing every round.')}</p>
                            </div>
                            <Toggle checked={alternatingMode} onChange={setAlternatingMode} disabled={busy} />
                        </div>
                        {alternatingMode && (
                            <p className='mx-hint'>
                                {localize('Next round')}:{' '}
                                <strong>{alternatingModeState === 'most' ? localize('MOST') : localize('LEAST')}</strong>
                            </p>
                        )}
                    </div>

                    <div className='mx-setting'>
                        <div className='mx-setting__head'>
                            <div>
                                <strong>{localize('Martingale recovery')}</strong>
                                <p>{localize('Multiply stakes after a losing round, reset after a win.')}</p>
                            </div>
                            <Toggle checked={martingale} onChange={setMartingale} disabled={busy} />
                        </div>
                        {martingale && (
                            <div className='mx-row'>
                                <label className='mx-field mx-field--inline'>
                                    <span>{localize('Multiplier')}</span>
                                    <input
                                        type='number'
                                        value={martingaleMultiplier}
                                        onChange={e => setMartingaleMultiplier(e.target.value)}
                                        min={1}
                                        step={0.1}
                                        disabled={busy}
                                    />
                                </label>
                                <label className='mx-field mx-field--inline'>
                                    <span>{localize('Max steps')}</span>
                                    <input
                                        type='number'
                                        value={martingaleMaxSteps}
                                        onChange={e => setMartingaleMaxSteps(e.target.value)}
                                        min={0}
                                        max={10}
                                        disabled={busy}
                                    />
                                </label>
                            </div>
                        )}
                    </div>

                    <div className='mx-setting'>
                        <div className='mx-setting__head'>
                            <div>
                                <strong>{localize('Limits')}</strong>
                                <p>{localize('Auto trading stops when any limit is hit. 0 = no limit.')}</p>
                            </div>
                        </div>
                        <div className='mx-row'>
                            <label className='mx-field mx-field--inline'>
                                <span>{localize('Take profit')}</span>
                                <input
                                    type='number'
                                    value={takeProfit}
                                    onChange={e => setTakeProfit(e.target.value)}
                                    min={0}
                                    step={0.01}
                                    disabled={busy}
                                />
                            </label>
                            <label className='mx-field mx-field--inline'>
                                <span>{localize('Stop loss')}</span>
                                <input
                                    type='number'
                                    value={stopLoss}
                                    onChange={e => setStopLoss(e.target.value)}
                                    min={0}
                                    step={0.01}
                                    disabled={busy}
                                />
                            </label>
                            <label className='mx-field mx-field--inline'>
                                <span>{localize('Max rounds')}</span>
                                <input
                                    type='number'
                                    value={maxRounds}
                                    onChange={e => setMaxRounds(e.target.value)}
                                    min={0}
                                    disabled={busy}
                                />
                            </label>
                        </div>
                    </div>

                    <div className='mx-setting mx-setting--wide'>
                        <div className='mx-setting__head'>
                            <div>
                                <strong>{localize('Entry point')}</strong>
                                <p>{localize('Wait for a digit pattern before each round.')}</p>
                            </div>
                            <Toggle checked={enableEntryPoint} onChange={setEnableEntryPoint} disabled={busy} />
                        </div>
                        {enableEntryPoint && (
                            <>
                                <div className='mx-row'>
                                    <label className='mx-field mx-field--inline'>
                                        <span>{localize('Last N digits')}</span>
                                        <input
                                            type='number'
                                            value={lastNDigits}
                                            onChange={e => {
                                                const value = e.target.value;
                                                if (value === '') setLastNDigits('');
                                                else {
                                                    const num = parseInt(value);
                                                    if (num >= 1 && num <= 10) setLastNDigits(num);
                                                }
                                            }}
                                            onBlur={e => {
                                                if (e.target.value === '' || parseInt(e.target.value) < 1) {
                                                    setLastNDigits(5);
                                                }
                                            }}
                                            min={1}
                                            max={10}
                                            disabled={busy}
                                        />
                                    </label>
                                    <label className='mx-field mx-field--inline'>
                                        <span>{localize('Condition')}</span>
                                        <select
                                            value={entryCondition}
                                            onChange={e => setEntryCondition(e.target.value)}
                                            disabled={busy}
                                        >
                                            <option value='most'>{localize('All most appearing')}</option>
                                            <option value='least'>{localize('All least appearing')}</option>
                                            <option value='both'>{localize('All most OR all least (trade opposite)')}</option>
                                        </select>
                                    </label>
                                    {entryCondition !== 'both' && (
                                        <label className='mx-field mx-field--inline'>
                                            <span>{localize('Then trade')}</span>
                                            <select
                                                value={whatToTrade}
                                                onChange={e => setWhatToTrade(e.target.value)}
                                                disabled={busy || alternatingMode}
                                            >
                                                <option value='most'>{localize('Most appearing')}</option>
                                                <option value='least'>{localize('Least appearing')}</option>
                                                <option value='opposite'>{localize('Opposite of condition')}</option>
                                            </select>
                                        </label>
                                    )}
                                </div>
                                <div className='mx-entry'>
                                    <div className='mx-entry__digits'>
                                        {recentDigits.current.length >= lastN
                                            ? recentDigits.current.slice(-lastN).map((d, i) => (
                                                  <span key={i} className='mx-chip'>
                                                      {d}
                                                  </span>
                                              ))
                                            : localize('Collecting data...')}
                                    </div>
                                    <span className={`mx-pill ${entryMet ? 'mx-pill--ok' : 'mx-pill--wait'}`}>
                                        {entryMet ? `✓ ${localize('Condition met')}` : localize('Waiting for condition')}
                                    </span>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </section>

            {/* Trading controls */}
            <section className='mx-actions'>
                {isAutoTradingGlobal && (
                    <div className='mx-running'>
                        <span className='mx-live__dot' />
                        {localize('Auto trading')} · {localize('Round')} {autoInfo.rounds}
                        {toInt(maxRounds, 0) > 0 ? `/${toInt(maxRounds, 0)}` : ''} · P/L{' '}
                        <strong className={autoInfo.profit >= 0 ? 'mx-pos' : 'mx-neg'}>{signed(autoInfo.profit)}</strong>
                        {martingale && ` · ${localize('Martingale step')} ${autoInfo.step}`}
                    </div>
                )}
                <div className='mx-actions__buttons'>
                    <button
                        type='button'
                        className='mx-trade mx-trade--once'
                        onClick={placeTradesOnce}
                        disabled={busy || enabledCount === 0}
                    >
                        {isPlacingTrades ? localize('Placing trades...') : localize('Trade once')}
                    </button>
                    {isAutoTradingGlobal ? (
                        <button type='button' className='mx-trade mx-trade--stop' onClick={stopAutoTradingFunction}>
                            {localize('Stop auto trading')}
                        </button>
                    ) : (
                        <button
                            type='button'
                            className='mx-trade mx-trade--auto'
                            onClick={startAutoTrading}
                            disabled={isPlacingTrades || enabledCount === 0}
                        >
                            {localize('Start auto trading')}
                        </button>
                    )}
                </div>
            </section>

            {/* Trade history */}
            <section className='mx-card'>
                <div className='mx-card__head'>
                    <h3>{localize('Trade history')}</h3>
                    <span className='mx-hint'>{localize('This session, latest first')}</span>
                </div>
                {history.length === 0 ? (
                    <p className='mx-empty'>{localize('No trades yet. Your results will appear here.')}</p>
                ) : (
                    <div className='mx-table-wrap'>
                        <table className='mx-table'>
                            <thead>
                                <tr>
                                    <th>{localize('Time')}</th>
                                    <th>{localize('Market')}</th>
                                    <th>{localize('Digit')}</th>
                                    <th>{localize('Stake')}</th>
                                    <th>{localize('Result')}</th>
                                    <th>{localize('Profit')}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {history.map(h => (
                                    <tr key={h.contract_id}>
                                        <td>{new Date(h.time).toLocaleTimeString()}</td>
                                        <td>{h.symbol}</td>
                                        <td>
                                            <span className='mx-chip'>{h.digit}</span>
                                        </td>
                                        <td>{toMoney(h.stake).toFixed(2)}</td>
                                        <td>
                                            <span className={`mx-pill mx-pill--${h.status}`}>
                                                {h.status === 'open'
                                                    ? localize('Open')
                                                    : h.status === 'won'
                                                      ? localize('Won')
                                                      : localize('Lost')}
                                            </span>
                                        </td>
                                        <td className={h.profit > 0 ? 'mx-pos' : h.profit < 0 ? 'mx-neg' : ''}>
                                            {h.status === 'open' ? '—' : signed(h.profit)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </div>
    );
});

export default Matches;
