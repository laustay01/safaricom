import { useEffect, useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { NumberInput } from "@/components/trading/NumberInput";
import { BulkAiAnalyzer } from "@/components/trading/BulkAiAnalyzer";
import type { TradeDirection } from "@/lib/deriv/types";

type TradeTypeValue = "DIGITEVEN" | "DIGITOVER" | "DIGITMATCH";

const TRADE_TYPES: { label: string; value: TradeTypeValue }[] = [
  { label: "Even/Odd", value: "DIGITEVEN" },
  { label: "Over/Under", value: "DIGITOVER" },
  { label: "Matches/Differs", value: "DIGITMATCH" },
];

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

export function BulkTrader() {
  const {
    status,
    symbols,
    currentSymbol,
    selectSymbol,
    ticks,
    digitPct,
    lastDigit,
    config,
    setConfig,
    bulkTrade,
  } = useDeriv();

  const connected = status === "connected";
  const [tradeType, setTradeType] = useState<TradeTypeValue>("DIGITEVEN");
  const [smartPick, setSmartPick] = useState(false);
  const [message, setMessage] = useState("");

  const prediction = Math.round(
    tradeType === "DIGITOVER" ? config.overBarrier : config.matchDigit,
  );

  const pct = (n: number) => n * 100;
  const evenPercent = digitPct.reduce((a, p, d) => (d % 2 === 0 ? a + p : a), 0);
  const oddPercent = 1 - evenPercent;
  const overPercent = digitPct.reduce((a, p, d) => (d > prediction ? a + p : a), 0);
  const underPercent = digitPct.reduce((a, p, d) => (d < prediction ? a + p : a), 0);
  const matchPercent = digitPct[prediction] ?? 0;
  const differPercent = 1 - matchPercent;

  const rankedDigits = useMemo(
    () =>
      digitPct
        .map((percent, digit) => ({ digit, percent }))
        .sort((a, b) => b.percent - a.percent),
    [digitPct],
  );

  const digitColor = (d: number): string => {
    if (d === rankedDigits[0]?.digit) return "var(--rise)";
    if (d === rankedDigits[1]?.digit) return "var(--info)";
    if (d === rankedDigits[rankedDigits.length - 1]?.digit) return "var(--fall)";
    if (d === rankedDigits[rankedDigits.length - 2]?.digit)
      return "var(--warning, #eab308)";
    return "var(--muted-foreground)";
  };

  const sequenceDigits = useMemo(
    () =>
      ticks.slice(-8).map((t) => {
        const s = t.quote.toString();
        const d = Number(s[s.length - 1]);
        return Number.isFinite(d) ? d : 0;
      }),
    [ticks],
  );

  const seqLabel = (d: number) => {
    if (tradeType === "DIGITEVEN") return d % 2 === 0 ? "E" : "O";
    if (tradeType === "DIGITOVER") return d > prediction ? "O" : "U";
    return d === prediction ? "M" : "D";
  };

  const seqIsGreen = (label: string) => {
    if (label === "E" || label === "D") return true;
    if (label === "O") return tradeType !== "DIGITEVEN";
    return false;
  };

  // Smart digit picker
  useEffect(() => {
    if (!smartPick) return;
    if (tradeType === "DIGITEVEN") return;
    if (tradeType === "DIGITMATCH") {
      const rarest = [...rankedDigits].reverse()[0]?.digit ?? 5;
      if (rarest !== Math.round(config.matchDigit)) setConfig({ matchDigit: rarest });
      return;
    }
    let best = { barrier: prediction, edge: -Infinity };
    for (let b = 0; b <= 8; b++) {
      const over = digitPct.reduce((a, p, d) => (d > b ? a + p : a), 0);
      const under = digitPct.reduce((a, p, d) => (d < b ? a + p : a), 0);
      const edge = Math.max(over, under);
      if (edge > best.edge) best = { barrier: b, edge };
    }
    if (best.barrier !== Math.round(config.overBarrier))
      setConfig({ overBarrier: best.barrier, underBarrier: best.barrier });
  }, [
    smartPick,
    tradeType,
    digitPct,
    rankedDigits,
    prediction,
    config.matchDigit,
    config.overBarrier,
    setConfig,
  ]);

  const fire = (direction: TradeDirection) => {
    if (!connected) {
      setMessage("API connection not ready. Please wait and try again.");
      toast.error("Connect first");
      return;
    }
    if (!currentSymbol) {
      setMessage("Select a market before buying.");
      return;
    }
    if (!config.stake || config.stake < 0.35) {
      setMessage("Enter a valid stake (minimum 0.35).");
      return;
    }
    setMessage(
      `Placed ${config.bulkCount} ${direction.replace("DIGIT", "")} contract${config.bulkCount > 1 ? "s" : ""}.`,
    );
    bulkTrade(direction);
  };

  const buyButtons: {
    dir: TradeDirection;
    label: string;
    percent: number;
    tone: "green" | "red";
  }[] =
    tradeType === "DIGITEVEN"
      ? [
          { dir: "DIGITEVEN", label: "Even", percent: evenPercent, tone: "green" },
          { dir: "DIGITODD", label: "Odd", percent: oddPercent, tone: "red" },
        ]
      : tradeType === "DIGITOVER"
        ? [
            { dir: "DIGITOVER", label: "Over", percent: overPercent, tone: "green" },
            { dir: "DIGITUNDER", label: "Under", percent: underPercent, tone: "red" },
          ]
        : [
            { dir: "DIGITDIFF", label: "Differs", percent: differPercent, tone: "green" },
            { dir: "DIGITMATCH", label: "Matches", percent: matchPercent, tone: "red" },
          ];

  const showPrediction = tradeType !== "DIGITEVEN";
  const currentTick = ticks.at(-1)?.quote ?? null;

  const selectClass =
    "h-10 w-full rounded-[3px] border-2 border-border bg-card px-3 text-[15px] font-black text-foreground outline-none";
  const labelClass =
    "text-[11px] font-black uppercase tracking-wider text-muted-foreground";

  return (
    <div className="w-full pb-4">
      {/* Selectors */}
      <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5">
          <span className={labelClass}>Market</span>
          <select
            className={selectClass}
            value={currentSymbol ?? ""}
            onChange={(e) => { selectSymbol(e.target.value); setMessage(""); }}
            disabled={!symbols.length}
          >
            {symbols.length ? (
              symbols.map((s) => (
                <option key={s.symbol} value={s.symbol}>
                  {s.display_name}
                </option>
              ))
            ) : (
              <option value="">Loading markets…</option>
            )}
          </select>
        </label>
        <label className="grid gap-1.5">
          <span className={labelClass}>Trade type</span>
          <select
            className={selectClass}
            value={tradeType}
            onChange={(e) => setTradeType(e.target.value as TradeTypeValue)}
          >
            {TRADE_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Analysis inputs */}
      <div className={`mb-5 grid gap-3 ${showPrediction ? "grid-cols-2" : "grid-cols-1"}`}>
        <label className="grid gap-1.5">
          <span className={labelClass}>Analysis ticks</span>
          <NumberInput
            min={10}
            max={5000}
            integer
            value={config.lookback}
            onChange={(v) => setConfig({ lookback: v })}
            className="h-10 text-center font-mono font-black"
          />
        </label>
        {showPrediction && (
          <label className="grid gap-1.5">
            <span className={labelClass}>
              {tradeType === "DIGITOVER" ? "Barrier (0-8)" : "Prediction (0-9)"}
            </span>
            <NumberInput
              min={0}
              max={tradeType === "DIGITOVER" ? 8 : 9}
              integer
              value={prediction}
              onChange={(v) => {
                if (tradeType === "DIGITOVER")
                  setConfig({ overBarrier: v, underBarrier: v });
                else setConfig({ matchDigit: v });
              }}
              disabled={smartPick}
              className="h-10 text-center font-mono font-black"
            />
          </label>
        )}
      </div>

      {/* Current tick */}
      <div className="mb-6 flex flex-col items-center gap-1">
        <span className={labelClass}>Current tick</span>
        <strong
          className="font-mono text-[1.9rem] leading-none tabular-nums sm:text-4xl"
          style={{ color: "var(--fall)" }}
        >
          {currentTick === null ? "—" : currentTick.toFixed(4)}
        </strong>
        {showPrediction && (
          <div className="mt-2 flex items-center gap-2 rounded-full border-2 border-border bg-card px-3 py-1">
            <span className={labelClass}>
              {tradeType === "DIGITOVER" ? "Selected barrier" : "Selected digit"}
            </span>
            <strong
              className="font-mono text-[20px] font-black leading-none"
              style={{ color: digitColor(prediction) }}
            >
              {prediction}
            </strong>
            <span className="text-[11px] font-bold text-muted-foreground">
              {tradeType === "DIGITOVER"
                ? `Over ${prediction} / Under ${prediction}`
                : `Matches ${prediction} / Differs ${prediction}`}
            </span>
          </div>
        )}
      </div>

      {/* Digit circles */}
      <div className="mb-5 grid grid-cols-5 justify-items-center gap-x-2 gap-y-5 sm:grid-cols-10 sm:gap-x-2.5">
        {digitPct.map((p, d) => {
          const color = digitColor(d);
          const isActive = d === lastDigit;
          const isSel = showPrediction && d === prediction;
          return (
            <button
              key={d}
              type="button"
              onClick={() => {
                if (tradeType === "DIGITEVEN") return;
                if (tradeType === "DIGITOVER")
                  setConfig({ overBarrier: clamp(d, 0, 8), underBarrier: clamp(d, 0, 8) });
                else setConfig({ matchDigit: d });
              }}
              className="relative flex aspect-square w-full max-w-[46px] sm:max-w-[56px] flex-col items-center justify-center rounded-full transition"
              style={{
                background: `radial-gradient(circle at center, color-mix(in srgb, var(--card) 58%, transparent) 60%, transparent 60%), conic-gradient(${color} ${pct(p).toFixed(1)}%, var(--secondary) 0)`,
                outline: isSel ? `2px solid ${color}` : undefined,
                outlineOffset: 2,
              }}
            >
              <strong className="text-[11px] font-black leading-none text-foreground">{d}</strong>
              <span className="mt-0.5 text-[8px] font-black leading-none text-muted-foreground">
                {pct(p).toFixed(1)}%
              </span>
              {isActive && (
                <span
                  className="absolute -bottom-3 left-1/2 -translate-x-1/2"
                  style={{
                    borderLeft: "6px solid transparent",
                    borderRight: "6px solid transparent",
                    borderBottom: "7px solid var(--fall)",
                  }}
                />
              )}
            </button>
          );
        })}
      </div>

      {/* Sequence */}
      <div className="mb-4 flex flex-wrap justify-center gap-2">
        {sequenceDigits.length === 0 ? (
          <span className="text-xs text-muted-foreground">Waiting for ticks…</span>
        ) : (
          sequenceDigits.map((d, i) => {
            const label = seqLabel(d);
            return (
              <span
                key={i}
                title={`digit ${d}`}
                className="flex h-7 w-7 items-center justify-center rounded font-mono text-[12px] font-black"
                style={{
                  background: seqIsGreen(label) ? "var(--rise)" : "var(--fall)",
                  color: "var(--background)",
                }}
              >
                {label}
              </span>
            );
          })
        )}
      </div>

      {/* Purchase row */}
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="grid gap-1.5">
          <span className={`${labelClass} text-center`}>Duration (ticks)</span>
          <NumberInput
            min={1}
            max={10}
            integer
            value={config.durationTicks}
            onChange={(v) => setConfig({ durationTicks: v })}
            className="h-10 text-center font-mono font-black"
          />
        </label>
        <label className="grid gap-1.5">
          <span className={`${labelClass} text-center`}>Stake</span>
          <NumberInput
            min={0.35}
            step={0.5}
            value={config.stake}
            onChange={(v) => setConfig({ stake: v })}
            className="h-10 text-center font-mono font-black"
          />
        </label>
        <label className="grid gap-1.5">
          <span className={`${labelClass} text-center`}>Contracts</span>
          <NumberInput
            min={1}
            max={100}
            integer
            value={config.bulkCount}
            onChange={(v) => setConfig({ bulkCount: v })}
            className="h-10 text-center font-mono font-black"
          />
        </label>
      </div>

      {/* Buy buttons */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {buyButtons.map((b) => {
          const main = b.tone === "green" ? "var(--rise)" : "var(--fall)";
          return (
            <button
              key={b.dir}
              type="button"
              disabled={!connected}
              onClick={() => fire(b.dir)}
              className="grid min-h-[58px] overflow-hidden rounded disabled:opacity-60"
            >
              <span
                className="flex items-center justify-center text-[15px] font-black"
                style={{ background: main, color: "var(--background)" }}
              >
                {b.label}
              </span>
              <strong
                className="flex items-center justify-center font-mono text-[15px] font-black"
                style={{
                  background: `color-mix(in srgb, ${main} 78%, black)`,
                  color: "var(--background)",
                }}
              >
                {pct(b.percent).toFixed(2)}%
              </strong>
            </button>
          );
        })}
      </div>

      {/* Extras */}
      <div className="mt-4 space-y-2 rounded-lg border border-border bg-secondary/30 p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="h-3.5 w-3.5 text-info" />
            <Label className="text-xs">Smart digit picker</Label>
          </div>
          <Switch
            checked={smartPick}
            onCheckedChange={setSmartPick}
            disabled={tradeType === "DIGITEVEN"}
          />
        </div>
      </div>

      <BulkAiAnalyzer />

      {message && (
        <p className="mt-3 text-center text-xs font-bold text-muted-foreground">{message}</p>
      )}
    </div>
  );
}
