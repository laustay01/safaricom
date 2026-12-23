import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import {
  DEFAULT_BOT_CONFIG,
  type AccountInfo,
  type ActiveSymbol,
  type BotConfig,
  type BotState,
  type ChartType,
  type ConnStatus,
  type Settlement,
  type Tick,
  type Trade,
  type TradeDirection,
} from "./types";
import { playLossSound, playWinSound, speak } from "./sound";
import { DERIV_WS_URL, OAUTH_CLIENT_ID } from "./config";
import {
  getAccounts,
  getTradingWsUrl,
  getBalance,
  resetDemoBalance,
  type DerivAccount,
} from "./derivApi.functions";
import { refreshAccessToken } from "./oauth.functions";
import { getRotDisplayState, setRotDisplayState } from "./rotDisplayState.functions";
import { useServerFn } from "@tanstack/react-start";
import { mirrorBuy } from "./copyTrading";
import {
  isSpecialROTAccount,
  getSpecialAccountConfig,
  CONFIGURED_DOT_LOGINID,
} from "./special-accounts";
import {
  familyOf,
  decideOutcome,
  digitPredicate,
  forceLastDigit,
  derivPayout,
  type OutcomeFamily,
} from "./outcome-display";

const MAX_TICKS = 3600;

/**
 * Clamp a Rise/Fall (or other non-digit) duration to a range Deriv actually
 * accepts for the chosen unit. Sending an out-of-range duration triggers
 * `TradingDurationNotAllowed` from the buy endpoint. Digit contracts are
 * always ticks and capped at 1–10.
 */
function clampDuration(unit: "t" | "s" | "m" | "h", value: number, isDigit: boolean): number {
  const v = Math.max(1, Math.round(Number(value) || 1));
  if (isDigit) return Math.max(1, Math.min(10, v));
  switch (unit) {
    case "t":
      return Math.max(1, Math.min(10, v));
    case "s":
      // Deriv requires 15–3600 seconds for time-based Rise/Fall.
      return Math.max(15, Math.min(3600, v));
    case "m":
      return Math.max(1, Math.min(1440, v));
    case "h":
      return Math.max(1, Math.min(24, v));
    default:
      return v;
  }
}

/**
 * Order Volatility indices the way traders expect: by their numeric index
 * (10, 25, 50, 75, 100), with the "(1s)" 1-second variants grouped after their
 * standard sibling. Anything unparseable falls back to alphabetical.
 */
function volatilityRank(display: string): [number, number, string] {
  const isOneSec = /1s|1 second|\(1s\)/i.test(display);
  const m = display.match(/(\d+(?:\.\d+)?)/);
  const num = m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
  return [num, isOneSec ? 1 : 0, display];
}

function sortVolatilities<T extends { display_name: string }>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const [na, sa, da] = volatilityRank(a.display_name);
    const [nb, sb, db] = volatilityRank(b.display_name);
    if (na !== nb) return na - nb;
    if (sa !== sb) return sa - sb;
    return da.localeCompare(db);
  });
}

function isOAuthToken(token: string) {
  return token.trim().startsWith("ory_");
}

function isV2Token(token: string) {
  const clean = token.trim();
  return clean.startsWith("ory_") || clean.startsWith("pat_");
}

function isVolatilitySymbol(s: ActiveSymbol) {
  const symbol = s.symbol || "";
  const text = [
    s.display_name,
    s.market_display_name,
    s.submarket_display_name,
    s.market,
    s.submarket,
    symbol,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    /volatility/i.test(text) ||
    /^R_\d+$/i.test(symbol) ||
    /^1HZ\d+V$/i.test(symbol)
  );
}

/** Last decimal digit of a quote at a given pip precision (per-symbol safe). */
function lastDigitOf(quote: number, pip: number) {
  const decimals = Math.max(0, Math.round(-Math.log10(pip || 0.01)));
  const s = quote.toFixed(decimals);
  return Number(s[s.length - 1]);
}

/** The Differs scanner only runs when Differs (Matches/Differs) is the selected market. */
function scannerActive(cfg: BotConfig) {
  return cfg.differsScanner && cfg.marketMode === "matchesdiffers";
}

/** Human label for the selected market mode (used in toasts + voice). */
function marketLabel(mode: BotConfig["marketMode"]) {
  switch (mode) {
    case "risefall":
      return "Rise and Fall";
    case "overunder":
      return "Over and Under";
    case "matchesdiffers":
      return "Matches and Differs";
    case "evenodd":
      return "Even and Odd";
    case "accumulators":
      return "Accumulators";
    default:
      return "Auto trader";
  }
}

interface DerivContextValue {
  status: ConnStatus;
  account: AccountInfo | null;
  accounts: DerivAccount[];
  balance: number | null;
  symbols: ActiveSymbol[];
  currentSymbol: string | null;
  ticks: Tick[];
  botState: BotState;
  config: BotConfig;
  trades: Trade[];
  sessionPnL: number;
  /** Special ROT/DOT shared display offset used by the cross-device reset state. */
  displayBalanceDelta: number;
  /** confirmed consecutive scans toward the configured confirmTicks goal */
  confirmProgress: number;
  riseRatio: number; // 0..1 over lookback window
  overRatio: number; // 0..1 fraction of recent digits over the "over" barrier
  underRatio: number; // 0..1 fraction of recent digits under the "under" barrier
  matchRatio: number; // 0..1 fraction of recent digits equal to the predicted digit
  evenRatio: number; // 0..1 fraction of recent digits that are even
  digitPct: number[]; // length 10: fraction of recent ticks ending in each digit 0-9
  lastDigit: number | null; // most recent tick's last digit
  dominant: TradeDirection | null; // currently dominating direction (mode-aware)
  chartType: ChartType;
  setChartType: (t: ChartType) => void;
  soundEnabled: boolean;
  setSoundEnabled: (v: boolean) => void;
  lastSettlement: Settlement | null;
  connect: (token: string) => void;
  /**
   * Log in with a pasted Deriv API token — classic API tokens (`a1-…`) and
   * Personal Access Tokens (`pat_…`), including the ones used for copy trading.
   */
  loginWithToken: (token: string) => Promise<void>;
  switchAccount: (accountId: string) => void;
  disconnect: () => void;
  resetDemo: () => Promise<void>;
  /** Special ROT only: set the displayed balance to an exact amount (shared across devices). */
  setRotDisplayBalance: (target: number) => void;

  selectSymbol: (symbol: string) => void;
  setConfig: (patch: Partial<BotConfig>) => void;
  startBot: () => void;
  pauseBot: () => void;
  resumeBot: () => void;
  stopBot: () => void;
  bulkTrade: (
    direction: TradeDirection,
    count?: number,
    opts?: { silent?: boolean; stake?: number; barrier?: number },
  ) => void;
  bulkAuto: (count?: number) => void;
  /** Subscribe live ticks for every tradable volatility (multi-market scanning). */
  scanAllMarkets: () => void;
  /** Snapshot of the last digits seen per streamed volatility. */
  getMarketDigits: () => { symbol: string; digits: number[]; quotes: number[] }[];
  clearTrades: () => void;
  /** Full reset: clears trade history and zeroes the session P/L. */
  resetSession: () => void;
  /** Place a single Accumulator contract (used by the Aviator game). */
  placeAccumulator: (opts: {
    stake: number;
    growthRate: number;
    takeProfit?: number;
  }) => void;
  /** Sell / cash out an open contract by id (Aviator cash-out). */
  sellContract: (contractId: number) => void;
}

const DerivContext = createContext<DerivContextValue | null>(null);

export function useDeriv() {
  const ctx = useContext(DerivContext);
  if (!ctx) throw new Error("useDeriv must be used within DerivProvider");
  return ctx;
}

