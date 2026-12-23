import { useDeriv } from "@/lib/deriv/DerivProvider";

export function DigitAnalysis() {
  const { digitPct, lastDigit, config } = useDeriv();
  const overUnder = config.marketMode === "overunder";
  const matchesDiffers = config.marketMode === "matchesdiffers";
  const evenOdd = config.marketMode === "evenodd";
  if (!overUnder && !matchesDiffers && !evenOdd) return null;

  const pct = (n: number) => Math.round(n * 100);
  const maxPct = Math.max(...digitPct, 0.0001);

  // Which digits are "selected" for the active market mode.
  const selected = new Set<number>();
  if (overUnder) {
    selected.add(Math.round(config.overBarrier));
    selected.add(Math.round(config.underBarrier));
  } else if (evenOdd) {
    for (let d = 0; d <= 9; d += 2) selected.add(d);
  } else {
    selected.add(Math.round(config.matchDigit));
  }

  // Summary percentages for the selected digit(s).
  const overSum = digitPct.reduce(
    (acc, p, d) => (d > Math.round(config.overBarrier) ? acc + p : acc),
    0,
  );
  const underSum = digitPct.reduce(
    (acc, p, d) => (d < Math.round(config.underBarrier) ? acc + p : acc),
    0,
  );
  const matchSum = digitPct[Math.round(config.matchDigit)] ?? 0;
  const diffSum = 1 - matchSum;
  const evenSum = digitPct.reduce((acc, p, d) => (d % 2 === 0 ? acc + p : acc), 0);
  const oddSum = 1 - evenSum;

  return (
    <div
      className="rounded-xl border border-border p-4"
      style={{ background: "var(--gradient-panel)" }}
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-foreground">Digit Analysis</h2>
        <span className="text-[11px] text-muted-foreground">
          last {config.lookback} ticks
        </span>
      </div>

      <div className="grid grid-cols-10 gap-1.5">
        {digitPct.map((p, d) => {
          const isSel = selected.has(d);
          const isCurrent = d === lastDigit;
          return (
            <div key={d} className="flex flex-col items-center gap-1">
              <div className="flex h-20 w-full items-end overflow-hidden rounded-md bg-secondary">
                <div
                  className="w-full transition-all"
                  style={{
                    height: `${Math.max(4, (p / maxPct) * 100)}%`,
                    background: isSel
                      ? "var(--primary)"
                      : "var(--muted-foreground)",
                    opacity: isSel ? 1 : 0.55,
                  }}
                />
              </div>
              <span className="font-mono text-[11px] tabular-nums text-foreground">
                {pct(p)}%
              </span>
              <span
                className={`flex h-5 w-5 items-center justify-center rounded-full font-mono text-[11px] font-bold transition-colors ${
                  isCurrent
                    ? "bg-foreground text-background"
                    : isSel
                      ? "bg-primary/20 text-primary"
                      : "text-muted-foreground"
                }`}
              >
                {d}
              </span>
            </div>
          );
        })}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        {overUnder ? (
          <>
            <div className="rounded-lg border border-rise/40 p-2 text-center">
              <p className="text-[11px] text-muted-foreground">
                Over {Math.round(config.overBarrier)}
              </p>
              <p className="font-mono text-xl font-bold text-rise">
                {pct(overSum)}%
              </p>
            </div>
            <div className="rounded-lg border border-fall/40 p-2 text-center">
              <p className="text-[11px] text-muted-foreground">
                Under {Math.round(config.underBarrier)}
              </p>
              <p className="font-mono text-xl font-bold text-fall">
                {pct(underSum)}%
              </p>
            </div>
          </>
        ) : evenOdd ? (
          <>
            <div className="rounded-lg border border-rise/40 p-2 text-center">
              <p className="text-[11px] text-muted-foreground">Even</p>
              <p className="font-mono text-xl font-bold text-rise">
                {pct(evenSum)}%
              </p>
            </div>
            <div className="rounded-lg border border-fall/40 p-2 text-center">
              <p className="text-[11px] text-muted-foreground">Odd</p>
              <p className="font-mono text-xl font-bold text-fall">
                {pct(oddSum)}%
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="rounded-lg border border-rise/40 p-2 text-center">
              <p className="text-[11px] text-muted-foreground">
                Matches {Math.round(config.matchDigit)}
              </p>
              <p className="font-mono text-xl font-bold text-rise">
                {pct(matchSum)}%
              </p>
            </div>
            <div className="rounded-lg border border-fall/40 p-2 text-center">
              <p className="text-[11px] text-muted-foreground">
                Differs {Math.round(config.matchDigit)}
              </p>
              <p className="font-mono text-xl font-bold text-fall">
                {pct(diffSum)}%
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
