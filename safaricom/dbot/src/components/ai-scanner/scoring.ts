import type { TProfile } from './constants';

export const fmtQuality = (q: number) => `${(100 * q).toFixed(2)}%`;

export const parseFiniteNumber = (value: unknown): number | null => {
    const n = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(n) ? n : null;
};

export const parseNumberInput = (value: string): number | null => {
    if (value.trim() === '') return null;
    return parseFiniteNumber(value);
};

export const getPipDecimals = (price: number): number => {
    const s = price.toString();
    if (s.includes('.')) {
        const decimals = s.split('.')[1]?.length ?? 0;
        return Math.min(Math.max(decimals, 0), 5);
    }
    return 2;
};

export const getLastDigit = (price: number, pipDecimals: number): number | null => {
    const fixed = price.toFixed(pipDecimals);
    const lastChar = fixed[fixed.length - 1];
    const digit = Number(lastChar);
    return Number.isInteger(digit) ? digit : null;
};

const satisfiesDirection = (digit: number, contractType: TProfile['contractType'], prediction: number) => {
    return contractType === 'DIGITOVER' ? digit > prediction : digit < prediction;
};

const wilsonLowerBound = (successes: number, trials: number, z = 1.64): number => {
    if (trials <= 0) return 0;
    const p = successes / trials;
    const z2 = z * z;
    const inner = p * (1 - p) / trials + z2 / (4 * trials * trials);
    const margin = z * Math.sqrt(inner);
    return (p + z2 / (2 * trials) - margin) / (1 + z2 / trials);
};

export const computeQuality = (digits: number[], profile: TProfile, entryDigit: number) => {
    const results: boolean[] = [];

    for (let i = 1; i < digits.length - 1; i += 1) {
        if (digits[i - 1] !== entryDigit) continue;

        if (satisfiesDirection(digits[i], profile.contractType, profile.initialPrediction)) {
            results.push(true);
            continue;
        }

        results.push(satisfiesDirection(digits[i + 1], profile.contractType, profile.recoveryPrediction));
    }

    const sampleSize = results.length;
    const wins = results.reduce((acc, ok) => acc + (ok ? 1 : 0), 0);
    const winRate = sampleSize > 0 ? wins / sampleSize : 0;

    const validationCut = Math.max(1, Math.floor(0.7 * sampleSize));
    const validationSlice = results.slice(0, validationCut);
    const recentSlice = results.slice(validationCut);

    const validationWins = validationSlice.reduce((acc, ok) => acc + (ok ? 1 : 0), 0);
    const validationWinRate = validationSlice.length > 0 ? validationWins / validationSlice.length : 0;

    const recentWins = recentSlice.reduce((acc, ok) => acc + (ok ? 1 : 0), 0);
    const recentWinRateForPenalty = recentSlice.length > 0 ? recentWins / recentSlice.length : validationWinRate;

    const tailSize = Math.min(40, sampleSize);
    const tailSlice = results.slice(Math.max(0, sampleSize - tailSize));
    const tailWins = tailSlice.reduce((acc, ok) => acc + (ok ? 1 : 0), 0);
    const recentTailWinRate = tailSlice.length > 0 ? tailWins / tailSlice.length : 0;

    const confidenceScore = wilsonLowerBound(wins, sampleSize);
    const penalty = 1 - Math.min(1, Math.abs(validationWinRate - recentWinRateForPenalty));
    const g = Math.min(1, Math.log(sampleSize + 1) / Math.log(80));

    const qualityScore = 0.5 * confidenceScore + 0.25 * recentTailWinRate + 0.15 * penalty + 0.1 * g;

    return {
        sampleSize,
        winRate,
        confidenceScore,
        recentWinRate: recentTailWinRate,
        validationWinRate,
        qualityScore,
        recentSampleSize: tailSlice.length,
    };
};

