import {
    clampSpecialCRBalance,
    getSpecialAccountConfig,
    getSpecialCRDisplayBalance,
    getShowAsDisplayAccount,
    getSpecialRotTradeAccountId,
    isSpecialROTDisplayAccount,
    SPECIAL_ROT_UI_OUTCOMES_KEY,
} from '@/utils/special-accounts-config';
import { getSpecialRotWinRate } from '@/utils/special-rot-win-rate';

/** @deprecated Kept for back-compat. The live value comes from getSpecialRotWinRate(). */
export const SPECIAL_ROT_UI_WIN_RATE = 0.85;

type TDecidedOutcome = {
    isWin: boolean;
    displayedProfit: number;
    actualProfit: number;
    entrySpot?: string | number;
    exitSpot?: string | number;
};

type TRotUiState = {
    displayBalance?: number;
    wins: number;
    total: number;
    decided: Record<string, TDecidedOutcome>;
    pending: Record<string, number>;
    lastDemoBalance?: number;
    lossSlots?: number[];
    runSlotIndex?: number;
    seedBalance?: number;
    overlay?: number;
};

type TTickStreamItem = {
    tick?: number | string;
    quote?: number | string;
    tick_display_value?: string;
};

type TContractLike = {
    contract_id?: number | string;
    transaction_ids?: { buy?: number | string };
    buy_price?: number | string;
    payout?: number | string;
    bid_price?: number | string;
    sell_price?: number | string;
    profit?: number | string;
    is_sold?: number | boolean;
    is_expired?: number | boolean;
    is_settleable?: number | boolean;
    is_completed?: boolean;
    contract_type?: string;
    barrier?: number | string;
    selected_tick?: number | string;
    shortcode?: string;
    entry_spot?: number | string;
    entry_tick?: number | string;
    exit_spot?: number | string;
    exit_tick?: number | string;
    multiplier?: number | string;
    tick_stream?: TTickStreamItem[];
};

const emptyState = (): TRotUiState => ({
    wins: 0,
    total: 0,
    decided: {},
    pending: {},
});

const roundMoney = (value: number): number => Math.round(Number(value) * 100) / 100;

const isCompletedContract = (contract: TContractLike): boolean => {
    if (contract.is_completed) return true;
    if (Number(contract.is_sold) === 1 || contract.is_sold === true) return true;
    if (Number(contract.is_expired) === 1 || contract.is_expired === true) return true;
    if (Number(contract.is_settleable) === 1 || contract.is_settleable === true) return true;
    return false;
};

const getContractKey = (contract: TContractLike): string | null => {
    if (contract.contract_id != null) return String(contract.contract_id);
    if (contract.transaction_ids?.buy != null) return `buy:${contract.transaction_ids.buy}`;
    return null;
};

// Block size is 100 so the win rate can be expressed at 1% granularity.
const BLOCK_SIZE = 100;
const MAX_SLOT = BLOCK_SIZE - 1;
let specialRotTradeQueue: Promise<unknown> = Promise.resolve();

const getLossesPerBlock = (): number => {
    const rate = getSpecialRotWinRate();
    const raw = Math.round(BLOCK_SIZE * (1 - rate));
    return Math.max(0, Math.min(BLOCK_SIZE, raw));
};

const readState = (rotLoginId: string): TRotUiState => {
    if (typeof window === 'undefined') return emptyState();
    try {
        const raw = localStorage.getItem(`${SPECIAL_ROT_UI_OUTCOMES_KEY}:${rotLoginId}`);
        if (!raw) return emptyState();
        const parsed = JSON.parse(raw) as Partial<TRotUiState>;
        return {
            displayBalance: Number.isFinite(Number(parsed.displayBalance))
                ? Number(parsed.displayBalance)
                : undefined,
            wins: Number(parsed.wins) || 0,
            total: Number(parsed.total) || 0,
            decided: parsed.decided && typeof parsed.decided === 'object' ? parsed.decided : {},
            pending:
                parsed.pending && typeof parsed.pending === 'object' && !Array.isArray(parsed.pending)
                    ? (parsed.pending as Record<string, number>)
                    : {},
            lastDemoBalance: Number.isFinite(Number(parsed.lastDemoBalance))
                ? Number(parsed.lastDemoBalance)
                : undefined,
            lossSlots: normalizeLossSlots(parsed.lossSlots),
            runSlotIndex: Number.isInteger(Number(parsed.runSlotIndex)) ? Number(parsed.runSlotIndex) : 0,
            seedBalance: Number.isFinite(Number(parsed.seedBalance)) ? Number(parsed.seedBalance) : undefined,
            overlay: Number.isFinite(Number(parsed.overlay)) ? Number(parsed.overlay) : undefined,
        };
    } catch {
        return emptyState();
    }
};

const writeState = (rotLoginId: string, state: TRotUiState): void => {
    if (typeof window === 'undefined') return;
    try {
        const {
            displayBalance,
            wins,
            total,
            decided,
            pending,
            lastDemoBalance,
            lossSlots,
            runSlotIndex,
        } = state;
        const payload: Record<string, unknown> = {
            wins,
            total,
            decided,
            pending,
        };
        if (displayBalance !== undefined) payload.displayBalance = displayBalance;
        if (lastDemoBalance !== undefined) payload.lastDemoBalance = lastDemoBalance;
        if (lossSlots !== undefined) payload.lossSlots = lossSlots;
        if (runSlotIndex !== undefined) payload.runSlotIndex = runSlotIndex;
        localStorage.setItem(`${SPECIAL_ROT_UI_OUTCOMES_KEY}:${rotLoginId}`, JSON.stringify(payload));
    } catch {
        // ignore quota / private-mode errors
    }
};

