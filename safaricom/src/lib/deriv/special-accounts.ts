/**
 * ROT/DOT display routing — ROT shares the DOT demo balance with a fixed offset.
 * Formula: ROT_balance = DOT_balance - subtract
 * Example: demo 8,000 → ROT 2,000 (subtract 6,000); demo 7,000 → ROT 1,000
 *
 * The DOT account is the REAL account used for API trading. The ROT id and the
 * offset balance are a DISPLAY-ONLY transform shown in the UI as a "real"
 * account. No trading/order logic is changed — only what the header renders.
 *
 * Scoped to exactly one pair: ROT92428707 (display) ⇄ DOT93978287 (API trading).
 */

export const SHOW_AS_ROT_KEY = "show_as_rot";

export interface SpecialAccountConfig {
  /** ROT account shown in the UI as real */
  loginid: string;
  /** Amount subtracted from DOT demo balance to derive ROT display balance */
  subtract: number;
  /** DOT demo account used for API trading */
  demoAccountId: string;
  description?: string;
}

export const SPECIAL_ROT_ACCOUNTS: SpecialAccountConfig[] = [
  {
    loginid: "ROT91004177",
    subtract: 8000,
    demoAccountId: "DOT92160957",
    description:
      "Main ROT account - shares balance with DOT demo account (demo - 8000, so 10000 demo → 2000 ROT)",
  },
];

export const CONFIGURED_ROT_LOGINID = SPECIAL_ROT_ACCOUNTS[0].loginid;
export const CONFIGURED_DOT_LOGINID = SPECIAL_ROT_ACCOUNTS[0].demoAccountId;

/** @deprecated Use SPECIAL_ROT_ACCOUNTS */
export const SPECIAL_CR_ACCOUNTS = SPECIAL_ROT_ACCOUNTS;

const norm = (v?: string | null) => (v ?? "").trim();

export const getSpecialAccountConfig = (
  loginid?: string | null,
): SpecialAccountConfig | undefined => {
  const id = norm(loginid);
  if (!id) return undefined;
  return SPECIAL_ROT_ACCOUNTS.find(
    (acc) => norm(acc.loginid) === id || norm(acc.demoAccountId) === id,
  );
};

export const isSpecialROTAccount = (loginid?: string | null): boolean => {
  return !!getSpecialAccountConfig(loginid);
};

export const isSpecialROTDisplayAccount = (loginid?: string | null): boolean => {
  const id = norm(loginid);
  if (!id) return false;
  return SPECIAL_ROT_ACCOUNTS.some((acc) => norm(acc.loginid) === id);
};

export const getSubtractAmount = (loginid?: string | null): number => {
  return getSpecialAccountConfig(loginid)?.subtract ?? 0;
};

export const getSpecialROTDisplayId = (
  loginid?: string | null,
): string | null => {
  return getSpecialAccountConfig(loginid)?.loginid ?? null;
};

export const getDemoAccountIdForSpecialROT = (
  loginid?: string | null,
): string | null => {
  return getSpecialAccountConfig(loginid)?.demoAccountId ?? null;
};

export const getAllDemoAccountIdsForSpecialROT = (): string[] => {
  return SPECIAL_ROT_ACCOUNTS.map((acc) => acc.demoAccountId);
};

export const getShowAsDisplayAccount = (): string | null => {
  if (typeof window === "undefined") return null;
  const stored =
    localStorage.getItem(SHOW_AS_ROT_KEY) ||
    localStorage.getItem("show_as_cr") ||
    null;
  if (!stored) return null;
  if (!isSpecialROTDisplayAccount(stored)) {
    localStorage.removeItem(SHOW_AS_ROT_KEY);
    localStorage.removeItem("show_as_cr");
    return null;
  }
  return stored;
};

export const setShowAsDisplayAccount = (loginid: string): void => {
  if (typeof window === "undefined") return;
  if (!isSpecialROTDisplayAccount(loginid)) return;
  localStorage.setItem(SHOW_AS_ROT_KEY, loginid);
  localStorage.removeItem("show_as_cr");
};

export const clearShowAsDisplayAccount = (): void => {
  if (typeof window === "undefined") return;
  localStorage.removeItem(SHOW_AS_ROT_KEY);
  localStorage.removeItem("show_as_cr");
};

export const getDisplayLoginId = (apiLoginId?: string | null): string => {
  return getShowAsDisplayAccount() || norm(apiLoginId);
};

export const getApiTradingAccountId = (): string | null => {
  const showAsRot = getShowAsDisplayAccount();
  if (!showAsRot) return null;
  return getDemoAccountIdForSpecialROT(showAsRot);
};

/**
 * Display transform for the header / account dropdown. Given the real API
 * account id and its raw balance, return what the UI should render. For the
 * special DOT demo account it returns the ROT id, a "Real" flag, and the
 * offset balance. For every other account it returns the values unchanged.
 */
export interface DisplayAccount {
  loginid: string;
  balance: number;
  is_virtual: boolean;
  isSpecial: boolean;
}

export const getDisplayAccount = (
  apiLoginId?: string | null,
  rawBalance?: number | null,
  fallbackIsVirtual = false,
): DisplayAccount => {
  const config = getSpecialAccountConfig(apiLoginId);
  const balance = Number(rawBalance ?? 0);
  if (config) {
    return {
      loginid: config.loginid,
      // Never present a negative balance on the special ROT face.
      balance: Math.max(0, balance - config.subtract),
      is_virtual: false, // shown as the ROT "Real" account (e.g. 10000 → 300)
      isSpecial: true,
    };
  }
  return {
    loginid: norm(apiLoginId),
    balance,
    is_virtual: fallbackIsVirtual,
    isSpecial: false,
  };
};

/** @deprecated Use isSpecialROTAccount */
export const isSpecialCRAccount = isSpecialROTAccount;
/** @deprecated Use getDemoAccountIdForSpecialROT */
export const getDemoAccountIdForSpecialCR = getDemoAccountIdForSpecialROT;
