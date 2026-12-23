import type { TProfile } from './constants';

export type TEntryParams = {
    stake: number;
    martingale: number;
    numberOfWins: number;
    stopLoss: number;
    useMartingale: boolean;
};

export type TScanSignal = {
    symbol: string;
    marketName: string;
    profile: TProfile;
    entryPointDigit: number;
    winRate: number;
    sampleSize: number;
    qualityScore: number;
    confidenceScore: number;
    recentWinRate: number;
    validationWinRate: number;
    recentSampleSize: number;
};

export type TStopReason = 'idle' | 'running' | 'session' | 'stoploss' | 'manual';