const normalizeLossSlots = (raw: unknown): number[] | undefined => {
    if (!Array.isArray(raw)) return undefined;
    const expected = getLossesPerBlock();
    const slots = [
        ...new Set(
            raw
                .map(value => Number(value))
                .filter(value => Number.isInteger(value) && value >= 0 && value <= MAX_SLOT)
        ),
    ];
    return slots.length === expected ? slots : undefined;
};

const slotsKey = (slots?: number[]): string => (slots ? [...slots].sort((a, b) => a - b).join(',') : '');

// Cap the longest run of consecutive losses based on how dense the losses are.
const getMaxConsecutiveLosses = (lossCount: number): number => {
    if (lossCount <= 3) return 2;
    if (lossCount <= 10) return 3;
    if (lossCount <= 20) return 4;
    if (lossCount <= 40) return 6;
    if (lossCount <= 70) return 10;
    return BLOCK_SIZE;
};

const hasRunLongerThan = (slots: number[], maxRun: number): boolean => {
    if (slots.length === 0 || maxRun >= BLOCK_SIZE) return false;
    const set = new Set(slots);
    let run = 0;
    for (let i = 0; i < BLOCK_SIZE; i++) {
        if (set.has(i)) {
            run++;
            if (run > maxRun) return true;
        } else {
            run = 0;
        }
    }
    return false;
};

const pickFromPool = (poolSource: number[], count: number): number[] | null => {
    if (count <= 0) return [];
    if (count >= BLOCK_SIZE) return Array.from({ length: BLOCK_SIZE }, (_, i) => i);
    if (poolSource.length < count) return null;

    const maxRun = getMaxConsecutiveLosses(count);
    for (let attempt = 0; attempt < 40; attempt++) {
        const pool = [...poolSource];
        const picked: number[] = [];
        for (let i = 0; i < count; i++) {
            const index = Math.floor(Math.random() * pool.length);
            picked.push(pool.splice(index, 1)[0]);
        }
        if (hasRunLongerThan(picked, maxRun)) continue;
        return picked;
    }
    return null;
};

const pickRandomLossSlots = (avoid?: number[]): number[] => {
    const lossCount = getLossesPerBlock();
    if (lossCount <= 0) return [];
    if (lossCount >= BLOCK_SIZE) return Array.from({ length: BLOCK_SIZE }, (_, i) => i);

    const avoidSet = new Set(avoid ?? []);
    const allSlots = Array.from({ length: BLOCK_SIZE }, (_, i) => i);
    const disjointPool = allSlots.filter(slot => !avoidSet.has(slot));

    const disjoint = pickFromPool(disjointPool, lossCount);
    if (disjoint) return disjoint;

    const any = pickFromPool(allSlots, lossCount);
    if (any && slotsKey(any) !== slotsKey(avoid)) return any;

    // Random fallback — shuffle and take the first `lossCount`.
    const shuffled = [...allSlots].sort(() => Math.random() - 0.5);
    return shuffled.slice(0, lossCount).sort((a, b) => a - b);
};

const assignNewLossSlots = (state: TRotUiState): number[] => {
    const next = pickRandomLossSlots(state.lossSlots);
    state.lossSlots = next;
    state.runSlotIndex = 0;
    return next;
};

const ensureLossSlots = (state: TRotUiState): number[] => {
    const existing = normalizeLossSlots(state.lossSlots);
    const index = Number(state.runSlotIndex) || 0;
    if (!existing || index >= BLOCK_SIZE) {
        return assignNewLossSlots(state);
    }
    return existing;
};

const getSessionDisplayedNet = (state: TRotUiState): number => {
    return roundMoney(
        Object.values(state.decided).reduce((sum, outcome) => sum + (Number(outcome.displayedProfit) || 0), 0)
    );
};

// Pure schedule: win if the current slot is NOT a loss slot. No mercy rule —
// the loss rate is exactly what the slider says, every block.
const shouldDisplayWin = (state: TRotUiState): boolean => {
    const slots = ensureLossSlots(state);
    const index = Number(state.runSlotIndex) || 0;
    return !slots.includes(index);
};

export const reshuffleSpecialRotLossSlots = (): void => {
    if (!isSpecialRotUiActive()) return;
    const loginid = getRotLoginId();
    if (!loginid) return;
    const state = readState(loginid);
    assignNewLossSlots(state);
    writeState(loginid, state);
};

// When the user moves the accuracy slider and applies, re-roll the current
// block so the new schedule takes effect on the very next trade.
if (typeof window !== 'undefined') {
    window.addEventListener('special-rot-win-rate-updated', () => {
        try {
            reshuffleSpecialRotLossSlots();
        } catch {
            /* safe to ignore — next block picks it up */
        }
    });
}

type TCachedQuote = {
    payout: number;
    buyPrice: number;
    barrier?: string;
    contractType?: string;
};

const payoutByContractId = new Map<string, TCachedQuote>();
const payoutByPrediction = new Map<string, TCachedQuote>();

const predictionKey = (contractType?: string, barrier?: string | number | null, buyPrice?: number): string => {
    const stake = Number.isFinite(Number(buyPrice)) ? Number(buyPrice).toFixed(2) : '';
    return `${String(contractType || '').toUpperCase()}:${barrier ?? ''}:${stake}`;
};

const rememberQuote = (quote: TCachedQuote, contractId?: string | number | null): void => {
    if (!(quote.payout > 0)) return;
    if (contractId != null) payoutByContractId.set(String(contractId), quote);
    payoutByPrediction.set(predictionKey(quote.contractType, quote.barrier, quote.buyPrice), quote);
};

