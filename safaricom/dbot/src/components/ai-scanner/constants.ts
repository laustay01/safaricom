import { DBOT_TABS } from '@/constants/bot-contents';

export const ENTRY_TEMPLATE_FILE = 'AI SIGNAL SCANNER.xml';

export const DEFAULT_ENTRY_PARAMS = {
    stake: 0.5,
    martingale: 2,
    numberOfWins: 5,
    stopLoss: 50,
    useMartingale: true,
};

export const HIDDEN_TABS: number[] = [
    // Matches kpnew behavior: hide AI scanner on these tabs (when present).
    // dashboard.active_tab is always a numeric DBOT_TABS index, so string names here would never match.
    DBOT_TABS.TRADINGVIEW,
    DBOT_TABS.DTRADER,
    DBOT_TABS.BULK_TRADER,
    DBOT_TABS.AVIATOR,
    DBOT_TABS.SIGNALS_SCANNER,
    DBOT_TABS.COMPETITION,
    DBOT_TABS.PRO_SCANNER,
    DBOT_TABS.LIVE_STREAM,
];

type TContractType = 'DIGITOVER' | 'DIGITUNDER';

export type TProfile = {
    label: string;
    contractType: TContractType;
    initialPrediction: number;
    recoveryPrediction: number;
};

export const PROFILES: TProfile[] = [
    { label: 'Over 1 Recovery Over 4', contractType: 'DIGITOVER', initialPrediction: 1, recoveryPrediction: 4 },
    { label: 'Over 2 Recovery Over 4', contractType: 'DIGITOVER', initialPrediction: 2, recoveryPrediction: 4 },
    { label: 'Under 8 Recovery Under 5', contractType: 'DIGITUNDER', initialPrediction: 8, recoveryPrediction: 5 },
    { label: 'Under 7 Recovery Under 5', contractType: 'DIGITUNDER', initialPrediction: 7, recoveryPrediction: 5 },
];

export const SCAN_MODES = [
    { label: 'OV 1 / UN 8', overPred: 1, underPred: 8, modeCode: '01-08' },
    { label: 'OV 2 / UN 7', overPred: 2, underPred: 7, modeCode: '02-07' },
];

