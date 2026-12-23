import React, { useEffect, useRef, useState } from 'react';
import AnalysisTool, { TradePreset } from './analysis-tool';
import Dcircles from '../dtrader/dcircles/dcircles';
import Signals from '../signals/signals';
import { useStore } from '@/hooks/useStore';
import { ApiHelpers, api_base } from '@/external/bot-skeleton';
import { getPublicApi } from '../chart/deriv-public-api';
import './analysis-tools.scss';

type AnalysisToolSubTab = 'dcircles' | 'signals' | 'analysis-tool';

// Trade settings coming from the analysis tool or the signal scanner
type IncomingPreset = Omit<TradePreset, 'tradeType'> & { tradeType: string };

// ...translated to Blockly values
const TRADE_TYPE_MAP: Record<string, { category: string; type: string }> = {
    evenodd: { category: 'digits', type: 'evenodd' },
    overunder: { category: 'digits', type: 'overunder' },
    matchdiff: { category: 'digits', type: 'matchesdiffers' },
    risefall: { category: 'callput', type: 'callput' },
    higherlower: { category: 'callput', type: 'higherlower' },
};

type TradeConfigState = {
    market: string;
    submarket: string;
    symbol: string;
    tradeTypeCategory: string;
    tradeType: string;
    type: string;
    contract: string;
    duration: string;
    durationUnit: string;
    stake: string;
    stakeCurrency: string;
    candleInterval: string;
    prediction: string;
    prediction2: string;
    barrier: string; // Higher/Lower barrier offset, e.g. +0.1
};

type BuySpeed = 'fast' | 'faster' | 'fastest';

const SPEEDS: { value: BuySpeed; label: string; hint: string }[] = [
    { value: 'fast', label: 'Fast', hint: 'Gets the live price, then you confirm' },
    { value: 'faster', label: 'Faster', hint: 'Gets the live price and buys straight away' },
    { value: 'fastest', label: 'Fastest', hint: 'Buys in a single request, no price check first' },
];

const SPEED_KEY = 'at_buy_speed';

const readSpeed = (): BuySpeed => {
    try {
        const v = window.localStorage.getItem(SPEED_KEY);
        if (v === 'fast' || v === 'faster' || v === 'fastest') return v;
    } catch {
        // storage blocked
    }
    return 'faster';
};

type BuyState = {
    title: string;
    status: 'quoting' | 'confirm' | 'buying' | 'done' | 'error';
    currency: string;
    message?: string;
    quote?: { id: string; ask: number; payout: number };
    ms?: number;
};

const isValidBarrier = (b: string) => /^[+-]\d+(\.\d+)?$/.test((b || '').trim()) && Number(b) !== 0;

// Mouse buys fire on press instead of release (saves the click delay); touch and keyboard use a normal tap
const fastPress = (fn: () => void) => ({
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
        if (e.pointerType === 'mouse' && e.button === 0 && !e.currentTarget.disabled) {
            e.currentTarget.dataset.fired = '1';
            fn();
        }
    },
    onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        if (e.currentTarget.dataset.fired === '1') {
            delete e.currentTarget.dataset.fired;
            return;
        }
        fn();
    },
});

const PREPARED_LIFE = 4000; // a prepared price is used for up to 4 seconds

const CONTRACT_LABEL: Record<string, string> = {
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Over',
    DIGITUNDER: 'Under',
    DIGITMATCH: 'Matches',
    DIGITDIFF: 'Differs',
};

const submarketOf = (symbol: string) => {
    if (symbol.startsWith('JD')) return 'jump_index';
    if (symbol.startsWith('RD')) return 'random_daily';
    return 'random_index';
};

export type OpenTrade = (preset: IncomingPreset, opts?: { buyNow?: boolean; prepare?: boolean }) => void;

type AnalysisToolsProps = {
    // Shows this instead of the tool cards, with the same Trading Configuration around it
    embed?: (onTrade: OpenTrade) => React.ReactNode;
};