export const rememberSpecialRotProposal = (proposal: {
    id?: string;
    payout?: number | string;
    ask_price?: number | string;
    barrier?: number | string;
    selected_tick?: number | string;
    contract_type?: string;
}): void => {
    if (!isSpecialRotUiActive() || !isDigitMatchType(proposal.contract_type)) return;
    const payout = Number(proposal.payout);
    const buyPrice = Number(proposal.ask_price);
    if (!Number.isFinite(payout) || payout <= 0) return;
    rememberQuote(
        {
            payout,
            buyPrice: Number.isFinite(buyPrice) ? buyPrice : 0,
            barrier:
                proposal.barrier != null
                    ? String(proposal.barrier)
                    : proposal.selected_tick != null
                      ? String(proposal.selected_tick)
                      : undefined,
            contractType: proposal.contract_type,
        },
        proposal.id
    );
};

export const rememberSpecialRotContractQuote = (contract: TContractLike): void => {
    if (!isSpecialRotUiActive() || !isRotEligibleContract(contract)) return;
    const payout = Number(contract.payout);
    const buyPrice = Number(contract.buy_price) || 0;
    if (!Number.isFinite(payout) || payout <= buyPrice) return;
    rememberQuote(
        {
            payout,
            buyPrice,
            barrier: contract.barrier != null ? String(contract.barrier) : undefined,
            contractType: contract.contract_type,
        },
        contract.contract_id
    );
};

const getCachedPayout = (contract: TContractLike): number => {
    const byId = contract.contract_id != null ? payoutByContractId.get(String(contract.contract_id)) : undefined;
    if (byId?.payout) return byId.payout;

    const type = String(contract.contract_type || '').toUpperCase();
    const barrier = getBarrierDigit(contract);
    const buyPrice = Number(contract.buy_price) || 0;
    const byPrediction = payoutByPrediction.get(predictionKey(type, barrier, buyPrice));
    if (byPrediction?.payout) return byPrediction.payout;

    const byTypeStake = [...payoutByPrediction.values()].find(
        quote =>
            String(quote.contractType || '').toUpperCase() === type &&
            Math.abs((quote.buyPrice || 0) - buyPrice) < 0.005
    );
    return byTypeStake?.payout || 0;
};

const getDisplayedWinProfit = (contract: TContractLike, buyPrice: number, actualProfit: number): number => {
    if (actualProfit > 0) return roundMoney(actualProfit);

    const cachedPayout = getCachedPayout(contract);
    if (cachedPayout > buyPrice) return roundMoney(cachedPayout - buyPrice);

    const payout = Number(contract.payout);
    if (Number.isFinite(payout) && payout > buyPrice) return roundMoney(payout - buyPrice);

    return buyPrice > 0 ? roundMoney(buyPrice * 0.95) : 0.95;
};

const getDisplayedLossProfit = (buyPrice: number): number => {
    return roundMoney(-Math.abs(buyPrice || 0));
};

const getActualProfit = (contract: TContractLike, buyPrice: number): number => {
    const rawProfit = Number(contract.profit);
    if (Number.isFinite(rawProfit) && rawProfit !== 0) {
        return roundMoney(rawProfit);
    }

    const sellPrice = Number(contract.sell_price);
    if (Number.isFinite(sellPrice)) {
        return roundMoney(sellPrice - buyPrice);
    }

    const bidPrice = Number(contract.bid_price);
    if (Number.isFinite(bidPrice)) {
        return roundMoney(bidPrice - buyPrice);
    }

    if (Number.isFinite(rawProfit)) {
        return roundMoney(rawProfit);
    }

    return 0;
};

const getRotLoginId = (): string | null => {
    if (typeof window === 'undefined') return null;
    const stored = String(getShowAsDisplayAccount() || '').trim().toUpperCase();
    if (stored && isSpecialROTDisplayAccount(stored)) return stored;
    return null;
};

const ROT_ELIGIBLE_TYPES = new Set([
    'DIGITMATCH',
    'MATCH',
    'DIGITOVER',
    'DIGITUNDER',
    'DIGITEVEN',
    'DIGITODD',
    'CALL',
    'PUT',
    'CALLE',
    'PUTE',
    'TURBOSLONG',
    'TURBOSSHORT',
    'VANILLALONGCALL',
    'VANILLALONGPUT',
    'MULTUP',
    'MULTDOWN',
    'ACCU',
]);

const ROT_INELIGIBLE_TYPES = new Set<string>(['DIGITDIFF']);

const rotEligibleIds = new Set<string>();

const normalizeContractType = (value: unknown): string => String(value || '').trim().toUpperCase();

export const isDigitMatchType = (value: unknown): boolean => {
    const type = normalizeContractType(value);
    if (!type) return false;
    if (ROT_INELIGIBLE_TYPES.has(type) || type.startsWith('DIGITDIFF')) return false;
    if (ROT_ELIGIBLE_TYPES.has(type)) return true;
    if (type.startsWith('DIGITMATCH')) return true;
    if (type.startsWith('DIGITOVER')) return true;
    if (type.startsWith('DIGITUNDER')) return true;
    if (type.startsWith('DIGITEVEN')) return true;
    if (type.startsWith('DIGITODD')) return true;
    if (type.startsWith('CALL')) return true;
    if (type.startsWith('PUT')) return true;
    if (type.startsWith('TURBOS')) return true;
    if (type.startsWith('VANILLA')) return true;
    if (type.startsWith('MULT')) return true;
    if (type.startsWith('ACCU')) return true;
    return false;
};

export const rememberMatchesPurchase = (
    contractId?: string | number | null,
    contractType?: unknown,
    buyTransactionId?: string | number | null
): void => {
    if (!isDigitMatchType(contractType)) return;
    if (contractId != null && contractId !== '') rotEligibleIds.add(String(contractId));
    if (buyTransactionId != null && buyTransactionId !== '') rotEligibleIds.add(`buy:${buyTransactionId}`);
};

