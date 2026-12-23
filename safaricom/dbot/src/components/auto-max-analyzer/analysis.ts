import { getLastDigit, getPipDecimals, parseFiniteNumber } from '@/components/ai-scanner/scoring';
import { displayNameOf, getPublicApi, symbolOf } from '@/pages/chart/deriv-public-api';

export type TBarrier = 2 | 4;
export type TSignal = 'STRONG' | 'GOOD' | 'NEUTRAL' | 'AVOID';

export type TBarrierStats = {
    barrier: TBarrier;
    /** Share of all analysed ticks whose last digit is above the barrier */
    pctAll: number;
    /** Same share over the most recent ticks only */
    pctRecent: number;
    /** Ticks since the last digit above the barrier (0 = the latest tick won) */
    lossStreak: number;
    /** Blended edge over fair odds: 60% all ticks, 40% recent ticks (0.01 = 1 percentage point) */
    edge: number;
    score: number;
    signal: TSignal;
};

export type TMarketAnalysis = {
    symbol: string;
    name: string;
    ticks: number;
    lastDigit: number | null;
    over2: TBarrierStats;
    over4: TBarrierStats;
    /** Ranking for Auto Max, which trades Over 2 and recovers with Over 4 */
    combinedScore: number;
};

export const RECENT_WINDOW = 100;

// With evenly distributed digits, Over 2 wins 7/10 of the time and Over 4 wins 5/10
export const BASELINE: Record<TBarrier, number> = { 2: 0.7, 4: 0.5 };

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

const share = (digits: number[], barrier: number) =>
    digits.length ? digits.filter(d => d > barrier).length / digits.length : 0;

export const analyseBarrier = (digits: number[], barrier: TBarrier): TBarrierStats => {
    const base = BASELINE[barrier];
    const pctAll = share(digits, barrier);
    const pctRecent = share(digits.slice(-RECENT_WINDOW), barrier);

    let lossStreak = 0;
    for (let i = digits.length - 1; i >= 0 && digits[i] <= barrier; i -= 1) lossStreak += 1;

    const edgeAll = pctAll - base;
    const edgeRecent = pctRecent - base;
    const edge = 0.6 * edgeAll + 0.4 * edgeRecent;
    // 50 = exactly at baseline; every point of edge above it adds 10 points of score
    const score = clamp(50 + 1000 * edge, 0, 100);

    let signal: TSignal = 'NEUTRAL';
    if (edgeAll >= 0.02 && edgeRecent >= 0.03) signal = 'STRONG';
    else if (edgeAll >= 0 && edgeRecent >= 0) signal = 'GOOD';
    else if (edgeAll <= -0.02 && edgeRecent <= -0.02) signal = 'AVOID';

    return { barrier, pctAll, pctRecent, lossStreak, edge, score, signal };
};

const toDigits = (response: any): number[] => {
    const prices = ((response?.history?.prices ?? []) as unknown[])
        .map(parseFiniteNumber)
        .filter((p): p is number => p !== null);
    if (!prices.length) return [];

    // Prices arrive as numbers, so trailing zeros are lost; prefer the pip_size the server reports
    const pip = Number(response?.pip_size);
    const decimals =
        Number.isFinite(pip) && pip > 0
            ? pip >= 1
                ? Math.round(pip)
                : Math.round(-Math.log10(pip))
            : Math.max(...prices.slice(-50).map(getPipDecimals));

    return prices.map(p => getLastDigit(p, decimals)).filter((d): d is number => d !== null);
};

/** Analyses every volatility (random index) market for Over 2 and Over 4, best for Auto Max first. */
export const analyseVolatilities = async (
    tickCount: number,
    onProgress?: (done: number, total: number) => void
): Promise<TMarketAnalysis[]> => {
    const api = getPublicApi();
    const symbolsResponse: any = await api.send({ active_symbols: 'brief' });
    const markets = ((symbolsResponse?.active_symbols ?? []) as any[])
        .filter(s => s?.submarket === 'random_index')
        .map(s => ({ symbol: symbolOf(s), name: displayNameOf(s) }))
        .filter(m => m.symbol);

    if (!markets.length) throw new Error('No volatility markets are available right now.');

    let done = 0;
    onProgress?.(0, markets.length);

    const settled = await Promise.allSettled(
        markets.map(async market => {
            try {
                const response = await api.send({
                    ticks_history: market.symbol,
                    count: tickCount,
                    end: 'latest',
                    style: 'ticks',
                });
                const digits = toDigits(response);
                if (digits.length < RECENT_WINDOW) throw new Error('Not enough ticks');

                const over2 = analyseBarrier(digits, 2);
                const over4 = analyseBarrier(digits, 4);
                return {
                    ...market,
                    ticks: digits.length,
                    lastDigit: digits[digits.length - 1] ?? null,
                    over2,
                    over4,
                    combinedScore: 0.6 * over2.score + 0.4 * over4.score,
                } as TMarketAnalysis;
            } finally {
                done += 1;
                onProgress?.(done, markets.length);
            }
        })
    );

    const results = settled
        .filter((r): r is PromiseFulfilledResult<TMarketAnalysis> => r.status === 'fulfilled')
        .map(r => r.value);
    if (!results.length) throw new Error('Could not load tick history. Please try again.');

    return results.sort((a, b) => b.combinedScore - a.combinedScore);
};

/** Auto Max should trade now when Over 2 is at least 70% and Over 4 at least 50% at the same time */
export const TRADE_NOW_TARGET: Record<TBarrier, number> = { 2: 0.7, 4: 0.5 };

export type TDualStatus = 'TRADE NOW' | 'WATCH' | 'WAIT';

export type TDualRow = {
    market: TMarketAnalysis;
    status: TDualStatus;
    /** Distance above (+) or below (-) each target, 0.01 = 1 percentage point */
    over2Margin: number;
    over4Margin: number;
};

const STATUS_ORDER: Record<TDualStatus, number> = { 'TRADE NOW': 0, WATCH: 1, WAIT: 2 };

/**
 * True when the share of digits above the barrier reaches its trade-now minimum.
 * Compared at the 0.1% precision the popup displays, so a bar showing 70.0% meets a 70% minimum.
 */
export const meetsTarget = (stats: TBarrierStats) =>
    Math.round(stats.pctAll * 1000) >= Math.round(TRADE_NOW_TARGET[stats.barrier] * 1000);

/**
 * Dual edge ranking, best to lowest: markets meeting both targets (TRADE NOW) first, then one target (WATCH),
 * then neither (WAIT). Within each group, the market furthest above both targets combined comes first.
 */
export const rankByDualEdge = (results: TMarketAnalysis[]): TDualRow[] =>
    results
        .map(market => {
            const passed = Number(meetsTarget(market.over2)) + Number(meetsTarget(market.over4));
            const status: TDualStatus = passed === 2 ? 'TRADE NOW' : passed === 1 ? 'WATCH' : 'WAIT';
            return {
                market,
                status,
                over2Margin: market.over2.pctAll - TRADE_NOW_TARGET[2],
                over4Margin: market.over4.pctAll - TRADE_NOW_TARGET[4],
            };
        })
        .sort(
            (a, b) =>
                STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
                b.over2Margin + b.over4Margin - (a.over2Margin + a.over4Margin) ||
                b.market.combinedScore - a.market.combinedScore
        );

export const bestFor = (results: TMarketAnalysis[], key: 'over2' | 'over4') =>
    results.reduce<TMarketAnalysis | null>((best, r) => (!best || r[key].score > best[key].score ? r : best), null);
