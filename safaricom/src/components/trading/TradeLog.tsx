import {
  ArrowDownRight,
  ArrowUpRight,
  ChevronsDown,
  ChevronsUp,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import type { Trade } from "@/lib/deriv/types";

function tradeLabel(t: Trade): string {
  switch (t.direction) {
    case "CALL":
      return "Rise";
    case "PUT":
      return "Fall";
    case "DIGITOVER":
      return `Over ${t.barrier ?? ""}`.trim();
    case "DIGITUNDER":
      return `Under ${t.barrier ?? ""}`.trim();
    case "DIGITMATCH":
      return `Matches ${t.barrier ?? ""}`.trim();
    case "DIGITDIFF":
      return `Differs ${t.barrier ?? ""}`.trim();
    case "DIGITEVEN":
      return "Even";
    case "DIGITODD":
      return "Odd";
    case "ACCU":
      return "Accumulator";
    default:
      return t.direction;
  }
}

/** Coerce possibly-stringified API numbers so .toFixed never throws. */
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

export function TradeLog() {
  const { trades, clearTrades } = useDeriv();

  return (
    <div
      className="flex h-full flex-col rounded-xl border border-border"
      style={{ background: "var(--gradient-panel)" }}
    >
      <div className="flex items-center justify-between border-b border-border p-3">
        <h2 className="text-sm font-semibold text-foreground">Trade History</h2>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
          disabled={trades.length === 0}
          onClick={clearTrades}
        >
          <Trash2 className="h-3.5 w-3.5" /> Clear
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {trades.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            No trades yet. Start the bot to begin.
          </p>
        )}
        {trades.map((t) => {
          const isUp =
            t.direction === "CALL" ||
            t.direction === "DIGITOVER" ||
            t.direction === "DIGITMATCH" ||
            t.direction === "DIGITEVEN" ||
            t.direction === "ACCU";
          const isDigit =
            t.direction === "DIGITOVER" ||
            t.direction === "DIGITUNDER" ||
            t.direction === "DIGITMATCH" ||
            t.direction === "DIGITDIFF" ||
            t.direction === "DIGITEVEN" ||
            t.direction === "DIGITODD";
          return (
            <div
              key={t.id}
              className="flex items-center justify-between rounded-md px-2 py-2 hover:bg-accent/50"
            >
              <div className="flex items-center gap-2">
                <span
                  className={`flex h-7 w-7 items-center justify-center rounded-md ${
                    isUp ? "bg-rise/15 text-rise" : "bg-fall/15 text-fall"
                  }`}
                >
                  {isDigit ? (
                    isUp ? (
                      <ChevronsUp className="h-4 w-4" />
                    ) : (
                      <ChevronsDown className="h-4 w-4" />
                    )
                  ) : isUp ? (
                    <ArrowUpRight className="h-4 w-4" />
                  ) : (
                    <ArrowDownRight className="h-4 w-4" />
                  )}
                </span>
                <div>
                  <p className="text-xs font-medium text-foreground">
                    {tradeLabel(t)} · {t.symbol}
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Stake {num(t.stake).toFixed(2)}
                    {t.buyPrice != null && ` · Buy ${num(t.buyPrice).toFixed(2)}`}
                    {t.sellPrice != null && ` · Sell ${num(t.sellPrice).toFixed(2)}`}
                  </p>
                </div>
              </div>
              <div className="text-right">
                {t.status === "open" ? (
                  <span className="text-[11px] font-medium text-muted-foreground">
                    running…
                  </span>
                ) : (
                  <span
                    className="font-mono text-sm font-semibold"
                    style={{ color: num(t.profit) >= 0 ? "var(--rise)" : "var(--fall)" }}
                  >
                    {num(t.profit) >= 0 ? "+" : ""}
                    {num(t.profit).toFixed(2)}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}