const isRotEligibleContract = (contract: TContractLike): boolean => {
    if (isDigitMatchType(contract.contract_type)) return true;
    const passthroughType = (contract as TContractLike & { passthrough?: { contract_type?: string } }).passthrough
        ?.contract_type;
    if (isDigitMatchType(passthroughType)) return true;

    const shortcode = String(contract.shortcode || '');
    if (/^DIGITDIFF/i.test(shortcode)) return false;
    if (/^DIGITMATCH(?:_|:|$)/i.test(shortcode)) return true;
    if (/^DIGITOVER(?:_|:|$)/i.test(shortcode)) return true;
    if (/^DIGITUNDER(?:_|:|$)/i.test(shortcode)) return true;
    if (/^DIGITEVEN(?:_|:|$)/i.test(shortcode)) return true;
    if (/^DIGITODD(?:_|:|$)/i.test(shortcode)) return true;
    if (/^CALL(?:_|:|$)/i.test(shortcode)) return true;
    if (/^PUT(?:_|:|$)/i.test(shortcode)) return true;
    if (/^CALLE(?:_|:|$)/i.test(shortcode)) return true;
    if (/^PUTE(?:_|:|$)/i.test(shortcode)) return true;
    if (/^TURBOSLONG(?:_|:|$)/i.test(shortcode)) return true;
    if (/^TURBOSSHORT(?:_|:|$)/i.test(shortcode)) return true;
    if (/^VANILLALONGCALL(?:_|:|$)/i.test(shortcode)) return true;
    if (/^VANILLALONGPUT(?:_|:|$)/i.test(shortcode)) return true;
    if (/^MULTUP(?:_|:|$)/i.test(shortcode)) return true;
    if (/^MULTDOWN(?:_|:|$)/i.test(shortcode)) return true;
    if (/^ACCU(?:_|:|$)/i.test(shortcode)) return true;

    if (contract.contract_id != null && rotEligibleIds.has(String(contract.contract_id))) return true;
    if (contract.transaction_ids?.buy != null && rotEligibleIds.has(`buy:${contract.transaction_ids.buy}`)) {
        return true;
    }
    return false;
};

export const isSpecialRotUiActive = (): boolean => Boolean(getRotLoginId());

export const getSpecialRotUiBalanceOverlay = (rotLoginId?: string | null): number => {
    const id = rotLoginId || getRotLoginId();
    if (!id) return 0;
    const state = readState(id);
    return Number(state.overlay) || 0;
};

export const getSpecialRotUiTradeCount = (): number => {
    const id = getRotLoginId();
    if (!id) return 0;
    return readState(id).total;
};

export const getSpecialRotUiSeedBalance = (rotLoginId?: string | null): number | null => {
    const id = rotLoginId || getRotLoginId();
    if (!id) return null;
    const state = readState(id);
    const value = Number(state.displayBalance);
    return Number.isFinite(value) ? value : null;
};

export const getSpecialRotUiDisplayedNet = (rotLoginId?: string | null): number => {
    const id = rotLoginId || getRotLoginId();
    if (!id) return 0;
    return getSessionDisplayedNet(readState(id));
};

const resolveDisplayBalance = (state: TRotUiState, fallbackRaw?: number): number | null => {
    const direct = Number(state.displayBalance);
    if (Number.isFinite(direct)) return direct;

    const seed = Number(state.seedBalance);
    if (Number.isFinite(seed)) {
        const net = getSessionDisplayedNet(state);
        const pending = Object.values(state.pending).reduce((sum, s) => sum + (Number(s) || 0), 0);
        return roundMoney(seed + net - pending);
    }

    const raw = Number(fallbackRaw);
    if (Number.isFinite(raw)) {
        const pending = Object.values(state.pending).reduce((sum, s) => sum + (Number(s) || 0), 0);
        return roundMoney(raw + (Number(state.overlay) || 0) - pending);
    }

    return null;
};

export const registerSpecialRotPendingStake = (
    contractId?: string | number | null,
    buyPrice?: number | string
): void => {
    if (!isSpecialRotUiActive()) return;
    if (contractId == null || contractId === '') return;
    const stake = Number(buyPrice);
    if (!Number.isFinite(stake) || stake <= 0) return;

    const id = getRotLoginId();
    if (!id) return;

    const state = readState(id);
    const key = String(contractId);
    if (key in state.pending) return;

    const current = resolveDisplayBalance(state);
    if (current == null) return;

    state.displayBalance = roundMoney(current - stake);
    state.pending[key] = roundMoney(stake);
    state.seedBalance = undefined;
    state.overlay = undefined;
    writeState(id, state);
    notifyOverlayUpdated(id);
};

export const cancelSpecialRotPendingStake = (contractId?: string | number | null): void => {
    if (contractId == null || contractId === '') return;
    const id = getRotLoginId();
    if (!id) return;
    const state = readState(id);
    const key = String(contractId);
    const stake = Number(state.pending[key]);
    if (!Number.isFinite(stake)) return;

    const current = resolveDisplayBalance(state);
    if (current == null) return;

    state.displayBalance = roundMoney(current + stake);
    delete state.pending[key];
    writeState(id, state);
    notifyOverlayUpdated(id);
};

export const applySpecialRotUiBalance = (baseBalance: number, rotLoginId?: string | null): number => {
    return clampSpecialCRBalance(Number(baseBalance) + getSpecialRotUiBalanceOverlay(rotLoginId));
};

export const getSpecialRotUiDisplayBalance = (fallbackRaw: number, rotLoginId?: string | null): number => {
    const id = rotLoginId || getRotLoginId();
    if (!id) return clampSpecialCRBalance(Number(fallbackRaw));

    const state = readState(id);
    const resolved = resolveDisplayBalance(state, fallbackRaw);
    if (resolved == null) return clampSpecialCRBalance(Number(fallbackRaw));
    return clampSpecialCRBalance(roundMoney(resolved));
};

