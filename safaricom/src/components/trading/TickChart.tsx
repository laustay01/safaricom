import { useEffect, useMemo, useState } from "react";
import { Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { DigitCircles } from "./DigitCircles";
import { ReefCandlestickChart } from "./ReefCandlestickChart";
import { SymbolDropdown } from "./SymbolDropdown";

export function TickChart({ forceCandles = false }: { forceCandles?: boolean } = {}) {
  const {
    ticks,
    currentSymbol,
    symbols,
    soundEnabled,
    setSoundEnabled,
    lastSettlement,
    config,
    trades,
    chartType,
    setChartType,
  } = useDeriv();

  // The Charts tab passes forceCandles so it always shows the price chart, even in digit markets.
  const digitMode =
    !forceCandles &&
    (config.marketMode === "overunder" ||
      config.marketMode === "matchesdiffers" ||
      config.marketMode === "evenodd");

  const accuMode = config.marketMode === "accumulators";
  const openAccu = useMemo(
    () => trades.filter((t) => t.direction === "ACCU" && t.status === "open"),
    [trades],
  );
  const accuProfit = useMemo(
    () => openAccu.reduce((sum, t) => sum + (t.profit || 0), 0),
    [openAccu],
  );
  const accuStake = useMemo(
    () => openAccu.reduce((sum, t) => sum + (t.buyPrice || t.stake || 0), 0),
    [openAccu],
  );
  const accuGrowth = accuStake > 0 ? (accuProfit / accuStake) * 100 : 0;
  const [arrow, setArrow] = useState<{ won: boolean; ts: number } | null>(null);
  useEffect(() => {
    if (!lastSettlement) return;
    setArrow({ won: lastSettlement.won, ts: lastSettlement.ts });
    const id = setTimeout(() => setArrow(null), 1600);
    return () => clearTimeout(id);
  }, [lastSettlement]);

  const display = symbols.find((s) => s.symbol === currentSymbol)?.display_name || currentSymbol;
  const last = ticks[ticks.length - 1];
  return (
    <div
      className={`flex h-full flex-col ${digitMode ? "rounded-xl border border-border p-2 sm:p-4" : "bg-chart-surface"}`}
      style={digitMode ? { background: "var(--gradient-panel)" } : undefined}
    >
      <div className={`${digitMode ? "mb-1" : "h-12 border-b border-chart-grid px-3"} flex items-center justify-between`}>
        <div>
          {digitMode ? <><h2 className="text-xs font-semibold text-foreground sm:text-sm">{display || "—"}</h2><p className="hidden text-[11px] text-muted-foreground sm:block">Live ticks</p></> : <div className="w-28 [&_button]:h-8 [&_button]:rounded-full [&_button]:border-chart-grid-strong [&_button]:bg-chart-surface [&_button]:px-3 [&_button]:text-[11px] [&_button]:font-semibold [&_button]:text-chart-ink"><SymbolDropdown /></div>}
        </div>
        <div className="flex items-center gap-1.5 sm:gap-3">
          <Button
            type="button"
            size="icon"
            variant="secondary"
            aria-label={soundEnabled ? "Mute sounds" : "Unmute sounds"}
            title={soundEnabled ? "Mute sounds" : "Unmute sounds"}
            onClick={() => setSoundEnabled(!soundEnabled)}
            className="flex h-6 w-6 items-center justify-center rounded-md border border-border bg-secondary/60 text-muted-foreground hover:text-foreground sm:h-7 sm:w-7"
          >
            {soundEnabled ? (
              <Volume2 className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
            ) : (
              <VolumeX className="h-3 w-3 sm:h-3.5 sm:w-3.5" />
            )}
          </Button>
          {digitMode && <div className="text-right"><p className="font-mono text-base font-bold tabular-nums text-foreground sm:text-xl">{last ? last.quote : "—"}</p><p className="text-[11px] text-muted-foreground">{ticks.length} ticks</p></div>}
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        {arrow && (
          <div
            key={arrow.ts}
            className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center"
          >
            <span
              className="settle-arrow text-6xl font-black"
              style={{ color: arrow.won ? "var(--rise)" : "var(--fall)" }}
            >
              {arrow.won ? "▲" : "▼"}
            </span>
          </div>
        )}
        {digitMode && accuMode && openAccu.length > 0 && (
          <div className="pointer-events-none absolute right-2 top-2 z-10 rounded-lg border border-border bg-background/85 px-3 py-1.5 text-right backdrop-blur">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              {openAccu.length} accumulating
            </p>
            <p
              className="font-mono text-sm font-bold tabular-nums"
              style={{ color: accuProfit >= 0 ? "var(--rise)" : "var(--fall)" }}
            >
              {accuProfit >= 0 ? "+" : ""}
              {accuProfit.toFixed(2)}
            </p>
            <p
              className="font-mono text-[11px] tabular-nums"
              style={{ color: accuGrowth >= 0 ? "var(--rise)" : "var(--fall)" }}
            >
              growth {accuGrowth >= 0 ? "+" : ""}
              {accuGrowth.toFixed(1)}%
            </p>
          </div>
        )}
        {digitMode ? (
          <DigitCircles />
        ) : (
          <ReefCandlestickChart ticks={ticks} chartType={chartType} onChartTypeChange={setChartType} />
        )}
      </div>
    </div>
  );
}