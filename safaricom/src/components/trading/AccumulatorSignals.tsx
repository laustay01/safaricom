import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Radar, CheckCircle2, Circle, Zap } from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { DERIV_WS_URL } from "@/lib/deriv/config";
import { cn } from "@/lib/utils";

interface SymbolSignal {
  symbol: string;
  display: string;
  quote: number | null;
  /** short-window volatility as a fraction of long-window volatility (lower = calmer) */
  calm: number;
  /** consecutive most-recent ticks that stayed below the symbol's average move */
  streak: number;
  /** 0..1 accumulator-friendliness score */
  score: number;
  valid: boolean;
  count: number;
}

const MAX_BUF = 120;

function computeSignal(
  symbol: string,
  display: string,
  quotes: number[],
): SymbolSignal {
  const count = quotes.length;
  const last = count ? quotes[count - 1] : null;
  if (count < 12) {
    return { symbol, display, quote: last, calm: 1, streak: 0, score: 0, valid: false, count };
  }
  const moves: number[] = [];
  for (let i = 1; i < count; i++) {
    const prev = quotes[i - 1];
    if (prev) moves.push(Math.abs(quotes[i] - prev) / prev);
  }
  const longVol = moves.reduce((a, b) => a + b, 0) / moves.length || 0;
  const shortWin = moves.slice(-15);
  const shortVol = shortWin.reduce((a, b) => a + b, 0) / shortWin.length || 0;
  const calm = longVol > 0 ? shortVol / longVol : 1;

  // Streak of recent calm ticks (below the long-run average move).
  let streak = 0;
  for (let i = moves.length - 1; i >= 0; i--) {
    if (moves[i] <= longVol) streak++;
    else break;
  }

  const calmScore = Math.max(0, 1 - Math.min(calm, 1.5) / 1.5);
  const streakScore = Math.min(streak / 8, 1);
  const score = Math.round((calmScore * 0.6 + streakScore * 0.4) * 100) / 100;
  const valid = count >= 25 && score >= 0.55 && streak >= 4;
  return { symbol, display, quote: last, calm, streak, score, valid, count };
}

