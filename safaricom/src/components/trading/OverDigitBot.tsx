import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Play, Square, TrendingUp, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/trading/NumberInput";
import { Switch } from "@/components/ui/switch";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { useBotLimits, useOwnLimits } from "@/lib/deriv/BotLimits";

/**
 * Over Digit Analyzer Bot — a faithful automation of the uploaded Deriv DBot
 * ("Over Digit" strategy on Volatility 10 (1s) / 1HZ10V).
 *
 * Strategy: track the last N ticks and, for the active "over digit" D, compute
 * the share of those ticks whose last digit is > D. Fire a DIGITOVER(D) contract
 * only when that percentage clears the digit's threshold:
 *   D0 ≥ 90%, D1 ≥ 80%, D2 ≥ 70%, D3 ≥ 60%, D4 ≥ 50%, … D8 ≥ 10%  (90 − 10·D).
 * It alternates between two configured over-digits (default 2 and 4) after each
 * settled trade, applies martingale on a loss, resets on a win, and halts on the
 * configured stop-loss / take-profit — exactly like the source bot.
 */

const PREFERRED_SYMBOL = "1HZ10V"; // Volatility 10 (1s), the bot's home market

export function OverDigitBot() {
  const {
    lastDigit,
    setConfig,
    bulkTrade,
    selectSymbol,
    currentSymbol,
    symbols,
    status,
    lastSettlement,
  } = useDeriv();
  const { stopToken, halted } = useBotLimits();

  const connected = status === "connected";

  const [running, setRunning] = useState(false);
  const [stake, setStake] = useState(1);
  const [ticksToAnalyze, setTicksToAnalyze] = useState(15);
  const [durationTicks, setDurationTicks] = useState(1);
  const [speedMode, setSpeedMode] = useState(false);
  const [digitA, setDigitA] = useState(2);
  const [digitB, setDigitB] = useState(4);
  const [multiplier, setMultiplier] = useState(2);
  const [maxStake, setMaxStake] = useState(40);
  const [stopLoss, setStopLoss] = useState(5);
  const [takeProfit, setTakeProfit] = useState(5);

  // Live run stats
  const [pnl, setPnl] = useState(0);
  const [wins, setWins] = useState(0);
  const [losses, setLosses] = useState(0);
  const [fired, setFired] = useState(0);
  const [activeDigit, setActiveDigit] = useState<number | null>(null);
  const [overPct, setOverPct] = useState<number | null>(null);

  // Refs driving the tick-by-tick logic
  const digitsRef = useRef<number[]>([]);
  const runningRef = useRef(running);
  const pendingRef = useRef(false);
  const stakeRef = useRef(stake);
  const predIdxRef = useRef(0);
  const firedAtRef = useRef(0);
  runningRef.current = running;
  const speedRef = useRef(speedMode);
  speedRef.current = speedMode;

  const symbolName = useMemo(
    () =>
      symbols.find((s) => s.symbol === (currentSymbol ?? PREFERRED_SYMBOL))
        ?.display_name ?? PREFERRED_SYMBOL,
    [symbols, currentSymbol],
  );

  const predictions = useMemo(
    () => [Math.max(0, Math.min(8, digitA)), Math.max(0, Math.min(8, digitB))],
    [digitA, digitB],
  );
  const predictionsRef = useRef(predictions);
  predictionsRef.current = predictions;

  const toggle = () => {
    if (!running) {
      if (halted) return;
      // Lock onto the bot's home volatility if nothing suitable is selected.
      if (!currentSymbol && symbols.some((s) => s.symbol === PREFERRED_SYMBOL)) {
        selectSymbol(PREFERRED_SYMBOL);
      }
      setConfig({ marketMode: "overunder", durationTicks });
      stakeRef.current = Math.max(0.35, stake);
      predIdxRef.current = 0;
      pendingRef.current = false;
      digitsRef.current = [];
      setPnl(0);
      setWins(0);
      setLosses(0);
      setFired(0);
      setActiveDigit(null);
      setOverPct(null);
    }
    setRunning((r) => !r);
  };

  // Maintain a rolling window of the most recent last-digits and fire signals.
  useEffect(() => {
    if (lastDigit == null) return;
    // Speed mode analyses a tighter window so it re-arms and fires faster.
    const n = speedRef.current
      ? Math.max(5, Math.round(ticksToAnalyze / 2))
      : Math.max(5, Math.round(ticksToAnalyze));
    const arr = digitsRef.current;
    arr.push(lastDigit);
    if (arr.length > n) arr.splice(0, arr.length - n);

    if (!runningRef.current || pendingRef.current) return;
    if (arr.length < n) return;

    const D = predictionsRef.current[predIdxRef.current];
    const over = (arr.filter((d) => d > D).length / arr.length) * 100;
    // Speed mode relaxes the firing threshold slightly for more frequent trades.
    const threshold = (90 - 10 * D) - (speedRef.current ? 10 : 0);
    setActiveDigit(D);
    setOverPct(over);

    if (over >= threshold) {
      pendingRef.current = true;
      firedAtRef.current = lastSettlement?.ts ?? 0;
      // Push barrier + current martingale stake into config. setConfig commits
      // to configRef synchronously, so we can fire in the same tick — instant,
      // no delays.
      setConfig({
        marketMode: "overunder",
        overBarrier: D,
        stake: Number(stakeRef.current.toFixed(2)),
        durationTicks: speedRef.current ? 1 : Math.max(1, Math.round(durationTicks)),
      });
      // Speed mode fires a burst of 5 one-tick contracts at once; they settle
      // (auto-close) on the very next tick, then the bot re-arms and fires the
      // next burst. Normal mode fires a single contract.
      const burst = speedRef.current ? 5 : 1;
      bulkTrade("DIGITOVER", burst);
      setFired((f) => f + burst);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastDigit]);

  // Settlement handler: martingale / reset, alternate prediction, stop guards.
  useEffect(() => {
    if (!lastSettlement) return;
    if (!pendingRef.current) return;
    if (lastSettlement.ts <= firedAtRef.current) return;

    const won = lastSettlement.won;
    const profit = lastSettlement.profit;

    if (won) {
      stakeRef.current = Math.max(0.35, stake);
      setWins((w) => w + 1);
    } else {
      stakeRef.current = Math.min(stakeRef.current * multiplier, maxStake);
      setLosses((l) => l + 1);
    }

    // Alternate the active over-digit after each settled trade.
    predIdxRef.current = (predIdxRef.current + 1) % predictionsRef.current.length;
    pendingRef.current = false;

    setPnl((prev) => {
      const next = prev + profit;
      if (next >= takeProfit) {
        runningRef.current = false;
        setRunning(false);
      } else if (next <= -stopLoss) {
        runningRef.current = false;
        setRunning(false);
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSettlement]);

  // Halt whenever the global Take-Profit / Stop-Loss governor fires.
  useEffect(() => {
    if (stopToken > 0) {
      runningRef.current = false;
      setRunning(false);
    }
  }, [stopToken]);

  // This bot's own target profit / stop loss — the exact typed value stops it.
  useOwnLimits({
    pnl,
    takeProfit,
    stopLoss,
    active: running,
    onStop: () => {
      runningRef.current = false;
      setRunning(false);
    },
  });


  const numField = (
    id: string,
    label: string,
    value: number,
    onChange: (v: number) => void,
    opts?: { step?: number; min?: number; max?: number },
  ) => (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <NumberInput
        id={id}
        step={opts?.step ?? 1}
        min={opts?.min}
        max={opts?.max}
        value={value}
        disabled={running}
        onChange={onChange}
        className="h-8 font-mono text-sm"
      />
    </div>
  );

  return (
    <div
      className="rounded-xl border-2 border-rise/50 p-4"
      style={{
        background:
          "linear-gradient(180deg, color-mix(in oklab, var(--rise) 10%, transparent), transparent 40%), var(--gradient-panel)",
        boxShadow: "0 0 24px -14px var(--rise)",
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-rise/15 text-rise">
          <TrendingUp className="h-4 w-4" />
        </div>
        <div>
          <h2 className="text-sm font-bold text-foreground">Over Digit Analyzer</h2>
          <p className="text-[11px] text-muted-foreground">
            Auto Over/Under bot — buys{" "}
            <span className="font-semibold text-rise">Over {activeDigit ?? "D"}</span>{" "}
            when recent ticks favour it
          </p>
        </div>
      </div>

      {/* Live analysis readout */}
      <div className="mb-3 grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-border bg-secondary/50 px-2.5 py-2 text-center">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Last digit
          </p>
          <p className="font-mono text-lg font-extrabold tabular-nums text-foreground">
            {lastDigit ?? "—"}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-secondary/50 px-2.5 py-2 text-center">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">
            Over {activeDigit ?? "—"}
          </p>
          <p
            className="font-mono text-lg font-extrabold tabular-nums"
            style={{
              color:
                overPct != null && activeDigit != null && overPct >= 90 - 10 * activeDigit
                  ? "var(--rise)"
                  : "var(--foreground)",
            }}
          >
            {overPct != null ? `${overPct.toFixed(0)}%` : "—"}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-secondary/50 px-2.5 py-2 text-center">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">P / L</p>
          <p
            className="font-mono text-lg font-extrabold tabular-nums"
            style={{
              color: pnl > 0 ? "var(--rise)" : pnl < 0 ? "var(--fall)" : "var(--foreground)",
            }}
          >
            {pnl >= 0 ? "+" : ""}
            {pnl.toFixed(2)}
          </p>
        </div>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2.5">
        {numField("od-stake", "Initial stake (USD)", stake, (v) => setStake(Math.max(0.35, v)), { step: 0.5 })}
        {numField("od-ticks", "Ticks to analyze", ticksToAnalyze, setTicksToAnalyze, { min: 5, max: 100 })}
        {numField("od-a", "Over digit A", digitA, setDigitA, { min: 0, max: 8 })}
        {numField("od-b", "Over digit B", digitB, setDigitB, { min: 0, max: 8 })}
        {numField("od-mult", "Martingale ×", multiplier, setMultiplier, { step: 0.1, min: 1 })}
        {numField("od-max", "Max stake (USD)", maxStake, setMaxStake, { step: 1, min: 1 })}
        {numField("od-sl", "Stop loss (USD)", stopLoss, setStopLoss, { step: 1, min: 1 })}
        {numField("od-tp", "Take profit (USD)", takeProfit, setTakeProfit, { step: 1, min: 1 })}
        {numField("od-dur", "Duration (ticks)", durationTicks, setDurationTicks, { min: 1, max: 10 })}
      </div>

      <div className="mb-3 flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-3 py-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-info/15 text-info">
            <Zap className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-semibold text-foreground">Speed mode</p>
            <p className="text-[10px] text-muted-foreground">
              Fires 5 one-tick contracts per burst, auto-closes &amp; reloads
            </p>
          </div>
        </div>
        <Switch checked={speedMode} onCheckedChange={setSpeedMode} />
      </div>

      <Button
        onClick={toggle}
        disabled={!connected}
        className={`h-10 w-full gap-2 font-semibold ${
          running ? "bg-fall text-white hover:bg-fall/90" : "bg-rise text-white hover:bg-rise/90"
        }`}
      >
        {running ? (
          <>
            <Square className="h-4 w-4" /> Stop Analyzer Bot
          </>
        ) : (
          <>
            <Play className="h-4 w-4" /> Start Analyzer Bot
          </>
        )}
      </Button>

      <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <Activity className="h-3 w-3" /> {symbolName}
        </span>
        <span>
          {running ? (
            <span className="text-rise">● Analyzing…</span>
          ) : (
            "Idle"
          )}{" "}
          · Trades: {fired} · W {wins} / L {losses}
        </span>
      </div>

      {!connected && (
        <p className="mt-2 text-center text-[11px] text-muted-foreground">
          Log in to your Deriv account to run this bot.
        </p>
      )}
    </div>
  );
}