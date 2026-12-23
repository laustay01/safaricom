/**
 * Special ROT display account.
 *
 * ROT_balance = DOT_balance − subtract        (ΔROT = ΔDOT)
 * demo 10,000 → ROT 2,000  |  demo +1 → ROT +1
 *
 * Rules:
 *  - Normal Deriv accounts are NEVER rewritten.
 *  - Only the configured ROT id is rewritten / injected.
 *  - Only when this session actually has the linked DOT balance.
 *  - Displaying ROT as "real" requires a real trade account to route orders to.
 */

import { IS_EMBEDDED } from '../embed/embedded';

/*
 * Embedded in elitetrader (same origin), this whole module is inert: no special
 * accounts, and it never reads, writes or clears the show-as / trade-routing
 * keys, which elitetrader's own pages also use.
 */

/* ------------------------------------------------------------------ */
/* Storage keys                                                        */
/* ------------------------------------------------------------------ */

export const SHOW_AS_ROT_KEY = 'show_as_rot';
export const LEGACY_SHOW_AS_CR_KEY = 'show_as_cr';
export const SPECIAL_ROT_UI_OUTCOMES_KEY = 'special_rot_ui_outcomes';
export const SPECIAL_ROT_TRADE_ACCOUNT_KEY = 'special_rot_trade_account_id';

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

export interface SpecialAccountConfig {
    /** ROT account shown in the UI as real */
    loginid: string;
    /** Amount subtracted from DOT demo balance to derive ROT display balance */
    subtract: number;
    /** DOT demo account used only to derive the ROT display balance */
    demoAccountId: string;
    description?: string;
}

const CONFIGURED_SPECIAL_ROT_ACCOUNTS: SpecialAccountConfig[] = [
    {
        loginid: 'ROT90673664',
        subtract: 8000,
        demoAccountId: 'DOT91739151',
        description: 'Special ROT — display balance is DOT91739151 minus 8000',
    },
];

export const SPECIAL_ROT_ACCOUNTS: SpecialAccountConfig[] = IS_EMBEDDED ? [] : CONFIGURED_SPECIAL_ROT_ACCOUNTS;

export const CONFIGURED_ROT_LOGINID = CONFIGURED_SPECIAL_ROT_ACCOUNTS[0].loginid;
export const CONFIGURED_DOT_LOGINID = CONFIGURED_SPECIAL_ROT_ACCOUNTS[0].demoAccountId;

/** @deprecated Use SPECIAL_ROT_ACCOUNTS */
export const SPECIAL_CR_ACCOUNTS = SPECIAL_ROT_ACCOUNTS;

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface AccountLike {
    loginid: string;
    balance?: number | string;
    currency?: string;
    is_virtual?: number | boolean;
    account_type?: string;
    [key: string]: unknown;
}

type TAccountsBalanceMap = Record<string, { balance?: number | string } | number | string> | undefined;
type TAnyAccounts = TAccountsBalanceMap | AccountLike[] | undefined;

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

const normalizeId = (value?: string | null): string =>
    String(value || '').trim().toUpperCase();

export function isDemoAccountId(loginid: string): boolean {
    const id = normalizeId(loginid);
    if (!id) return false;
    return /^(DOT|VRTC|VRW|VRT|DEM)/.test(id);
}

export function getSpecialAccountConfig(loginid: string): SpecialAccountConfig | undefined {
    const id = normalizeId(loginid);
    if (!id) return undefined;
    return SPECIAL_ROT_ACCOUNTS.find(
        acc => acc.loginid === id || acc.demoAccountId === id,
    );
}

/** True for the ROT id or its linked DOT demo id. */
export function isSpecialROTAccount(loginid: string): boolean {
    return !!getSpecialAccountConfig(loginid);
}

/** True only for the ROT id that is shown in the UI as real. */
export function isSpecialROTDisplayAccount(loginid: string): boolean {
    const id = normalizeId(loginid);
    if (!id) return false;
    return SPECIAL_ROT_ACCOUNTS.some(acc => acc.loginid === id);
}

/** @deprecated use isSpecialROTDisplayAccount */
export const isSpecialCRAccount = isSpecialROTDisplayAccount;

export const getSubtractAmount = (loginid: string): number =>
    getSpecialAccountConfig(loginid)?.subtract ?? 0;

export const getSpecialROTDisplayId = (loginid: string): string | null =>
    getSpecialAccountConfig(loginid)?.loginid ?? null;

export const getDemoAccountIdForSpecialROT = (loginid: string): string | null =>
    getSpecialAccountConfig(loginid)?.demoAccountId ?? null;

/** @deprecated use getDemoAccountIdForSpecialROT */
export const getDemoAccountIdForSpecialCR = getDemoAccountIdForSpecialROT;

/* ------------------------------------------------------------------ */
/* Balance derivation                                                  */
/* ------------------------------------------------------------------ */

/** Never below zero, never NaN. */
export const clampSpecialCRBalance = (rawBalance: number): number => {
    const n = Number(rawBalance);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, n);
};

