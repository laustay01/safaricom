// Automated bots: catalog + engine. Trades go through the main app's logged-in connection.

export type TLeg = { type: string; barrier?: number };
// single: one leg every round | pair: all legs at once | alternate: next leg each round
// recovery: first leg normally, second leg after a losing round
export type TBotMode = 'single' | 'pair' | 'alternate' | 'recovery';
export type TBot = { id: string; name: string; kind: 'solo' | 'combo'; mode: TBotMode; legs: TLeg[]; ticks: number; description: string };

export type TRunConfig = {
    symbol: string;
    displayName: string;
    currency: string;
    stake: number;
    ticks: number;
    martingale: number;
    maxSteps: number;
    takeProfit: number;
    stopLoss: number;
};
export type TRunStats = { rounds: number; wins: number; losses: number; profit: number; stake: number };
export type TRound = { round: number; legs: string; stake: number; profit: number; note?: string };
export type TRunEvents = {
    onContract: (poc: any) => void;
    onRound: (round: TRound) => void;
    onStats: (stats: TRunStats) => void;
    onEnd: (reason: string) => void;
};

const LEG_NAMES: Record<string, string> = {
    DIGITEVEN: 'Even',
    DIGITODD: 'Odd',
    DIGITOVER: 'Over',
    DIGITUNDER: 'Under',
    DIGITMATCH: 'Matches',
    DIGITDIFF: 'Differs',
    CALL: 'Rise',
    PUT: 'Fall',
};
// Colour family for a bot card, from its first contract type
export const familyOf = (bot: TBot): 'eo' | 'ou' | 'md' | 'rf' => {
    const t = bot.legs[0]?.type || '';
    if (t === 'DIGITEVEN' || t === 'DIGITODD') return 'eo';
    if (t === 'DIGITOVER' || t === 'DIGITUNDER') return 'ou';
    if (t === 'DIGITMATCH' || t === 'DIGITDIFF') return 'md';
    return 'rf';
};

export type TSpeed = 'normal' | 'fast';

export const legLabel = (leg: TLeg) => `${LEG_NAMES[leg.type] || leg.type}${leg.barrier !== undefined ? ` ${leg.barrier}` : ''}`;

const E: TLeg = { type: 'DIGITEVEN' };
const O: TLeg = { type: 'DIGITODD' };
const over = (b: number): TLeg => ({ type: 'DIGITOVER', barrier: b });
const under = (b: number): TLeg => ({ type: 'DIGITUNDER', barrier: b });
const differs = (b: number): TLeg => ({ type: 'DIGITDIFF', barrier: b });
const matches = (b: number): TLeg => ({ type: 'DIGITMATCH', barrier: b });
const RISE: TLeg = { type: 'CALL' };
const FALL: TLeg = { type: 'PUT' };