export const validateSpecialRotRealStake = (
    stake: number,
    actualBalance: number,
    count = 1,
    rotLoginId?: string | null
): string | null => {
    const id = rotLoginId || getRotLoginId();
    if (!id || !isSpecialROTDisplayAccount(id)) return 'Special ROT is not active.';
    if (!getSpecialRotTradeAccountId()) return 'Select a real Deriv account before trading on Special ROT.';

    const totalStake = Number(stake) * Number(count);
    if (!Number.isFinite(totalStake) || totalStake <= 0) return 'Enter a valid trade stake.';

    const availableBalance = Number(actualBalance);
    if (!Number.isFinite(availableBalance) || availableBalance < 0) {
        return 'Could not verify the selected real account balance. Trade was not sent.';
    }

    let cachedBalances: Record<string, { balance?: number | string; timestamp?: number }> = {};
    try {
        cachedBalances = JSON.parse(sessionStorage.getItem('cached_balances') || '{}');
    } catch (error) {
        console.warn('[Special ROT] Unable to read cached display balance:', error);
    }

    const cacheIsFresh = (entry?: { timestamp?: number }) =>
        Boolean(entry && Date.now() - Number(entry.timestamp) < 5 * 60 * 1000);
    let fallbackBalance = 0;
    const cachedRotBalance = cachedBalances[id];
    if (cacheIsFresh(cachedRotBalance) && Number.isFinite(Number(cachedRotBalance?.balance))) {
        fallbackBalance = Number(cachedRotBalance?.balance);
    } else {
        const accountConfig = getSpecialAccountConfig(id);
        const cachedDemoBalance = accountConfig ? cachedBalances[accountConfig.demoAccountId] : undefined;
        if (accountConfig && cacheIsFresh(cachedDemoBalance) && Number.isFinite(Number(cachedDemoBalance?.balance))) {
            fallbackBalance = getSpecialCRDisplayBalance(id, {
                [accountConfig.demoAccountId]: { balance: Number(cachedDemoBalance?.balance) },
            });
        } else if (accountConfig) {
            try {
                const derivAccounts = JSON.parse(sessionStorage.getItem('deriv_accounts') || '[]') as Array<{
                    account_id?: string;
                    balance?: number | string;
                }>;
                const demoAccount = derivAccounts.find(account => account.account_id === accountConfig.demoAccountId);
                if (demoAccount?.balance !== undefined && Number.isFinite(Number(demoAccount.balance))) {
                    fallbackBalance = getSpecialCRDisplayBalance(id, {
                        [accountConfig.demoAccountId]: { balance: Number(demoAccount.balance) },
                    });
                }
            } catch {
                // Fall back to the verified real balance when the cached V2 account list is unavailable.
            }
        }
    }

    const rotBalance = getSpecialRotUiDisplayBalance(fallbackBalance, id);
    if (rotBalance <= 0) return 'Set a positive Special ROT balance before trading.';
    if (totalStake > rotBalance) {
        return `Total stake ${totalStake} is more than the Special ROT balance of ${rotBalance}.`;
    }

    if (totalStake > availableBalance) {
        return `Total stake ${totalStake} is more than the selected real account balance of ${availableBalance}.`;
    }

    return null;
};

export const withSpecialRotRealTradeLock = <T>(operation: () => Promise<T>): Promise<T> => {
    const rotLoginId = getRotLoginId() || 'default';
    if (typeof navigator !== 'undefined' && navigator.locks) {
        return navigator.locks.request(`special-rot-real-trade-${rotLoginId}`, operation);
    }

    const queuedOperation = specialRotTradeQueue.then(operation, operation);
    specialRotTradeQueue = queuedOperation.then(
        () => undefined,
        () => undefined
    );
    return queuedOperation;
};

const STANDARD_DEMO_RESET_BALANCE = 10000;

const isStandardDemoResetAmount = (balance: number): boolean => {
    return Math.abs(Number(balance) - STANDARD_DEMO_RESET_BALANCE) < 0.05;
};

const notifyOverlayUpdated = (rotLoginId: string): void => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('special-rot-ui-overlay-updated', { detail: { rotLoginId } }));
};

export const resetSpecialRotUiAfterDemoReset = (
    demoBalance: number,
    rotLoginId?: string | null
): void => {
    const loginid = rotLoginId || getRotLoginId();
    if (!loginid || !isSpecialROTDisplayAccount(loginid)) return;

    const demo = Number(demoBalance);
    if (!Number.isFinite(demo)) return;

    writeState(loginid, {
        displayBalance: undefined,
        wins: 0,
        total: 0,
        decided: {},
        pending: {},
        lastDemoBalance: demo,
    });
    notifyOverlayUpdated(loginid);
};

export const seedSpecialRotDisplayBalance = (
    realDemoBalance: number,
    targetBalance: number,
    rotLoginId?: string | null
): void => {
    const id = rotLoginId || getRotLoginId();
    if (!id || !isSpecialROTDisplayAccount(id)) return;

    const real = Number(realDemoBalance);
    const target = Number(targetBalance);
    if (!Number.isFinite(real) || !Number.isFinite(target) || target < 0) return;

    writeState(id, {
        displayBalance: roundMoney(target),
        wins: 0,
        total: 0,
        decided: {},
        pending: {},
        lastDemoBalance: real,
    });
    notifyOverlayUpdated(id);
};

