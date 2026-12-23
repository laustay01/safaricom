import {
  ChevronsDown,
  ChevronsUp,
  Equal,
  Layers,
  Shuffle,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";

export function RiseFallGauge() {
  const { riseRatio, overRatio, underRatio, matchRatio, evenRatio, config } =
    useDeriv();
  const overUnder = config.marketMode === "overunder";
  const matchesDiffers = config.marketMode === "matchesdiffers";
  const evenOdd = config.marketMode === "evenodd";
  const accumulators = config.marketMode === "accumulators";

  if (accumulators) {
    return (
      <div
        className="rounded-xl border border-border p-4"
        style={{ background: "var(--gradient-panel)" }}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-foreground">Accumulators</h2>
          <span className="text-[11px] text-muted-foreground">
            growth {Math.round(config.growthRate * 100)}% / tick
          </span>
        </div>
        <div className="flex items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3">
          <Layers className="h-6 w-6 text-primary" />
          <p className="text-xs text-muted-foreground">
            Payout grows {Math.round(config.growthRate * 100)}% each tick the price
            stays in range. The bot opens one contract at a time
            {config.accuTakeProfit > 0
              ? ` and cashes out at +$${config.accuTakeProfit}.`
              : " — set a cash-out profit to lock in winners."}
          </p>
        </div>
      </div>
    );
  }

  // Rise/Fall metrics
  const risePct = Math.round(riseRatio * 100);
  const fallPct = 100 - risePct;
  const riseDominant = riseRatio >= config.threshold;
  const fallDominant = 1 - riseRatio >= config.threshold;

  // Over/Under metrics
  const overPct = Math.round(overRatio * 100);
  const underPct = Math.round(underRatio * 100);
  const overDominant = overRatio >= config.threshold && overRatio >= underRatio;
  const underDominant = underRatio >= config.threshold && underRatio > overRatio;

  // Matches/Differs metrics
  const matchPct = Math.round(matchRatio * 100);
  const diffPct = 100 - matchPct;
  const matchDominant = matchRatio >= config.threshold;
  const diffDominant = 1 - matchRatio >= config.threshold;

  // Even/Odd metrics
  const evenPct = Math.round(evenRatio * 100);
  const oddPct = 100 - evenPct;
  const evenDominant = evenRatio >= config.threshold;
  const oddDominant = 1 - evenRatio >= config.threshold;

  const leftLabel = matchesDiffers
    ? `Matches ${config.matchDigit}`
    : overUnder
      ? `Over ${config.overBarrier}`
      : evenOdd
        ? "Even"
        : "Rise";
  const rightLabel = matchesDiffers
    ? `Differs ${config.matchDigit}`
    : overUnder
      ? `Under ${config.underBarrier}`
      : evenOdd
        ? "Odd"
        : "Fall";
  const leftPct = matchesDiffers
    ? matchPct
    : overUnder
      ? overPct
      : evenOdd
        ? evenPct
        : risePct;
  const rightPct = matchesDiffers
    ? diffPct
    : overUnder
      ? underPct
      : evenOdd
        ? oddPct
        : fallPct;
  const leftDominant = matchesDiffers
    ? matchDominant
    : overUnder
      ? overDominant
      : evenOdd
        ? evenDominant
        : riseDominant;
  const rightDominant = matchesDiffers
    ? diffDominant
    : overUnder
      ? underDominant
      : evenOdd
        ? oddDominant
        : fallDominant;
  const LeftIcon = matchesDiffers
    ? Equal
    : overUnder
      ? ChevronsUp
      : evenOdd
        ? Equal
        : TrendingUp;
  const RightIcon = matchesDiffers
    ? Shuffle
    : overUnder
      ? ChevronsDown
      : evenOdd
        ? Shuffle
        : TrendingDown;

  return (
    <div
      className="rounded-xl border border-border p-4"
      style={{ background: "var(--gradient-panel)" }}
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-foreground">
          {matchesDiffers
            ? "Digit Match Pressure"
            : overUnder
              ? "Digit Pressure"
              : evenOdd
                ? "Even / Odd Pressure"
                : "Direction Pressure"}
        </h2>
        <span className="text-[11px] text-muted-foreground">
          last {config.lookback}{" "}
          {overUnder || matchesDiffers || evenOdd ? "ticks" : "moves"}
        </span>
      </div>

      <div className="flex items-stretch gap-2">
        <div
          className={`flex flex-1 flex-col items-center rounded-lg border p-3 transition-all ${
            leftDominant ? "border-rise" : "border-border"
          }`}
          style={leftDominant ? { boxShadow: "var(--shadow-glow-rise)" } : undefined}
        >
          <LeftIcon className="mb-1 h-5 w-5 text-rise" />
          <span className="font-mono text-2xl font-bold text-rise">{leftPct}%</span>
          <span className="text-[11px] text-muted-foreground">{leftLabel}</span>
        </div>
        <div
          className={`flex flex-1 flex-col items-center rounded-lg border p-3 transition-all ${
            rightDominant ? "border-fall" : "border-border"
          }`}
          style={rightDominant ? { boxShadow: "var(--shadow-glow-fall)" } : undefined}
        >
          <RightIcon className="mb-1 h-5 w-5 text-fall" />
          <span className="font-mono text-2xl font-bold text-fall">{rightPct}%</span>
          <span className="text-[11px] text-muted-foreground">{rightLabel}</span>
        </div>
      </div>

      <div className="mt-3 h-2.5 w-full overflow-hidden rounded-full bg-secondary">
        <div className="flex h-full w-full">
          <div className="h-full bg-rise transition-all" style={{ width: `${leftPct}%` }} />
          <div className="h-full bg-fall transition-all" style={{ width: `${rightPct}%` }} />
        </div>
      </div>

      <p className="mt-2 text-center text-xs text-muted-foreground">
        {leftDominant
          ? `${leftLabel} is dominating → bot favors ${leftLabel}`
          : rightDominant
            ? `${rightLabel} is dominating → bot favors ${rightLabel}`
            : "No clear edge → bot waits"}
      </p>
    </div>
  );
}