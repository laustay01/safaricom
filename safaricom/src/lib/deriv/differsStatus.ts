import { useSyncExternalStore } from "react";

/**
 * Tiny client-side store that lets any bot broadcast its live analysis state
 * to the Run panel. The panel renders a compact pill that opens a small
 * analysis popover: fast-moving digits plus the running commentary of what the
 * bot is doing (scanning a volatility, switching market, picking the digit,
 * executing the trade).
 */
export type BotPhase = "analyzing" | "switching" | "executing";

export type DiffersStatus = {
  active: boolean;
  /** Which bot owns the current analysis (shown in the popover header). */
  bot: string;
  phase: BotPhase;
  market: string;
  nextMarket: string | null;
  digit: number | null;
  /** Latest real tick digit and price received from Deriv. */
  liveDigit: number | null;
  liveQuote: number | null;
  /** Rolling real tick digits, oldest first. */
  liveDigits: number[];
  tickAt: number;
  /** Free-form one-liner, e.g. "Fired 3 contracts". */
  note: string;
  updatedAt: number;
};

const IDLE: DiffersStatus = {
  active: false,
  bot: "Bot",
  phase: "analyzing",
  market: "",
  nextMarket: null,
  digit: null,
  liveDigit: null,
  liveQuote: null,
  liveDigits: [],
  tickAt: 0,
  note: "",
  updatedAt: 0,
};

let state: DiffersStatus = IDLE;
/** Rolling analysis log, newest first, capped so it can never grow unbounded. */
let logLines: { id: number; text: string; at: number }[] = [];
let logId = 0;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

export function setDiffersStatus(patch: Partial<DiffersStatus>) {
  // Skip no-op updates so unchanged values don't retrigger the flash animation.
  const changed = Object.entries(patch).some(
    ([k, v]) => state[k as keyof DiffersStatus] !== v,
  );
  if (!changed) return;
  state = { ...state, ...patch, updatedAt: Date.now() };
  emit();
}

/** Append a line to the analysis feed shown inside the popover. */
export function logDiffersStep(text: string) {
  if (!text) return;
  if (logLines[0]?.text === text) return;
  logLines = [{ id: ++logId, text, at: Date.now() }, ...logLines].slice(0, 40);
  emit();
}

/** Push one genuine Deriv tick into the analysis reel. */
export function pushBotTick(input: {
  bot: string;
  market: string;
  digit: number;
  quote: number;
  epoch: number;
}) {
  if (!state.active || state.bot !== input.bot || state.tickAt === input.epoch) return;
  state = {
    ...state,
    market: input.market,
    liveDigit: input.digit,
    liveQuote: input.quote,
    liveDigits: [...state.liveDigits, input.digit].slice(-12),
    tickAt: input.epoch,
    updatedAt: Date.now(),
  };
  emit();
}

export function resetDiffersStatus() {
  if (!state.active && logLines.length === 0) return;
  state = IDLE;
  logLines = [];
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useDiffersStatus(): DiffersStatus {
  return useSyncExternalStore(subscribe, () => state);
}

export function useDiffersLog() {
  return useSyncExternalStore(
    subscribe,
    () => logLines,
    () => logLines,
  );
}