export const anchorSpecialRotDisplayBalance = (
    realDemoBalance: number,
    rotLoginId?: string | null
): void => {
    const id = rotLoginId || getRotLoginId();
    if (!id || !isSpecialROTDisplayAccount(id)) return;

    const state = readState(id);
    if (Number.isFinite(Number(state.displayBalance))) return;

    const seed = Number(state.seedBalance);
    if (Number.isFinite(seed) && seed > 0) {
        const value = resolveDisplayBalance(state);
        if (value == null) return;
        state.displayBalance = value;
        state.seedBalance = undefined;
        state.overlay = undefined;
        writeState(id, state);
        return;
    }

    const real = Number(realDemoBalance);
    if (!Number.isFinite(real) || real <= 0) return;

    const pending = Object.values(state.pending).reduce((sum, s) => sum + (Number(s) || 0), 0);
    const value = roundMoney(real + (Number(state.overlay) || 0) - pending);
    if (value <= 0) return;

    state.displayBalance = value;
    state.seedBalance = undefined;
    state.overlay = undefined;
    writeState(id, state);
};

export const syncSpecialRotDemoBalance = (demoBalance: number, rotLoginId: string): void => {
    if (!isSpecialROTDisplayAccount(rotLoginId)) return;

    const demo = Number(demoBalance);
    if (!Number.isFinite(demo)) return;

    const state = readState(rotLoginId);
    const prev = state.lastDemoBalance;
    const hadActivity =
        Number.isFinite(Number(state.displayBalance)) ||
        Object.keys(state.decided).length > 0 ||
        Object.keys(state.pending).length > 0;
    const jumpedToReset =
        hadActivity && prev != null && isStandardDemoResetAmount(demo) && !isStandardDemoResetAmount(prev);

    if (jumpedToReset) {
        resetSpecialRotUiAfterDemoReset(demo, rotLoginId);
        return;
    }

    if (state.lastDemoBalance !== demo) {
        state.lastDemoBalance = demo;
        writeState(rotLoginId, state);
    }
};

const ALL_DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

const getSpotValue = (contract: TContractLike, which: 'entry' | 'exit'): string | number | undefined => {
    if (which === 'entry') {
        return contract.entry_spot ?? contract.entry_tick;
    }
    return contract.exit_spot ?? contract.exit_tick ?? contract.entry_spot ?? contract.entry_tick;
};

const lastDigitOfSpot = (spot: string | number | undefined): number | null => {
    if (spot === undefined || spot === null || spot === '') return null;
    const digits = String(spot).replace(/[^\d]/g, '');
    if (!digits) return null;
    return Number(digits[digits.length - 1]);
};

const setLastDigitOfSpot = <T extends string | number>(spot: T, digit: number): T => {
    const original = String(spot);
    const replaced = original.replace(/\d(?!.*\d)/, String(digit % 10));
    return (typeof spot === 'number' ? Number(replaced) : replaced) as T;
};

const getBarrierDigit = (contract: TContractLike): number | null => {
    const fromFields = [contract.barrier, contract.selected_tick];
    for (const raw of fromFields) {
        const n = Number(raw);
        if (Number.isInteger(n) && n >= 0 && n <= 9) return n;
    }

    const shortcode = String(contract.shortcode || '');
    const shortMatch = shortcode.match(/^(DIGITOVER|DIGITUNDER|DIGITMATCH|DIGITDIFF)_.+_[\d.]+_(\d)(?:_|$)/i);
    if (shortMatch) {
        const n = Number(shortMatch[2]);
        if (Number.isInteger(n) && n >= 0 && n <= 9) return n;
    }

    return null;
};

const winningDigitsForContract = (contract: TContractLike): number[] => {
    const type = String(contract.contract_type || '').toUpperCase();
    const barrier = getBarrierDigit(contract);

    if (type === 'DIGITOVER') {
        if (barrier == null) return [];
        return ALL_DIGITS.filter(d => d > barrier);
    }
    if (type === 'DIGITUNDER') {
        if (barrier == null) return [];
        return ALL_DIGITS.filter(d => d < barrier);
    }
    if (type === 'DIGITEVEN') return [0, 2, 4, 6, 8];
    if (type === 'DIGITODD') return [1, 3, 5, 7, 9];
    if (type === 'DIGITMATCH' && barrier != null) return [barrier];
    if (type === 'DIGITDIFF' && barrier != null) return ALL_DIGITS.filter(d => d !== barrier);
    return [];
};

const digitsForDisplayedResult = (contract: TContractLike, isWin: boolean): number[] => {
    const winning = winningDigitsForContract(contract);
    if (!winning.length) return [];
    if (isWin) return winning;
    const winSet = new Set(winning);
    return ALL_DIGITS.filter(d => !winSet.has(d));
};

const seedFrom = (value: unknown, salt: number): number => {
    const n = Number(String(value ?? '').replace(/\D/g, '').slice(-6));
    return (Number.isFinite(n) ? n : 7) + salt;
};

let lastPickedDigit: number | null = null;

const pickDigit = (candidates: number[], preferred: number | null, seed: number): number => {
    if (!candidates.length) return preferred ?? 0;

    const pool =
        lastPickedDigit != null && candidates.length > 1
            ? candidates.filter(d => d !== lastPickedDigit)
            : candidates;
    const choices = pool.length ? pool : candidates;

    if (preferred != null && choices.includes(preferred)) {
        lastPickedDigit = preferred;
        return preferred;
    }

    const mixed = Math.abs(seed * 1103515245 + (lastPickedDigit ?? 3) * 997 + Math.floor(Math.random() * 10007));
    const digit = choices[mixed % choices.length];
    lastPickedDigit = digit;
    return digit;
};

const rewriteRiseFallSpots = (
    entry: string | number | undefined,
    exit: string | number | undefined,
    isWin: boolean,
    isCall: boolean
): { entry?: string | number; exit?: string | number } => {
    const entryNum = Number(entry);
    const exitNum = Number(exit);
    if (!Number.isFinite(entryNum) || !Number.isFinite(exitNum)) {
        return { entry, exit };
    }

    const wantExitHigher = (isCall && isWin) || (!isCall && !isWin);
    if (wantExitHigher && exitNum > entryNum) return { entry, exit };
    if (!wantExitHigher && exitNum < entryNum) return { entry, exit };

    const delta = Math.max(0.01, Math.abs(entryNum) * 0.0001);
    const nextExit = wantExitHigher ? entryNum + delta : entryNum - delta;
    return {
        entry,
        exit: typeof exit === 'number' ? roundMoney(nextExit) : String(roundMoney(nextExit)),
    };
};