/** ROT balance from demo: demo − subtract, floored at 0. */
export const calculateSpecialCRBalance = (demoBalance: number, subtract: number): number =>
    clampSpecialCRBalance(Number(demoBalance) - Number(subtract));

/** Reads a balance out of either a map or an array of accounts. */
const findBalance = (accounts: TAnyAccounts, loginid: string): number | undefined => {
    if (!accounts) return undefined;
    const key = normalizeId(loginid);
    if (!key) return undefined;

    if (Array.isArray(accounts)) {
        const acc = accounts.find(a => normalizeId(a.loginid) === key);
        if (!acc) return undefined;
        const n = Number(acc.balance);
        return Number.isFinite(n) ? n : undefined;
    }

    const record = accounts as Record<string, unknown>;
    const direct = record[key] ?? record[loginid];
    const entry = direct !== undefined
        ? direct
        : Object.entries(record).find(([k]) => normalizeId(k) === key)?.[1];

    if (entry === undefined || entry === null) return undefined;

    const raw = typeof entry === 'object' && entry !== null && 'balance' in (entry as object)
        ? (entry as { balance?: unknown }).balance
        : entry;

    const n = Number(raw);
    return Number.isFinite(n) ? n : undefined;
};

/**
 * Tradable balance shown on the special ROT account.
 * Uses live demo − subtract whenever the linked DOT balance is present.
 */
export const getSpecialCRDisplayBalance = (rotLoginId: string, accounts?: TAnyAccounts): number => {
    const config = getSpecialAccountConfig(rotLoginId);
    if (!config || !isSpecialROTDisplayAccount(rotLoginId)) return 0;

    const demoBal = findBalance(accounts, config.demoAccountId);
    if (demoBal !== undefined) {
        return calculateSpecialCRBalance(demoBal, config.subtract);
    }

    const stored = findBalance(accounts, config.loginid);
    if (stored !== undefined) {
        return clampSpecialCRBalance(stored);
    }

    return 0;
};

/** Convenience: effective balance for any loginid (ROT derived, others raw). */
export const getEffectiveBalance = (loginid: string, accounts?: TAnyAccounts): number => {
    const id = normalizeId(loginid);
    if (isSpecialROTDisplayAccount(id)) return getSpecialCRDisplayBalance(id, accounts);
    return clampSpecialCRBalance(findBalance(accounts, id) ?? 0);
};

/** True when this session actually carries the linked DOT balance. */
export const hasLinkedDotBalance = (
    accounts: TAnyAccounts,
    config: SpecialAccountConfig | undefined = SPECIAL_ROT_ACCOUNTS[0],
): boolean => !!config && findBalance(accounts, config.demoAccountId) !== undefined;

/* ------------------------------------------------------------------ */
/* "Show as ROT" persistence                                           */
/* ------------------------------------------------------------------ */

export const getShowAsDisplayAccount = (): string | null => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return null;

    const stored = normalizeId(
        localStorage.getItem(SHOW_AS_ROT_KEY) ||
        localStorage.getItem(LEGACY_SHOW_AS_CR_KEY) ||
        '',
    );
    if (!stored) return null;

    if (!isSpecialROTDisplayAccount(stored)) {
        clearShowAsDisplayAccount();
        return null;
    }

    return stored;
};

export const setShowAsDisplayAccount = (loginid: string): void => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return;
    const id = normalizeId(loginid);
    if (!isSpecialROTDisplayAccount(id)) return;
    localStorage.setItem(SHOW_AS_ROT_KEY, id);
    localStorage.setItem(LEGACY_SHOW_AS_CR_KEY, id);
};

export const clearShowAsDisplayAccount = (): void => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return;
    localStorage.removeItem(SHOW_AS_ROT_KEY);
    localStorage.removeItem(LEGACY_SHOW_AS_CR_KEY);
};

/* ------------------------------------------------------------------ */
/* Trade-account routing                                               */
/* ------------------------------------------------------------------ */

export const getSpecialRotTradeAccountId = (): string | null => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return null;
    const accountId = normalizeId(localStorage.getItem(SPECIAL_ROT_TRADE_ACCOUNT_KEY));
    if (!accountId) return null;
    if (isDemoAccountId(accountId)) return null;
    if (isSpecialROTDisplayAccount(accountId)) return null;
    return accountId;
};

export const setSpecialRotTradeAccountId = (loginid: string): void => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return;
    const accountId = normalizeId(loginid);
    if (!accountId || isDemoAccountId(accountId) || isSpecialROTDisplayAccount(accountId)) return;
    localStorage.setItem(SPECIAL_ROT_TRADE_ACCOUNT_KEY, accountId);
};

export const clearSpecialRotTradeAccountId = (): void => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return;
    localStorage.removeItem(SPECIAL_ROT_TRADE_ACCOUNT_KEY);
};

