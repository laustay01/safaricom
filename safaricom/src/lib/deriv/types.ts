export interface ActiveSymbol {
  symbol: string;
  display_name: string;
  market: string;
  market_display_name: string;
  submarket: string;
  submarket_display_name: string;
  exchange_is_open: number;
  is_trading_suspended: number;
  pip: number;
}

export interface Tick {
  epoch: number;
  quote: number;
  /** direction relative to previous tick: 1 rise, -1 fall, 0 flat */
  dir: number;
}

export interface AccountInfo {
  loginid: string;
  currency: string;
  balance: number;
  is_virtual: boolean;
  email?: string;
}

export type TradeDirection =
  | "CALL"
  | "PUT"
  | "DIGITOVER"
  | "DIGITUNDER"
  | "DIGITMATCH"
  | "DIGITDIFF"
  | "DIGITEVEN"
  | "DIGITODD"
  | "ACCU";

/** Which market family the bot trades. */
export type MarketMode =
  | "risefall"
  | "overunder"
  | "matchesdiffers"
  | "evenodd"
  | "accumulators";

export type TradeStatus = "open" | "won" | "lost";

/** Contract duration unit: ticks, seconds, minutes, hours. */
export type DurationUnit = "t" | "s" | "m" | "h";

export interface Trade {
  id: string;
  contractId?: number;
  symbol: string;
  direction: TradeDirection;
  stake: number;
  /** digit barrier for DIGITOVER/DIGITUNDER trades (recorded at trade time) */
  barrier?: number;
  entrySpot?: number;
  exitSpot?: number;
  /** price paid to open the contract */
  buyPrice?: number;
  /** payout received when the contract is sold/settled */
  sellPrice?: number;
  /** full payout amount promised by the proposal (used for realistic P/L math) */
  payout?: number;
  profit: number;
  status: TradeStatus;
  openedAt: number;
  /** true when placed by the auto-trader (drives martingale / gating) */
  bot?: boolean;
}

export interface BotConfig {
  stake: number;
  durationTicks: number;
  /** time-frame unit for Rise/Fall contracts (digits always use ticks) */
  durationUnit: DurationUnit;
  lookback: number;
  /** required dominance edge (e.g. 0.6 = 60% of recent ticks one way) */
  threshold: number;
  useMartingale: boolean;
  multiplier: number;
  maxStake: number;
  stopLoss: number;
  takeProfit: number;
  /** number of contracts to fire per bulk trade */
  bulkCount: number;
  /** halt the bot when the dominant direction reverses or fades */
  stopOnFlip: boolean;
  /** % change in volatility (vs. bot start) that halts the bot. 0 = off */
  volGuard: number;
  /** which market family is active: Rise/Fall or Over/Under digits */
  marketMode: MarketMode;
  /** "Over" digit barrier (DIGITOVER wins when last digit > barrier) */
  overBarrier: number;
  /** "Under" digit barrier (DIGITUNDER wins when last digit < barrier) */
  underBarrier: number;
  /** predicted digit for Matches/Differs (DIGITMATCH wins when last digit == it) */
  matchDigit: number;
  /** when true the auto-trader picks the single strongest of Rise/Fall/Over/Under each tick */
  smartMode: boolean;
  /**
   * Differs scanner: the auto-trader scans every tradable volatility, finds the
   * digit least likely to appear, and trades Differs on it across symbols.
   */
  differsScanner: boolean;
  /** minimum Differs win-edge (%) required before the scanner fires (e.g. 95) */
  differsMinPct: number;
  /** when true the auto-trader fires a bulk batch (bulkCount) per signal */
  autoBulk: boolean;
  /**
   * Require the rarest digit to be confirmed (stay the same symbol+digit above
   * threshold) across `confirmTicks` consecutive scans before the auto-trader
   * fires. Filters out one-off flukes to escape avoidable losses.
   */
  confirmDigit: boolean;
  /** number of consecutive confirming scans required before firing */
  confirmTicks: number;
  /**
   * Accumulators growth rate (0.01–0.05). Each tick that stays within the
   * range grows the payout by this fraction.
   */
  growthRate: number;
  /**
   * Per-contract take-profit for Accumulators (USD). 0 = let it run until the
   * range breaks. Recommended > 0 so winning ACCU contracts auto-cash-out.
   */
  accuTakeProfit: number;
}

export type ConnStatus = "disconnected" | "connecting" | "connected" | "error";

export type BotState = "idle" | "running" | "paused";

export type ChartType = "candles" | "signals";

export interface Settlement {
  id: string;
  won: boolean;
  profit: number;
  ts: number;
}

export const DEFAULT_BOT_CONFIG: BotConfig = {
  stake: 10,
  durationTicks: 5,
  durationUnit: "t",
  lookback: 20,
  threshold: 0.6,
  useMartingale: true,
  multiplier: 2,
  maxStake: 40,
  stopLoss: 5,
  takeProfit: 5,
  bulkCount: 3,
  stopOnFlip: true,
  volGuard: 200,
  marketMode: "risefall",
  overBarrier: 2,
  underBarrier: 8,
  matchDigit: 5,
  smartMode: false,
  differsScanner: true,
  differsMinPct: 95,
  autoBulk: false,
  confirmDigit: true,
  confirmTicks: 3,
  growthRate: 0.03,
  accuTakeProfit: 0,
};