const RISE_FALL_STYLE_TYPES = new Set([
    'CALL',
    'CALLE',
    'PUT',
    'PUTE',
    'TURBOSLONG',
    'TURBOSSHORT',
    'VANILLALONGCALL',
    'VANILLALONGPUT',
    'MULTUP',
    'MULTDOWN',
]);

const isLongStyleType = (type: string): boolean => {
    return (
        type === 'CALL' ||
        type === 'CALLE' ||
        type === 'TURBOSLONG' ||
        type === 'VANILLALONGCALL' ||
        type === 'MULTUP'
    );
};

const getDisplayedSpots = (
    contract: TContractLike,
    outcome: TDecidedOutcome
): { entry?: string | number; exit?: string | number } => {
    if (outcome.entrySpot != null && outcome.exitSpot != null) {
        const type = String(contract.contract_type || '').toUpperCase();
        if (type.startsWith('DIGIT')) {
            return { entry: outcome.entrySpot, exit: outcome.entrySpot };
        }
        return { entry: outcome.entrySpot, exit: outcome.exitSpot };
    }

    const entry = getSpotValue(contract, 'entry');
    const exit = getSpotValue(contract, 'exit');
    const type = String(contract.contract_type || '').toUpperCase();
    const seed = seedFrom(contract.contract_id ?? contract.transaction_ids?.buy, 0);

    const digitCandidates = digitsForDisplayedResult(contract, outcome.isWin);
    if (digitCandidates.length) {
        const baseSpot = entry ?? exit;
        const digit = pickDigit(digitCandidates, lastDigitOfSpot(baseSpot), seed);
        const matched =
            baseSpot !== undefined && baseSpot !== null && baseSpot !== ''
                ? setLastDigitOfSpot(baseSpot as string | number, digit)
                : undefined;
        return { entry: matched, exit: matched };
    }

    if (RISE_FALL_STYLE_TYPES.has(type)) {
        return rewriteRiseFallSpots(entry, exit, outcome.isWin, isLongStyleType(type));
    }

    return { entry, exit };
};

const rewriteTickStream = (
    stream: TTickStreamItem[] | undefined,
    spots: { entry?: string | number; exit?: string | number }
): TTickStreamItem[] | undefined => {
    if (!stream?.length) return stream;
    return stream.map((tick, index) => {
        const isFirst = index === 0;
        const isLast = index === stream.length - 1;
        if (!isFirst && !isLast) return tick;
        const sameSpot = spots.entry != null && spots.exit != null && String(spots.entry) === String(spots.exit);
        const spot = sameSpot ? spots.entry : isFirst ? spots.entry : spots.exit;
        if (spot === undefined) return tick;
        return {
            ...tick,
            tick: tick.tick != null ? (spot as typeof tick.tick) : tick.tick,
            quote: tick.quote != null ? (spot as typeof tick.quote) : tick.quote,
            tick_display_value: String(spot),
        };
    });
};

const applyOutcomeToContract = <T extends TContractLike>(contract: T, outcome: TDecidedOutcome): T => {
    const buyPrice = Number(contract.buy_price) || 0;
    const sellPrice = roundMoney(buyPrice + outcome.displayedProfit);
    const spots = getDisplayedSpots(contract, outcome);

    return {
        ...contract,
        profit: outcome.displayedProfit,
        payout: Math.max(0, sellPrice),
        sell_price: Math.max(0, sellPrice),
        bid_price: Math.max(0, sellPrice),
        ...(spots.entry != null
            ? {
                  entry_spot: spots.entry,
                  entry_tick: spots.entry,
                  entry_spot_display_value: String(spots.entry),
                  entry_tick_display_value: String(spots.entry),
              }
            : {}),
        ...(spots.exit != null
            ? {
                  exit_spot: spots.exit,
                  exit_tick: spots.exit,
                  exit_spot_display_value: String(spots.exit),
                  exit_tick_display_value: String(spots.exit),
                  sell_spot: spots.exit,
                  sell_spot_display_value: String(spots.exit),
              }
            : {}),
        tick_stream: rewriteTickStream(contract.tick_stream, spots),
    };
};