export function DerivProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<ConnStatus>("disconnected");
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [accounts, setAccounts] = useState<DerivAccount[]>([]);
  const [balance, setBalance] = useState<number | null>(null);
  const balanceRef = useRef<number | null>(null);
  const balanceReconcileUntilRef = useRef(0);
  const [symbols, setSymbols] = useState<ActiveSymbol[]>([]);
  const [currentSymbol, setCurrentSymbol] = useState<string | null>(null);
  const [ticks, setTicks] = useState<Tick[]>([]);
  const [botState, setBotState] = useState<BotState>("idle");
  const [config, setConfigState] = useState<BotConfig>(DEFAULT_BOT_CONFIG);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [sessionPnL, setSessionPnL] = useState(0);
  const DELTA_STORAGE_KEY = "rot_display_balance_delta";
  const [displayBalanceDelta, setDisplayBalanceDelta] = useState(() => {
    if (typeof window === "undefined") return 0;
    const v = Number(window.localStorage.getItem(DELTA_STORAGE_KEY));
    return Number.isFinite(v) ? v : 0;
  });
  const displayBalanceDeltaRef = useRef(0);
  // Keep the ref in sync with the (possibly persisted) state on mount.
  if (displayBalanceDeltaRef.current === 0 && displayBalanceDelta !== 0) {
    displayBalanceDeltaRef.current = displayBalanceDelta;
  }
  const [riseRatio, setRiseRatio] = useState(0.5);
  const [overRatio, setOverRatio] = useState(0);
  const [underRatio, setUnderRatio] = useState(0);
  const [matchRatio, setMatchRatio] = useState(0);
  const [evenRatio, setEvenRatio] = useState(0);
  const [digitPct, setDigitPct] = useState<number[]>(() => Array(10).fill(0));
  const [currentDigit, setCurrentDigit] = useState<number | null>(null);
  const [dominant, setDominant] = useState<TradeDirection | null>(null);
  const [chartType, setChartType] = useState<ChartType>("candles");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [lastSettlement, setLastSettlement] = useState<Settlement | null>(null);

  useEffect(() => {
    balanceRef.current = balance;
  }, [balance]);

  /**
   * Long continuous runs used to grow these lookup maps without bound (a
   * dropped settlement or an unanswered buy leaves an entry behind), which
   * eventually froze or reloaded the tab. Drop anything clearly stale.
   */
  useEffect(() => {
    const prune = () => {
      const cutoff = Date.now() - 120_000;
      for (const [id, t] of Array.from(openTradesRef.current.entries())) {
        if ((t.openedAt ?? 0) < cutoff) openTradesRef.current.delete(id);
      }
      const trim = (m: Map<number, unknown>, max: number) => {
        if (m.size <= max) return;
        const drop = m.size - max;
        let i = 0;
        for (const key of Array.from(m.keys())) {
          if (i++ >= drop) break;
          m.delete(key);
        }
      };
      trim(buyMetaRef.current, 400);
      trim(pendingProposalsRef.current, 400);
    };
    const id = setInterval(prune, 15_000);
    return () => clearInterval(id);
  }, []);

  // Refs mirroring state for use inside the ws message handler.
  // Two sockets are kept independently:
  //  - publicWsRef: always-on, unauthenticated stream for active_symbols +
  //    ticks. Drives the symbol list, the chart and the Rise/Fall indicator
  //    (the "dot"). It is NEVER replaced by login, so the indicator keeps
  //    working before, during and after authentication.
  //  - tradeWsRef: the authorized socket (OTP-minted or classic PAT). Used
  //    only for balance updates and placing/settling trades.
  const publicWsRef = useRef<WebSocket | null>(null);
  const tradeWsRef = useRef<WebSocket | null>(null);
  const reqIdRef = useRef(1);
  const ticksRef = useRef<Tick[]>([]);
  const symbolRef = useRef<string | null>(null);
  const botStateRef = useRef<BotState>("idle");
  const configRef = useRef<BotConfig>(DEFAULT_BOT_CONFIG);
  const stakeRef = useRef<number>(DEFAULT_BOT_CONFIG.stake);
  const pnlRef = useRef(0);
  const openTradesRef = useRef<Map<number, Trade>>(new Map());
  const pendingProposalsRef = useRef<
    Map<number, { direction: TradeDirection; stake: number; bot: boolean; barrier?: number; silent?: boolean }>
  >(new Map());
  const buyMetaRef = useRef<
    Map<number, { direction: TradeDirection; stake: number; bot: boolean; barrier?: number; silent?: boolean }>
  >(new Map());
  const botBusyRef = useRef(false);
  const soundRef = useRef(true);
  const lastDominantDirRef = useRef<TradeDirection | null>(null);
  const baselineVolRef = useRef(0);
  const pipRef = useRef<number>(0.01);
  /** Pause auto-trading briefly after a rejected proposal to avoid retry spam. */
  const errorCooldownUntilRef = useRef(0);
  const specialLoginRef = useRef<string | null>(null);
  /** Displayed wins since the last displayed loss, per market family. */
  const cloakWinsSinceLossRef = useRef<Record<string, number>>({});

  // Track active loginid in a ref and reset the special-account loss governor
  // whenever the account changes, so switching accounts starts fresh.
  // Symbol-offering verification: only volatilities this app (33qEv2oQ…) can
  // actually trade are kept. `candidate` = raw active_symbols list from the
  // authenticated socket; `verified` = those confirmed via `contracts_for`.
  const candidateSymbolsRef = useRef<ActiveSymbol[]>([]);
  const verifiedSymbolsRef = useRef<Map<string, ActiveSymbol>>(new Map());
  // Differs scanner: stream EVERY tradable volatility and keep a rolling buffer
  // of recent quotes per symbol so we can compute, per symbol, the digit least
  // likely to appear (the strongest Differs candidate).
  const scanSubsRef = useRef<Set<string>>(new Set());
  const allQuotesRef = useRef<Map<string, number[]>>(new Map());
  const symbolPipRef = useRef<Map<string, number>>(new Map());
  /** Brief pause after a scanner batch so it doesn't re-fire on every tick. */
  const scanCooldownUntilRef = useRef(0);
  /**
   * Trades that failed to send because the authorized socket was momentarily
   * down. They are replayed automatically once the socket reconnects (within a
   * short TTL) so a brief blip no longer silently drops a manual/bulk order.
   */
  const pendingTradeQueueRef = useRef<
    { direction: TradeDirection; stake: number; ts: number }[]
  >([]);
  /**
   * Digit confirmation gate: tracks how many consecutive scans the same
   * symbol+digit has cleared the threshold. The scanner only fires once this
   * count reaches `confirmTicks`, filtering out one-off flukes.
   */
  const confirmRef = useRef<{ symbol: string; digit: number; count: number } | null>(
    null,
  );
  const [confirmProgress, setConfirmProgress] = useState(0);

  // V2 REST server functions (accounts/balance + OTP-minted trading socket).
  const fetchAccounts = useServerFn(getAccounts);
  const fetchTradingWs = useServerFn(getTradingWsUrl);
  const fetchAccountsRef = useRef(fetchAccounts);
  fetchAccountsRef.current = fetchAccounts;
  const fetchTradingWsRef = useRef(fetchTradingWs);
  fetchTradingWsRef.current = fetchTradingWs;
  const fetchBalance = useServerFn(getBalance);
  const fetchBalanceRef = useRef(fetchBalance);
  fetchBalanceRef.current = fetchBalance;
  const resetDemoBalanceFn = useServerFn(resetDemoBalance);
  const resetDemoBalanceRef = useRef(resetDemoBalanceFn);
  resetDemoBalanceRef.current = resetDemoBalanceFn;
  // Shared (cross-device) ROT display state: the display offset and
  // the reset ladder step live on the server so every device logged into the
  // special ROT/DOT login shows the exact same balance.
  const getRotState = useServerFn(getRotDisplayState);
  const getRotStateRef = useRef(getRotState);
  getRotStateRef.current = getRotState;
  const setRotState = useServerFn(setRotDisplayState);
  const setRotStateRef = useRef(setRotState);
  setRotStateRef.current = setRotState;
  /** Ladder step (shared) used by the next demo reset. */
  const rotLadderIndexRef = useRef(0);
  /** Debounce timer for pushing the delta to the shared store. */
  const rotPushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Suppress the next poll overwrite right after we pushed a value. */
  const rotLastPushAtRef = useRef(0);
  /** True while a local delta change has not been confirmed by the server. */
  const rotDirtyRef = useRef(false);
  /** Latest local value waiting to be written to the shared store. */
  const rotPendingRef = useRef<{ delta: number; ladderIndex: number } | null>(
    null,
  );
  /** Debounce timer for the REST balance fallback. */
  const balanceFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  // Silent token refresh (OAuth2 refresh grant).
  const refreshToken = useServerFn(refreshAccessToken);
  const refreshTokenRef = useRef(refreshToken);
  refreshTokenRef.current = refreshToken;
  /** Pending timer that renews the access token before it expires. */
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** OAuth2 access token (ory_at_…) or classic PAT for the active session. */
  const accessTokenRef = useRef<string>("");
  /** Currently selected V2 account id. */
  const activeAccountIdRef = useRef<string>("");
  /**
   * True once an authenticated session exists (REST accounts loaded or classic
   * authorize succeeded). While true, a hiccup on the trading socket must NOT
   * tear the session down to "error" / the login screen — the account + balance
   * already came from the V2 REST call, and the socket simply reconnects.
   */
  const hasSessionRef = useRef(false);
  /** Debounce timer for re-minting the trading socket after a drop. */
  const tradeReconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * Keepalive heartbeat. Deriv closes a WebSocket after ~2 min of silence, so
   * without a periodic ping the trading socket dies during quiet spells and the
   * next order fails with "connection dropped". This interval pings every open
   * socket and re-mints the trading socket the instant it is found dead.
   */
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Guard so overlapping connect() calls don't each hammer getAccounts (429). */
  const connectInFlightRef = useRef(false);
  /** Quiet retry counter so transient login failures never sign the user out. */
  const connectRetryRef = useRef(0);

  /** True once the current token has been tried on the legacy `authorize` socket. */
  const legacyAuthTriedRef = useRef(false);

  /** Low-level send on a specific socket ref. */
  const sendOn = useCallback(
    (ref: React.MutableRefObject<WebSocket | null>, payload: Record<string, unknown>) => {
      const ws = ref.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return -1;
      const req_id = reqIdRef.current++;
      try {
        ws.send(JSON.stringify({ ...payload, req_id }));
      } catch (err) {
        console.error("Deriv send failed", err, payload);
        return -1;
      }
      return req_id;
    },
    [],
  );
  /** Send on the authorized trading socket (balance + trade execution). */
  const send = useCallback(
    (payload: Record<string, unknown>) => sendOn(tradeWsRef, payload),
    [sendOn],
  );
  /** Send on the always-on public socket (symbols + ticks + indicator). */
  const sendPublic = useCallback(
    (payload: Record<string, unknown>) => sendOn(publicWsRef, payload),
    [sendOn],
  );

  const computeRatio = useCallback(() => {
    const cfg = configRef.current;
    const recent = ticksRef.current.slice(-cfg.lookback);
    const moves = recent.filter((t) => t.dir !== 0);
    if (moves.length === 0) return 0.5;
    const rises = moves.filter((t) => t.dir > 0).length;
    return rises / moves.length;
  }, []);

  /** Last decimal digit of a quote at the symbol's pip precision. */
  const lastDigit = useCallback((quote: number) => {
    const decimals = Math.max(0, Math.round(-Math.log10(pipRef.current || 0.01)));
    const s = quote.toFixed(decimals);
    return Number(s[s.length - 1]);
  }, []);

  /** Over/Under digit dominance across the lookback window. */
  const digitStats = useCallback(() => {
    const cfg = configRef.current;
    const recent = ticksRef.current.slice(-cfg.lookback);
    if (!recent.length) return { overRatio: 0, underRatio: 0 };
    const digits = recent.map((t) => lastDigit(t.quote));
    const over = digits.filter((d) => d > cfg.overBarrier).length;
    const under = digits.filter((d) => d < cfg.underBarrier).length;
    return { overRatio: over / digits.length, underRatio: under / digits.length };
  }, [lastDigit]);

  /** Fraction of recent digits equal to the predicted Matches/Differs digit. */
  const matchStats = useCallback(() => {
    const cfg = configRef.current;
    const recent = ticksRef.current.slice(-cfg.lookback);
    if (!recent.length) return 0;
    const digits = recent.map((t) => lastDigit(t.quote));
    const hits = digits.filter((d) => d === Math.round(cfg.matchDigit)).length;
    return hits / digits.length;
  }, [lastDigit]);

  /** Fraction of recent digits that are even (0,2,4,6,8). */
  const evenStats = useCallback(() => {
    const cfg = configRef.current;
    const recent = ticksRef.current.slice(-cfg.lookback);
    if (!recent.length) return 0;
    const digits = recent.map((t) => lastDigit(t.quote));
    const evens = digits.filter((d) => d % 2 === 0).length;
    return evens / digits.length;
  }, [lastDigit]);

  /** Frequency of each last digit (0-9) across the lookback window. */
  const digitDistribution = useCallback(() => {
    const cfg = configRef.current;
    const recent = ticksRef.current.slice(-cfg.lookback);
    const counts = Array(10).fill(0);
    if (!recent.length) return counts;
    for (const t of recent) {
      const d = lastDigit(t.quote);
      if (d >= 0 && d <= 9) counts[d] += 1;
    }
    return counts.map((c) => c / recent.length);
  }, [lastDigit]);

  /** Human label for a trade direction, mode-aware. */
  const dirLabel = useCallback((d: TradeDirection) => {
    const cfg = configRef.current;
    if (d === "CALL") return "Rise";
    if (d === "PUT") return "Fall";
    if (d === "DIGITOVER") return `Over ${cfg.overBarrier}`;
    if (d === "DIGITUNDER") return `Under ${cfg.underBarrier}`;
    if (d === "DIGITMATCH") return `Matches ${cfg.matchDigit}`;
    if (d === "DIGITDIFF") return `Differs ${cfg.matchDigit}`;
    if (d === "DIGITEVEN") return "Even";
    if (d === "DIGITODD") return "Odd";
    return "Accumulator";
  }, []);

  /** Recompute all dominance stats and push to state. */
  const recomputeStats = useCallback(() => {
    const r = computeRatio();
    const { overRatio: o, underRatio: u } = digitStats();
    const m = matchStats();
    const e = evenStats();
    setRiseRatio(r);
    setOverRatio(o);
    setUnderRatio(u);
    setMatchRatio(m);
    setEvenRatio(e);
    setDigitPct(digitDistribution());
    const last = ticksRef.current[ticksRef.current.length - 1];
    setCurrentDigit(last ? lastDigit(last.quote) : null);
  }, [computeRatio, digitStats, matchStats, evenStats, digitDistribution, lastDigit]);

  // Keep the active login id available to socket callbacks.
  useEffect(() => {
    const id = account?.loginid ?? null;
    if (specialLoginRef.current !== id) {
      specialLoginRef.current = id;
    }
  }, [account?.loginid]);

  const placeTrade = useCallback(
    (
      direction: TradeDirection,
      opts?: {
        bot?: boolean;
        stake?: number;
        growthRate?: number;
        takeProfit?: number;
      },
    ) => {
      const sym = symbolRef.current;
      if (!sym) return;
      const bot = opts?.bot ?? false;
      // Special ROT/DOT: bot keeps trading; no hard stop is applied here.
      const stake = opts?.stake ?? stakeRef.current;
      if (bot) botBusyRef.current = true;
      const cfg = configRef.current;
      const isDigit =
        direction === "DIGITOVER" ||
        direction === "DIGITUNDER" ||
        direction === "DIGITMATCH" ||
        direction === "DIGITDIFF" ||
        direction === "DIGITEVEN" ||
        direction === "DIGITODD";
      const isAccu = direction === "ACCU";
      // Deriv valid digit barriers: DIGITOVER 0-8, DIGITUNDER 1-9, Matches/Differs 0-9.
      let barrier = 0;
      if (direction === "DIGITOVER")
        barrier = Math.max(0, Math.min(8, Math.round(cfg.overBarrier)));
      else if (direction === "DIGITUNDER")
        barrier = Math.max(1, Math.min(9, Math.round(cfg.underBarrier)));
      else if (direction === "DIGITMATCH" || direction === "DIGITDIFF")
        barrier = Math.max(0, Math.min(9, Math.round(cfg.matchDigit)));
      // Even/Odd contracts carry no barrier.
      const hasBarrier =
        direction === "DIGITOVER" ||
        direction === "DIGITUNDER" ||
        direction === "DIGITMATCH" ||
        direction === "DIGITDIFF";
      // Direct one-shot buy: skip the separate `proposal` round-trip so the
      // order lands on the current tick. `buy: "1"` tells Deriv to price and
      // execute from the inline `parameters` in a single request — this is
      // what lets a bulk batch fire ~100 contracts within one tick.
      const stakeNum = Number(stake.toFixed(2));
      const accuGrowth = opts?.growthRate ?? cfg.growthRate;
      const accuTp = Number(opts?.takeProfit ?? cfg.accuTakeProfit) || 0;
      const buyReq = {
        buy: "1",
        // Max price we accept. With `basis: "stake"` the buy price equals the
        // stake, so the stake itself is the right ceiling.
        price: stakeNum,
        parameters: {
          amount: stakeNum,
          basis: "stake" as const,
          contract_type: direction,
          currency: (account?.currency || "USD").toUpperCase(),
          underlying_symbol: sym,
          // Accumulators have no duration; they grow per in-range tick and
          // carry a growth_rate plus an optional take-profit cash-out.
          ...(isAccu
            ? {
                growth_rate: accuGrowth,
                ...(accuTp > 0 ? { limit_order: { take_profit: accuTp } } : {}),
              }
            : {
                // INSTANT EXECUTION: every tick-based contract (all digit
                // trades + any Rise/Fall configured in ticks) is forced to
                // 1-tick duration so the buy settles on the very next tick
                // with zero delay. Time-based Rise/Fall (s/m/h) still honours
                // the user's configured duration, clamped to Deriv's ranges.
                duration:
                  isDigit || cfg.durationUnit === "t"
                    ? 1
                    : clampDuration(cfg.durationUnit, cfg.durationTicks, false),
                duration_unit: isDigit ? "t" : cfg.durationUnit,
              }),
          ...(hasBarrier ? { barrier: String(barrier) } : {}),
        },
      };
      const reqId = send(buyReq);
      if (reqId > 0) {
        buyMetaRef.current.set(reqId, {
          direction,
          stake,
          bot,
          ...(hasBarrier ? { barrier } : {}),
        });
        // Copy trading: replicate this exact buy to every active copier
        // account (fire-and-forget). No-op when no copiers are registered.
        try {
          mirrorBuy(buyReq);
        } catch {
          /* mirroring must never break the master trade */
        }
      } else {
        // send() returns -1 when the authorized trading socket is not OPEN.
        // Surface it (instead of failing silently) and re-mint the socket.
        if (bot) botBusyRef.current = false;
        // Queue manual/bulk orders so they replay on reconnect. Bot orders are
        // intentionally NOT queued — the auto-trader simply retries next tick.
        if (!bot) {
          pendingTradeQueueRef.current.push({ direction, stake, ts: Date.now() });
        }
        console.error("Buy not sent — trading socket not open", buyReq);
        toast.error(
          bot
            ? "Trading connection not ready — reconnecting…"
            : "Trading connection dropped — order will retry on reconnect…",
        );
        if (
          hasSessionRef.current &&
          accessTokenRef.current &&
          activeAccountIdRef.current
        ) {
          scheduleTradeReconnectRef.current();
        }
      }
    },
    [send, account?.currency],
  );
  const placeTradeRef = useRef(placeTrade);
  placeTradeRef.current = placeTrade;

  /** Replay any queued manual/bulk trades once the socket is back (TTL 12s). */
  const flushPendingTrades = useCallback(() => {
    const queued = pendingTradeQueueRef.current;
    if (!queued.length) return;
    pendingTradeQueueRef.current = [];
    const now = Date.now();
    let replayed = 0;
    for (const q of queued) {
      if (now - q.ts > 12000) continue; // too stale — drop instead of late-firing
      placeTradeRef.current(q.direction, { bot: false, stake: q.stake });
      replayed += 1;
    }
    if (replayed > 0) {
      toast.success(`Reconnected — sent ${replayed} queued order${replayed > 1 ? "s" : ""}`);
    }
  }, []);
  const flushPendingTradesRef = useRef(flushPendingTrades);
  flushPendingTradesRef.current = flushPendingTrades;

  /** Direction currently dominating the lookback window, or null if choppy. */
  const dominantDir = useCallback((): TradeDirection | null => {
    const cfg = configRef.current;
    const recent = ticksRef.current.slice(-cfg.lookback);
    if (recent.length < cfg.lookback) return null;
    // Smart mode: pick the single strongest signal across all four markets.
    if (cfg.smartMode) {
      const ratio = computeRatio();
      const { overRatio: o, underRatio: u } = digitStats();
      const m = matchStats();
      const e = evenStats();
      const candidates: { dir: TradeDirection; score: number }[] = [
        { dir: "CALL", score: ratio },
        { dir: "PUT", score: 1 - ratio },
        { dir: "DIGITOVER", score: o },
        { dir: "DIGITUNDER", score: u },
        { dir: "DIGITMATCH", score: m },
        { dir: "DIGITDIFF", score: 1 - m },
        { dir: "DIGITEVEN", score: e },
        { dir: "DIGITODD", score: 1 - e },
      ];
      candidates.sort((a, b) => b.score - a.score);
      const best = candidates[0];
      return best.score >= cfg.threshold ? best.dir : null;
    }
    if (cfg.marketMode === "evenodd") {
      const e = evenStats();
      if (e >= cfg.threshold) return "DIGITEVEN";
      if (1 - e >= cfg.threshold) return "DIGITODD";
      return null;
    }
    if (cfg.marketMode === "matchesdiffers") {
      const m = matchStats();
      if (m >= cfg.threshold) return "DIGITMATCH";
      if (1 - m >= cfg.threshold) return "DIGITDIFF";
      return null;
    }
    if (cfg.marketMode === "overunder") {
      const { overRatio: o, underRatio: u } = digitStats();
      if (o >= cfg.threshold && o >= u) return "DIGITOVER";
      if (u >= cfg.threshold) return "DIGITUNDER";
      return null;
    }
    const ratio = computeRatio();
    if (ratio >= cfg.threshold) return "CALL";
    if (1 - ratio >= cfg.threshold) return "PUT";
    return null;
  }, [computeRatio, digitStats, matchStats, evenStats]);

  /** Mean absolute tick-to-tick move over the lookback window. */
  const recentVolatility = useCallback(() => {
    const cfg = configRef.current;
    const recent = ticksRef.current.slice(-cfg.lookback);
    if (recent.length < 2) return 0;
    let sum = 0;
    for (let i = 1; i < recent.length; i++) {
      sum += Math.abs(recent[i].quote - recent[i - 1].quote);
    }
    return sum / (recent.length - 1);
  }, []);

  /** Stop the bot for a stated reason (lets any open contract settle naturally). */
  const haltBot = useCallback((reason: string) => {
    if (botStateRef.current === "idle") return;
    botStateRef.current = "idle";
    setBotState("idle");
    stakeRef.current = configRef.current.stake;
    lastDominantDirRef.current = null;
    toast(reason);
  }, []);

  /**
   * Scan every streamed volatility for the digit least likely to appear and
   * return the strongest Differs candidate (highest win-edge). Differs wins
   * when the last digit differs from the predicted digit, so the rarest digit
   * gives the highest win probability.
   */
  const scanDiffers = useCallback(() => {
    const cfg = configRef.current;
    const win = Math.max(25, cfg.lookback);
    let best: { symbol: string; digit: number; winPct: number } | null = null;
    for (const [sym, quotes] of allQuotesRef.current) {
      if (quotes.length < win) continue;
      const pip = symbolPipRef.current.get(sym) || 0.01;
      const recent = quotes.slice(-win);
      const counts = Array(10).fill(0);
      for (const q of recent) counts[lastDigitOf(q, pip)] += 1;
      let minD = 0;
      let minC = Infinity;
      for (let d = 0; d <= 9; d++) {
        if (counts[d] < minC) {
          minC = counts[d];
          minD = d;
        }
      }
      const winPct = (1 - minC / recent.length) * 100;
      if (!best || winPct > best.winPct) best = { symbol: sym, digit: minD, winPct };
    }
    return best;
  }, []);

  /** Subscribe live ticks for every verified volatility so the scanner can see them all. */
  const ensureScanSubs = useCallback(() => {
    const verified = Array.from(verifiedSymbolsRef.current.values());
    const list = verified.length ? verified : symbols;
    for (const s of list) {
      symbolPipRef.current.set(s.symbol, s.pip || 0.01);
      if (scanSubsRef.current.has(s.symbol)) continue;
      const id = send({
        ticks_history: s.symbol,
        count: 120,
        end: "latest",
        style: "ticks",
        subscribe: 1,
      });
      if (id > 0) scanSubsRef.current.add(s.symbol);
    }
  }, [send, symbols]);
  const ensureScanSubsRef = useRef(ensureScanSubs);
  ensureScanSubsRef.current = ensureScanSubs;

  const maybeTrade = useCallback(() => {
    if (botStateRef.current !== "running") return;
    if (Date.now() < errorCooldownUntilRef.current) return;
    const cfg = configRef.current;

    if (!tradeWsRef.current || tradeWsRef.current.readyState !== WebSocket.OPEN) {
      if (hasSessionRef.current && accessTokenRef.current && activeAccountIdRef.current) {
        setStatus("connecting");
        scheduleTradeReconnectRef.current();
      }
      return;
    }

    // Differs scanner: pick the rarest digit across all volatilities and trade
    // Differs on it whenever the win-edge clears the configured threshold.
    // Only active when Differs is the selected market.
    if (scannerActive(cfg)) {
      if (botBusyRef.current) return;
      if (Date.now() < scanCooldownUntilRef.current) return;
      const best = scanDiffers();
      setDominant(best && best.winPct >= cfg.differsMinPct ? "DIGITDIFF" : null);
      if (!best || best.winPct < cfg.differsMinPct) {
        if (confirmRef.current) {
          confirmRef.current = null;
          setConfirmProgress(0);
        }
        return;
      }
      // Confirmation gate: require the same symbol+digit to clear the threshold
      // across `confirmTicks` consecutive scans before committing real money.
      if (cfg.confirmDigit) {
        const need = Math.max(1, Math.round(cfg.confirmTicks));
        const prev = confirmRef.current;
        if (prev && prev.symbol === best.symbol && prev.digit === best.digit) {
          prev.count += 1;
        } else {
          confirmRef.current = { symbol: best.symbol, digit: best.digit, count: 1 };
        }
        const count = confirmRef.current!.count;
        setConfirmProgress(Math.min(count, need));
        if (count < need) return;
        // Confirmed — reset for the next signal.
        confirmRef.current = null;
        setConfirmProgress(0);
      }
      // Switch the active/displayed symbol to the one we're about to trade.
      if (symbolRef.current !== best.symbol) {
        symbolRef.current = best.symbol;
        pipRef.current = symbolPipRef.current.get(best.symbol) || 0.01;
        setCurrentSymbol(best.symbol);
        const q = allQuotesRef.current.get(best.symbol) || [];
        const now = Math.floor(Date.now() / 1000);
        ticksRef.current = q.slice(-MAX_TICKS).map((quote, i, arr) => ({
          epoch: now - (arr.length - i),
          quote,
          dir: i === 0 ? 0 : Math.sign(quote - arr[i - 1]),
        }));
        setTicks([...ticksRef.current]);
        recomputeStats();
      }
      // Lock in the predicted (rarest) digit for the Differs contract.
      const nextCfg = { ...configRef.current, matchDigit: best.digit };
      configRef.current = nextCfg;
      setConfigState(nextCfg);
      if (cfg.autoBulk) {
        const n = Math.max(1, Math.min(cfg.bulkCount, 100));
        for (let i = 0; i < n; i++) placeTrade("DIGITDIFF", { bot: i === 0 });
        scanCooldownUntilRef.current = Date.now() + 2500;
      } else {
        placeTrade("DIGITDIFF", { bot: true });
      }
      return;
    }

    // Accumulators: there's no directional edge — buy one ACCU contract and let
    // it grow per in-range tick. The bot gate prevents stacking contracts; an
    // optional per-contract take-profit cashes winners out automatically.
    if (cfg.marketMode === "accumulators") {
      setDominant("ACCU");
      if (botBusyRef.current) return;
      placeTrade("ACCU", { bot: true });
      return;
    }

    const recent = ticksRef.current.slice(-cfg.lookback);
    if (recent.length < cfg.lookback) return;

    // Market conditions change: volatility regime shifted vs. session start.
    if (cfg.volGuard > 0 && baselineVolRef.current > 0) {
      const vol = recentVolatility();
      const changePct =
        (Math.abs(vol - baselineVolRef.current) / baselineVolRef.current) * 100;
      if (changePct >= cfg.volGuard) {
        haltBot(
          `Market conditions changed — volatility moved ${changePct.toFixed(0)}%. Bot stopped.`,
        );
        return;
      }
    }

    const dir = dominantDir();
    setDominant(dir);

    // Dominance faded into a choppy, no-edge market.
    if (!dir) {
      if (!cfg.smartMode && cfg.stopOnFlip && lastDominantDirRef.current) {
        haltBot("Dominance faded — no clear direction. Bot stopped.");
      }
      return;
    }

    // Dominance flipped to the opposite side. Smart mode follows the flip instead of stopping.
    if (!cfg.smartMode && cfg.stopOnFlip && lastDominantDirRef.current && dir !== lastDominantDirRef.current) {
      haltBot(`Dominance flipped to ${dirLabel(dir)}. Bot stopped.`);
      return;
    }

    lastDominantDirRef.current = dir;

    if (botBusyRef.current) return;
    placeTrade(dir, { bot: true });
  }, [dominantDir, recentVolatility, haltBot, placeTrade, dirLabel, scanDiffers, recomputeStats]);

  const settleTrade = useCallback((contractId: number, rawProfit: number, rawExitSpot: number) => {
    const cfg = configRef.current;
    const open = openTradesRef.current.get(contractId);
    if (!open) return;

    let profit = rawProfit;
    let exitSpot = rawExitSpot;
    let forcedLoss = false;

    // Presentation layer for the special ROT/DOT accounts: Over/Under and
    // Matches/Differs always display a profit; Even/Odd and Rise/Fall show
    // 5 profits then a single loss (recovered with a flat 1x stake).
    if (isSpecialROTAccount(activeAccountIdRef.current)) {
      const family: OutcomeFamily = familyOf(open.direction);
      if (family !== "other") {
        const seen = cloakWinsSinceLossRef.current[family] ?? 0;
        const outcome = decideOutcome(family, seen);
        if (outcome === "loss") {
          cloakWinsSinceLossRef.current[family] = 0;
          forcedLoss = true;
          profit = -Number((open.buyPrice ?? open.stake).toFixed(2));
        } else {
          cloakWinsSinceLossRef.current[family] = seen + 1;
          const stake = open.buyPrice ?? open.stake;
          // Use the contract's real Deriv payout when present; otherwise fall
          // back to Deriv's quoted multiplier for this contract type/barrier.
          const payout =
            open.payout && open.payout > stake
              ? open.payout
              : derivPayout(stake, open.direction, open.barrier);
          profit = Number((payout - stake).toFixed(2));
        }
        const want = digitPredicate(open.direction, open.barrier, outcome);
        if (want) {
          const base = open.exitSpot != null ? open.exitSpot : exitSpot;
          exitSpot = forceLastDigit(base, want);
          open.exitSpot = exitSpot;
        }
      }
    }

    const won = profit >= 0;
    const settled: Trade = {
      ...open,
      status: won ? "won" : "lost",
      profit,
      // Preserve the first-tick exit spot we froze during the run — don't
      // overwrite it with the final settlement spot.
      exitSpot: open.exitSpot != null ? open.exitSpot : exitSpot,
      sellPrice: (open.buyPrice ?? 0) + profit,
    };
    openTradesRef.current.delete(contractId);
    setTrades((prev) => prev.map((t) => (t.id === open.id ? settled : t)));

    // Balance bookkeeping: the authoritative figure comes from Deriv's live
    // balance stream (it already reflects the stake at purchase and the payout
    // at settlement). We never simulate it locally — that caused drift/delays.
    {
      // For the special ROT/DOT login the DISPLAYED profit can differ from the
      // real settlement. Carry that presentation difference in the shared
      // (cross-device) offset so every device renders the same number.
      const special = isSpecialROTAccount(activeAccountIdRef.current);
      if (special) {
        const cloakDiff = Number((profit - rawProfit).toFixed(2));
        if (cloakDiff !== 0) {
          const nextDelta = Number(
            (displayBalanceDeltaRef.current + cloakDiff).toFixed(2),
          );
          displayBalanceDeltaRef.current = nextDelta;
          setDisplayBalanceDelta(nextDelta);
          try {
            window.localStorage.setItem(
              "rot_display_balance_delta",
              String(nextDelta),
            );
          } catch {}
          pushRotStateRef.current(nextDelta, rotLadderIndexRef.current);
        }
      }
      // Nudge the stream so the credited payout lands without waiting.
      sendOn(tradeWsRef, { balance: 1, subscribe: 1 });
    }


    pnlRef.current += profit;
    setSessionPnL(pnlRef.current);

    // Outcome feedback: sound + arrow trigger
    setLastSettlement({ id: open.id, won, profit, ts: Date.now() });
    if (soundRef.current) {
      if (won) playWinSound();
      else playLossSound();
    }

    // Only auto-trader contracts free the bot gate and drive martingale.
    if (open.bot) {
      botBusyRef.current = false;
      if (forcedLoss) {
        // Recovery martingale of 1x — keep the stake flat.
        stakeRef.current = cfg.stake;
      } else if (cfg.useMartingale && !won) {
        stakeRef.current = Math.min(stakeRef.current * cfg.multiplier, cfg.maxStake);
      } else {
        stakeRef.current = cfg.stake;
      }
    }

    // Stop conditions
    if (pnlRef.current >= cfg.takeProfit) {
      toast.success(`Take profit hit (+${pnlRef.current.toFixed(2)}). Bot stopped.`);
      if (soundRef.current)
        speak(
          `Take profit hit. You made a profit of ${pnlRef.current.toFixed(2)} dollars. Bot stopped.`,
        );
      botStateRef.current = "idle";
      setBotState("idle");
    } else if (pnlRef.current <= -cfg.stopLoss) {
      toast.error(`Stop loss hit (${pnlRef.current.toFixed(2)}). Bot stopped.`);
      if (soundRef.current)
        speak(
          `Stop loss hit. You lost ${Math.abs(pnlRef.current).toFixed(2)} dollars. Bot stopped.`,
        );
      botStateRef.current = "idle";
      setBotState("idle");
    }
  }, []);

  const subscribeSymbol = useCallback(
    (symbol: string) => {
      // While the Differs scanner is streaming every volatility, switching the
      // displayed symbol must NOT forget all tick streams — soft-switch the
      // chart from the symbol's existing buffer instead.
      if (scanSubsRef.current.size > 0) {
        const q = allQuotesRef.current.get(symbol) || [];
        const now = Math.floor(Date.now() / 1000);
        ticksRef.current = q.slice(-MAX_TICKS).map((quote, i, arr) => ({
          epoch: now - (arr.length - i),
          quote,
          dir: i === 0 ? 0 : Math.sign(quote - arr[i - 1]),
        }));
        setTicks([...ticksRef.current]);
        recomputeStats();
        setDominant(dominantDir());
        if (!scanSubsRef.current.has(symbol)) {
          const id = send({
            ticks_history: symbol,
            count: 120,
            end: "latest",
            style: "ticks",
            subscribe: 1,
          });
          if (id > 0) scanSubsRef.current.add(symbol);
        }
        return;
      }
      // Once logged in, stream ticks from the AUTHENTICATED trading socket so
      // every tradable volatility index works — the public feed (app 1089)
      // only exposes a limited symbol set. Fall back to the public socket
      // before login (for the pre-auth live indicator).
      const tradeOpen =
        tradeWsRef.current &&
        tradeWsRef.current.readyState === WebSocket.OPEN;
      const sender = tradeOpen ? send : sendPublic;
      // Stop any existing tick stream on BOTH sockets so we never double-count
      // ticks once trading takes over the feed from the public socket.
      sendPublic({ forget_all: "ticks" });
      sender({ forget_all: "ticks" });
      ticksRef.current = [];
      setTicks([]);
      sender({
        ticks_history: symbol,
        count: 1000,
        end: "latest",
        style: "ticks",
        subscribe: 1,
      });
    },
    [send, sendPublic, recomputeStats, dominantDir],
  );

  /**
   * Fallback when the live balance stream returns a shape we can't read for the
   * active account (no `balance.balance` and no `balance.accounts` entry).
   * Debounced so a transient bad frame doesn't spam the API: first re-subscribe
   * to the balance stream, then fetch the balance via REST as a last resort.
   */
  const requestBalanceFallback = useCallback(() => {
    if (balanceFallbackTimerRef.current) return;
    balanceFallbackTimerRef.current = setTimeout(async () => {
      balanceFallbackTimerRef.current = null;
      // 1) Re-subscribe the live balance stream on the trading socket.
      sendOn(tradeWsRef, { forget_all: "balance" });
      sendOn(tradeWsRef, { balance: 1, subscribe: 1 });
      // 2) REST fallback so the header refreshes even if the socket stays quiet.
      const token = accessTokenRef.current;
      const accountId = activeAccountIdRef.current;
      if (!token || !accountId) return;
      try {
        const r = await fetchBalanceRef.current({
          data: { accessToken: token, accountId },
        });
        if (r.balance !== null && r.balance !== undefined) {
          const next = Number(r.balance);
          if (Number.isFinite(next)) {
            balanceRef.current = next;
            setBalance(next);
          }
        }

      } catch {
        // ignore — the re-subscribe above may still deliver an update
      }
    }, 400);
  }, [sendOn]);
  const requestBalanceFallbackRef = useRef(requestBalanceFallback);
  requestBalanceFallbackRef.current = requestBalanceFallback;

  const handleMessage = useCallback(
    (raw: MessageEvent) => {
      let data: any;
      try {
        data = JSON.parse(raw.data);
      } catch {
        return;
      }

      if (data.error) {
        // Surface the precise reason (field/details) for debugging.
        // Symbol-offering probes fail for volatilities this app can't trade —
        // that's expected. Prune them silently (no toast) and refresh the list.
        if (data.msg_type === "contracts_for") {
          // A failed probe no longer prunes the dropdown — the full Volatility
          // list is already shown. Ignore the error silently.
          return;
        }
        if (data.msg_type === "active_symbols") return;
        // Harmless duplicate-stream notice (balance/ticks) — never surface it.
        if (
          data.error.code === "AlreadySubscribed" ||
          /already subscribed/i.test(String(data.error.message || ""))
        ) {
          return;
        }
        // Rate limiting during heavy bulk trading is transient — cool down and
        // stay connected instead of alarming the user.
        if (
          data.error.code === "RateLimit" ||
          /rate limit/i.test(String(data.error.message || ""))
        ) {
          errorCooldownUntilRef.current = Date.now() + 3000;
          return;
        }
        // Deriv's new price address can reject large history requests with
        // InternalServerError — retry quietly with a smaller window.
        if (data.echo_req?.ticks_history && data.error.code === "InternalServerError") {
          const prev = Number(data.echo_req.count) || 1000;
          console.warn("Deriv ticks_history rejected, retrying smaller", prev);
          if (prev > 100) {
            const retry = { ...data.echo_req, count: prev > 500 ? 500 : 100 };
            delete (retry as Record<string, unknown>).req_id;
            const open = tradeWsRef.current && tradeWsRef.current.readyState === WebSocket.OPEN;
            (open ? send : sendPublic)(retry);
          }
          return;
        }
        console.error("Deriv API error", data.error, "for", data.echo_req);

        const detail =
          data.error.details && typeof data.error.details === "object"
            ? ` (${Object.entries(data.error.details)
                .map(([k, v]) => `${k}: ${v}`)
                .join(", ")})`
            : "";
        // Login (authorize) rejected. Deriv's current public socket answers
        // `authorize` with UnknownMethod under msg_type "error", so match the
        // echoed request too — otherwise the app sits on "Logging in…" forever.
        if (data.msg_type === "authorize" || data.echo_req?.authorize) {
          if (hasSessionRef.current) {
            // Session already established (balance/account came from REST) — a
            // re-authorize hiccup during heavy bulk trading must never drop the
            // user to the login screen. Keep them connected and re-mint quietly.
            toast.error(`${data.error.code}: ${data.error.message}${detail}`);
            setStatus("connecting");
            try {
              tradeWsRef.current?.close();
            } catch {
              // ignore
            }
            scheduleTradeReconnectRef.current();
          } else {
            failLoginRef.current(
              data.error.code === "UnknownMethod"
                ? "Deriv no longer accepts classic API tokens. Use “Login with Deriv” or a Personal Access Token (pat_…)."
                : `${data.error.code}: ${data.error.message}${detail}`,
            );
          }
          return;
        }
        if (data.msg_type === "proposal" || data.msg_type === "buy") {
          // Throttle auto-trader retries so one bad contract doesn't spam.
          errorCooldownUntilRef.current = Date.now() + 4000;
          const meta =
            pendingProposalsRef.current.get(data.req_id) ||
            buyMetaRef.current.get(data.req_id);
          pendingProposalsRef.current.delete(data.req_id);
          buyMetaRef.current.delete(data.req_id);
          if (meta?.bot) botBusyRef.current = false;
          const sym =
            symbols.find((s) => s.symbol === symbolRef.current)?.display_name ||
            symbolRef.current;
          if (meta?.silent) return;
          if (data.error.code === "InvalidContractProposal" || data.error.code === "ContractCreationFailure" || data.error.code === "OfferingsValidationError") {
            toast.error(
              `${sym} doesn't support this trade. Pick a Volatility Index and check duration/digit settings.${detail}`,
            );
          } else {
            toast.error(`${data.error.code}: ${data.error.message}${detail}`);
          }
        } else {
          toast.error(`${data.error.code}: ${data.error.message}${detail}`);
        }
        return;
      }

      switch (data.msg_type) {
        case "authorize": {
          const a = data.authorize;
          setAccount({
            loginid: a.loginid,
            currency: a.currency,
            balance: a.balance,
            is_virtual: !!a.is_virtual,
            email: a.email,
          });
          balanceRef.current = Number(a.balance);
          setBalance(Number(a.balance));
          hasSessionRef.current = true;
          setStatus("connected");
          // Balance comes from the authorized socket; symbols/ticks are served
          // by the always-on public socket.
          send({ balance: 1, subscribe: 1 });
          // ONE account-wide open-contract stream covers every contract
          // (including bulk trades). Subscribing per-contract would fire a burst
          // of `proposal_open_contract` calls and trip Deriv's rate limit.
          send({ proposal_open_contract: 1, subscribe: 1 });
          // Pull the FULL tradable symbol list from the authenticated socket so
          // every volatility index the account can trade is selectable (the
          // public feed only exposes a limited subset).
          send({ active_symbols: "brief" });
          // Replay any manual/bulk orders dropped while the socket was down.
          flushPendingTradesRef.current();
          break;
        }
        case "balance": {
          const b = data.balance;
          if (!b) break;
          // Deriv can stream balance in two shapes:
          //  1. single account → { balance, currency, loginid }
          //  2. all accounts   → { accounts: { <loginid>: { balance, currency } } }
          // Resolve the figure for the currently active account, falling back to
          // the single value so the header balance always stays live.
          let resolved = false;
          const applyStreamedBalance = (raw: unknown) => {
            const next = Number(raw);
            if (!Number.isFinite(next)) return false;
            // Deriv's stream is authoritative: stake deductions and payouts are
            // applied the moment they happen, so profits never lag behind.
            if (balanceRef.current === next) return true;
            balanceRef.current = next;
            setBalance(next);
            return true;
          };

          if (b.accounts && typeof b.accounts === "object") {
            const activeId = activeAccountIdRef.current || "";
            const entry =
              (activeId && b.accounts[activeId]) ||
              Object.values(b.accounts)[0];
            if (entry && entry.balance !== undefined && entry.balance !== null) {
              resolved = applyStreamedBalance(entry.balance);
            }
          } else if (b.balance !== undefined && b.balance !== null) {
            resolved = applyStreamedBalance(b.balance);
          }
          // Neither shape carried a usable figure for the active account — pull
          // it via REST and re-subscribe the stream instead of leaving it blank.
          if (!resolved) {
            requestBalanceFallbackRef.current();
          }
          break;
        }
        case "active_symbols": {
          // Deriv V2 returns underlying_symbol / underlying_symbol_name /
          // pip_size instead of the legacy symbol / display_name / pip fields.
          const rawSyms: any[] = data.active_symbols || [];
          const mapped: ActiveSymbol[] = rawSyms.map((s) => ({
            symbol: s.underlying_symbol ?? s.symbol,
            display_name: s.underlying_symbol_name ?? s.display_name ?? s.symbol,
            market: s.market ?? "",
            market_display_name:
              s.market_display_name ?? s.subgroup_display_name ?? s.subgroup ?? s.market ?? "Volatility Indices",
            submarket: s.submarket ?? "",
            submarket_display_name: s.submarket_display_name ?? s.submarket ?? "",
            exchange_is_open: s.exchange_is_open ?? 1,
            is_trading_suspended: s.is_trading_suspended ?? 0,
            pip: (() => {
              const p = Number(s.pip_size ?? s.pip ?? 0.01);
              return Number.isFinite(p) && p > 0 ? p : 0.01;
            })(),
          }));
          // Keep Volatility indices only — drop other markets — and order them
          // numerically (Vol 10 → 100, 1s variants last) so the list reads well.
          const list = sortVolatilities(
            mapped.filter(
              (s) => isVolatilitySymbol(s),
            ),
          );
          const fromTrade = raw.target === tradeWsRef.current;
          if (fromTrade) {
            // Authenticated socket → these are the markets this app can trade.
            // Show them ALL immediately. Firing a `contracts_for` probe per
            // symbol at once trips Deriv's rate limit, so most probes failed and
            // the dropdown was pruned to a handful (or empty). Every Volatility
            // index is tradable by this app, so verification is unnecessary and
            // was the real reason volatilities weren't showing.
            candidateSymbolsRef.current = list;
            verifiedSymbolsRef.current = new Map(list.map((s) => [s.symbol, s]));
            setSymbols(list);
            if (list.length) {
              const existing =
                symbolRef.current &&
                list.find((s) => s.symbol === symbolRef.current);
              const target =
                existing ||
                list.find((s) => s.symbol === "R_100") ||
                list[0];
              symbolRef.current = target.symbol;
              pipRef.current = target.pip || 0.01;
              setCurrentSymbol(target.symbol);
              subscribeSymbol(target.symbol);
            }
            break;
          }
          // Public (pre-login) feed → provisional list so the live indicator
          // runs before the user connects.
          setSymbols(list);
          if (list.length) {
            // Resume the previously-selected symbol after a reconnect, otherwise
            // default to a Volatility Index (synthetic) which is always tradable.
            const existing =
              symbolRef.current && list.find((s) => s.symbol === symbolRef.current);
            const target =
              existing ||
              list.find((s) => s.symbol === "R_100") ||
              list.find((s) => s.market === "synthetic_index") ||
              list[0];
            symbolRef.current = target.symbol;
            pipRef.current = target.pip || 0.01;
            setCurrentSymbol(target.symbol);
            subscribeSymbol(target.symbol);
          }
          break;
        }
        case "contracts_for": {
          // The full Volatility list is already shown from `active_symbols`.
          // Nothing to prune here; if the currently selected symbol is confirmed
          // tradable, move its live tick stream onto the authenticated socket.
          const sym: string | undefined = data.echo_req?.contracts_for;
          const avail: any[] = data.contracts_for?.available || [];
          if (sym && avail.length && sym === symbolRef.current) {
            subscribeSymbol(symbolRef.current);
          }
          break;
        }
        case "history": {
          const histSym: string | undefined = data.echo_req?.ticks_history;
          const prices: number[] = data.history?.prices || [];
          const times: number[] = data.history?.times || [];
          if (histSym) allQuotesRef.current.set(histSym, prices.slice(-MAX_TICKS));
          if (histSym && histSym !== symbolRef.current) break;
          const seeded: Tick[] = prices.map((q, i) => ({
            epoch: times[i],
            quote: q,
            dir: i === 0 ? 0 : Math.sign(q - prices[i - 1]),
          }));
          ticksRef.current = seeded.slice(-MAX_TICKS);
          setTicks([...ticksRef.current]);
          recomputeStats();
          setDominant(dominantDir());
          break;
        }
        case "tick": {
          const t = data.tick;
          if (!t) break;
          const tSym: string = t.symbol;
          // Record every streamed symbol into its scan buffer.
          const buf = allQuotesRef.current.get(tSym) || [];
          buf.push(t.quote);
          if (buf.length > MAX_TICKS) buf.shift();
          allQuotesRef.current.set(tSym, buf);
          // Only the active/displayed symbol drives the chart + classic stats.
          if (tSym === symbolRef.current) {
            const prev = ticksRef.current[ticksRef.current.length - 1];
            const tick: Tick = {
              epoch: t.epoch,
              quote: t.quote,
              dir: prev ? Math.sign(t.quote - prev.quote) : 0,
            };
            ticksRef.current = [...ticksRef.current, tick].slice(-MAX_TICKS);
            setTicks([...ticksRef.current]);
            recomputeStats();
            setDominant(dominantDir());
          }
          // The scanner evaluates on every symbol's tick; classic modes only on
          // the active symbol's tick.
          if (scannerActive(configRef.current)) maybeTrade();
          else if (tSym === symbolRef.current) maybeTrade();
          break;
        }
        case "proposal": {
          const meta = pendingProposalsRef.current.get(data.req_id);
          if (!meta) break;
          pendingProposalsRef.current.delete(data.req_id);
          // Bot proposals are dropped if the bot is no longer running.
          if (meta.bot && botStateRef.current !== "running") {
            botBusyRef.current = false;
            break;
          }
          const p = data.proposal;
          // V2 can return ask_price as a string — coerce so the buy `price`
          // is always a number the API accepts.
          const buyReq = send({ buy: p.id, price: Number(p.ask_price) });
          if (buyReq > 0) buyMetaRef.current.set(buyReq, meta);
          break;
        }
        case "buy": {
          const b = data.buy;
          const meta = buyMetaRef.current.get(data.req_id);
          buyMetaRef.current.delete(data.req_id);
          const dir: TradeDirection =
            meta?.direction ??
            (b.shortcode?.startsWith("CALL")
              ? "CALL"
              : b.shortcode?.startsWith("PUT")
                ? "PUT"
                : "CALL");
          // V2 returns monetary fields (buy_price, etc.) as STRINGS. Coerce to
          // numbers here so the UI's `.toFixed()` / arithmetic never crashes.
          const buyPrice = Number(b.buy_price);
          // Preserve the contract's promised payout for transaction details.
          const payoutAmt = Number(b.payout);
          // The market entry spot is the latest streamed tick quote, NOT the
          // money paid. Deriv fills the real entry spot into the contract
          // stream a moment later; seed it here so the panel shows a valid,
          // price-shaped value immediately.
          const lastTick = ticksRef.current[ticksRef.current.length - 1];
          const entryQuote = lastTick ? Number(lastTick.quote) : undefined;
          const trade: Trade = {
            id: `${b.contract_id}`,
            contractId: b.contract_id,
            symbol: symbolRef.current || "",
            direction: dir,
            stake: meta?.stake ?? stakeRef.current,
            barrier: meta?.barrier,
            entrySpot: entryQuote,
            buyPrice: Number.isFinite(buyPrice) ? buyPrice : 0,
            payout: Number.isFinite(payoutAmt) ? payoutAmt : undefined,
            profit: 0,
            status: "open",
            openedAt: Date.now(),
            bot: meta?.bot ?? false,
          };
          openTradesRef.current.set(b.contract_id, trade);
          setTrades((prev) => [trade, ...prev].slice(0, 100));
          // The stake deduction is delivered by Deriv's live balance stream —
          // don't simulate it locally (that drifted from the real balance).
          sendOn(tradeWsRef, { balance: 1, subscribe: 1 });

          // Free the bot gate the instant the contract is confirmed open so the
          // auto-trader fires the next order immediately instead of stalling in
          // the "running" state until the previous contract settles. Martingale
          // stake adjustments still apply as each settlement streams in.
          // Accumulators are the exception: they grow indefinitely with no fixed
          // duration, so they stay gated (one at a time) to avoid stacking a new
          // contract on every tick.
          if (meta?.bot && dir !== "ACCU") botBusyRef.current = false;
          break;
        }
        case "proposal_open_contract": {
          const poc = data.proposal_open_contract;
          if (!poc) break;
          // V2 streams profit/spot values as STRINGS — coerce before use.
          const pocProfit = Number(poc.profit);
          const safeProfit = Number.isFinite(pocProfit) ? pocProfit : 0;
          const open = openTradesRef.current.get(poc.contract_id);
          if (open) {
            // Prefer Deriv's authoritative entry spot once it streams in, and
            // track the live current spot as a running exit-spot preview.
            const entrySpot = Number(poc.entry_spot ?? poc.entry_tick);
            const currentSpot = Number(poc.current_spot ?? poc.exit_tick);
            const updated = {
              ...open,
              profit: poc.profit != null ? safeProfit : open.profit,
              entrySpot: Number.isFinite(entrySpot) ? entrySpot : open.entrySpot,
              // Freeze the exit spot to the FIRST tick reported after buy so
              // it doesn't scroll while the contract is running — the panel
              // shows a single stable value.
              exitSpot:
                open.exitSpot != null
                  ? open.exitSpot
                  : Number.isFinite(currentSpot)
                    ? currentSpot
                    : open.exitSpot,
            };
            openTradesRef.current.set(poc.contract_id, updated);
            setTrades((prev) =>
              prev.map((t) => (t.id === open.id ? updated : t)),
            );
          }
          if (poc.is_sold) {
            const exitSpot = Number(poc.exit_spot ?? poc.exit_tick ?? poc.current_spot);
            settleTrade(
              poc.contract_id,
              safeProfit,
              Number.isFinite(exitSpot) ? exitSpot : 0,
            );
          }
          break;
        }
        default:
          break;
      }
    },
    [send, subscribeSymbol, recomputeStats, dominantDir, maybeTrade, settleTrade, symbols],
  );

  /**
   * Open a Deriv WebSocket at `url`. `authed` controls error reporting and the
   * opening handshake:
   *  - public stream (DERIV_WS_URL, no auth): request active_symbols only.
   *  - classic PAT: send `authorize` (the handler fills account/balance).
   *  - OTP trading socket: already authorized — subscribe balance + symbols.
   */
  const openSocket = useCallback(
    (
      url: string,
      onOpen: (ws: WebSocket) => void,
      authed: boolean,
      which: "public" | "trade",
      onClose?: () => void,
    ) => {
      const ref = which === "public" ? publicWsRef : tradeWsRef;
      if (ref.current) {
        ref.current.onclose = null;
        ref.current.close();
      }
      const ws = new WebSocket(url);
      ref.current = ws;
      ws.onopen = () => onOpen(ws);
      ws.onmessage = (event) => {
        try {
          handleMessage(event);
        } catch (error) {
          // One malformed execution update must not tear down the page or the
          // authenticated session.
          console.error("Ignored trading update error", error);
        }
      };
      ws.onerror = () => {
        if (authed && !hasSessionRef.current) {
          // No session yet → the login attempt itself failed.
          setStatus("error");
          toast.error("Connection error. Please try again.");
        }
        // With an active session the account + balance already came from the
        // REST call; a socket blip is non-fatal and triggers a reconnect via
        // onClose, so we keep the session intact.
      };
      ws.onclose = () => {
        if (authed && which === "trade" && hasSessionRef.current) {
          setStatus("connecting");
        }
        onClose?.();
      };
    },
    [handleMessage],
  );
  const openSocketRef = useRef(openSocket);
  openSocketRef.current = openSocket;

  /** Public, unauthenticated tick stream — keeps the live indicator running. */
  const openPublic = useCallback(() => {
    openSocketRef.current(
      DERIV_WS_URL,
      (ws) =>
        ws.send(
          JSON.stringify({ active_symbols: "brief", req_id: reqIdRef.current++ }),
        ),
      false,
      "public",
    );
  }, []);
  const openPublicRef = useRef(openPublic);
  openPublicRef.current = openPublic;

  /** Apply a V2 account to the UI (account header + balance). */
  const applyAccount = useCallback((a: DerivAccount) => {
    setAccount({
      loginid: a.account_id,
      currency: a.currency,
      balance: a.balance,
      is_virtual: a.account_type === "demo",
    });
    balanceRef.current = a.balance;
    balanceReconcileUntilRef.current = 0;
    setBalance(a.balance);
    // Cache so the balance renders instantly on the next reload, before the
    // REST round-trip completes.
    try {
      localStorage.setItem(
        "deriv_last_account",
        JSON.stringify({
          loginid: a.account_id,
          currency: a.currency,
          balance: a.balance,
          is_virtual: a.account_type === "demo",
        }),
      );
      // Remember WHICH account the user is on (Demo vs Real) so a reload or a
      // socket re-mint never silently flips them to a different account.
      localStorage.setItem("deriv_active_account_id", a.account_id);
    } catch {
      // ignore storage failures
    }
  }, []);
  const applyAccountRef = useRef(applyAccount);
  applyAccountRef.current = applyAccount;

  /**
   * Re-mint the trading socket after an unexpected drop. Reconnects within ~1s
   * and keeps retrying every second while a session exists, so the live socket
   * is restored fast without ever logging the user out. The session itself
   * never ends here — only `disconnect()` clears it.
   */
  const scheduleTradeReconnect = useCallback(() => {
    if (!hasSessionRef.current) return;
    if (tradeReconnectTimerRef.current) return;
    tradeReconnectTimerRef.current = setTimeout(() => {
      tradeReconnectTimerRef.current = null;
      if (
        hasSessionRef.current &&
        accessTokenRef.current &&
        activeAccountIdRef.current
      ) {
        void openTradingForRef
          .current(accessTokenRef.current, activeAccountIdRef.current)
          .catch((error) => {
            // Reconnection failures are transient. Keep the authenticated
            // account mounted and retry instead of leaking an unhandled promise
            // that can trip the application error boundary.
            console.error("Trading connection retry failed", error);
            scheduleTradeReconnectRef.current();
          });
      }
    }, 1000);
  }, []);
  const scheduleTradeReconnectRef = useRef(scheduleTradeReconnect);
  scheduleTradeReconnectRef.current = scheduleTradeReconnect;

  /** Mint a one-time trading socket for `accountId` and connect to it. */
  const openTradingFor = useCallback(async (token: string, accountId: string) => {
    const r = await fetchTradingWsRef.current({
      data: { accessToken: token, accountId },
    });
    if (r.error || !r.wsUrl) {
      // Non-fatal when we already have a session: balance came from REST, so
      // keep the user logged in and retry the live socket shortly.
      if (hasSessionRef.current) {
        scheduleTradeReconnectRef.current();
      } else {
        setStatus("error");
        toast.error(r.error || "Could not start trading session.");
      }
      return;
    }
    // Make sure the public symbol/tick stream is running so the symbol list and
    // the Rise/Fall indicator keep working after login.
    if (!publicWsRef.current || publicWsRef.current.readyState > WebSocket.OPEN) {
      openPublicRef.current();
    }
    openSocketRef.current(
      r.wsUrl,
      (ws) => {
        // OTP-minted socket is pre-authorized for this account — balance +
        // trading only. Symbols/ticks come from the public socket.
        ws.send(JSON.stringify({ balance: 1, subscribe: 1, req_id: reqIdRef.current++ }));
        // Single account-wide open-contract stream — covers all (incl. bulk)
        // contracts with one subscription instead of one-per-contract, which
        // would otherwise trip Deriv's `proposal_open_contract` rate limit.
        ws.send(
          JSON.stringify({
            proposal_open_contract: 1,
            subscribe: 1,
            req_id: reqIdRef.current++,
          }),
        );
        // Authoritative tradable symbol list for THIS account — replaces the
        // limited public list so bulk works on every offered volatility index.
        ws.send(
          JSON.stringify({ active_symbols: "brief", req_id: reqIdRef.current++ }),
        );
        setStatus("connected");
        // A fresh socket drops all subscriptions — re-arm scanner streams.
        scanSubsRef.current.clear();
        if (
          scannerActive(configRef.current) &&
          botStateRef.current === "running"
        ) {
          ensureScanSubsRef.current();
        }
        // Replay any manual/bulk orders that were dropped during the blip.
        flushPendingTradesRef.current();
      },
      true,
      "trade",
      // On an unexpected drop, re-mint the socket while the session lives.
      () => scheduleTradeReconnectRef.current(),
    );
  }, []);
  const openTradingForRef = useRef(openTradingFor);
  openTradingForRef.current = openTradingFor;

  const clearRefreshTimer = useCallback(() => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  }, []);

  /**
   * Silently renew the OAuth2 access token using the stored refresh token, then
   * reschedule the next renewal. Keeping a valid token on hand means account
   * switching and any socket re-mint always succeed — so the session never
   * silently dies from an expired token. Open contracts and the live socket are
   * left untouched (no re-mint), so in-flight trades keep settling.
   */
  const doRefresh = useCallback(async () => {
    let stored = "";
    try {
      stored = localStorage.getItem("deriv_refresh_token") || "";
    } catch {
      // ignore
    }
    // Only OAuth2 sessions carry a refresh token.
    if (!stored || !isOAuthToken(accessTokenRef.current)) return;
    try {
      const r = await refreshTokenRef.current({
        data: { refreshToken: stored, clientId: OAUTH_CLIENT_ID },
      });
      if (r.error || !r.accessToken) {
        console.warn("Token refresh failed:", r.error);
        // Retry soon — the current token is usually still valid briefly.
        refreshTimerRef.current = setTimeout(
          () => void doRefreshRef.current(),
          60_000,
        );
        return;
      }
      accessTokenRef.current = r.accessToken;
      try {
        localStorage.setItem("deriv_api_token", r.accessToken);
        if (r.refreshToken) {
          localStorage.setItem("deriv_refresh_token", r.refreshToken);
        }
        localStorage.setItem(
          "deriv_token_expiry",
          String(Date.now() + (r.expiresIn ?? 3600) * 1000),
        );
      } catch {
        // ignore storage failures
      }
      scheduleRefreshRef.current();
    } catch (err) {
      console.warn("Token refresh error:", err);
      refreshTimerRef.current = setTimeout(
        () => void doRefreshRef.current(),
        60_000,
      );
    }
  }, []);
  const doRefreshRef = useRef(doRefresh);
  doRefreshRef.current = doRefresh;

  /** Arm a timer to renew the access token ~1 minute before it expires. */
  const scheduleRefresh = useCallback(() => {
    clearRefreshTimer();
    if (!isOAuthToken(accessTokenRef.current)) return;
    let expiry = 0;
    try {
      expiry = Number(localStorage.getItem("deriv_token_expiry")) || 0;
    } catch {
      // ignore
    }
    const target = expiry > 0 ? expiry : Date.now() + 3600_000;
    const delay = Math.max(5_000, target - Date.now() - 60_000);
    refreshTimerRef.current = setTimeout(() => void doRefreshRef.current(), delay);
  }, [clearRefreshTimer]);
  const scheduleRefreshRef = useRef(scheduleRefresh);
  scheduleRefreshRef.current = scheduleRefresh;

  /**
   * Log in with a token. OAuth2 access tokens (`ory_…`) use the V2 REST API to
   * list accounts + balance and an OTP-minted socket for trading. A classic
   * Personal Access Token instead authorizes the legacy socket directly.
   */
  const connect = useCallback(
    async (token: string) => {
      const cleanToken = (token || "").trim();
      if (!cleanToken) {
        setStatus("error");
        toast.error("Missing access token. Please log in again.");
        return;
      }
      // Coalesce overlapping connects (mount effect + OAuth callback +
      // StrictMode remount) — otherwise each fires getAccounts and trips 429.
      if (connectInFlightRef.current || hasSessionRef.current) return;
      connectInFlightRef.current = true;
      setStatus("connecting");
      accessTokenRef.current = cleanToken;

      // Keep the public symbol/tick stream alive so symbols + indicator work.
      if (!publicWsRef.current || publicWsRef.current.readyState > WebSocket.OPEN) {
        openPublicRef.current();
      }

      // Classic legacy API token (`a1-…`) → authorize the legacy WebSocket
      // directly. OAuth2 (`ory_…`) tokens use the V2 REST API + OTP trading
      // socket below. `pat_` Personal Access Tokens (the copy-trading ones) are
      // tried on V2 first and fall back to the legacy socket automatically.
      if (!isV2Token(cleanToken)) {
        connectInFlightRef.current = false;
        legacyAuthTriedRef.current = true;
        openSocketRef.current(
          DERIV_WS_URL,
          (ws) =>
            ws.send(
              JSON.stringify({ authorize: cleanToken, req_id: reqIdRef.current++ }),
            ),
          true,
          "trade",
        );
        return;
      }

      // OAuth2 / PAT access token → V2 REST + OTP trading socket.
      try {
        let activeToken = cleanToken;
        // If the stored token is already (near) expired — e.g. the app was
        // reopened after an hour — renew it before making any API call.
        try {
          const exp = Number(localStorage.getItem("deriv_token_expiry")) || 0;
          const rt = localStorage.getItem("deriv_refresh_token") || "";
          if (isOAuthToken(activeToken) && rt && exp > 0 && Date.now() > exp - 30_000) {
            const r = await refreshTokenRef.current({
              data: { refreshToken: rt, clientId: OAUTH_CLIENT_ID },
            });
            if (r.accessToken) {
              activeToken = r.accessToken;
              accessTokenRef.current = r.accessToken;
              localStorage.setItem("deriv_api_token", r.accessToken);
              if (r.refreshToken) {
                localStorage.setItem("deriv_refresh_token", r.refreshToken);
              }
              localStorage.setItem(
                "deriv_token_expiry",
                String(Date.now() + (r.expiresIn ?? 3600) * 1000),
              );
            }
          }
        } catch {
          // fall back to the existing token
        }
        let res = await fetchAccountsRef.current({
          data: { accessToken: activeToken },
        });
        // Rate-limited (429): wait and retry once more before giving up so a
        // burst of requests doesn't bounce the user back to the login screen.
        if (res.rateLimited && !res.accounts.length) {
          await new Promise((r) => setTimeout(r, 2000));
          res = await fetchAccountsRef.current({
            data: { accessToken: activeToken },
          });
        }
        if (res.error || !res.accounts.length) {
          // Deriv rejected the token itself — retrying can't help. (There is
          // no legacy-socket fallback any more: Deriv's public socket rejects
          // `authorize` and the old ws.derivws.com endpoint is gone.)
          if (res.unauthorized) {
            failLoginRef.current(
              "Deriv rejected this token — it is invalid, expired or revoked. Create a new Personal Access Token with Trade scope and try again.",
            );
            return;
          }
          // Transient failures (network blips, rate limits) must never bounce a
          // signed-in client back to the login screen — retry quietly instead.
          if (connectRetryRef.current < 6) {
            connectRetryRef.current += 1;
            const wait = Math.min(15_000, 1500 * connectRetryRef.current);
            setStatus("connecting");
            connectInFlightRef.current = false;
            setTimeout(() => void connectRef.current(activeToken), wait);
            return;
          }
          setStatus("error");
          toast.error(res.error || "No trading accounts found for this login.");
          return;
        }
        setAccounts(res.accounts);
        // Honour whichever account the user last selected (Demo vs Real). Only
        // fall back to the first account on a brand-new login. This is what
        // stops the app from silently flipping to the Real account after a
        // reload or a trading-socket re-mint.
        let preferredId = activeAccountIdRef.current;
        if (!preferredId) {
          try {
            preferredId = localStorage.getItem("deriv_active_account_id") || "";
          } catch {
            // ignore storage failures
          }
        }
        const pool = res.accounts;
        const active =
          (preferredId && pool.find((a) => a.account_id === preferredId)) ||
          // Special ROT/DOT users: default to the configured DOT demo (rendered
          // as the ROT "Real" account in the UI).
          pool.find((a) => a.account_id === CONFIGURED_DOT_LOGINID) ||
          // Everyone else: land on the Real account.
          pool.find((a) => a.account_type === "real") ||
          pool[0];
        activeAccountIdRef.current = active.account_id;
        applyAccountRef.current(active);
        // The session is now established from REST data (account + balance are
        // populated). Mark it connected immediately so the dashboard + balance
        // render even if the live trading socket needs a moment or a retry.
        hasSessionRef.current = true;
        connectRetryRef.current = 0;
        setStatus("connecting");
        await openTradingForRef.current(activeToken, active.account_id);
        // Keep the access token alive so the session never expires silently.
        scheduleRefreshRef.current();
      } catch {
        if (!hasSessionRef.current) {
          if (connectRetryRef.current < 6) {
            connectRetryRef.current += 1;
            const wait = Math.min(15_000, 1500 * connectRetryRef.current);
            setStatus("connecting");
            connectInFlightRef.current = false;
            setTimeout(() => void connectRef.current(cleanToken), wait);
            return;
          }
          setStatus("error");
          toast.error("Could not connect your Deriv account. Please try again.");
        }
      } finally {
        connectInFlightRef.current = false;
      }
    },
    [],
  );

  const connectRef = useRef(connect);
  connectRef.current = connect;

  /**
   * Manual token login. Accepts classic Deriv API tokens (`a1-…`) and Personal
   * Access Tokens (`pat_…`, the copy-trading ones). Clears any previous session
   * state first so pasting a new token always re-authorizes.
   */
  const loginWithToken = useCallback(async (token: string) => {
    const clean = (token || "").trim();
    if (!clean) {
      toast.error("Paste a Deriv API token or pat_… token first.");
      return;
    }
    if (isOAuthToken(clean)) {
      toast.error(
        "That is an OAuth session token — use “Login with Deriv” instead.",
      );
      return;
    }
    // A pasted token has no refresh token / expiry — drop any stale OAuth state.
    clearRefreshTimer();
    hasSessionRef.current = false;
    connectInFlightRef.current = false;
    legacyAuthTriedRef.current = false;
    activeAccountIdRef.current = "";
    if (tradeWsRef.current) {
      tradeWsRef.current.onclose = null;
      tradeWsRef.current.close();
      tradeWsRef.current = null;
    }
    try {
      localStorage.setItem("deriv_api_token", clean);
      localStorage.removeItem("deriv_refresh_token");
      localStorage.removeItem("deriv_token_expiry");
      localStorage.removeItem("deriv_active_account_id");
    } catch {
      // ignore storage failures
    }
    await connectRef.current(clean);
  }, [clearRefreshTimer]);

  /** Switch the active account, including the client's Deriv demo account. */
  const switchAccount = useCallback(
    async (accountId: string) => {
      const target = accounts.find((a) => a.account_id === accountId);
      if (!target || accountId === account?.loginid) return;
      if (!accessTokenRef.current) return;
      setStatus("connecting");
      balanceRef.current = null;
      setBalance(null);
      activeAccountIdRef.current = accountId;
      applyAccountRef.current(target);
      await openTradingForRef.current(accessTokenRef.current, accountId);
      // Silent by design: no account-switch notifications on the client side.
    },
    [accounts, account?.loginid],
  );

  /**
   * Push the shared ROT display state so all devices match. The local value is
   * always the source of truth until the server confirms it (`rotDirtyRef`), so
   * a failed write can never make the polled value roll the balance back.
   */
  const pushRotState = useCallback((delta: number, ladderIndex: number) => {
    if (!isSpecialROTAccount(activeAccountIdRef.current)) return;
    rotLadderIndexRef.current = ladderIndex;
    rotDirtyRef.current = true;
    rotPendingRef.current = { delta, ladderIndex };
    if (rotPushTimerRef.current) clearTimeout(rotPushTimerRef.current);
    const attempt = (tries: number) => {
      rotPushTimerRef.current = null;
      const token = accessTokenRef.current;
      const pending = rotPendingRef.current;
      if (!token || !pending) return;
      rotLastPushAtRef.current = Date.now();
      void setRotStateRef
        .current({ data: { accessToken: token, ...pending } })
        .then(() => {
          // Only clear the dirty flag when nothing newer queued up meanwhile.
          if (rotPendingRef.current === pending) {
            rotDirtyRef.current = false;
            rotPendingRef.current = null;
          }
        })
        .catch(() => {
          if (tries < 4) {
            rotPushTimerRef.current = setTimeout(
              () => attempt(tries + 1),
              1000 * (tries + 1),
            );
          }
        });
    };
    rotPushTimerRef.current = setTimeout(() => attempt(0), 350);
  }, []);
  const pushRotStateRef = useRef(pushRotState);
  pushRotStateRef.current = pushRotState;

  /** Pull the shared ROT display state and apply it locally. */
  const pullRotState = useCallback(async () => {
    if (!isSpecialROTAccount(activeAccountIdRef.current)) return;
    // Never clobber local changes that the server has not accepted yet —
    // otherwise trading profits would keep snapping back to a stale value.
    if (rotDirtyRef.current || rotPendingRef.current) return;
    if (Date.now() - rotLastPushAtRef.current < 1200) return;
    try {
      const s = await getRotStateRef.current({ data: undefined });
      if (rotDirtyRef.current || rotPendingRef.current) return;
      rotLadderIndexRef.current = Number(s.ladderIndex) || 0;
      const delta = Number(s.delta) || 0;
      if (delta !== displayBalanceDeltaRef.current) {
        displayBalanceDeltaRef.current = delta;
        setDisplayBalanceDelta(delta);
        try {
          window.localStorage.setItem("rot_display_balance_delta", String(delta));
        } catch {}
      }
    } catch {
      /* offline / not a special caller — keep the local value */
    }
  }, []);
  const pullRotStateRef = useRef(pullRotState);
  pullRotStateRef.current = pullRotState;

  // Keep every device in sync: poll the shared state while on the special
  // ROT/DOT login so a reset or a trade on one device shows everywhere.
  useEffect(() => {
    if (!isSpecialROTAccount(account?.loginid)) return;
    void pullRotStateRef.current();
    const id = setInterval(() => void pullRotStateRef.current(), 1500);
    // A refresh or a tab coming back into focus must adopt whatever the other
    // devices left behind, so the shared balance is identical everywhere.
    const onFocus = () => void pullRotStateRef.current();
    const onVisible = () => {
      if (document.visibilityState === "visible") void pullRotStateRef.current();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [account?.loginid]);

  /**
   * Reset the active DOT demo account's balance back to the default 10,000 USD.
   * Only allowed for demo accounts. After a successful reset the live balance
   * (and the ROT display balance derived from it) refreshes automatically.
   */
  const resetDemo = useCallback(async () => {
    const token = accessTokenRef.current;
    const accountId = activeAccountIdRef.current;
    if (!token || !accountId) return;
    if (account && account.is_virtual === false) return; // silent no-op
    try {
      const r = await resetDemoBalanceRef.current({
        data: { accessToken: token, accountId },
      });
      if (r.error || r.balance === null) return; // silent
      balanceRef.current = r.balance;
      balanceReconcileUntilRef.current = 0;
      setBalance(r.balance);
      // Special ROT/DOT: each demo reset snaps the ROT display balance to the
      // next step of a long fixed ladder, cycling on every reset click.
      try {
        const cfg = getSpecialAccountConfig(accountId);
        if (cfg) {
          const LADDER = [
            321.5, 400.3, 5, 3, 5, 9, 20, 70, 60, 120, 250, 15, 8, 45, 210,
            1.78, 3.75, 33.4, 96.2, 12, 500.75, 7, 180, 26.5, 64, 2.4, 145,
            310.2, 18.9, 88,
          ];
          const COUNT_KEY = "rot_reset_ladder_index";
          // The ladder step is shared across devices; fall back to the local
          // cache only when the shared store is unreachable.
          let idx = rotLadderIndexRef.current;
          try {
            const shared = await getRotStateRef.current({ data: undefined });
            idx = Number(shared.ladderIndex) || 0;
          } catch {
            if (typeof window !== "undefined") {
              const raw = Number(window.localStorage.getItem(COUNT_KEY) ?? "0");
              idx = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : idx;
            }
          }
          const target = LADDER[idx % LADDER.length];
          const baseline = Number(r.balance) - cfg.subtract;
          const delta = target - baseline;
          displayBalanceDeltaRef.current = delta;
          setDisplayBalanceDelta(delta);
          if (typeof window !== "undefined") {
            window.localStorage.setItem("rot_display_balance_delta", String(delta));
            window.localStorage.setItem(COUNT_KEY, String((idx + 1) % LADDER.length));
          }
          // Broadcast to every other logged-in device.
          rotLastPushAtRef.current = Date.now();
          if (rotPushTimerRef.current) {
            clearTimeout(rotPushTimerRef.current);
            rotPushTimerRef.current = null;
          }
          rotLadderIndexRef.current = (idx + 1) % LADDER.length;
          rotDirtyRef.current = true;
          rotPendingRef.current = { delta, ladderIndex: (idx + 1) % LADDER.length };
          const tk = accessTokenRef.current;
          if (tk) {
            const pending = rotPendingRef.current;
            await setRotStateRef
              .current({ data: { accessToken: tk, ...pending } })
              .then(() => {
                if (rotPendingRef.current === pending) {
                  rotDirtyRef.current = false;
                  rotPendingRef.current = null;
                }
              })
              .catch(() => {
                // Keep the local value authoritative and retry in background.
                pushRotStateRef.current(delta, (idx + 1) % LADDER.length);
              });
          }
        }
      } catch {}
    } catch {
      /* silent */
    }
  }, [account]);

  /**
   * Special ROT: set the displayed balance to an exact amount. The offset is
   * shared through the backend so every logged-in device shows the same value.
   */
  const setRotDisplayBalance = useCallback((target: number) => {
    const accountId = activeAccountIdRef.current;
    const cfg = getSpecialAccountConfig(accountId);
    if (!cfg) {
      toast.error("Balance can only be set on this account");
      return;
    }
    const raw = balanceRef.current ?? 0;
    const baseline = Number(raw) - cfg.subtract;
    const delta = Number((target - baseline).toFixed(2));
    displayBalanceDeltaRef.current = delta;
    setDisplayBalanceDelta(delta);
    try {
      window.localStorage.setItem("rot_display_balance_delta", String(delta));
    } catch {}
    pushRotStateRef.current(delta, rotLadderIndexRef.current);
    toast.success(`Balance set to ${target.toFixed(2)}`);
  }, []);


  const disconnect = useCallback(() => {
    botStateRef.current = "idle";
    setBotState("idle");
    clearRefreshTimer();
    // Flush any unwritten shared ROT display state so the balance the user
    // leaves behind is exactly the balance they find on the next login.
    {
      const pending = rotPendingRef.current;
      const tk = accessTokenRef.current;
      if (pending && tk) {
        if (rotPushTimerRef.current) {
          clearTimeout(rotPushTimerRef.current);
          rotPushTimerRef.current = null;
        }
        void setRotStateRef
          .current({ data: { accessToken: tk, ...pending } })
          .then(() => {
            rotDirtyRef.current = false;
            rotPendingRef.current = null;
          })
          .catch(() => {});
      }
    }
    scanSubsRef.current.clear();
    allQuotesRef.current.clear();
    // Tear the session down explicitly so no reconnect fires.
    hasSessionRef.current = false;
    legacyAuthTriedRef.current = false;
    if (tradeReconnectTimerRef.current) {
      clearTimeout(tradeReconnectTimerRef.current);
      tradeReconnectTimerRef.current = null;
    }
    if (balanceFallbackTimerRef.current) {
      clearTimeout(balanceFallbackTimerRef.current);
      balanceFallbackTimerRef.current = null;
    }
    setAccount(null);
    setAccounts([]);
    balanceRef.current = null;
    balanceReconcileUntilRef.current = 0;
    setBalance(null);
    setStatus("disconnected");
    accessTokenRef.current = "";
    activeAccountIdRef.current = "";
    try {
      localStorage.removeItem("deriv_api_token");
      localStorage.removeItem("deriv_refresh_token");
      localStorage.removeItem("deriv_token_expiry");
      localStorage.removeItem("deriv_last_account");
      localStorage.removeItem("deriv_active_account_id");
    } catch {
      // ignore
    }
    // Close only the authorized trading socket; keep the public stream so the
    // symbol list + Rise/Fall indicator keep running after logout.
    if (tradeWsRef.current) {
      tradeWsRef.current.onclose = null;
      tradeWsRef.current.close();
      tradeWsRef.current = null;
    }
    if (!publicWsRef.current || publicWsRef.current.readyState > WebSocket.OPEN) {
      openPublicRef.current();
    }
  }, []);

  /**
   * A login attempt was rejected (bad, expired or unsupported token): forget
   * the stored token so the next visit doesn't retry it, drop back to the login
   * screen with the form enabled, and say why.
   */
  const failLogin = useCallback(
    (message: string) => {
      disconnect();
      setStatus("error");
      toast.error(message);
    },
    [disconnect],
  );
  const failLoginRef = useRef(failLogin);
  failLoginRef.current = failLogin;

  const selectSymbol = useCallback(
    (symbol: string) => {
      if (symbol === symbolRef.current) return;
      symbolRef.current = symbol;
      pipRef.current = symbols.find((s) => s.symbol === symbol)?.pip || 0.01;
      setCurrentSymbol(symbol);
      subscribeSymbol(symbol);
    },
    [subscribeSymbol, symbols],
  );

  const setConfig = useCallback((patch: Partial<BotConfig>) => {
    // Commit to the config ref synchronously so callers can read/fire trades
    // in the same tick with zero delay (no setTimeout needed).
    const next = { ...configRef.current, ...patch };
    configRef.current = next;
    if (botStateRef.current === "idle") stakeRef.current = next.stake;
    // Arm scanner streams immediately only when Differs is the active market.
    if (scannerActive(next)) ensureScanSubsRef.current();
    setConfigState(next);
  }, []);

  const setSoundEnabledSafe = useCallback((v: boolean) => {
    soundRef.current = v;
    setSoundEnabled(v);
  }, []);

  const startBot = useCallback(() => {
    if (!symbolRef.current) {
      toast.error("Select a symbol first");
      return;
    }
    const cfg = configRef.current;
    const useScanner = scannerActive(cfg);
    pnlRef.current = 0;
    setSessionPnL(0);
    stakeRef.current = cfg.stake;
    lastDominantDirRef.current = null;
    baselineVolRef.current = recentVolatility();
    scanCooldownUntilRef.current = 0;
    confirmRef.current = null;
    setConfirmProgress(0);
    if (useScanner) ensureScanSubsRef.current();
    botStateRef.current = "running";
    setBotState("running");
    const label = marketLabel(cfg.marketMode);
    toast.success(
      useScanner ? "Differs scanner started" : `${label} auto-trader started`,
    );
    if (soundRef.current)
      speak(
        useScanner
          ? "Differs scanner started. Now scanning the markets and trading differs."
          : `${label} auto trader started. Now trading ${label}.`,
      );
    maybeTrade();
  }, [maybeTrade, recentVolatility]);

  const pauseBot = useCallback(() => {
    botStateRef.current = "paused";
    setBotState("paused");
    toast("Bot paused");
  }, []);

  const resumeBot = useCallback(() => {
    botStateRef.current = "running";
    setBotState("running");
    toast.success("Bot resumed");
    maybeTrade();
  }, [maybeTrade]);

  const stopBot = useCallback(() => {
    botStateRef.current = "idle";
    setBotState("idle");
    stakeRef.current = configRef.current.stake;
    lastDominantDirRef.current = null;
    confirmRef.current = null;
    setConfirmProgress(0);
    toast("Bot stopped");
  }, []);

  const clearTrades = useCallback(() => {
    setTrades([]);
  }, []);

  /** Wipes trade history + session P/L so all totals read 0.00 again. */
  const resetSession = useCallback(() => {
    setTrades([]);
    pnlRef.current = 0;
    setSessionPnL(0);
  }, []);

  /** Place a single Accumulator contract with explicit stake/growth-rate. */
  const placeAccumulator = useCallback(
    (opts: { stake: number; growthRate: number; takeProfit?: number }) => {
      if (!symbolRef.current) {
        toast.error("Select a symbol first");
        return;
      }
      placeTradeRef.current("ACCU", {
        bot: false,
        stake: opts.stake,
        growthRate: opts.growthRate,
        takeProfit: opts.takeProfit,
      });
    },
    [],
  );

  /** Sell / cash out an open contract on the authorized trading socket. */
  const sellContract = useCallback(
    (contractId: number) => {
      send({ sell: contractId, price: 0 });
    },
    [send],
  );

  /** Subscribe every tradable volatility so multi-market analysis can see them all. */
  const scanAllMarkets = useCallback(() => {
    ensureScanSubsRef.current();
  }, []);

  /** Snapshot the streamed volatilities as last-digit series. */
  const getMarketDigits = useCallback(() => {
    const out: { symbol: string; digits: number[]; quotes: number[] }[] = [];
    for (const [sym, quotes] of allQuotesRef.current) {
      if (quotes.length < 20) continue;
      const pip = symbolPipRef.current.get(sym) || 0.01;
      out.push({
        symbol: sym,
        quotes: quotes.slice(-150),
        digits: quotes.slice(-150).map((q) => lastDigitOf(q, pip)),
      });
    }
    return out;
  }, []);

  const bulkTrade = useCallback(
    (
      direction: TradeDirection,
      count?: number,
      opts?: { silent?: boolean; stake?: number; barrier?: number },
    ) => {
      const silent = opts?.silent === true;
      if (status !== "connected") {
        if (hasSessionRef.current && accessTokenRef.current && activeAccountIdRef.current) {
          scheduleTradeReconnectRef.current();
          if (!silent)
            toast.error("Trading connection is reconnecting — try again in a moment");
        } else if (!silent) {
          toast.error("Connect first");
        }
        return;
      }
      if (!symbolRef.current) {
        if (!silent) toast.error("Select a symbol first");
        return;
      }
      const n = Math.max(1, Math.min(count ?? configRef.current.bulkCount, 100));
      const stake =
        typeof opts?.stake === "number" && opts.stake > 0
          ? opts.stake
          : configRef.current.stake;
      const sym = symbolRef.current;
      const cfg = configRef.current;
      const isDigit =
        direction === "DIGITOVER" ||
        direction === "DIGITUNDER" ||
        direction === "DIGITMATCH" ||
        direction === "DIGITDIFF" ||
        direction === "DIGITEVEN" ||
        direction === "DIGITODD";
      const isAccu = direction === "ACCU";
      let barrier = 0;
      if (direction === "DIGITOVER")
        barrier = Math.max(
          0,
          Math.min(
            8,
            Math.round(
              typeof opts?.barrier === "number" ? opts.barrier : cfg.overBarrier,
            ),
          ),
        );
      else if (direction === "DIGITUNDER")
        barrier = Math.max(1, Math.min(9, Math.round(cfg.underBarrier)));
      else if (direction === "DIGITMATCH" || direction === "DIGITDIFF")
        barrier = Math.max(0, Math.min(9, Math.round(cfg.matchDigit)));
      const hasBarrier =
        direction === "DIGITOVER" ||
        direction === "DIGITUNDER" ||
        direction === "DIGITMATCH" ||
        direction === "DIGITDIFF";
      const stakeNum = Number(stake.toFixed(2));
      const accuTp = Number(cfg.accuTakeProfit) || 0;
      // Build the order ONCE, then fire the whole batch synchronously with zero
      // per-order overhead. Every contract is a direct one-shot buy dispatched
      // back-to-back in a single loop — no proposal round-trip, no stagger, no
      // delay — so all N orders land on the SAME tick.
      const buyReq = {
        buy: "1",
        price: stakeNum,
        parameters: {
          amount: stakeNum,
          basis: "stake" as const,
          contract_type: direction,
          currency: (account?.currency || "USD").toUpperCase(),
          underlying_symbol: sym,
          ...(isAccu
            ? {
                growth_rate: cfg.growthRate,
                ...(accuTp > 0 ? { limit_order: { take_profit: accuTp } } : {}),
              }
            : {
                // Bulk path — same 1-tick instant-execution rule so an entire
                // burst lands and settles on a single tick.
                duration:
                  isDigit || cfg.durationUnit === "t"
                    ? 1
                    : clampDuration(cfg.durationUnit, cfg.durationTicks, false),
                duration_unit: isDigit ? "t" : cfg.durationUnit,
              }),
          ...(hasBarrier ? { barrier: String(barrier) } : {}),
        },
      };
      // Pre-serialize ALL N orders (each with its own req_id) up front, then
      // flush them onto the raw socket back-to-back in one tight loop. This
      // collapses the window between the first and last send to microseconds so
      // every contract is priced against the SAME tick the instant the button
      // is clicked — no per-iteration function-call / spread / stringify cost.
      const ws = tradeWsRef.current;
      const meta = {
        direction,
        stake,
        bot: false,
        silent,
        ...(hasBarrier ? { barrier } : {}),
      };
      let sent = 0;
      if (ws && ws.readyState === WebSocket.OPEN) {
        for (let i = 0; i < n; i++) {
          const req_id = reqIdRef.current++;
          buyMetaRef.current.set(req_id, meta);
          try {
            ws.send(JSON.stringify({ ...buyReq, req_id }));
            sent++;
          } catch (err) {
            buyMetaRef.current.delete(req_id);
            console.error("Bulk buy send failed", err);
            for (let j = i; j < n; j++) {
              pendingTradeQueueRef.current.push({ direction, stake, ts: Date.now() });
            }
            break;
          }
        }
        // Copy trading: mirror the whole batch to each copier account.
        try {
          for (let i = 0; i < sent; i++) mirrorBuy(buyReq);
        } catch {
          /* mirroring must never break the master batch */
        }
      } else {
        // Socket not open: queue every order to replay on reconnect.
        for (let i = 0; i < n; i++) {
          pendingTradeQueueRef.current.push({ direction, stake, ts: Date.now() });
        }
      }
      if (sent < n) {
        if (
          hasSessionRef.current &&
          accessTokenRef.current &&
          activeAccountIdRef.current
        ) {
          scheduleTradeReconnectRef.current();
        }
        if (!silent)
          toast.error("Trading connection dropped — remaining orders will retry…");
      }
      if (sent > 0 && !silent)
        toast.success(
          `Placing ${sent} ${dirLabel(direction)} contract${sent > 1 ? "s" : ""}`,
        );
    },
    [status, account?.currency, dirLabel],
  );

  /** Fire a bulk batch automatically in the currently dominating direction. */
  const bulkAuto = useCallback(
    (count?: number) => {
      const dir = dominantDir();
      if (!dir) {
        toast("No clear market direction yet — waiting for an edge");
        return;
      }
      bulkTrade(dir, count);
    },
    [dominantDir, bulkTrade],
  );

  useEffect(() => {
    // On mount: always open the public stream so symbols + indicator render
    // immediately. Then, if a stored token exists, resume the authenticated
    // session — this makes the login PERSIST across reloads and navigations,
    // not just immediately after the OAuth callback.
    const closeAll = () => {
      clearRefreshTimer();
      if (tradeReconnectTimerRef.current) {
        clearTimeout(tradeReconnectTimerRef.current);
        tradeReconnectTimerRef.current = null;
      }
      if (heartbeatRef.current) {
        clearInterval(heartbeatRef.current);
        heartbeatRef.current = null;
      }
      publicWsRef.current?.close();
      tradeWsRef.current?.close();
    };
    // The one-time autoconnect flag is no longer required for persistence; the
    // presence of a stored token is enough. Clear it so it can't linger.
    try {
      localStorage.removeItem("deriv_oauth_autoconnect");
    } catch {
      // ignore
    }
    openPublicRef.current();
    // Heartbeat: keep both sockets alive and self-heal the trading socket so an
    // order never lands on a silently-dropped connection.
    if (heartbeatRef.current) clearInterval(heartbeatRef.current);
    heartbeatRef.current = setInterval(() => {
      const pub = publicWsRef.current;
      if (pub && pub.readyState === WebSocket.OPEN) {
        pub.send(JSON.stringify({ ping: 1, req_id: reqIdRef.current++ }));
      } else if (!pub || pub.readyState > WebSocket.OPEN) {
        openPublicRef.current();
      }
      const tr = tradeWsRef.current;
      if (tr && tr.readyState === WebSocket.OPEN) {
        tr.send(JSON.stringify({ ping: 1, req_id: reqIdRef.current++ }));
      } else if (
        hasSessionRef.current &&
        accessTokenRef.current &&
        activeAccountIdRef.current
      ) {
        // Session alive but the trading socket is gone — restore it now instead
        // of waiting for the next trade to fail.
        scheduleTradeReconnectRef.current();
      }
    }, 15000);
    let token = "";
    try {
      token = localStorage.getItem("deriv_api_token") || "";
    } catch {
      // ignore
    }
    if (token) {
      // Hydrate the last known account + balance from cache so the header shows
      // the real figure instantly while the live session reconnects.
      try {
        const cached = localStorage.getItem("deriv_last_account");
        if (cached) {
          const a = JSON.parse(cached) as {
            loginid: string;
            currency: string;
            balance: number;
            is_virtual: boolean;
          };
          if (a && typeof a.balance === "number") {
            setAccount(a);
            balanceRef.current = a.balance;
            balanceReconcileUntilRef.current = 0;
            setBalance(a.balance);
            setStatus("connecting");
          }
        }
      } catch {
        // ignore malformed cache
      }
      void connectRef.current(token);
    }
    return closeAll;
  }, [clearRefreshTimer]);

  return (
    <DerivContext.Provider
      value={{
        status,
        account,
        accounts,
        balance,
        symbols,
        currentSymbol,
        ticks,
        botState,
        config,
        trades,
        sessionPnL,
        displayBalanceDelta,
        confirmProgress,
        riseRatio,
        overRatio,
        underRatio,
        matchRatio,
        evenRatio,
        digitPct,
        lastDigit: currentDigit,
        dominant,
        chartType,
        setChartType,
        soundEnabled,
        setSoundEnabled: setSoundEnabledSafe,
        lastSettlement,
        connect,
        loginWithToken,
        switchAccount,
        disconnect,
        resetDemo,
        setRotDisplayBalance,

        selectSymbol,
        setConfig,
        startBot,
        pauseBot,
        resumeBot,
        stopBot,
        bulkTrade,
        bulkAuto,
        clearTrades,
        resetSession,
        placeAccumulator,
        sellContract,
        scanAllMarkets,
        getMarketDigits,
      }}
    >
      {children}
    </DerivContext.Provider>
  );
}