const AnalysisTools: React.FC<AnalysisToolsProps> = ({ embed }) => {
    const store = useStore();
    const { run_panel } = store;
    const accountCurrency: string | undefined = (store as any)?.client?.currency || undefined;
    const [speed, setSpeedState] = useState<BuySpeed>(readSpeed);
    const [buyState, setBuyState] = useState<BuyState | null>(null);
    const barrierCacheRef = useRef(new Map<string, string>());
    const preparedRef = useRef(new Map<string, { at: number; promise: Promise<any> }>());
    const [active_tool, setActiveTool] = useState<AnalysisToolSubTab>('analysis-tool');
    const [show_trade_config, setShowTradeConfig] = useState(false);
    const presetRef = useRef<Partial<TradeConfigState> | null>(null);
    const lockUntilRef = useRef(0); // stops the dropdowns from resetting a preset while they load
    const [tradeConfig, setTradeConfig] = useState<TradeConfigState>({
        market: 'synthetic_index',
        submarket: 'random_index',
        symbol: 'R_50',
        tradeTypeCategory: 'digits',
        tradeType: 'evenodd',
        type: 'evenodd',
        contract: 'DIGITEVEN',
        duration: '1',
        durationUnit: 't',
        stake: '0.5',
        stakeCurrency: 'AUD',
        candleInterval: '1m',
        prediction: '0',
        prediction2: '0',
        barrier: '+0.1',
    });
    const [hasPrediction2, setHasPrediction2] = useState(false);
    const volatilityOptions: Array<{ value: string; label: string }> = [
        { value: 'R_10', label: 'Volatility 10 Index' },
        { value: 'R_25', label: 'Volatility 25 Index' },
        { value: 'R_50', label: 'Volatility 50 Index' },
        { value: 'R_75', label: 'Volatility 75 Index' },
        { value: 'R_100', label: 'Volatility 100 Index' },
        { value: '1HZ10V', label: 'Volatility 10 (1s) Index' },
        { value: '1HZ15V', label: 'Volatility 15 (1s) Index' },
        { value: '1HZ25V', label: 'Volatility 25 (1s) Index' },
        { value: '1HZ30V', label: 'Volatility 30 (1s) Index' },
        { value: '1HZ50V', label: 'Volatility 50 (1s) Index' },
        { value: '1HZ75V', label: 'Volatility 75 (1s) Index' },
        { value: '1HZ90V', label: 'Volatility 90 (1s) Index' },
        { value: '1HZ100V', label: 'Volatility 100 (1s) Index' },
        { value: 'JD10', label: 'Jump 10 Index' },
        { value: 'JD25', label: 'Jump 25 Index' },
        { value: 'JD50', label: 'Jump 50 Index' },
        { value: 'JD75', label: 'Jump 75 Index' },
        { value: 'JD100', label: 'Jump 100 Index' },
        { value: 'RDBEAR', label: 'Bear Market Index' },
        { value: 'RDBULL', label: 'Bull Market Index' },
    ];
    const [options, setOptions] = useState({
        markets: [] as Array<[string, string]>,
        submarkets: [] as Array<[string, string]>,
        symbols: [] as Array<[string, string]>,
        tradeTypeCategories: [] as Array<[string, string]>,
        tradeTypes: [] as Array<[string, string]>,
        contractTypes: [] as Array<[string, string]>,
        durationTypes: [
            ['Ticks', 't'],
            ['Seconds', 's'],
            ['Minutes', 'm'],
            ['Hours', 'h'],
            ['Days', 'd'],
        ] as Array<[string, string]>,
        currencies: [
            ['USD', 'USD'],
            ['EUR', 'EUR'],
            ['GBP', 'GBP'],
            ['AUD', 'AUD'],
        ] as Array<[string, string]>,
    });

    const isLocked = () => Date.now() < lockUntilRef.current;

    const setSpeed = (v: BuySpeed) => {
        setSpeedState(v);
        try {
            window.localStorage.setItem(SPEED_KEY, v);
        } catch {
            // storage blocked
        }
    };

    // A valid Higher/Lower barrier offset for this market, taken from Deriv's own contract list
    const getDefaultBarrier = async (symbol: string): Promise<string> => {
        const cached = barrierCacheRef.current.get(symbol);
        if (cached) return cached;
        let barrier = '+0.1';
        try {
            const res: any = await getPublicApi().send({ contracts_for: symbol, currency: 'USD' } as any);
            const list: any[] = res?.contracts_for?.available ?? [];
            const match =
                list.find(
                    c =>
                        c.contract_type === 'CALL' &&
                        c.barrier_category === 'euro_non_atm' &&
                        c.expiry_type === 'tick' &&
                        c.barrier
                ) ?? list.find(c => c.contract_type === 'CALL' && c.barrier_category === 'euro_non_atm' && c.barrier);
            if (match?.barrier) {
                const b = String(match.barrier).trim();
                barrier = /^[+-]/.test(b) ? b : `+${b}`;
            }
        } catch {
            // keep the safe default
        }
        barrierCacheRef.current.set(symbol, barrier);
        return barrier;
    };

    const validate = (c: TradeConfigState): string[] => {
        const errs: string[] = [];
        const tt = normalizeKey(c.tradeType);
        const stake = Number(c.stake);
        const dur = Number(c.duration);
        const pred = Number(c.prediction);
        if (!c.contract || c.contract === 'Select') errs.push('Pick a contract.');
        if (!(stake > 0)) errs.push('Enter a stake above 0.');
        if (!Number.isInteger(dur) || dur < 1) errs.push('Duration must be a whole number of 1 or more.');
        if (c.durationUnit === 't' && dur > 10) errs.push('Tick contracts last 1 to 10 ticks.');
        if (normalizeKey(c.tradeTypeCategory) === 'digits' && c.durationUnit !== 't') errs.push('Digit contracts use ticks.');
        if (tt === 'overunder') {
            const isOver = c.contract === 'DIGITOVER';
            const ok = Number.isInteger(pred) && (isOver ? pred >= 0 && pred <= 8 : pred >= 1 && pred <= 9);
            if (!ok) errs.push(isOver ? 'Over needs a prediction from 0 to 8.' : 'Under needs a prediction from 1 to 9.');
        }
        if ((tt === 'matchesdiffers' || tt === 'matchdiff') && !(Number.isInteger(pred) && pred >= 0 && pred <= 9)) {
            errs.push('Prediction must be a digit from 0 to 9.');
        }
        if (tt === 'higherlower') {
            if (!isValidBarrier(c.barrier)) errs.push('Barrier offset must look like +0.1 or -0.1.');
            if (c.durationUnit === 't' && dur < 5) errs.push('Higher/Lower needs at least 5 ticks.');
        }
        return errs;
    };

    const buildParams = (c: TradeConfigState) => {
        const tt = normalizeKey(c.tradeType);
        const params: Record<string, unknown> = {
            amount: Number(c.stake),
            basis: 'stake',
            contract_type: c.contract,
            currency: accountCurrency || c.stakeCurrency,
            duration: Number(c.duration),
            duration_unit: c.durationUnit,
            symbol: c.symbol,
        };
        if (tt === 'overunder' || tt === 'matchesdiffers' || tt === 'matchdiff') params.barrier = String(Number(c.prediction));
        if (tt === 'higherlower') params.barrier = c.barrier.trim();
        return params;
    };

    const titleOf = (c: TradeConfigState) => {
        const tt = normalizeKey(c.tradeType);
        let pick = CONTRACT_LABEL[c.contract] ?? c.contract;
        if (c.contract === 'CALL') pick = tt === 'higherlower' ? 'Higher' : 'Rise';
        if (c.contract === 'PUT') pick = tt === 'higherlower' ? 'Lower' : 'Fall';
        if (tt === 'overunder' || tt === 'matchesdiffers' || tt === 'matchdiff') pick += ` ${c.prediction}`;
        if (tt === 'higherlower') pick += ` ${c.barrier}`;
        const market = volatilityOptions.find(o => o.value === c.symbol)?.label ?? c.symbol;
        return `${pick} · ${market}`;
    };

    // Starts fetching the price as soon as a finger or mouse reaches a Buy button,
    // so by the time it is pressed the price is usually already here
    const prepareQuote = (c: TradeConfigState) => {
        if (speed === 'fastest') return; // fastest needs no price check
        const api = (api_base as any)?.api;
        if (!api || validate(c).length) return;
        const params = buildParams(c);
        const key = JSON.stringify(params);
        const existing = preparedRef.current.get(key);
        if (existing && performance.now() - existing.at < PREPARED_LIFE) return;
        const promise: Promise<any> = api.send({ proposal: 1, ...params });
        promise.catch(() => undefined);
        preparedRef.current.set(key, { at: performance.now(), promise });
    };

    const takePrepared = (params: Record<string, unknown>) => {
        const key = JSON.stringify(params);
        const entry = preparedRef.current.get(key);
        preparedRef.current.delete(key);
        return entry && performance.now() - entry.at < PREPARED_LIFE ? entry.promise : null;
    };

    // Buys with the logged-in account using the chosen speed
    const buyNow = async (c: TradeConfigState) => {
        const t0 = performance.now();
        const errs = validate(c);
        const params = buildParams(c);
        const currency = String(params.currency);
        const api = (api_base as any)?.api;

        // Fastest: send first, update the screen after
        if (!errs.length && api && speed === 'fastest') {
            const request: Promise<any> = api.send({ buy: 1, price: Number(params.amount), parameters: params });
            const title = titleOf(c);
            setBuyState({ title, status: 'buying', currency });
            try {
                const res = await request;
                setBuyState({
                    title,
                    status: 'done',
                    currency,
                    ms: Math.round(performance.now() - t0),
                    message: `Contract ${res?.buy?.contract_id} · paid ${res?.buy?.buy_price} · payout ${res?.buy?.payout} ${currency}`,
                });
            } catch (e: any) {
                setBuyState({
                    title,
                    status: 'error',
                    currency,
                    message: e?.error?.message || e?.message || 'The trade could not be bought.',
                });
            }
            return;
        }

        const title = titleOf(c);
        if (errs.length) {
            setBuyState({ title, status: 'error', currency, message: errs[0] });
            return;
        }
        if (!api) {
            setBuyState({ title, status: 'error', currency, message: 'Log in to your Deriv account to buy.' });
            return;
        }
        const finish = (res: any) =>
            setBuyState({
                title,
                status: 'done',
                currency,
                ms: Math.round(performance.now() - t0),
                message: `Contract ${res?.buy?.contract_id} · paid ${res?.buy?.buy_price} · payout ${res?.buy?.payout} ${currency}`,
            });
        try {
            // Use the price prepared on hover/touch if there is one, otherwise fetch it now
            const ready = takePrepared(params);
            let prop: any = null;
            if (ready) {
                try {
                    prop = await ready;
                } catch {
                    prop = null;
                }
            }
            if (!prop) {
                setBuyState({ title, status: 'quoting', currency });
                prop = await api.send({ proposal: 1, ...params });
            }
            const quote = {
                id: String(prop?.proposal?.id),
                ask: Number(prop?.proposal?.ask_price),
                payout: Number(prop?.proposal?.payout),
            };
            if (speed === 'faster') {
                const request: Promise<any> = api.send({ buy: quote.id, price: quote.ask });
                setBuyState({ title, status: 'buying', currency, quote });
                finish(await request);
                return;
            }
            setBuyState({ title, status: 'confirm', currency, quote, ms: Math.round(performance.now() - t0) });
        } catch (e: any) {
            setBuyState({
                title,
                status: 'error',
                currency,
                message: e?.error?.message || e?.message || 'The trade could not be bought.',
            });
        }
    };

    const confirmBuy = async () => {
        const current = buyState;
        const api = (api_base as any)?.api;
        if (!current?.quote || !api) return;
        const t0 = performance.now();
        const request: Promise<any> = api.send({ buy: current.quote.id, price: current.quote.ask });
        setBuyState({ ...current, status: 'buying' });
        try {
            const res = await request;
            setBuyState({
                ...current,
                status: 'done',
                ms: Math.round(performance.now() - t0),
                message: `Contract ${res?.buy?.contract_id} · paid ${res?.buy?.buy_price} · payout ${res?.buy?.payout} ${current.currency}`,
            });
        } catch (e: any) {
            setBuyState({
                ...current,
                status: 'error',
                message: e?.error?.message || e?.message || 'The price changed. Press Buy again for a fresh price.',
            });
        }
    };

    // Called by the analysis tool / scanner: prepare a price, buy now, or open the settings
    const openTradeFromAnalysis = (p: IncomingPreset, opts?: { buyNow?: boolean; prepare?: boolean }) => {
        const mapped = TRADE_TYPE_MAP[p.tradeType] ?? TRADE_TYPE_MAP.evenodd;
        const isHL = mapped.type === 'higherlower';
        const duration = isHL ? String(Math.max(5, Number(p.duration) || 5)) : p.duration;

        if (opts?.buyNow || opts?.prepare) {
            const run = (barrier: string) => {
                const cfg: TradeConfigState = {
                    ...tradeConfig,
                    market: 'synthetic_index',
                    submarket: submarketOf(p.symbol),
                    symbol: p.symbol,
                    tradeTypeCategory: mapped.category,
                    tradeType: mapped.type,
                    type: mapped.type,
                    contract: p.contract,
                    prediction: String(p.prediction),
                    stake: p.stake,
                    duration,
                    durationUnit: 't',
                    barrier,
                };
                if (opts?.buyNow) buyNow(cfg);
                else prepareQuote(cfg);
            };
            const cached = barrierCacheRef.current.get(p.symbol);
            if (!isHL) run(tradeConfig.barrier);
            else if (cached) run(cached);
            else getDefaultBarrier(p.symbol).then(run);
            return;
        }

        presetRef.current = {
            market: 'synthetic_index',
            submarket: submarketOf(p.symbol),
            symbol: p.symbol,
            tradeTypeCategory: mapped.category,
            tradeType: mapped.type,
            type: mapped.type,
            contract: p.contract,
            prediction: String(p.prediction),
            stake: p.stake,
            duration,
            durationUnit: 't',
        };
        lockUntilRef.current = Date.now() + 3000;
        if (show_trade_config) {
            setTradeConfig(prev => ({ ...prev, ...presetRef.current }));
            presetRef.current = null;
        } else {
            setShowTradeConfig(true);
        }
    };

    const cleanValue = (val: string, fallback: string) => {
        if (!val) return fallback;
        const lowered = val.toLowerCase();
        if (lowered.includes('not available')) return fallback;
        return val;
    };

    const findVariableNumber = (workspace: any, varNames: string[], fallback: string) => {
        try {
            const blocks = workspace.getAllBlocks(false).filter((b: any) => b.type === 'variables_set');
            for (const b of blocks) {
                const varName = (b.getFieldValue('VAR') || '').toLowerCase();
                if (varNames.includes(varName)) {
                    const target = b.getInputTargetBlock('VALUE');
                    const num = target?.getFieldValue?.('NUM');
                    return cleanValue(num, fallback);
                }
            }
        } catch {
            //
        }
        return fallback;
    };

    const ensureValueInOptions = (value: string, opts: Array<[string, string]>, defaultVal?: string) => {
        if (!opts?.length) return value || defaultVal || '';
        const exists = opts.some(([, v]) => v === value);
        if (exists) return value;
        return defaultVal || opts[0][1];
    };

    const getNumberFromInput = (block: any, inputName: string, fallback: string) => {
        if (!block?.getInputTargetBlock) return fallback;
        const target = block.getInputTargetBlock(inputName);
        const num = target?.getFieldValue?.('NUM');
        return cleanValue(num, fallback);
    };

    const readFromWorkspace = () => {
        try {
            const workspace = (window as any)?.Blockly?.derivWorkspace;
            if (!workspace) return;
            const trade_def = workspace.getAllBlocks(false).find((b: any) => b.type === 'trade_definition');
            if (!trade_def) return;

            const durationUnitMap: Record<string, string> = { t: 't', s: 's', m: 'm', h: 'h', d: 'd' };

            const market_block = trade_def.getChildByType?.('trade_definition_market');
            const trade_type_block = trade_def.getChildByType?.('trade_definition_tradetype');
            const contract_block = trade_def.getChildByType?.('trade_definition_contracttype');
            const trade_options_block = trade_def.getChildByType?.('trade_definition_tradeoptions');
            const candle_block = trade_def.getChildByType?.('trade_definition_candleinterval');

            const market = cleanValue(market_block?.getFieldValue('MARKET_LIST'), tradeConfig.market);
            const submarket = cleanValue(market_block?.getFieldValue('SUBMARKET_LIST'), tradeConfig.submarket);
            const symbol = cleanValue(market_block?.getFieldValue('SYMBOL_LIST'), tradeConfig.symbol);
            const tradeTypeCategory = cleanValue(
                trade_type_block?.getFieldValue('TRADETYPECAT_LIST'),
                tradeConfig.tradeTypeCategory
            );
            const tradeType = cleanValue(trade_type_block?.getFieldValue('TRADETYPE_LIST'), tradeConfig.tradeType);
            const contract = cleanValue(contract_block?.getFieldValue('TYPE_LIST'), tradeConfig.contract);
            const durationUnit =
                durationUnitMap[trade_options_block?.getFieldValue('DURATIONTYPE_LIST') || ''] ||
                tradeConfig.durationUnit;
            const duration = getNumberFromInput(trade_options_block, 'DURATION', tradeConfig.duration);
            const stake = getNumberFromInput(trade_options_block, 'AMOUNT', tradeConfig.stake);
            const stakeCurrency = cleanValue(
                trade_options_block?.getFieldValue('CURRENCY_LIST'),
                tradeConfig.stakeCurrency
            );
            const candleInterval = cleanValue(
                candle_block?.getFieldValue('CANDLEINTERVAL_LIST'),
                tradeConfig.candleInterval
            );
            let prediction = getNumberFromInput(trade_options_block, 'PREDICTION', tradeConfig.prediction);
            if (!prediction || prediction === tradeConfig.prediction) {
                prediction = findVariableNumber(
                    workspace,
                    ['prediction', 'prediction one', 'prediction 1', 'prediction_one'],
                    prediction
                );
            }

            const prediction2 = findVariableNumber(
                workspace,
                ['prediction two', 'prediction 2', 'prediction_two'],
                tradeConfig.prediction2
            );
            const hasPred2 = !!prediction2 || prediction2 === '0';

            const stakeVar = findVariableNumber(workspace, ['stake'], tradeConfig.stake);

            setTradeConfig(prev => ({
                ...prev,
                market,
                submarket,
                symbol,
                tradeTypeCategory,
                tradeType,
                type: tradeType,
                contract,
                duration,
                durationUnit,
                stake: stakeVar || stake,
                stakeCurrency,
                candleInterval,
                prediction,
                prediction2,
            }));
            setHasPrediction2(hasPred2);
        } catch (e) {
            // ignore read failures; fall back to defaults
        }
    };

    const setNumberInput = (block: any, inputName: string, value: string, blockType = 'math_number_positive') => {
        if (!block?.workspace) return;
        const input = block.getInput(inputName);
        if (!input) return;
        const target = block.getInputTargetBlock(inputName);
        const numValue = value?.toString() || '';
        if (target && target.setFieldValue) {
            target.setFieldValue(numValue, 'NUM');
            return;
        }
        const numBlock = block.workspace.newBlock(blockType);
        numBlock.setFieldValue(numValue, 'NUM');
        numBlock.initSvg();
        numBlock.render();
        input.connection.connect(numBlock.outputConnection);
    };

    const setNumberVariable = (workspace: any, varNames: string[], value: string) => {
        if (!workspace) return;
        const blocks = workspace.getAllBlocks(false).filter((b: any) => b.type === 'variables_set');
        const numValue = value?.toString() || '';
        for (const b of blocks) {
            const varName = (b.getFieldValue('VAR') || '').toLowerCase();
            if (varNames.includes(varName)) {
                const input = b.getInput('VALUE');
                if (!input) continue;
                const target = input.connection?.targetBlock();
                if (target && target.setFieldValue) {
                    target.setFieldValue(numValue, 'NUM');
                    return;
                }
                const numBlock = workspace.newBlock('math_number_positive');
                numBlock.setInputsInline(true);
                numBlock.setShadow(true);
                numBlock.setFieldValue(numValue, 'NUM');
                numBlock.initSvg();
                numBlock.render();
                input.connection.connect(numBlock.outputConnection);
                return;
            }
        }
    };

    const writeToWorkspace = () => {
        try {
            const workspace = (window as any)?.Blockly?.derivWorkspace;
            if (!workspace) return;
            const trade_def = workspace.getAllBlocks(false).find((b: any) => b.type === 'trade_definition');
            if (!trade_def) return;

            const durationUnitMap: Record<string, string> = { t: 't', s: 's', m: 'm', h: 'h', d: 'd' };

            const market_block = trade_def.getChildByType?.('trade_definition_market');
            const trade_type_block = trade_def.getChildByType?.('trade_definition_tradetype');
            const contract_block = trade_def.getChildByType?.('trade_definition_contracttype');
            const trade_options_block = trade_def.getChildByType?.('trade_definition_tradeoptions');
            const candle_block = trade_def.getChildByType?.('trade_definition_candleinterval');

            const api = ApiHelpers?.instance;
            const active = api?.active_symbols;

            const marketOptions = active?.getMarketDropdownOptions?.() || [];
            const selectedMarket = ensureValueInOptions(tradeConfig.market, marketOptions, marketOptions[0]?.[1]);
            market_block?.setFieldValue(selectedMarket, 'MARKET_LIST');

            const submarketOptions = active?.getSubmarketDropdownOptions?.(selectedMarket) || [];
            const selectedSubmarket = ensureValueInOptions(
                tradeConfig.submarket,
                submarketOptions,
                submarketOptions[0]?.[1]
            );
            market_block?.setFieldValue(selectedSubmarket, 'SUBMARKET_LIST');

            const symbolOptions = active?.getSymbolDropdownOptions?.(selectedSubmarket) || [];
            const selectedSymbol = ensureValueInOptions(tradeConfig.symbol, symbolOptions, symbolOptions[0]?.[1]);
            market_block?.setFieldValue(selectedSymbol, 'SYMBOL_LIST');

            const ttcOptions = options.tradeTypeCategories.length
                ? options.tradeTypeCategories
                : fallbackData.tradeTypeCategories;
            const selectedTtc = ensureValueInOptions(tradeConfig.tradeTypeCategory, ttcOptions, ttcOptions[0]?.[1]);
            trade_type_block?.setFieldValue(selectedTtc, 'TRADETYPECAT_LIST');

            const ttOptions =
                options.tradeTypes.length && options.tradeTypeCategories.length
                    ? options.tradeTypes
                    : fallbackData.tradeTypesByCategory[normalizeKey(selectedTtc)] || [];
            const selectedTt = ensureValueInOptions(tradeConfig.tradeType, ttOptions, ttOptions[0]?.[1]);
            trade_type_block?.setFieldValue(selectedTt, 'TRADETYPE_LIST');

            const ctOptions =
                options.contractTypes.length && options.tradeTypes.length
                    ? options.contractTypes
                    : fallbackData.contractTypesByTradeType[normalizeKey(selectedTt)] || [];
            const selectedCt = ensureValueInOptions(tradeConfig.contract, ctOptions, ctOptions[0]?.[1]);
            if (selectedCt && selectedCt !== 'Select') contract_block?.setFieldValue(selectedCt, 'TYPE_LIST');

            trade_options_block?.setFieldValue(durationUnitMap[tradeConfig.durationUnit] || 't', 'DURATIONTYPE_LIST');
            setNumberInput(trade_options_block, 'DURATION', tradeConfig.duration);
            setNumberInput(trade_options_block, 'AMOUNT', tradeConfig.stake);
            setNumberVariable(workspace, ['stake'], tradeConfig.stake);
            trade_options_block?.setFieldValue(tradeConfig.stakeCurrency, 'CURRENCY_LIST');
            if (trade_options_block?.getInput('PREDICTION')) {
                setNumberInput(trade_options_block, 'PREDICTION', tradeConfig.prediction);
            }
            setNumberVariable(
                workspace,
                ['prediction', 'prediction one', 'prediction 1', 'prediction_one'],
                tradeConfig.prediction
            );
            if (hasPrediction2) {
                setNumberVariable(
                    workspace,
                    ['prediction two', 'prediction 2', 'prediction_two'],
                    tradeConfig.prediction2
                );
            }
            if (normalizeKey(tradeConfig.tradeType) === 'higherlower' && isValidBarrier(tradeConfig.barrier)) {
                const b = tradeConfig.barrier.trim();
                if (trade_options_block?.getInput('BARRIEROFFSET')) {
                    try {
                        trade_options_block.setFieldValue(b.startsWith('-') ? '-' : '+', 'BARRIEROFFSETTYPE_LIST');
                    } catch {
                        // this bot uses a different barrier field
                    }
                    setNumberInput(trade_options_block, 'BARRIEROFFSET', String(Math.abs(Number(b))), 'math_number');
                }
            }
            candle_block?.setFieldValue(tradeConfig.candleInterval, 'CANDLEINTERVAL_LIST');
        } catch (e) {
            // ignore write failures
        }
    };

    const fallbackData = {
        markets: [
            ['Derived', 'synthetic_index'],
            ['Forex', 'forex'],
            ['Stock Indices', 'stock'],
            ['Commodities', 'commodities'],
            ['Cryptocurrencies', 'crypto'],
        ] as Array<[string, string]>,
        submarketsByMarket: {
            synthetic_index: [
                ['Continuous Indices', 'random_index'],
                ['Jump Indices', 'jump_index'],
                ['Daily Reset Indices', 'random_daily'],
            ],
            forex: [['Major Pairs', 'major_pairs']],
            stock: [['US Indices', 'us_indices']],
            commodities: [['Metals', 'metals']],
            crypto: [['Crypto', 'crypto_pairs']],
        } as Record<string, Array<[string, string]>>,
        symbolsBySubmarket: {
            random_index: [
                ['Volatility 10 Index', 'R_10'],
                ['Volatility 25 Index', 'R_25'],
                ['Volatility 50 Index', 'R_50'],
                ['Volatility 75 Index', 'R_75'],
                ['Volatility 100 Index', 'R_100'],
            ],
            jump_index: [
                ['Jump 10 Index', 'JD10'],
                ['Jump 25 Index', 'JD25'],
                ['Jump 50 Index', 'JD50'],
                ['Jump 75 Index', 'JD75'],
                ['Jump 100 Index', 'JD100'],
            ],
            random_daily: [
                ['Bear Market Index', 'RDBEAR'],
                ['Bull Market Index', 'RDBULL'],
            ],
            major_pairs: [['EUR/USD', 'frxEURUSD']],
            us_indices: [['Wall Street Index', 'DJI']],
            metals: [['Gold/USD', 'XAUUSD']],
            crypto_pairs: [['Bitcoin/USD', 'BTCUSD']],
        } as Record<string, Array<[string, string]>>,
        tradeTypeCategories: [
            ['Digits', 'digits'],
            ['Up/Down', 'callput'],
        ] as Array<[string, string]>,
        tradeTypesByCategory: {
            digits: [
                ['Even/Odd', 'evenodd'],
                ['Matches/Differs', 'matchesdiffers'],
                ['Over/Under', 'overunder'],
            ],
            callput: [
                ['Rise/Fall', 'callput'],
                ['Higher/Lower', 'higherlower'],
            ],
        } as Record<string, Array<[string, string]>>,
        contractTypesByTradeType: {
            evenodd: [
                ['Even', 'DIGITEVEN'],
                ['Odd', 'DIGITODD'],
            ],
            matchesdiffers: [
                ['Matches', 'DIGITMATCH'],
                ['Differs', 'DIGITDIFF'],
            ],
            overunder: [
                ['Over', 'DIGITOVER'],
                ['Under', 'DIGITUNDER'],
            ],
            callput: [
                ['Rise', 'CALL'],
                ['Fall', 'PUT'],
            ],
            higherlower: [
                ['Higher', 'CALL'],
                ['Lower', 'PUT'],
            ],
        } as Record<string, Array<[string, string]>>,
    };

    const normalizeKey = (val: string) => (val || '').toLowerCase().trim();

    const applyFallbacks = () => {
        setOptions(prev => {
            const normalizedMarket = normalizeKey(tradeConfig.market);
            const normalizedSubmarket = normalizeKey(tradeConfig.submarket);
            const normalizedTradeTypeCat = normalizeKey(tradeConfig.tradeTypeCategory);
            const normalizedTradeType = normalizeKey(tradeConfig.tradeType);

            const submarkets =
                prev.submarkets.length || !normalizedMarket
                    ? prev.submarkets
                    : fallbackData.submarketsByMarket[normalizedMarket] || prev.submarkets;

            const symbols =
                prev.symbols.length || !normalizedSubmarket
                    ? prev.symbols
                    : fallbackData.symbolsBySubmarket[normalizedSubmarket] || prev.symbols;

            const tradeTypeCategories = prev.tradeTypeCategories.length
                ? prev.tradeTypeCategories
                : fallbackData.tradeTypeCategories;

            const tradeTypes =
                prev.tradeTypes.length || !normalizedTradeTypeCat
                    ? prev.tradeTypes
                    : fallbackData.tradeTypesByCategory[normalizedTradeTypeCat] || prev.tradeTypes;

            const contractTypes =
                prev.contractTypes.length || !normalizedTradeType
                    ? prev.contractTypes
                    : fallbackData.contractTypesByTradeType[normalizedTradeType] || prev.contractTypes;

            return {
                ...prev,
                markets: prev.markets.length ? prev.markets : (fallbackData.markets as Array<[string, string]>),
                submarkets,
                symbols,
                tradeTypeCategories: tradeTypeCategories as Array<[string, string]>,
                tradeTypes,
                contractTypes,
            };
        });

        if (isLocked()) return;

        // Auto-select first fallback values if current is empty/invalid
        setTradeConfig(prev => {
            const next = { ...prev };
            const normalizedMarket = normalizeKey(prev.market);
            if (!normalizedMarket || normalizedMarket === 'not available') {
                next.market = fallbackData.markets[0][1];
            }
            const normalizedSubmarket = normalizeKey(next.submarket);
            const subOpts = fallbackData.submarketsByMarket[normalizeKey(next.market)] || [];
            if ((!normalizedSubmarket || normalizedSubmarket === 'not available') && subOpts.length) {
                next.submarket = subOpts[0][1];
            }
            const normalizedSymbol = normalizeKey(next.symbol);
            const symOpts = fallbackData.symbolsBySubmarket[normalizeKey(next.submarket)] || [];
            if ((!normalizedSymbol || normalizedSymbol === 'not available') && symOpts.length) {
                next.symbol = symOpts[0][1];
            }
            const normalizedCat = normalizeKey(next.tradeTypeCategory);
            if (!normalizedCat || normalizedCat === 'not available') {
                next.tradeTypeCategory = fallbackData.tradeTypeCategories[0][1];
            }
            const normalizedType = normalizeKey(next.tradeType);
            const typeOpts = fallbackData.tradeTypesByCategory[normalizeKey(next.tradeTypeCategory)] || [];
            if ((!normalizedType || normalizedType === 'not available') && typeOpts.length) {
                next.tradeType = typeOpts[0][1];
            }
            const normalizedContract = normalizeKey(next.contract);
            const cOpts = fallbackData.contractTypesByTradeType[normalizeKey(next.tradeType)] || [];
            if ((!normalizedContract || normalizedContract === 'not available') && cOpts.length) {
                next.contract = cOpts[0][1];
            }
            return next;
        });
    };

    const loadOptions = async (
        level: 'market' | 'submarket' | 'symbol' | 'tradeTypeCategory' | 'tradeType' | 'contractType'
    ) => {
        const api = ApiHelpers?.instance;
        if (!api) {
            applyFallbacks();
            return;
        }
        const active = api.active_symbols;
        const contracts = api.contracts_for;
        try {
            if (active && typeof active.retrieveActiveSymbols === 'function') {
                await active.retrieveActiveSymbols();
            }
            if (level === 'market') {
                const markets = active?.getMarketDropdownOptions?.() || [];
                setOptions(prev => ({ ...prev, markets }));
            }
            if (level === 'submarket') {
                const submarkets = tradeConfig.market
                    ? active?.getSubmarketDropdownOptions?.(tradeConfig.market) || []
                    : [];
                setOptions(prev => ({ ...prev, submarkets }));
            }
            if (level === 'symbol') {
                const symbols = tradeConfig.submarket
                    ? active?.getSymbolDropdownOptions?.(tradeConfig.submarket) || []
                    : [];
                setOptions(prev => ({ ...prev, symbols }));
            }
            if (level === 'tradeTypeCategory') {
                let ttc: Array<[string, string]> = [];
                if (
                    contracts?.getTradeTypeCategories &&
                    tradeConfig.market &&
                    tradeConfig.submarket &&
                    tradeConfig.symbol
                ) {
                    const result = await contracts.getTradeTypeCategories(
                        tradeConfig.market,
                        tradeConfig.submarket,
                        tradeConfig.symbol
                    );
                    ttc = result || [];
                } else {
                    ttc = fallbackData.tradeTypeCategories as Array<[string, string]>;
                }
                setOptions(prev => ({ ...prev, tradeTypeCategories: ttc }));
            }
            if (level === 'tradeType') {
                let tt: Array<[string, string]> = [];
                if (
                    contracts?.getTradeTypes &&
                    tradeConfig.market &&
                    tradeConfig.submarket &&
                    tradeConfig.symbol &&
                    tradeConfig.tradeTypeCategory
                ) {
                    const result = await contracts.getTradeTypes(
                        tradeConfig.market,
                        tradeConfig.submarket,
                        tradeConfig.symbol,
                        tradeConfig.tradeTypeCategory
                    );
                    tt = result || [];
                } else {
                    tt = fallbackData.tradeTypesByCategory[normalizeKey(tradeConfig.tradeTypeCategory)] || [];
                }
                setOptions(prev => ({ ...prev, tradeTypes: tt }));
            }
            if (level === 'contractType') {
                let ct: Array<[string, string]> = [];
                if (contracts?.getContractTypes && tradeConfig.tradeType) {
                    const result = contracts.getContractTypes(tradeConfig.tradeType) || [];
                    ct = result.map((c: any) => [c.text, c.value]);
                } else {
                    ct = fallbackData.contractTypesByTradeType[normalizeKey(tradeConfig.tradeType)] || [];
                }
                setOptions(prev => ({ ...prev, contractTypes: ct }));
            }
        } catch {
            // ignore option load errors
        } finally {
            applyFallbacks();
        }
    };

    useEffect(() => {
        if (show_trade_config) {
            readFromWorkspace();
            // A trade picked in the analysis tool wins over what the bot currently has
            if (presetRef.current) {
                const preset = presetRef.current;
                presetRef.current = null;
                setTradeConfig(prev => ({ ...prev, ...preset }));
            }
            loadOptions('market');
            loadOptions('tradeTypeCategory');
            loadOptions('tradeType');
            loadOptions('contractType');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [show_trade_config]);

    // Close the configuration window with the Escape key
    useEffect(() => {
        if (!show_trade_config) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setShowTradeConfig(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [show_trade_config]);

    useEffect(() => {
        if (!show_trade_config) return;
        loadOptions('tradeTypeCategory');
        if (isLocked()) return;
        if (options.tradeTypeCategories.length) {
            setTradeConfig(p => ({ ...p, tradeTypeCategory: '', tradeType: '', contract: 'Select' }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tradeConfig.symbol]);

    useEffect(() => {
        if (!show_trade_config) return;
        loadOptions('tradeType');
        if (isLocked()) return;
        if (options.tradeTypes.length) {
            setTradeConfig(p => ({ ...p, tradeType: '', contract: 'Select' }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tradeConfig.tradeTypeCategory]);

    useEffect(() => {
        if (!show_trade_config) return;
        loadOptions('contractType');
        if (isLocked()) return;
        if (options.contractTypes.length) {
            setTradeConfig(p => ({ ...p, contract: 'Select' }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tradeConfig.tradeType]);

    // Autofill first available option when current value is empty
    useEffect(() => {
        if (!show_trade_config) return;
        if (!tradeConfig.market && options.markets.length) {
            setTradeConfig(p => ({ ...p, market: options.markets[0][1] }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.markets, show_trade_config]);

    useEffect(() => {
        if (!show_trade_config) return;
        if (!tradeConfig.submarket && options.submarkets.length) {
            setTradeConfig(p => ({ ...p, submarket: options.submarkets[0][1] }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.submarkets, show_trade_config]);

    useEffect(() => {
        if (!show_trade_config) return;
        if (!tradeConfig.symbol && options.symbols.length) {
            setTradeConfig(p => ({ ...p, symbol: options.symbols[0][1] }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.symbols, show_trade_config]);

    useEffect(() => {
        if (!show_trade_config) return;
        if (!tradeConfig.tradeTypeCategory && options.tradeTypeCategories.length) {
            setTradeConfig(p => ({ ...p, tradeTypeCategory: options.tradeTypeCategories[0][1] }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.tradeTypeCategories, show_trade_config]);

    useEffect(() => {
        if (!show_trade_config) return;
        if (!tradeConfig.tradeType && options.tradeTypes.length) {
            setTradeConfig(p => ({ ...p, tradeType: options.tradeTypes[0][1] }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.tradeTypes, show_trade_config]);

    useEffect(() => {
        if (!show_trade_config) return;
        if ((!tradeConfig.contract || tradeConfig.contract === 'Select') && options.contractTypes.length) {
            setTradeConfig(p => ({ ...p, contract: options.contractTypes[0][1] }));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [options.contractTypes, show_trade_config]);

    // Keep Blockly trade definition in sync as the user edits the modal (no need to press Run)
    useEffect(() => {
        if (!show_trade_config) return;
        writeToWorkspace();
        const again = window.setTimeout(writeToWorkspace, 700);
        return () => window.clearTimeout(again);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tradeConfig, show_trade_config]);

    // Higher/Lower: load a valid barrier offset for the selected market
    useEffect(() => {
        if (!show_trade_config || normalizeKey(tradeConfig.tradeType) !== 'higherlower') return;
        let live = true;
        getDefaultBarrier(tradeConfig.symbol).then(b => {
            if (live) setTradeConfig(p => ({ ...p, barrier: b }));
        });
        return () => {
            live = false;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [show_trade_config, tradeConfig.tradeType, tradeConfig.symbol]);

    // Load Higher/Lower barriers for every market in the background, so buys never wait for them
    useEffect(() => {
        const timers = volatilityOptions.map((o, i) => window.setTimeout(() => getDefaultBarrier(o.value), 500 + i * 150));
        return () => timers.forEach(t => window.clearTimeout(t));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Clear a finished buy message after a few seconds
    useEffect(() => {
        if (buyState?.status !== 'done') return;
        const t = window.setTimeout(() => setBuyState(null), 7000);
        return () => window.clearTimeout(t);
    }, [buyState]);

    const handleCardClick = (tool: AnalysisToolSubTab) => {
        setActiveTool(tool);
    };

    const renderContent = () => {
        switch (active_tool) {
            case 'dcircles':
                return <Dcircles />;
            case 'signals':
                return <Signals onTrade={openTradeFromAnalysis} />;
            case 'analysis-tool':
                return <AnalysisTool onTrade={openTradeFromAnalysis} />;
            default:
                return null;
        }
    };

    const needsPrediction = ['overunder', 'matchesdiffers', 'matchdiff', 'over', 'under'].includes(
        normalizeKey(tradeConfig.tradeType)
    );
    const isHigherLower = normalizeKey(tradeConfig.tradeType) === 'higherlower';
    const configErrors = show_trade_config ? validate(tradeConfig) : [];

    const speedPicker = (
        <div className='analysis-tools__speed' role='group' aria-label='Buy speed'>
            <span className='analysis-tools__speed-label'>Buy speed</span>
            {SPEEDS.map(sp => (
                <button
                    key={sp.value}
                    type='button'
                    title={sp.hint}
                    className={speed === sp.value ? 'is-active' : ''}
                    aria-pressed={speed === sp.value}
                    onClick={() => setSpeed(sp.value)}
                >
                    {sp.label}
                </button>
            ))}
        </div>
    );

    return (
        <div className='analysis-tools'>
            {!embed && (
            <div className='analysis-tools__cards-container'>
                <div
                    className={`analysis-tools__card analysis-tools__card--dark ${active_tool === 'dcircles' ? 'analysis-tools__card--active' : ''}`}
                    onClick={() => handleCardClick('dcircles')}
                >
                    <div className='analysis-tools__card-content'>
                        <span className='analysis-tools__card-label'>Dcircles</span>
                    </div>
                </div>
                <div
                    className={`analysis-tools__card analysis-tools__card--light ${active_tool === 'signals' ? 'analysis-tools__card--active' : ''}`}
                    onClick={() => handleCardClick('signals')}
                >
                    <div className='analysis-tools__card-content'>
                        <span className='analysis-tools__card-label'>Signals</span>
                    </div>
                </div>
                <div
                    className={`analysis-tools__card analysis-tools__card--light ${active_tool === 'analysis-tool' ? 'analysis-tools__card--active' : ''}`}
                    onClick={() => handleCardClick('analysis-tool')}
                >
                    <div className='analysis-tools__card-content'>
                        <span className='analysis-tools__card-label'>Analysis Tool</span>
                    </div>
                </div>
            </div>
            )}
            <div className='analysis-tools__actions'>
                {speedPicker}
                <button type='button' className='analysis-tools__trade-button' onClick={() => setShowTradeConfig(true)}>
                    ⚙ Trading Configuration
                </button>
            </div>
            {embed ? (
                <div className='analysis-tools__content'>{embed(openTradeFromAnalysis)}</div>
            ) : (
                active_tool && <div className='analysis-tools__content'>{renderContent()}</div>
            )}
            {show_trade_config && (
                <div className='analysis-tools__trade-modal-backdrop' onClick={() => setShowTradeConfig(false)}>
                    <div
                        className='analysis-tools__trade-modal'
                        onClick={e => e.stopPropagation()}
                        role='dialog'
                        aria-modal='true'
                        aria-label='Trading Configuration'
                    >
                        <div className='analysis-tools__trade-modal-header'>
                            <span>Trading Configuration</span>
                            <button
                                type='button'
                                className='analysis-tools__trade-close'
                                onClick={() => setShowTradeConfig(false)}
                                aria-label='Close'
                            >
                                ×
                            </button>
                        </div>
                        <div className='analysis-tools__trade-grid'>
                            <label>
                                Index
                                <select
                                    value={
                                        volatilityOptions.some(opt => opt.value === tradeConfig.symbol)
                                            ? tradeConfig.symbol
                                            : volatilityOptions[0].value
                                    }
                                    onChange={e =>
                                        setTradeConfig(p => ({
                                            ...p,
                                            market: 'synthetic_index',
                                            submarket: submarketOf(e.target.value),
                                            symbol: e.target.value,
                                        }))
                                    }
                                >
                                    {volatilityOptions.map(opt => (
                                        <option key={opt.value} value={opt.value}>
                                            {opt.label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                Market
                                <select
                                    value={tradeConfig.market}
                                    onChange={e => setTradeConfig(p => ({ ...p, market: e.target.value }))}
                                >
                                    {options.markets.map(([label, value]) => (
                                        <option key={value} value={value}>
                                            {label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                Trade Type
                                <select
                                    value={tradeConfig.tradeTypeCategory}
                                    onChange={e => setTradeConfig(p => ({ ...p, tradeTypeCategory: e.target.value }))}
                                >
                                    {options.tradeTypeCategories.map(([label, value]) => (
                                        <option key={value} value={value}>
                                            {label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                Type
                                <select
                                    value={tradeConfig.tradeType}
                                    onChange={e => setTradeConfig(p => ({ ...p, tradeType: e.target.value }))}
                                >
                                    {options.tradeTypes.map(([label, value]) => (
                                        <option key={value} value={value}>
                                            {label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label>
                                Contract
                                <select
                                    value={tradeConfig.contract}
                                    onChange={e => setTradeConfig(p => ({ ...p, contract: e.target.value }))}
                                >
                                    {options.contractTypes.map(([label, value]) => (
                                        <option key={value} value={value}>
                                            {label}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <label className={needsPrediction ? '' : 'is-dim'}>
                                Prediction
                                <input
                                    type='number'
                                    min={0}
                                    max={9}
                                    value={tradeConfig.prediction}
                                    onChange={e => setTradeConfig(p => ({ ...p, prediction: e.target.value }))}
                                />
                            </label>
                            {isHigherLower && (
                                <label>
                                    Barrier offset
                                    <input
                                        type='text'
                                        inputMode='decimal'
                                        value={tradeConfig.barrier}
                                        onChange={e => setTradeConfig(p => ({ ...p, barrier: e.target.value }))}
                                        placeholder='+0.1'
                                    />
                                </label>
                            )}
                            {hasPrediction2 && (
                                <label>
                                    Prediction 2
                                    <input
                                        type='number'
                                        min={0}
                                        max={9}
                                        value={tradeConfig.prediction2}
                                        onChange={e => setTradeConfig(p => ({ ...p, prediction2: e.target.value }))}
                                    />
                                </label>
                            )}
                            <label>
                                Duration
                                <div className='analysis-tools__trade-inline'>
                                    <input
                                        type='number'
                                        min={1}
                                        value={tradeConfig.duration}
                                        onChange={e => setTradeConfig(p => ({ ...p, duration: e.target.value }))}
                                    />
                                    <select
                                        value={tradeConfig.durationUnit}
                                        onChange={e => setTradeConfig(p => ({ ...p, durationUnit: e.target.value }))}
                                    >
                                        {options.durationTypes.map(([label, value]) => (
                                            <option key={value} value={value}>
                                                {label}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </label>
                            <label>
                                Stake
                                <div className='analysis-tools__trade-inline'>
                                    <input
                                        type='number'
                                        step='0.01'
                                        value={tradeConfig.stake}
                                        onChange={e => setTradeConfig(p => ({ ...p, stake: e.target.value }))}
                                    />
                                    <select
                                        value={tradeConfig.stakeCurrency}
                                        onChange={e => setTradeConfig(p => ({ ...p, stakeCurrency: e.target.value }))}
                                    >
                                        {options.currencies.map(([label, value]) => (
                                            <option key={value} value={value}>
                                                {label}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </label>
                            <label>
                                Candle Interval
                                <input
                                    type='text'
                                    value={tradeConfig.candleInterval}
                                    onChange={e => setTradeConfig(p => ({ ...p, candleInterval: e.target.value }))}
                                />
                            </label>
                        </div>
                        {configErrors.length > 0 && (
                            <ul className='analysis-tools__trade-errors' role='alert'>
                                {configErrors.map(err => (
                                    <li key={err}>{err}</li>
                                ))}
                            </ul>
                        )}
                        <div className='analysis-tools__trade-footer'>
                            {speedPicker}
                            <div className='analysis-tools__trade-buttons'>
                                <button
                                    type='button'
                                    className='analysis-tools__trade-cancel'
                                    onClick={() => setShowTradeConfig(false)}
                                >
                                    Close
                                </button>
                                <button
                                    type='button'
                                    className='analysis-tools__trade-buy'
                                    disabled={configErrors.length > 0}
                                    onPointerEnter={() => prepareQuote(tradeConfig)}
                                    onFocus={() => prepareQuote(tradeConfig)}
                                    {...fastPress(() => buyNow(tradeConfig))}
                                >
                                    ⚡ Buy once
                                </button>
                                <button
                                    type='button'
                                    className='analysis-tools__trade-run'
                                    disabled={configErrors.length > 0}
                                    onClick={() => {
                                        writeToWorkspace();
                                        run_panel?.onRunButtonClick?.();
                                        setShowTradeConfig(false);
                                    }}
                                >
                                    ▶ Run bot
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {buyState && (
                <div className={`analysis-tools__buy is-${buyState.status}`} role='status' aria-live='polite'>
                    <div className='analysis-tools__buy-text'>
                        <strong>{buyState.title}</strong>
                        <span>
                            {buyState.status === 'quoting' && 'Getting the live price…'}
                            {buyState.status === 'buying' && 'Buying…'}
                            {buyState.status === 'confirm' &&
                                buyState.quote &&
                                `Price ${buyState.quote.ask.toFixed(2)} ${buyState.currency} · payout ${buyState.quote.payout.toFixed(
                                    2
                                )} ${buyState.currency}`}
                            {buyState.status === 'done' && `Bought ✓ in ${buyState.ms} ms · ${buyState.message}`}
                            {buyState.status === 'error' && buyState.message}
                        </span>
                    </div>
                    <div className='analysis-tools__buy-actions'>
                        {buyState.status === 'confirm' && (
                            <button type='button' className='analysis-tools__buy-confirm' {...fastPress(confirmBuy)}>
                                Confirm buy
                            </button>
                        )}
                        <button
                            type='button'
                            className='analysis-tools__buy-close'
                            onClick={() => setBuyState(null)}
                            aria-label='Close'
                        >
                            {buyState.status === 'confirm' ? 'Cancel' : '×'}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
};

export default AnalysisTools;