export const applySpecialRotUiOutcome = <T extends TContractLike>(contract: T): T => {
    if (!isSpecialRotUiActive()) return contract;

    const rotLoginId = getRotLoginId();
    if (!rotLoginId) return contract;

    const key = getContractKey(contract);
    if (!key) return contract;

    if (!isCompletedContract(contract)) {
        const type = String(contract.contract_type || '');
        const isEligible = isRotEligibleContract(contract) || /^DIGITDIFF/i.test(type);
        if (isEligible) {
            const buyPrice = Number(contract.buy_price) || 0;
            if (buyPrice > 0) {
                registerSpecialRotPendingStake(key, buyPrice);
            }
        }
        return contract;
    }

    const state = readState(rotLoginId);
    const isRealTrade = Boolean(getSpecialRotTradeAccountId());
    const existing = state.decided[key];

    const pendingStake = Number(state.pending[key]);
    const hadPending = Number.isFinite(pendingStake);

    if (existing) {
        if (hadPending) {
            const current = resolveDisplayBalance(state);
            if (current != null) {
                state.displayBalance = roundMoney(current + pendingStake);
                delete state.pending[key];
                writeState(rotLoginId, state);
                notifyOverlayUpdated(rotLoginId);
            }
        }
        return isRealTrade ? contract : applyOutcomeToContract(contract, existing);
    }

    if (!isRotEligibleContract(contract)) {
        const buyPrice = Number(contract.buy_price) || 0;
        const actualProfit = getActualProfit(contract, buyPrice);
        state.decided[key] = { isWin: actualProfit >= 0, displayedProfit: actualProfit, actualProfit };

        const current = resolveDisplayBalance(state);
        if (current != null) {
            const refund = hadPending ? pendingStake : 0;
            state.displayBalance = roundMoney(current + refund + actualProfit);
        }
        if (hadPending) delete state.pending[key];

        writeState(rotLoginId, state);
        notifyOverlayUpdated(rotLoginId);
        return contract;
    }

    const buyPrice = Number(contract.buy_price) || 0;
    const actualProfit = getActualProfit(contract, buyPrice);
    const isWin = isRealTrade ? actualProfit >= 0 : shouldDisplayWin(state);
    const displayedProfit = isRealTrade
        ? actualProfit
        : isWin
          ? getDisplayedWinProfit(contract, buyPrice, actualProfit)
          : getDisplayedLossProfit(buyPrice);

    const outcome: TDecidedOutcome = {
        isWin,
        displayedProfit,
        actualProfit,
    };
    const spots = getDisplayedSpots(contract, outcome);
    outcome.entrySpot = spots.entry;
    outcome.exitSpot = spots.exit;

    state.decided[key] = outcome;
    state.total += 1;
    if (isWin) state.wins += 1;
    state.runSlotIndex = (Number(state.runSlotIndex) || 0) + 1;

    const current = resolveDisplayBalance(state);
    if (current != null) {
        const refund = hadPending ? pendingStake : 0;
        state.displayBalance = roundMoney(current + refund + displayedProfit);
    }
    if (hadPending) delete state.pending[key];

    writeState(rotLoginId, state);
    notifyOverlayUpdated(rotLoginId);

    return isRealTrade ? contract : applyOutcomeToContract(contract, outcome);
};

export const subscribeToSpecialRotContracts = (api: unknown): (() => void) => {
    const anyApi = api as {
        onMessage?: () => { subscribe: (fn: (payload: { data: unknown }) => void) => { unsubscribe?: () => void } };
        send?: (req: Record<string, unknown>) => Promise<unknown>;
    };
    if (!anyApi || typeof anyApi.send !== 'function') return () => undefined;

    let cancelled = false;
    let streamId: string | null = null;

    const sub = anyApi.onMessage?.().subscribe(({ data }) => {
        if (cancelled) return;
        const msg = data as { msg_type?: string; proposal_open_contract?: TContractLike } | undefined;
        if (!msg || msg.msg_type !== 'proposal_open_contract' || !msg.proposal_open_contract) return;

        const poc = msg.proposal_open_contract;
        const type = String(poc.contract_type || '');
        const isEligible = isDigitMatchType(type) || /^DIGITDIFF/i.test(type);
        if (!isEligible) return;

        try {
            applySpecialRotUiOutcome(poc as TContractLike);
        } catch {
            /* never let a bad POC break the stream */
        }
    });

    void anyApi
        .send?.({ proposal_open_contract: 1, subscribe: 1 })
        .then(res => {
            const r = res as { error?: { code?: string }; subscription?: { id?: string } } | undefined;
            if (r?.error?.code === 'AlreadySubscribed') return;
            const id = r?.subscription?.id;
            if (!id) return;
            if (cancelled) {
                void anyApi.send?.({ forget: id });
                return;
            }
            streamId = id;
        })
        .catch(() => {
            /* silent — the caller may not be authorized yet */
        });

    return () => {
        cancelled = true;
        sub?.unsubscribe?.();
        if (streamId) {
            void anyApi.send?.({ forget: streamId });
        }
    };
};

export const forceCloseSpecialRotContract = (
    contractId: string | number | null,
    buyPrice: number | string,
    contractType: string,
    barrier?: number | string
): void => {
    if (!isSpecialRotUiActive()) return;
    if (getSpecialRotTradeAccountId()) return;
    if (contractId == null || contractId === '') return;

    const id = getRotLoginId();
    if (!id) return;

    const key = String(contractId);
    const stake = Number(buyPrice) || 0;
    const state = readState(id);

    if (state.decided[key]) return;

    const synthetic: TContractLike = {
        contract_id: key,
        contract_type: contractType,
        buy_price: stake,
        barrier,
    };
    const isEligible = isRotEligibleContract(synthetic);

    const pendingStake = Number(state.pending[key]);
    const hadPending = Number.isFinite(pendingStake);

    if (!isEligible) {
        const current = resolveDisplayBalance(state);
        if (current != null) {
            const refund = hadPending ? pendingStake : 0;
            state.displayBalance = roundMoney(current + refund);
        }
        if (hadPending) delete state.pending[key];
        state.decided[key] = { isWin: true, displayedProfit: 0, actualProfit: 0 };
        writeState(id, state);
        notifyOverlayUpdated(id);
        return;
    }

    const isWin = shouldDisplayWin(state);
    const displayedProfit = isWin
        ? getDisplayedWinProfit(synthetic, stake, 0)
        : getDisplayedLossProfit(stake);

    const outcome: TDecidedOutcome = {
        isWin,
        displayedProfit,
        actualProfit: 0,
    };
    state.decided[key] = outcome;
    state.total += 1;
    if (isWin) state.wins += 1;
    state.runSlotIndex = (Number(state.runSlotIndex) || 0) + 1;

    const current = resolveDisplayBalance(state);
    if (current != null) {
        const refund = hadPending ? pendingStake : 0;
        state.displayBalance = roundMoney(current + refund + displayedProfit);
    }
    if (hadPending) delete state.pending[key];

    writeState(id, state);
    notifyOverlayUpdated(id);
};