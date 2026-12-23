import { useEffect, useRef, useState } from "react";
import { Circle, Layers, Play, Square, Target, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/trading/NumberInput";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { useBotLimits, useOwnLimits } from "@/lib/deriv/BotLimits";
import { toast } from "sonner";
import {
  logDiffersStep,
  pushBotTick,
  resetDiffersStatus,
  setDiffersStatus,
} from "@/lib/deriv/differsStatus";

/**
 * Over 0 Bot — waits for the last digit of the live tick stream to be 0, then
 * fires a DIGITOVER (barrier 0) contract. Over 0 wins whenever the next tick's
 * last digit is 1-9, losing only if another 0 prints. Supports single-shot and
 * bulk batches. It only ever trades on the appearance of a 0.
 */
/** Distinct signature colour for the Over 0 bot (molten gold). */
const O0 = "oklch(0.82 0.17 88)";
const O0_DEEP = "oklch(0.62 0.19 65)";

export function Over0Bot() {
  const { lastDigit, ticks, config, setConfig, bulkTrade, status, currentSymbol, sessionPnL } = useDeriv();
  const { stopToken, halted } = useBotLimits();
  const [running, setRunning] = useState(false);
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [count, setCount] = useState(3);
  const [fired, setFired] = useState(0);
  const [takeProfit, setTakeProfit] = useState(5);
  const [stopLoss, setStopLoss] = useState(5);
  const startPnLRef = useRef(0);
  const armedRef = useRef(true);
  const runningRef = useRef(running);
  runningRef.current = running;

  const connected = status === "connected";

  const toggle = () => {
    if (!running) {
      if (halted) return;
      // Over 0 requires the DIGITOVER barrier to be 0.
      setConfig({ overBarrier: 0, marketMode: "overunder" });
      // Re-arm on start; the very first 0 that prints will fire one trade.
      armedRef.current = lastDigit !== 0;
      startPnLRef.current = sessionPnL;
      logDiffersStep("Started — waiting for a 0 to print");
      setDiffersStatus({
        active: true,
        bot: "Over 0",
        phase: "analyzing",
        market: currentSymbol ?? "",
        nextMarket: null,
        digit: 0,
        liveDigit: null,
        liveQuote: null,
        liveDigits: [],
        tickAt: 0,
        note: "Waiting for digit 0",
      });
    } else {
      resetDiffersStatus();
    }
    setRunning((r) => !r);
  };

  // Halt whenever the global TP/SL governor fires.
  useEffect(() => {
    if (stopToken > 0) {
      runningRef.current = false;
      setRunning(false);
    }
  }, [stopToken]);

  // This bot's own Take-Profit / Stop-Loss. Measured from the P/L at the
  // moment the bot started, so the exact number typed in the field is what
  // stops it — announced once by the shared popup.
  useOwnLimits({
    pnl: sessionPnL - startPnLRef.current,
    takeProfit,
    stopLoss,
    active: running,
    onStop: () => {
      runningRef.current = false;
      setRunning(false);
    },
  });

  const latestTick = ticks[ticks.length - 1];

  // Every animated number comes directly from the current Deriv tick stream.
  useEffect(() => {
    if (!running || !latestTick || lastDigit == null) return;
    pushBotTick({
      bot: "Over 0",
      market: currentSymbol ?? "",
      digit: lastDigit,
      quote: latestTick.quote,
      epoch: latestTick.epoch,
    });
  }, [running, latestTick, lastDigit, currentSymbol]);


  // Fire exactly once each time a 0 appears, then wait (disarm) until a
  // non-zero digit prints before arming for the next 0.
  useEffect(() => {
    if (!runningRef.current) return;
    if (lastDigit == null) return;
    if (lastDigit !== 0) {
      // A non-zero digit re-arms the bot so the next 0 can trigger a trade.
      armedRef.current = true;
      return;
    }
    // lastDigit === 0
    if (armedRef.current) {
      armedRef.current = false; // fire once, then wait for another 0
      const n = mode === "bulk" ? Math.max(1, count) : 1;
      setDiffersStatus({ phase: "executing", note: "0 printed — firing Over 0" });
      logDiffersStep(`0 printed — executing ${n} × Over 0`);
      bulkTrade("DIGITOVER", n);
      window.setTimeout(
        () => setDiffersStatus({ phase: "analyzing", note: "Waiting for digit 0" }),
        600,
      );
      setFired((f) => f + n);
    }
  }, [latestTick, lastDigit, mode, count, bulkTrade]);

  return (
    <div
      className="rounded-xl border-2 p-4"
      style={{
        borderColor: `color-mix(in oklab, ${O0} 60%, transparent)`,
        background: `linear-gradient(180deg, color-mix(in oklab, ${O0} 16%, transparent), transparent 45%), var(--gradient-panel)`,
        boxShadow: `0 0 28px -12px ${O0}`,
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <div
          className="flex h-8 w-8 items-center justify-center rounded-lg"
          style={{ background: `color-mix(in oklab, ${O0} 22%, transparent)`, color: O0 }}
        >
          <Target className="h-4 w-4" />
        </div>
        <div>
          <h2 className="text-sm font-bold" style={{ color: O0 }}>
            Over 0 Bot
          </h2>
          <p className="text-[11px] text-muted-foreground">
            Trades Over 0 only when a <span className="font-semibold" style={{ color: O0 }}>
              0
            </span> prints as the last digit
          </p>
        </div>
      </div>

      {/* Live last-digit indicator */}
      <div className="mb-3 flex items-center justify-between rounded-lg border border-border bg-secondary/50 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Circle className="h-3.5 w-3.5" />
          Last digit
        </div>
        <span
          className="flex h-9 w-9 items-center justify-center rounded-full font-mono text-lg font-extrabold tabular-nums"
          style={{
            color: lastDigit === 0 ? O0_DEEP : "var(--foreground)",
            background:
              lastDigit === 0 ? `color-mix(in oklab, ${O0} 30%, transparent)` : "transparent",
          }}
        >
          {lastDigit ?? "—"}
        </span>
      </div>

      {/* Single / Bulk toggle */}
      <div className="mb-3 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setMode("single")}
          className="flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors"
          style={
            mode === "single"
              ? { borderColor: O0, background: O0, color: "oklch(0.18 0 0)" }
              : { borderColor: "var(--border)", color: "var(--muted-foreground)" }
          }
        >
          <Zap className="h-3.5 w-3.5" /> Single
        </button>
        <button
          type="button"
          onClick={() => setMode("bulk")}
          className="flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors"
          style={
            mode === "bulk"
              ? { borderColor: O0, background: O0, color: "oklch(0.18 0 0)" }
              : { borderColor: "var(--border)", color: "var(--muted-foreground)" }
          }
        >
          <Layers className="h-3.5 w-3.5" /> Bulk
        </button>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <Label htmlFor="over0-stake" className="text-xs text-muted-foreground">
            Stake (USD)
          </Label>
          <NumberInput
            id="over0-stake"
            step={0.5}
            min={0.35}
            value={config.stake}
            disabled={running}
            onChange={(v) => setConfig({ stake: v })}
            className="h-8 font-mono text-sm"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="over0-ticks" className="text-xs text-muted-foreground">
            Duration (ticks)
          </Label>
          <NumberInput
            id="over0-ticks"
            min={1}
            integer
            value={config.durationTicks}
            disabled={running}
            onChange={(v) => setConfig({ durationTicks: v })}
            className="h-8 font-mono text-sm"
          />
        </div>
        {mode === "bulk" && (
          <div className="col-span-2 space-y-1">
            <Label htmlFor="over0-count" className="text-xs text-muted-foreground">
              Contracts per 0 (bulk)
            </Label>
            <NumberInput
              id="over0-count"
              min={1}
              max={100}
              integer
              value={count}
              disabled={running}
              onChange={setCount}
              className="h-8 font-mono text-sm"
            />
          </div>
        )}
      </div>

      {/* Per-bot Take-Profit / Stop-Loss — auto-stops this bot when hit. */}
      <div className="mb-3 grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <Label htmlFor="over0-tp" className="text-xs text-muted-foreground">
            Target profit (USD)
          </Label>
          <NumberInput
            id="over0-tp"
            step={0.5}
            min={0}
            value={takeProfit}
            disabled={running}
            onChange={setTakeProfit}
            className="h-8 font-mono text-sm"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="over0-sl" className="text-xs text-muted-foreground">
            Stop loss (USD)
          </Label>
          <NumberInput
            id="over0-sl"
            step={0.5}
            min={0}
            value={stopLoss}
            disabled={running}
            onChange={setStopLoss}
            className="h-8 font-mono text-sm"
          />
        </div>
      </div>

      <Button
        onClick={toggle}
        disabled={!connected}
        className="h-10 w-full gap-2 font-semibold"
        style={
          running
            ? { background: "var(--fall)", color: "white" }
            : { background: O0, color: "oklch(0.18 0 0)" }
        }
      >
        {running ? (
          <>
            <Square className="h-4 w-4" /> Stop Over 0 Bot
          </>
        ) : (
          <>
            <Play className="h-4 w-4" /> Start Over 0 Bot
          </>
        )}
      </Button>

      <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
        <span>{currentSymbol ? `Market: ${currentSymbol}` : "Select a symbol"}</span>
        <span>
          {running ? (
            <span style={{ color: O0_DEEP }}>● Watching for 0…</span>
          ) : (
            "Idle"
          )}{" "}
          · Fired: {fired}
        </span>
      </div>
    </div>
  );
}