export function AccumulatorSignals() {
  const { symbols, currentSymbol, selectSymbol } = useDeriv();

  const volatilities = useMemo(
    () =>
      symbols.filter(
        (s) =>
          /volatility/i.test(s.market_display_name) ||
          /volatility/i.test(s.submarket_display_name) ||
          /^R_|^1HZ/.test(s.symbol),
      ),
    [symbols],
  );

  const [signals, setSignals] = useState<SymbolSignal[]>([]);
  const bufRef = useRef<Map<string, number[]>>(new Map());
  const nameRef = useRef<Map<string, string>>(new Map());
  const wsRef = useRef<WebSocket | null>(null);

  const symbolKey = useMemo(
    () => volatilities.map((v) => v.symbol).sort().join(","),
    [volatilities],
  );

  // ── Stream ticks for every volatility on a dedicated public socket ──
  useEffect(() => {
    if (volatilities.length === 0) return;
    for (const v of volatilities) nameRef.current.set(v.symbol, v.display_name);

    let closed = false;
    let ws: WebSocket;
    let reqId = 1;
    const open = () => {
      ws = new WebSocket(DERIV_WS_URL);
      wsRef.current = ws;
      ws.onopen = () => {
        for (const v of volatilities) {
          ws.send(
            JSON.stringify({ ticks: v.symbol, subscribe: 1, req_id: reqId++ }),
          );
        }
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.msg_type === "tick" && data.tick) {
            const sym = data.tick.symbol as string;
            const quote = Number(data.tick.quote);
            if (!sym || !Number.isFinite(quote)) return;
            const buf = bufRef.current.get(sym) ?? [];
            buf.push(quote);
            if (buf.length > MAX_BUF) buf.shift();
            bufRef.current.set(sym, buf);
          }
        } catch {
          /* ignore malformed frames */
        }
      };
      ws.onclose = () => {
        if (!closed) setTimeout(open, 1500);
      };
      ws.onerror = () => ws.close();
    };
    open();

    return () => {
      closed = true;
      try {
        ws?.close();
      } catch {
        /* noop */
      }
    };
  }, [symbolKey, volatilities]);

  // ── Recompute signals on a steady cadence (independent of tick rate) ──
  useEffect(() => {
    const tick = () => {
      const next = volatilities.map((v) =>
        computeSignal(
          v.symbol,
          v.display_name,
          bufRef.current.get(v.symbol) ?? [],
        ),
      );
      next.sort((a, b) => b.score - a.score);
      setSignals(next);
    };
    tick();
    const id = setInterval(tick, 700);
    return () => clearInterval(id);
  }, [volatilities]);

  const validCount = signals.filter((s) => s.valid).length;
  const best = signals[0];

  return (
    <div className="flex flex-col gap-3 rounded-2xl border border-border bg-card/60 p-4 backdrop-blur">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Radar className="h-5 w-5 text-info" />
          <div>
            <h2 className="text-sm font-bold text-foreground">
              Accumulator Signal Monitor
            </h2>
            <p className="text-[11px] text-muted-foreground">
              Scans every volatility for calm, accumulator-friendly conditions —
              green means a valid signal to fly.
            </p>
          </div>
        </div>
        <span
          className={cn(
            "rounded-full px-2.5 py-1 text-[11px] font-bold",
            validCount > 0
              ? "bg-rise/15 text-rise"
              : "bg-secondary text-muted-foreground",
          )}
        >
          {validCount} valid
        </span>
      </div>

      {best?.valid && (
        <button
          onClick={() => selectSymbol(best.symbol)}
          className="flex items-center justify-between rounded-xl border border-rise/40 bg-rise/10 px-3 py-2 text-left transition-colors hover:bg-rise/15"
        >
          <span className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-rise" />
            <span className="text-xs font-semibold text-foreground">
              Best signal: {best.display}
            </span>
          </span>
          <span className="text-[11px] font-bold text-rise">
            Tap to trade →
          </span>
        </button>
      )}

      <div className="flex flex-col gap-1.5">
        {signals.length === 0 ? (
          <p className="py-4 text-center text-[11px] text-muted-foreground">
            Waiting for market data…
          </p>
        ) : (
          signals.map((s) => {
            const active = s.symbol === currentSymbol;
            const pct = Math.round(s.score * 100);
            return (
              <button
                key={s.symbol}
                onClick={() => selectSymbol(s.symbol)}
                className={cn(
                  "flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors",
                  s.valid
                    ? "border-rise/40 bg-rise/10 hover:bg-rise/15"
                    : "border-border bg-secondary/40 hover:bg-secondary/60",
                  active && "ring-1 ring-info",
                )}
              >
                {s.valid ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-rise" />
                ) : (
                  <Circle className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                )}
                <span className="w-28 shrink-0 truncate text-xs font-medium text-foreground">
                  {s.display}
                </span>
                <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                  <div
                    className={cn(
                      "h-full rounded-full transition-all",
                      s.valid ? "bg-rise" : "bg-muted-foreground/40",
                    )}
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <span
                  className={cn(
                    "w-10 shrink-0 text-right font-mono text-[11px] font-bold",
                    s.valid ? "text-rise" : "text-muted-foreground",
                  )}
                >
                  {pct}%
                </span>
                <span className="hidden w-16 shrink-0 items-center justify-end gap-1 text-right font-mono text-[10px] text-muted-foreground sm:flex">
                  <Activity className="h-3 w-3" />
                  {s.streak}
                </span>
              </button>
            );
          })
        )}
      </div>
      <p className="text-[10px] text-muted-foreground">
        Signal strength blends how calm the market is right now vs. its own
        average, plus the current run of stable ticks. Not financial advice.
      </p>
    </div>
  );
}
