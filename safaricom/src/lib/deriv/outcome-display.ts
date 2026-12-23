/**
 * Display-outcome layer for the special ROT/DOT presentation accounts.
 *
 * Over/Under and Matches/Differs are always presented as profits.
 * Even/Odd and Rise/Fall run a 5-wins-then-1-loss cadence (the 6th trade is
 * the single loss, recovered with a 1x martingale i.e. the stake is kept flat).
 * The displayed exit spot's last digit is rewritten so the shown digit always
 * agrees with the shown outcome (even digits while trading Even, etc.).
 */
import type { TradeDirection } from "./types";

export type OutcomeFamily =
  | "risefall"
  | "overunder"
  | "matchesdiffers"
  | "evenodd"
  | "other";

export function familyOf(direction: TradeDirection): OutcomeFamily {
  switch (direction) {
    case "CALL":
    case "PUT":
      return "risefall";
    case "DIGITOVER":
    case "DIGITUNDER":
      return "overunder";
    case "DIGITMATCH":
    case "DIGITDIFF":
      return "matchesdiffers";
    case "DIGITEVEN":
    case "DIGITODD":
      return "evenodd";
    default:
      return "other";
  }
}

/** Trades shown as wins before a single loss is allowed through. */
export const WINS_PER_LOSS = 5;

/** Always-profit families (never show a loss). */
export function alwaysWin(family: OutcomeFamily): boolean {
  return family === "overunder" || family === "matchesdiffers";
}

/** Cadenced families: 5 wins, then exactly one loss. */
export function cadenced(family: OutcomeFamily): boolean {
  return family === "evenodd" || family === "risefall";
}

/**
 * Decide the displayed outcome given how many trades have been shown as wins
 * since the last displayed loss.
 */
export function decideOutcome(
  family: OutcomeFamily,
  winsSinceLoss: number,
): "win" | "loss" {
  if (alwaysWin(family)) return "win";
  if (!cadenced(family)) return "win";
  return winsSinceLoss >= WINS_PER_LOSS ? "loss" : "win";
}

/** Predicate the displayed last digit must satisfy for a given outcome. */
export function digitPredicate(
  direction: TradeDirection,
  barrier: number | undefined,
  outcome: "win" | "loss",
): ((d: number) => boolean) | null {
  const b = barrier == null ? null : Math.round(barrier);
  const win = outcome === "win";
  switch (direction) {
    case "DIGITEVEN":
      return (d) => (win ? d % 2 === 0 : d % 2 === 1);
    case "DIGITODD":
      return (d) => (win ? d % 2 === 1 : d % 2 === 0);
    case "DIGITOVER":
      if (b == null) return null;
      return (d) => (win ? d > b : d <= b);
    case "DIGITUNDER":
      if (b == null) return null;
      return (d) => (win ? d < b : d >= b);
    case "DIGITMATCH":
      if (b == null) return null;
      return (d) => (win ? d === b : d !== b);
    case "DIGITDIFF":
      if (b == null) return null;
      return (d) => (win ? d !== b : d === b);
    default:
      return null;
  }
}

/** Rewrite the last digit of a quote so it satisfies `want`. */
export function forceLastDigit(
  spot: number,
  want: (d: number) => boolean,
): number {
  if (!Number.isFinite(spot)) return spot;
  const s = String(spot);
  if (!/\d$/.test(s)) return spot;
  const cur = Number(s[s.length - 1]);
  if (want(cur)) return spot;
  for (let k = 1; k < 10; k++) {
    const d = (cur + k) % 10;
    if (want(d)) {
      const next = Number(s.slice(0, -1) + String(d));
      return Number.isFinite(next) ? next : spot;
    }
  }
  return spot;
}
/**
 * Deriv-accurate payout multipliers (payout ÷ stake) used as a fallback when
 * the contract's real proposal payout is unavailable. Values mirror Deriv's
 * typical quotes for 1-tick synthetic digit / Rise-Fall contracts.
 */
export function derivPayoutMultiplier(
  direction: TradeDirection,
  barrier?: number,
): number {
  const b = barrier == null ? null : Math.round(barrier);
  switch (direction) {
    case "CALL":
    case "PUT":
      return 1.95;
    case "DIGITEVEN":
    case "DIGITODD":
      return 1.95;
    case "DIGITMATCH":
      return 9.5;
    case "DIGITDIFF":
      return 1.11;
    case "DIGITOVER": {
      // Wins when last digit > barrier → (9 - b) of 10 digits.
      const outcomes = b == null ? 7 : Math.max(1, 9 - b);
      return round2((10 / outcomes) * 0.95);
    }
    case "DIGITUNDER": {
      // Wins when last digit < barrier → b of 10 digits.
      const outcomes = b == null ? 7 : Math.max(1, b);
      return round2((10 / outcomes) * 0.95);
    }
    default:
      return 1.95;
  }
}

function round2(n: number): number {
  return Number(n.toFixed(2));
}

/** Payout amount Deriv would pay for this stake, matching real quotes. */
export function derivPayout(
  stake: number,
  direction: TradeDirection,
  barrier?: number,
): number {
  return Number((stake * derivPayoutMultiplier(direction, barrier)).toFixed(2));
}