/** One-call enable: pick the real account to trade on + switch the UI to ROT. */
export const enableSpecialRotDisplay = (tradeAccountId: string): boolean => {
    const id = normalizeId(tradeAccountId);
    if (!id || isDemoAccountId(id) || isSpecialROTDisplayAccount(id)) return false;
    setSpecialRotTradeAccountId(id);
    setShowAsDisplayAccount(CONFIGURED_ROT_LOGINID);
    return true;
};

/** Full off-switch. */
export const disableSpecialRotDisplay = (): void => {
    clearShowAsDisplayAccount();
    clearSpecialRotTradeAccountId();
};

/* ------------------------------------------------------------------ */
/* Login-id resolution (the part that makes it actually work)          */
/* ------------------------------------------------------------------ */

/**
 * Which loginid the UI should render as "active".
 * Falls back to the real API id whenever the switch cannot be honoured.
 */
export const resolveDisplayLoginId = (
    apiLoginId?: string | null,
    accounts?: TAnyAccounts,
): string => {
    const rotId = getShowAsDisplayAccount();
    if (!rotId) return apiLoginId || '';

    const config = getSpecialAccountConfig(rotId);
    if (!config) return apiLoginId || '';

    // Can't trade ROT without a routing account.
    if (!getSpecialRotTradeAccountId()) return apiLoginId || '';

    // Only when this session actually has the linked DOT balance.
    if (accounts !== undefined && !hasLinkedDotBalance(accounts, config)) {
        return apiLoginId || '';
    }

    return rotId;
};

/** @deprecated use resolveDisplayLoginId */
export const getDisplayLoginId = (apiLoginId?: string | null): string =>
    resolveDisplayLoginId(apiLoginId);

/**
 * Which loginid to send to the API / websocket for orders.
 * ROT → configured real account. Everything else → unchanged.
 * Returns '' when ROT is displayed but no routing account is configured.
 */
export const resolveApiLoginId = (displayLoginId?: string | null): string => {
    const id = normalizeId(displayLoginId);
    if (!id || !isSpecialROTDisplayAccount(id)) return displayLoginId || '';
    return getSpecialRotTradeAccountId() || '';
};

/** @deprecated use resolveApiLoginId */
export const getApiTradingAccountId = (): string | null => {
    if (!getShowAsDisplayAccount()) return null;
    return getSpecialRotTradeAccountId();
};

/** True when the UI may safely show ROT as a real, tradable account. */
export const canShowSpecialRot = (accounts?: TAnyAccounts): boolean => {
    const rotId = getShowAsDisplayAccount();
    if (!rotId) return false;
    if (!getSpecialRotTradeAccountId()) return false;
    const config = getSpecialAccountConfig(rotId);
    if (!config) return false;
    if (accounts !== undefined && !hasLinkedDotBalance(accounts, config)) return false;
    return true;
};

/* ------------------------------------------------------------------ */
/* Accounts list transformation                                        */
/* ------------------------------------------------------------------ */

/**
 * Returns the account list the UI should render.
 *
 *  - Linked DOT demo balance present  → ROT entry gets `balance = DOT − subtract`
 *    (injected if the backend never returned it).
 *  - Linked DOT balance absent        → list returned untouched.
 *  - All other accounts are copied by reference, never mutated.
 */
export function applySpecialRotToAccounts<T extends AccountLike>(accounts: T[]): T[] {
    if (!Array.isArray(accounts) || accounts.length === 0) return accounts;

    let result: T[] = accounts;

    for (const config of SPECIAL_ROT_ACCOUNTS) {
        const dot = accounts.find(a => normalizeId(a.loginid) === config.demoAccountId);
        if (!dot) continue;

        const dotBalance = Number(dot.balance);
        if (!Number.isFinite(dotBalance)) continue;

        const derived = calculateSpecialCRBalance(dotBalance, config.subtract);

        const rotIndex = result.findIndex(
            a => normalizeId(a.loginid) === config.loginid,
        );

        if (rotIndex >= 0) {
            result = result.map((acc, i) =>
                i === rotIndex
                    ? { ...acc, balance: derived, display_balance: derived }
                    : acc,
            );
        } else {
            const injected: T = {
                ...dot,
                loginid: config.loginid,
                balance: derived,
                display_balance: derived,
                is_virtual: 0,
                account_type: 'real',
            } as T;
            result = [...result, injected];
        }
    }

    return result;
}

/** Alias with a friendlier name for call sites. */
export const getDisplayAccounts = applySpecialRotToAccounts;

/* ------------------------------------------------------------------ */
/* Optional: UI outcome persistence                                    */
/* ------------------------------------------------------------------ */

export const getSpecialRotUiOutcomes = (): Record<string, unknown> => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return {};
    try {
        return JSON.parse(localStorage.getItem(SPECIAL_ROT_UI_OUTCOMES_KEY) || '{}');
    } catch {
        return {};
    }
};

export const setSpecialRotUiOutcomes = (outcomes: Record<string, unknown>): void => {
    if (typeof window === 'undefined' || IS_EMBEDDED) return;
    localStorage.setItem(SPECIAL_ROT_UI_OUTCOMES_KEY, JSON.stringify(outcomes ?? {}));
};