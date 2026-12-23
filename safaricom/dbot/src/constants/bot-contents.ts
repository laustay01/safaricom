type TTabsTitle = {
    [key: string]: string | number;
};

type TDashboardTabIndex = {
    [key: string]: number;
};

export const tabs_title: TTabsTitle = Object.freeze({
    WORKSPACE: 'Workspace',
    CHART: 'Chart',
});

export const DBOT_TABS: TDashboardTabIndex = Object.freeze({
    DASHBOARD: 0,
    BOT_BUILDER: 1,
    TRADING_BOTS: 2,
    DTRADER: 3,
    SIGNALS_SCANNER: 4,
    PRO_SCANNER: 5,
    DUAL_EDGE: 6,
    AUTO_TRADER: 7,
    MATCHES_TOOL: 8,
    CHART: 9,
    BULK_TRADER: 10,
    AVIATOR: 11,
    ANALYSIS_TOOL: 12,
    COPY_TRADING: 13,
    TRADINGVIEW: 14,
    HYBRID_BOTS: 15,
    COMPETITION: 16,
    LIVE_STREAM: 17,
    SPEEDBOT: 18,
    // Keep TUTORIAL as a non-active sentinel to avoid index mismatches in legacy checks
    TUTORIAL: 999,
    // Bots rendered inside the Hybrid Bots tab
    MATCHES: 15,
    HYPERBOT: 15,
    DIFFBOT: 15,
    // Legacy tabs - kept for backward compatibility but redirect to TRADING_BOTS
    FREE_BOTS: 2,
    DCIRCLES: 2,
    DP_TOOLS: 2,
    // Legacy SMART_TRADER redirects to ANALYSIS_TOOL
    SMART_TRADER: 12,
});

export const MAX_STRATEGIES = 10;

export const TAB_IDS = [
    'id-dbot-dashboard',
    'id-bot-builder',
    'id-trading-bots',
    'id-dtrader',
    'id-signals-scanner',
    'id-pro-scanner',
    'id-dual-edge',
    'id-auto-trader',
    'id-matches',
    'id-charts',
    'id-bulk-trader',
    'id-aviator',
    'id-analysis-tool',
    'id-copy-trading',
    'id-tradingview',
    'id-hybrid-bots',
    'id-competition',
    'id-live-stream',
    'id-speedbot',
];

export const DEBOUNCE_INTERVAL_TIME = 500;