export const BOTS: TBot[] = [
    // Solo: one contract type, every round
    { id: 'solo-even', name: 'Even Runner', kind: 'solo', mode: 'single', legs: [E], ticks: 1, description: 'Buys Even on every round.' },
    { id: 'solo-odd', name: 'Odd Runner', kind: 'solo', mode: 'single', legs: [O], ticks: 1, description: 'Buys Odd on every round.' },
    { id: 'solo-over1', name: 'Over 1', kind: 'solo', mode: 'single', legs: [over(1)], ticks: 1, description: 'Wins when the last digit is 2-9. Low payout, wins often.' },
    { id: 'solo-over2', name: 'Over 2', kind: 'solo', mode: 'single', legs: [over(2)], ticks: 1, description: 'Wins when the last digit is 3-9.' },
    { id: 'solo-under7', name: 'Under 7', kind: 'solo', mode: 'single', legs: [under(7)], ticks: 1, description: 'Wins when the last digit is 0-6.' },
    { id: 'solo-under8', name: 'Under 8', kind: 'solo', mode: 'single', legs: [under(8)], ticks: 1, description: 'Wins when the last digit is 0-7. Low payout, wins often.' },
    { id: 'solo-differs5', name: 'Differs 5', kind: 'solo', mode: 'single', legs: [differs(5)], ticks: 1, description: 'Wins unless the last digit is 5. Very low payout.' },
    { id: 'solo-matches5', name: 'Matches 5', kind: 'solo', mode: 'single', legs: [matches(5)], ticks: 1, description: 'Wins only when the last digit is 5. High payout, wins rarely.' },
    { id: 'solo-rise', name: 'Rise Runner', kind: 'solo', mode: 'single', legs: [RISE], ticks: 5, description: 'Buys Rise: wins if the price ends higher than it started.' },
    { id: 'solo-fall', name: 'Fall Runner', kind: 'solo', mode: 'single', legs: [FALL], ticks: 5, description: 'Buys Fall: wins if the price ends lower than it started.' },

    // Combo: two or more contract types working together
    { id: 'combo-eo-alt', name: 'Even/Odd Switch', kind: 'combo', mode: 'alternate', legs: [E, O], ticks: 1, description: 'Alternates Even and Odd every round.' },
    { id: 'combo-even-rec', name: 'Even, Odd on loss', kind: 'combo', mode: 'recovery', legs: [E, O], ticks: 1, description: 'Buys Even; after a loss the next round buys Odd.' },
    { id: 'combo-odd-rec', name: 'Odd, Even on loss', kind: 'combo', mode: 'recovery', legs: [O, E], ticks: 1, description: 'Buys Odd; after a loss the next round buys Even.' },
    { id: 'combo-o2u7', name: 'Over 2 + Under 7', kind: 'combo', mode: 'pair', legs: [over(2), under(7)], ticks: 1, description: 'Buys both each round. Both win on 3-6; one loses on 0-2 or 7-9.' },
    { id: 'combo-o3u6', name: 'Over 3 + Under 6', kind: 'combo', mode: 'pair', legs: [over(3), under(6)], ticks: 1, description: 'Buys both each round. Both win on 4-5; one loses otherwise.' },
    { id: 'combo-o1-o4', name: 'Over 1, Over 4 on loss', kind: 'combo', mode: 'recovery', legs: [over(1), over(4)], ticks: 1, description: 'Buys Over 1; after a loss the next round buys Over 4.' },
    { id: 'combo-u8-u5', name: 'Under 8, Under 5 on loss', kind: 'combo', mode: 'recovery', legs: [under(8), under(5)], ticks: 1, description: 'Buys Under 8; after a loss the next round buys Under 5.' },
    { id: 'combo-d5-o4', name: 'Differs 5, Over 4 on loss', kind: 'combo', mode: 'recovery', legs: [differs(5), over(4)], ticks: 1, description: 'Buys Differs 5; after a loss the next round buys Over 4.' },
    { id: 'combo-rf-alt', name: 'Rise/Fall Switch', kind: 'combo', mode: 'alternate', legs: [RISE, FALL], ticks: 5, description: 'Alternates Rise and Fall every round.' },
    { id: 'combo-diff-rot', name: 'Differs Rotation', kind: 'combo', mode: 'alternate', legs: [differs(2), differs(5), differs(8)], ticks: 1, description: 'Rotates Differs 2, Differs 5 and Differs 8.' },
];

/* ---------------- connection helpers ---------------- */

// The app's API rejects with the whole response when it has `error`; always resolve instead
export const call = async (fn: () => Promise<any>): Promise<any> => {
    try {
        return (await fn()) || {};
    } catch (e: any) {
        return e && e.error ? e : { error: { message: e?.message || String(e) } };
    }
};

const listen = (api: any, fn: (data: any) => void) => {
    if (typeof api?.onMessage === 'function') {
        const sub = api.onMessage().subscribe(({ data }: { data: any }) => fn(data));
        return () => sub?.unsubscribe?.();
    }
    const handler = (evt: MessageEvent) => {
        try {
            fn(JSON.parse(evt.data));
        } catch {
            /* ignore */
        }
    };
    api?.connection?.addEventListener('message', handler);
    return () => api?.connection?.removeEventListener('message', handler);
};

const isSettled = (poc: any) => Boolean(Number(poc?.is_sold)) || ['sold', 'won', 'lost'].includes(poc?.status);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const normalize = (poc: any, cfg: TRunConfig) => ({
    ...poc,
    buy_price: Number(poc.buy_price),
    sell_price: poc.sell_price !== undefined ? Number(poc.sell_price) : poc.sell_price,
    profit: poc.profit !== undefined ? Number(poc.profit) : poc.profit,
    underlying: poc.underlying || poc.underlying_symbol || cfg.symbol,
    display_name: poc.display_name || cfg.displayName,
    currency: poc.currency || cfg.currency,
});

