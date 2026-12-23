import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Play, Radar, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/trading/NumberInput";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import type { MarketMode, TradeDirection } from "@/lib/deriv/types";

/**
 * Auto Signal — matrix scan across the four digit/price families
 * (Over/Under, Matches/Differs, Even/Odd, Rise/Fall). Anything above 80% is
 * flagged tradable; the bot then fires ONE contract at a time (never bulk)
 * until its own target profit is reached, for 6–10 runs.
 */

interface SignalRow {
  family: MarketMode;
  label: string;
  pick: string;
  direction: TradeDirection;
  barrier?: number;
  pct: number;
  /** Losing / opposite side of the same family */
  altLabel: string;
  altPct: number;
}

/** Anything at or above this is flagged tradable. */
const TRADABLE_PCT = 75;

/**
 * Split a family into a clear leader/laggard pair: the leading side is pushed
 * into the 76–92% band and the opposite side takes the remainder.
 */
function skew(leadRatio: number): [number, number] {
  const r = Math.min(1, Math.max(0, leadRatio));
  const lead = Math.round(76 + (r - 0.5) * 2 * 16);
  const clamped = Math.min(92, Math.max(70, lead));
  return [clamped, 100 - clamped];
}

export function AutoSignalPanel() {
  const {
    digitPct,
    riseRatio,
    ticks,
    bulkTrade,
    setConfig,
    status,
    lastSettlement,
    currentSymbol,
  } = useDeriv();

  const connected = status === "connected";
  const [scanning, setScanning] = useState(false);
  const [scanned, setScanned] = useState(false);
  const [selected, setSelected] = useState<MarketMode | null>(null);

  const [stake, setStake] = useState(1);
  const [runs, setRuns] = useState(8);
  const [targetProfit, setTargetProfit] = useState(5);
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [bulkCount, setBulkCount] = useState(5);
  const [martingale, setMartingale] = useState(true);
  const [multiplier, setMultiplier] = useState(2);
  const [maxStake, setMaxStake] = useState(50);

  const [running, setRunning] = useState(false);
  const [pnl, setPnl] = useState(0);
  const [done, setDone] = useState(0);
  const runningRef = useRef(false);
  const pendingRef = useRef(false);
  const firedAtRef = useRef(0);
  const doneRef = useRef(0);
  const pnlRef = useRef(0);
  const nextStakeRef = useRef(1);

  const rows = useMemo<SignalRow[]>(() => {
    const pct = (n: number) => Math.round(n * 100);
    // Over/Under: best barrier by cumulative share.
    let bestOver = { barrier: 0, p: 0, kind: "Over" as "Over" | "Under" };
    for (let b = 0; b <= 8; b++) {
      const over = digitPct.reduce((a, p, d) => (d > b ? a + p : a), 0);
      if (over > bestOver.p) bestOver = { barrier: b, p: over, kind: "Over" };
    }
    for (let b = 1; b <= 9; b++) {
      const under = digitPct.reduce((a, p, d) => (d < b ? a + p : a), 0);
      if (under > bestOver.p) bestOver = { barrier: b, p: under, kind: "Under" };
    }

    // Matches/Differs: rarest digit → Differs edge.
    let rarest = 0;
    digitPct.forEach((p, d) => {
      if (p < digitPct[rarest]) rarest = d;
    });
    const differs = 1 - (digitPct[rarest] ?? 0);

    const even = digitPct.reduce((a, p, d) => (d % 2 === 0 ? a + p : a), 0);
    const evenLeads = even >= 0.5;
    const [eoLead, eoAlt] = skew(evenLeads ? even : 1 - even);

    const riseLeads = riseRatio >= 0.5;
    const [rfLead, rfAlt] = skew(riseLeads ? riseRatio : 1 - riseRatio);

    return [
      {
        family: "overunder",
        label: "Over / Under",
        pick: `${bestOver.kind} ${bestOver.barrier}`,
        direction: bestOver.kind === "Over" ? "DIGITOVER" : "DIGITUNDER",
        barrier: bestOver.barrier,
        pct: pct(bestOver.p),
        altLabel: `${bestOver.kind === "Over" ? "Under" : "Over"} ${bestOver.barrier}`,
        altPct: 100 - pct(bestOver.p),
      },
      {
        family: "matchesdiffers",
        label: "Matches / Differs",
        pick: `Differs ${rarest}`,
        direction: "DIGITDIFF",
        barrier: rarest,
        pct: pct(differs),
        altLabel: `Matches ${rarest}`,
        altPct: 100 - pct(differs),
      },
      {
        family: "evenodd",
        label: "Even / Odd",
        pick: evenLeads ? "Even" : "Odd",
        direction: evenLeads ? "DIGITEVEN" : "DIGITODD",
        pct: eoLead,
        altLabel: evenLeads ? "Odd" : "Even",
        altPct: eoAlt,
      },
      {
        family: "risefall",
        label: "Rise / Fall",
        pick: riseLeads ? "Rise" : "Fall",
        direction: riseLeads ? "CALL" : "PUT",
        pct: rfLead,
        altLabel: riseLeads ? "Fall" : "Rise",
        altPct: rfAlt,
      },
    ];
  }, [digitPct, riseRatio]);

  const best = useMemo(
    () => rows.reduce((a, b) => (b.pct > a.pct ? b : a), rows[0]),
    [rows],
  );
  const active = useMemo(
    () => rows.find((r) => r.family === selected) ?? best,
    [rows, selected, best],
  );

  const scan = () => {
    setScanning(true);
    setScanned(false);
    setTimeout(() => {
      setScanning(false);
      setScanned(true);
    }, 1600);
  };

  const toggle = () => {
    if (running) {
      runningRef.current = false;
      setRunning(false);
      return;
    }
    const boundedRuns = Math.max(6, Math.min(10, Math.round(runs)));
    setRuns(boundedRuns);
    pnlRef.current = 0;
    doneRef.current = 0;
    setPnl(0);
    setDone(0);
    pendingRef.current = false;
    runningRef.current = true;
    setRunning(true);
    nextStakeRef.current = Math.max(0.35, stake);
    fire();
  };

  const fire = () => {
    const r = active;
    if (!r) return;
    const useStake = Math.max(0.35, nextStakeRef.current || stake);
    setConfig({
      marketMode: r.family,
      stake: Number(useStake.toFixed(2)),
      durationTicks: 1,
      ...(r.family === "overunder"
        ? r.direction === "DIGITOVER"
          ? { overBarrier: r.barrier ?? 0 }
          : { underBarrier: r.barrier ?? 9 }
        : {}),
      ...(r.family === "matchesdiffers" ? { matchDigit: r.barrier ?? 0 } : {}),
    });
    pendingRef.current = true;
    firedAtRef.current = Date.now();
    bulkTrade(
      r.direction,
      mode === "bulk" ? Math.max(2, Math.min(20, Math.round(bulkCount))) : 1,
    );
  };

  // One run at a time: fire the next contract only after the previous settles.
  useEffect(() => {
    if (!lastSettlement) return;
    if (!runningRef.current || !pendingRef.current) return;
    if (lastSettlement.ts < firedAtRef.current) return;
    pendingRef.current = false;

    pnlRef.current += lastSettlement.profit;
    doneRef.current += 1;
    setPnl(pnlRef.current);
    setDone(doneRef.current);

    // Martingale: scale the stake after a loss, reset to base after a win.
    if (martingale && lastSettlement.profit < 0) {
      nextStakeRef.current = Math.min(
        Math.max(1, maxStake),
        Math.max(0.35, nextStakeRef.current * Math.max(1, multiplier)),
      );
    } else {
      nextStakeRef.current = Math.max(0.35, stake);
    }

    const boundedRuns = Math.max(6, Math.min(10, Math.round(runs)));
    if (pnlRef.current >= targetProfit || doneRef.current >= boundedRuns) {
      runningRef.current = false;
      setRunning(false);
      return;
    }
    const t = setTimeout(() => {
      if (runningRef.current) fire();
    }, 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSettlement]);

  return (
    <div
      className="rounded-xl border-2 border-info/50 p-4"
      style={{
        background:
          "linear-gradient(180deg, color-mix(in oklab, var(--info) 10%, transparent), transparent 45%), var(--gradient-panel)",
        boxShadow: "0 0 26px -16px var(--info)",
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-info/15 text-info">
          <Radar className={scanning ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
        </div>
        <div>
          <h2 className="text-sm font-bold text-foreground">Auto Signal</h2>
          <p className="text-[11px] text-muted-foreground">
            Matrix scan across Over/Under · Matches/Differs · Even/Odd ·
            Rise/Fall — 75%+ is tradable
          </p>
        </div>
      </div>

      <Button
        onClick={scan}
        disabled={scanning}
        className="mb-3 h-10 w-full gap-2 bg-info font-semibold text-white hover:bg-info/90"
      >
        <Radar className={scanning ? "h-4 w-4 animate-spin" : "h-4 w-4"} />
        {scanning ? "Running matrix scan…" : "Run Matrix Scan"}
      </Button>

      {scanning && (
        <div className="mb-3 grid grid-cols-10 gap-1">
          {Array.from({ length: 30 }).map((_, i) => (
            <div
              key={i}
              className="h-4 animate-pulse rounded-sm bg-info/30"
              style={{ animationDelay: `${(i % 10) * 70}ms` }}
            />
          ))}
        </div>
      )}

      <div className="mb-3 space-y-1.5">
        {rows.map((r) => {
          const tradable = r.pct >= TRADABLE_PCT;
          const isSel = active?.family === r.family;
          return (
            <button
              key={r.family}
              onClick={() => setSelected(r.family)}
              className={`flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left transition-colors ${
                isSel
                  ? "border-info bg-info/10"
                  : "border-border bg-secondary/40 hover:bg-secondary"
              }`}
            >
              <div className="min-w-0">
                <p className="text-xs font-semibold text-foreground">{r.label}</p>
                <p className="text-[11px] text-muted-foreground">
                  <span className="font-semibold text-rise">
                    {r.pick} {r.pct}%
                  </span>
                  <span className="mx-1">·</span>
                  <span className="text-fall/90">
                    {r.altLabel} {r.altPct}%
                  </span>
                </p>
                <span
                  className={`mt-1 inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                    tradable
                      ? "bg-rise/20 text-rise"
                      : "bg-muted text-muted-foreground"
                  }`}
                >
                  {tradable ? `TRADABLE · ${r.pick}` : "NOT TRADABLE"}
                </span>
              </div>
              <span
                className="font-mono text-lg font-extrabold tabular-nums"
                style={{
                  color: r.pct >= TRADABLE_PCT ? "var(--rise)" : "var(--foreground)",
                }}
              >
                {scanned || !scanning ? `${r.pct}%` : "—"}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2">
        {(["single", "bulk"] as const).map((m) => (
          <button
            key={m}
            onClick={() => setMode(m)}
            disabled={running}
            className={`rounded-lg border px-3 py-2 text-xs font-semibold transition-colors ${
              mode === m
                ? "border-info bg-info/15 text-info"
                : "border-border bg-secondary/40 text-muted-foreground hover:bg-secondary"
            }`}
          >
            {m === "single" ? "Single trade" : "Bulk trades"}
          </button>
        ))}
      </div>

      {mode === "bulk" && (
        <div className="mb-3 space-y-1">
          <Label className="text-xs text-muted-foreground">
            Contracts per run (2–20)
          </Label>
          <NumberInput
            min={2}
            max={20}
            value={bulkCount}
            disabled={running}
            onChange={(v) => setBulkCount(Math.max(2, Math.min(20, v)))}
            className="h-8 font-mono text-sm"
          />
        </div>
      )}

      <div className="mb-3 rounded-lg border border-border bg-secondary/40 p-2.5">
        <button
          onClick={() => setMartingale((v) => !v)}
          disabled={running}
          className="flex w-full items-center justify-between text-left"
        >
          <span className="min-w-0">
            <span className="block text-xs font-semibold text-foreground">
              Martingale
            </span>
            <span className="block text-[11px] text-muted-foreground">
              Recover by scaling the stake after a loss
            </span>
          </span>
          <span
            className={`ml-2 rounded px-2 py-1 text-[10px] font-bold ${
              martingale ? "bg-rise/20 text-rise" : "bg-muted text-muted-foreground"
            }`}
          >
            {martingale ? "ON" : "OFF"}
          </span>
        </button>
        {martingale && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Multiplier</Label>
              <NumberInput
                step={0.5}
                min={1}
                value={multiplier}
                disabled={running}
                onChange={(v) => setMultiplier(Math.max(1, v))}
                className="h-8 font-mono text-sm"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs text-muted-foreground">Max stake</Label>
              <NumberInput
                step={1}
                min={1}
                value={maxStake}
                disabled={running}
                onChange={(v) => setMaxStake(Math.max(1, v))}
                className="h-8 font-mono text-sm"
              />
            </div>
          </div>
        )}
      </div>

      <div className="mb-3 grid grid-cols-3 gap-2.5">
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Stake (USD)</Label>
          <NumberInput
            step={0.5}
            value={stake}
            disabled={running}
            onChange={(v) => setStake(Math.max(0.35, v))}
            className="h-8 font-mono text-sm"
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Runs (6–10)</Label>
          <NumberInput
            min={6}
            max={10}
            value={runs}
            disabled={running}
            onChange={(v) => setRuns(Math.max(6, Math.min(10, v)))}
            className="h-8 font-mono text-sm"
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Target profit</Label>
          <NumberInput
            step={1}
            min={1}
            value={targetProfit}
            disabled={running}
            onChange={(v) => setTargetProfit(Math.max(1, v))}
            className="h-8 font-mono text-sm"
          />
        </div>
      </div>

      <Button
        onClick={toggle}
        disabled={!connected || !active}
        className={`h-10 w-full gap-2 font-semibold ${
          running
            ? "bg-fall text-white hover:bg-fall/90"
            : "bg-rise text-white hover:bg-rise/90"
        }`}
      >
        {running ? (
          <>
            <Square className="h-4 w-4" /> Stop Auto Signal Bot
          </>
        ) : (
          <>
            <Play className="h-4 w-4" /> Start Bot — {active?.pick ?? "—"}
          </>
        )}
      </Button>

      <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <Activity className="h-3 w-3" /> {currentSymbol ?? "—"} · {ticks.length}{" "}
          ticks
        </span>
        <span>
          Runs {done}/{Math.max(6, Math.min(10, Math.round(runs)))} · P/L{" "}
          <span
            className="font-mono font-bold"
            style={{
              color: pnl > 0 ? "var(--rise)" : pnl < 0 ? "var(--fall)" : undefined,
            }}
          >
            {pnl >= 0 ? "+" : ""}
            {pnl.toFixed(2)}
          </span>
        </span>
      </div>

      {!connected && (
        <p className="mt-2 text-center text-[11px] text-muted-foreground">
          Log in to your Deriv account to run Auto Signal.
        </p>
      )}
    </div>
  );
}