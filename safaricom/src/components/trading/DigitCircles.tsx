import { useState } from "react";
import { ChevronsDown, ChevronsUp, Equal, Shuffle, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/trading/NumberInput";
import { useDeriv } from "@/lib/deriv/DerivProvider";

export function DigitCircles() {
  const { digitPct, lastDigit, config, setConfig, bulkTrade, status } =
    useDeriv();
  const overUnder = config.marketMode === "overunder";
  const evenOdd = config.marketMode === "evenodd";
  const connected = status === "connected";
  const pct = (n: number) => Math.round(n * 100);
  const maxPct = Math.max(...digitPct, 0.0001);

  // Selected digit drives the per-digit stats + the trade config below.
  const [sel, setSel] = useState<number>(
    overUnder ? Math.round(config.overBarrier) : Math.round(config.matchDigit),
  );

  const selectDigit = (d: number) => {
    setSel(d);
    if (overUnder) setConfig({ overBarrier: d, underBarrier: d });
    else setConfig({ matchDigit: d });
  };

  // Per-digit percentages for the selected digit.
  const overPct = digitPct.reduce((a, p, i) => (i > sel ? a + p : a), 0);
  const underPct = digitPct.reduce((a, p, i) => (i < sel ? a + p : a), 0);
  const matchPct = digitPct[sel] ?? 0;
  const diffPct = 1 - matchPct;
  const evenPct = digitPct.reduce((a, p, i) => (i % 2 === 0 ? a + p : a), 0);
  const oddPct = 1 - evenPct;

  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-2 px-0 py-1 sm:gap-4 sm:px-2 sm:py-2">
      <div className="grid w-full max-w-[18rem] shrink-0 grid-cols-5 gap-2 min-[361px]:max-w-[20rem] sm:max-w-md sm:gap-3">
        {digitPct.map((p, d) => {
          const isSel = d === sel;
          const isCurrent = d === lastDigit;
          const isHot = p >= maxPct - 0.0001 && p > 0;
          return (
            <button
              key={d}
              type="button"
              onClick={() => selectDigit(d)}
              className="flex flex-col items-center outline-none"
            >
              <div
                className="relative flex aspect-square w-full flex-col items-center justify-center rounded-full border font-mono text-sm font-bold leading-none transition-all hover:scale-105 hover:ring-2 hover:ring-info hover:ring-offset-2 hover:ring-offset-background sm:border-2 sm:text-lg"
                style={{
                  borderColor: isSel && isCurrent
                    ? "var(--fall)"
                    : isSel
                      ? "var(--primary)"
                      : isCurrent
                        ? "var(--foreground)"
                        : isHot
                          ? "var(--rise)"
                          : "var(--border)",
                  background: isSel && isCurrent
                    ? "var(--fall)"
                    : isSel
                      ? "var(--primary)"
                      : isCurrent
                        ? "var(--foreground)"
                        : "var(--secondary)",
                  color: isSel && isCurrent
                    ? "var(--background)"
                    : isSel
                      ? "var(--primary-foreground)"
                      : isCurrent
                        ? "var(--background)"
                        : "var(--foreground)",
                  boxShadow: isSel && isCurrent
                    ? "0 0 12px 4px color-mix(in srgb, var(--fall) 55%, transparent)"
                    : isSel
                      ? "0 0 0 4px color-mix(in srgb, var(--primary) 30%, transparent)"
                      : isCurrent
                        ? "0 0 0 4px color-mix(in srgb, var(--foreground) 22%, transparent)"
                        : undefined,
                }}
              >
                <span>{d}</span>
                <span
                  className="mt-0.5 text-[10px] font-semibold tabular-nums sm:hidden"
                  style={{ color: isSel && isCurrent ? "var(--background)" : isSel ? "var(--primary-foreground)" : isCurrent ? "var(--background)" : isHot ? "var(--rise)" : "var(--muted-foreground)" }}
                >
                  {pct(p)}%
                </span>
              </div>
              <span
                className="hidden font-mono text-xs font-semibold tabular-nums sm:block"
                style={{
                  color: isHot ? "var(--rise)" : "var(--muted-foreground)",
                }}
              >
                {pct(p)}%
              </span>
            </button>
          );
        })}
      </div>

      {/* Per-digit stats for the selected digit */}
      <div className="grid w-full max-w-[18rem] grid-cols-2 gap-2 min-[361px]:max-w-[20rem] sm:max-w-md sm:gap-2">
        {overUnder ? (
          <>
            <div className="rounded-lg border border-rise/40 p-1 text-center sm:p-2">
              <p className="text-[10px] text-muted-foreground sm:text-[11px]">Over {sel}</p>
              <p className="font-mono text-base font-bold text-rise sm:text-2xl">
                {pct(overPct)}%
              </p>
            </div>
            <div className="rounded-lg border border-fall/40 p-1 text-center sm:p-2">
              <p className="text-[10px] text-muted-foreground sm:text-[11px]">Under {sel}</p>
              <p className="font-mono text-base font-bold text-fall sm:text-2xl">
                {pct(underPct)}%
              </p>
            </div>
          </>
        ) : evenOdd ? (
          <>
            <div className="rounded-lg border border-rise/40 p-1 text-center sm:p-2">
              <p className="text-[10px] text-muted-foreground sm:text-[11px]">Even</p>
              <p className="font-mono text-base font-bold text-rise sm:text-2xl">
                {pct(evenPct)}%
              </p>
            </div>
            <div className="rounded-lg border border-fall/40 p-1 text-center sm:p-2">
              <p className="text-[10px] text-muted-foreground sm:text-[11px]">Odd</p>
              <p className="font-mono text-base font-bold text-fall sm:text-2xl">
                {pct(oddPct)}%
              </p>
            </div>
          </>
        ) : (
          <>
            <div className="rounded-lg border border-rise/40 p-1 text-center sm:p-2">
              <p className="text-[10px] text-muted-foreground sm:text-[11px]">Matches {sel}</p>
              <p className="font-mono text-base font-bold text-rise sm:text-2xl">
                {pct(matchPct)}%
              </p>
            </div>
            <div className="rounded-lg border border-fall/40 p-1 text-center sm:p-2">
              <p className="text-[10px] text-muted-foreground sm:text-[11px]">Differs {sel}</p>
              <p className="font-mono text-base font-bold text-fall sm:text-2xl">
                {pct(diffPct)}%
              </p>
            </div>
          </>
        )}
      </div>

      {/* Trade configuration for the selected digit */}
      <div className="w-full max-w-[18rem] rounded-lg border border-border bg-secondary/40 p-2 min-[361px]:max-w-[20rem] sm:max-w-md sm:rounded-xl sm:p-3">
        <p className="mb-1.5 text-xs font-semibold text-foreground sm:mb-2">
          {evenOdd ? "Trade Even / Odd" : `Trade digit ${sel}`}
        </p>
        <div className="mb-1.5 grid grid-cols-2 gap-1.5 sm:mb-3 sm:gap-2.5">
          <div className="space-y-1">
            <Label htmlFor="digit-stake" className="text-xs text-muted-foreground">
              Stake
            </Label>
            <NumberInput
              id="digit-stake"
              step={1}
              min={0.35}
              value={config.stake}
              onChange={(v) => setConfig({ stake: v })}
              className="h-7 font-mono text-sm sm:h-8"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="digit-count" className="text-xs text-muted-foreground">
              Contracts
            </Label>
            <NumberInput
              id="digit-count"
              step={1}
              min={1}
              max={100}
              integer
              value={config.bulkCount}
              onChange={(v) => setConfig({ bulkCount: v })}
              className="h-7 font-mono text-sm sm:h-8"
            />
          </div>
        </div>
        <div className="flex gap-2">
          <Button
            className="h-8 flex-1 px-2 text-xs sm:h-9 sm:text-sm"
            disabled={!connected}
            onClick={() =>
              bulkTrade(overUnder ? "DIGITOVER" : evenOdd ? "DIGITEVEN" : "DIGITMATCH")
            }
            style={{ background: "var(--rise)", color: "var(--background)" }}
          >
            {overUnder ? (
              <>
                <ChevronsUp className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> Over {sel}
              </>
            ) : evenOdd ? (
              <>
                <Equal className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> Even
              </>
            ) : (
              <>
                <Equal className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> Matches {sel}
              </>
            )}
          </Button>
          <Button
            className="h-8 flex-1 px-2 text-xs sm:h-9 sm:text-sm"
            disabled={!connected}
            onClick={() =>
              bulkTrade(overUnder ? "DIGITUNDER" : evenOdd ? "DIGITODD" : "DIGITDIFF")
            }
            style={{ background: "var(--fall)", color: "var(--background)" }}
          >
            {overUnder ? (
              <>
                <ChevronsDown className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> Under {sel}
              </>
            ) : evenOdd ? (
              <>
                <Shuffle className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> Odd
              </>
            ) : (
              <>
                <Shuffle className="h-3.5 w-3.5 sm:h-4 sm:w-4" /> Differs {sel}
              </>
            )}
          </Button>
        </div>
        <p className="mt-1.5 hidden items-center gap-1 text-[10px] text-muted-foreground sm:mt-2 sm:flex sm:text-[11px]">
          <Zap className="h-3 w-3" /> Fires {config.bulkCount} contract
          {config.bulkCount > 1 ? "s" : ""} on the same tick.
        </p>
      </div>
    </div>
  );
}