// Resolves with the final contract, or null if no result arrives in time
const waitForResult = (api: any, contractId: string | number, cfg: TRunConfig, onContract: (poc: any) => void) =>
    new Promise<any>(resolve => {
        const target = String(contractId);
        let subId: string | null = null;
        let done = false;
        const finish = (poc: any) => {
            if (done) return;
            done = true;
            stop();
            clearTimeout(timer);
            if (subId) call(() => api.send({ forget: subId }));
            resolve(poc);
        };
        const stop = listen(api, data => {
            if (done || data?.msg_type !== 'proposal_open_contract') return;
            const poc = data.proposal_open_contract;
            if (String(poc?.contract_id) !== target) return;
            if (!subId && data?.subscription?.id) subId = data.subscription.id;
            onContract(normalize(poc, cfg));
            if (isSettled(poc)) finish(poc);
        });
        const timer = setTimeout(() => finish(null), 90000);
        call(() => api.send({ proposal_open_contract: 1, contract_id: contractId, subscribe: 1 })).then(res => {
            if (res?.subscription?.id) subId = res.subscription.id;
            if (done && subId) call(() => api.send({ forget: subId }));
        });
    });

const buyLeg = async (
    api: any,
    leg: TLeg,
    stake: number,
    cfg: TRunConfig,
    onContract: (poc: any) => void
): Promise<{ profit: number } | { error: string }> => {
    const parameters: Record<string, any> = {
        amount: stake,
        basis: 'stake',
        contract_type: leg.type,
        currency: cfg.currency,
        duration: cfg.ticks,
        duration_unit: 't',
        underlying_symbol: cfg.symbol, // new API name
        ...(leg.barrier !== undefined ? { barrier: String(leg.barrier) } : {}),
    };
    let res = await call(() => api.send({ buy: '1', price: stake, parameters }));
    // Connection still on the legacy API: it expects `symbol` instead of `underlying_symbol`
    if (res.error && /symbol/i.test(String(res.error.message || ''))) {
        const { underlying_symbol, ...rest } = parameters;
        res = await call(() => api.send({ buy: '1', price: stake, parameters: { ...rest, symbol: underlying_symbol } }));
    }
    if (res.error || !res.buy?.contract_id) return { error: res.error?.message || 'Purchase failed' };

    onContract({
        contract_id: res.buy.contract_id,
        transaction_ids: { buy: res.buy.transaction_id },
        buy_price: Number(res.buy.buy_price),
        currency: cfg.currency,
        contract_type: leg.type,
        underlying: cfg.symbol,
        display_name: cfg.displayName,
        date_start: res.buy.start_time || Math.floor(Date.now() / 1000),
        status: 'open',
    });

    const poc = await waitForResult(api, res.buy.contract_id, cfg, onContract);
    if (!poc) return { error: 'Result not received in time - check your statement' };
    const profit = Number(poc.profit ?? Number(poc.sell_price || 0) - Number(poc.buy_price || 0));
    return { profit: Number.isFinite(profit) ? profit : 0 };
};

const pickLegs = (bot: TBot, round: number, lastLost: boolean): TLeg[] => {
    if (bot.mode === 'pair') return bot.legs;
    if (bot.mode === 'alternate') return [bot.legs[round % bot.legs.length]];
    if (bot.mode === 'recovery') return [lastLost ? bot.legs[1] : bot.legs[0]];
    return [bot.legs[0]];
};

/* ---------------- engine ---------------- */

// NORMAL speed: runs rounds until stopped, take profit or stop loss. Each round waits for its
// contracts to settle, so the martingale step always uses the real result of the previous round.
const startNormal = (api: any, bot: TBot, cfg: TRunConfig, ev: TRunEvents) => {
    let stopped = false;

    (async () => {
        let step = 0;
        let round = 0;
        let lastLost = false;
        let profit = 0;
        let wins = 0;
        let losses = 0;
        let reason = 'Stopped';

        while (!stopped) {
            if (cfg.takeProfit > 0 && profit >= cfg.takeProfit) {
                reason = `Take profit reached: +${profit.toFixed(2)} ${cfg.currency}`;
                break;
            }
            if (cfg.stopLoss > 0 && profit <= -cfg.stopLoss) {
                reason = `Stop loss reached: ${profit.toFixed(2)} ${cfg.currency}`;
                break;
            }

            const legs = pickLegs(bot, round, lastLost);
            const stake = Math.max(0.35, Math.round(cfg.stake * Math.pow(cfg.martingale, step) * 100) / 100);
            ev.onStats({ rounds: round, wins, losses, profit, stake });

            const results = await Promise.all(legs.map(leg => buyLeg(api, leg, stake, cfg, ev.onContract)));
            const failed = results.find((r): r is { error: string } => 'error' in r);
            const roundProfit = results.reduce((sum, r) => sum + ('profit' in r ? r.profit : 0), 0);
            const bought = results.some(r => 'profit' in r);

            if (bought) {
                round += 1;
                profit += roundProfit;
                lastLost = roundProfit < 0;
                if (lastLost) losses += 1;
                else wins += 1;
                // After a loss raise the stake; after max steps (or a win) go back to the base stake
                step = lastLost && step < cfg.maxSteps ? step + 1 : 0;
                ev.onRound({ round, legs: legs.map(legLabel).join(' + '), stake, profit: roundProfit, note: failed?.error });
            }
            ev.onStats({
                rounds: round,
                wins,
                losses,
                profit,
                stake: Math.max(0.35, Math.round(cfg.stake * Math.pow(cfg.martingale, step) * 100) / 100),
            });

            if (failed) {
                reason = `Stopped: ${failed.error}`;
                break;
            }
            await sleep(400);
        }
        ev.onEnd(reason);
    })();

    return {
        stop: () => {
            stopped = true;
        },
    };
};

const MAX_OPEN_ROUNDS = 3;
const stakeFor = (cfg: TRunConfig, step: number) =>
    Math.max(0.35, Math.round(cfg.stake * Math.pow(cfg.martingale, step) * 100) / 100);

// FAST speed: starts a new round on every tick without waiting for the previous result
// (up to 3 rounds open at once). Martingale and switch-on-loss use the latest settled result.
const startFast = (api: any, bot: TBot, cfg: TRunConfig, ev: TRunEvents) => {
    let stopped = false;
    let ended = false;
    let open = 0;
    let step = 0;
    let round = 0;
    let lastLost = false;
    let profit = 0;
    let wins = 0;
    let losses = 0;
    let placed = 0;
    let tickSubId: string | null = null;

    const stats = () => ev.onStats({ rounds: round, wins, losses, profit, stake: stakeFor(cfg, step) });

    const limitReason = () => {
        if (cfg.takeProfit > 0 && profit >= cfg.takeProfit) return `Take profit reached: +${profit.toFixed(2)} ${cfg.currency}`;
        if (cfg.stopLoss > 0 && profit <= -cfg.stopLoss) return `Stop loss reached: ${profit.toFixed(2)} ${cfg.currency}`;
        return '';
    };

    const end = (reason: string) => {
        if (ended) return;
        ended = true;
        stopped = true;
        unlisten();
        if (tickSubId) call(() => api.send({ forget: tickSubId }));
        // Let rounds that are already open finish before reporting the end
        const wait = () => (open > 0 ? setTimeout(wait, 300) : ev.onEnd(reason));
        wait();
    };

    const runRound = async () => {
        if (stopped || open >= MAX_OPEN_ROUNDS) return;
        const limit = limitReason();
        if (limit) return end(limit);

        const legs = pickLegs(bot, placed, lastLost);
        const stake = stakeFor(cfg, step);
        placed += 1;
        open += 1;
        const results = await Promise.all(legs.map(leg => buyLeg(api, leg, stake, cfg, ev.onContract)));
        open -= 1;

        const failed = results.find((r): r is { error: string } => 'error' in r);
        const roundProfit = results.reduce((sum, r) => sum + ('profit' in r ? r.profit : 0), 0);
        if (results.some(r => 'profit' in r)) {
            round += 1;
            profit += roundProfit;
            lastLost = roundProfit < 0;
            if (lastLost) losses += 1;
            else wins += 1;
            step = lastLost && step < cfg.maxSteps ? step + 1 : 0;
            ev.onRound({ round, legs: legs.map(legLabel).join(' + '), stake, profit: roundProfit, note: failed?.error });
        }
        stats();
        if (failed) return end(`Stopped: ${failed.error}`);
        const after = limitReason();
        if (after) end(after);
    };

    const unlisten = listen(api, data => {
        if (stopped || data?.msg_type !== 'tick' || data.tick?.symbol !== cfg.symbol) return;
        runRound();
    });

    stats();
    call(() => api.send({ ticks: cfg.symbol, subscribe: 1 })).then(res => {
        if (res?.error) return end(`Stopped: ${res.error.message || 'could not get ticks'}`);
        tickSubId = res?.subscription?.id || null;
        if (stopped && tickSubId) call(() => api.send({ forget: tickSubId }));
    });

    return { stop: () => end('Stopped') };
};

export const startBot = (api: any, bot: TBot, cfg: TRunConfig, ev: TRunEvents, speed: TSpeed = 'normal') =>
    speed === 'fast' ? startFast(api, bot, cfg, ev) : startNormal(api, bot, cfg, ev);