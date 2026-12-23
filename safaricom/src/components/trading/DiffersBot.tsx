import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Play,
  Settings2,
  Shuffle,
  Sparkles,
  Square,
  Target,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/trading/NumberInput";
import { Switch } from "@/components/ui/switch";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { useBotLimits, useOwnLimits } from "@/lib/deriv/BotLimits";
import robotTraderImage from "@/assets/robot-trader-hero.jpg";
import {
  logDiffersStep,
  pushBotTick,
  resetDiffersStatus,
  setDiffersStatus,
} from "@/lib/deriv/differsStatus";


/**
 * Differs Bot — analyses the last N ticks to find the LEAST frequent digit
 * and fires DIGITDIFF against it (wins if the next tick's last digit is NOT
 * that digit). Supports martingale on loss, an auto-pick "AI" toggle, a
 * manual override digit, and honours the global Take-Profit / Stop-Loss.
 */
export function DiffersBot() {
  const {
    lastDigit,
    ticks,
    digitPct,
    setConfig,
    bulkTrade,
    status,
    currentSymbol,
    lastSettlement,
    sessionPnL,
    symbols,
    selectSymbol,
    scanAllMarkets,
    getMarketDigits,
  } = useDeriv();

  const { halted } = useBotLimits();
  // Independent, bot-local Take-Profit / Stop-Loss.
  const [takeProfit, setTakeProfit] = useState(100);
  const [stopLoss, setStopLoss] = useState(5);

  const connected = status === "connected";
  const [running, setRunning] = useState(false);
  const [stake, setStake] = useState(1);
  const [durationTicks, setDurationTicks] = useState(1);
  const [contracts, setContracts] = useState(1);
  const autoPick = true;
  const [manualDigit, setManualDigit] = useState(0);
  const [multiplier, setMultiplier] = useState(2);
  const [maxStake, setMaxStake] = useState(40);
  const [maxRuns, setMaxRuns] = useState(0);
  const [scanTicks, setScanTicks] = useState(50);
  const [pnl, setPnl] = useState(0);
  const [wins, setWins] = useState(0);
  const [losses, setLosses] = useState(0);
  const [fired, setFired] = useState(0);

  // Cross-volatility switching + live analysis.
  const autoSwitch = true;
  const [switchDigits, setSwitchDigits] = useState(true);
  const [switchEvery, setSwitchEvery] = useState(3);
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<
    { symbol: string; name: string; digit: number; edge: number; samples: number }[]
  >([]);

  const runningRef = useRef(running);
  runningRef.current = running;
  const stakeRef = useRef(stake);
  const pendingRef = useRef(false);
  const firedAtRef = useRef(0);
  const lastTickRef = useRef<string>("");
  const firedRef = useRef(0);
  const maxRunsRef = useRef(maxRuns);
  maxRunsRef.current = maxRuns;
  const switchingRef = useRef(false);
  const sinceSwitchRef = useRef(0);
  const analysisRef = useRef(analysis);
  analysisRef.current = analysis;
  const autoSwitchRef = useRef(autoSwitch);
  autoSwitchRef.current = autoSwitch;
  const switchEveryRef = useRef(switchEvery);
  switchEveryRef.current = switchEvery;
  const switchDigitsRef = useRef(switchDigits);
  switchDigitsRef.current = switchDigits;

  const nameOf = useCallback(
    (s: string) => symbols.find((x) => x.symbol === s)?.display_name ?? s,
    [symbols],
  );

  // Stream every volatility while auto-switch / analysis is on.
  useEffect(() => {
    if (!(autoSwitch || running) || !connected) return;
    scanAllMarkets();
  }, [autoSwitch, running, connected, scanAllMarkets]);

  // Live analysis: rank each volatility by its rarest-digit Differs edge.
  useEffect(() => {
    if (!(autoSwitch || running)) { setAnalysis([]); return; }

    const compute = () => {
      const rows = getMarketDigits()
        .map(({ symbol, digits }) => {
          const window = digits.slice(-Math.max(10, Math.round(scanTicks)));
          if (window.length < 10) return null;
          const counts = Array(10).fill(0);
          window.forEach((d) => { counts[d] = (counts[d] ?? 0) + 1; });
          let idx = 0;
          for (let i = 1; i < 10; i++) if (counts[i] < counts[idx]) idx = i;
          return {
            symbol,
            name: nameOf(symbol),
            digit: idx,
            edge: 1 - counts[idx] / window.length,
            samples: window.length,
          };
        })
        .filter(Boolean) as {
          symbol: string; name: string; digit: number; edge: number; samples: number;
        }[];
      rows.sort((a, b) => b.edge - a.edge);
      setAnalysis(rows.slice(0, 6));
      const top = rows[0];
      if (top) {
        logDiffersStep(
          `Best: ${top.name} · digit ${top.digit} · edge ${(top.edge * 100).toFixed(1)}%`,
        );
      }
    };
    compute();
    const id = setInterval(compute, 2000);
    return () => clearInterval(id);
  }, [autoSwitch, getMarketDigits, nameOf, scanTicks]);

  // Turn off the post-start analysis loader once we have ranked markets.
  useEffect(() => {
    if (analyzing && analysis.length > 0) setAnalyzing(false);
  }, [analyzing, analysis.length]);

  // Rarest digit from the shared distribution (fed by DerivProvider).
  const rarest = useMemo(() => {
    if (!digitPct || digitPct.length < 10) return 0;
    let idx = 0;
    let min = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 10; i++) {
      if (digitPct[i] < min) { min = digitPct[i]; idx = i; }
    }
    return idx;
  }, [digitPct]);
  const [forcedDigit, setForcedDigit] = useState<number | null>(null);
  const target = autoPick
    ? (forcedDigit ?? rarest)
    : Math.max(0, Math.min(9, manualDigit));
  const targetPct = digitPct?.[target] ?? 0;

  /** Show the loader, hop to the best-ranked volatility, then resume. */
  const performSwitch = useCallback(() => {
    const best = analysisRef.current.find((r) => r.symbol !== currentSymbol);
    if (!best) return;
    switchingRef.current = true;
    setSwitchingTo(best.name);
    setDiffersStatus({ phase: "switching", nextMarket: best.name });
    logDiffersStep(`Switching to ${best.name} · rarest digit ${best.digit}`);
    window.setTimeout(() => {
      selectSymbol(best.symbol);
      if (switchDigitsRef.current) {
        setForcedDigit(best.digit);
        setConfig({ matchDigit: best.digit });
      }
      lastTickRef.current = "";
      sinceSwitchRef.current = 0;
      switchingRef.current = false;
      setSwitchingTo(null);
      setDiffersStatus({
        phase: "analyzing",
        market: best.name,
        nextMarket: null,
        digit: switchDigitsRef.current ? best.digit : null,
      });
    }, 1800);
  }, [currentSymbol, selectSymbol, setConfig]);


  // This bot's own Take-Profit / Stop-Loss — stops only this bot.
  useOwnLimits({
    pnl,
    takeProfit,
    stopLoss,
    active: running,
    onStop: () => setRunning(false),
  });

  const toggle = () => {
    if (!running) {
      if (halted) return;
      setConfig({
        marketMode: "matchesdiffers",
        matchDigit: target,
        durationTicks,
        lookback: Math.max(10, Math.round(scanTicks)),
      });
      stakeRef.current = Math.max(0.35, stake);
      pendingRef.current = false;
      firedRef.current = 0;
      sinceSwitchRef.current = 0;
      switchingRef.current = false;
      setSwitchingTo(null);
      setPnl(0); setWins(0); setLosses(0); setFired(0);
      setAnalyzing(autoSwitch);
      // Announce the run to the Run panel's compact Analyzing bar.
      logDiffersStep("Started — scanning volatilities for the rarest digit");
      setDiffersStatus({
        active: true,
        bot: "Differs AI",
        phase: "analyzing",
        market: currentSymbol ? nameOf(currentSymbol) : "",
        nextMarket: null,
        digit: target,
        liveDigit: null,
        liveQuote: null,
        liveDigits: [],
        tickAt: 0,
      });
    } else {
      setAnalyzing(false);
      resetDiffersStatus();
    }
    setRunning((r) => !r);
  };

  // Clear the Analyzing bar whenever the bot stops (limits, halt, manual).
  useEffect(() => {
    if (!running) resetDiffersStatus();
  }, [running]);

  // Keep the bar's volatility + digit in sync while running.
  useEffect(() => {
    if (!running || !currentSymbol) return;
    setDiffersStatus({ market: nameOf(currentSymbol) });
  }, [running, currentSymbol, nameOf]);
  useEffect(() => {
    if (!running) return;
    setDiffersStatus({ digit: target });
  }, [running, target]);

  const latestTick = ticks[ticks.length - 1];

  // Feed the analyzer with the actual streamed Deriv price and last digit.
  useEffect(() => {
    if (!running || !latestTick || lastDigit == null) return;
    pushBotTick({
       bot: "Differs AI",
      market: currentSymbol ? nameOf(currentSymbol) : "",
      digit: lastDigit,
      quote: latestTick.quote,
      epoch: latestTick.epoch,
    });
  }, [running, latestTick, lastDigit, currentSymbol, nameOf]);

  // Fire once per fresh tick while armed.
  useEffect(() => {
    if (lastDigit == null || !latestTick) return;
    const tickKey = `${currentSymbol ?? ""}:${latestTick.epoch}:${latestTick.quote}`;
    if (lastTickRef.current === tickKey) return;
    lastTickRef.current = tickKey;
    if (!runningRef.current || pendingRef.current || halted) return;
    if (switchingRef.current) return; // hopping volatility — hold fire
    if (maxRunsRef.current > 0 && firedRef.current >= maxRunsRef.current) {
      setRunning(false);
      return;
    }
    if (
      autoSwitchRef.current &&
      sinceSwitchRef.current >= Math.max(1, Math.round(switchEveryRef.current))
    ) {
      performSwitch();
      return;
    }

    pendingRef.current = true;
    firedAtRef.current = lastSettlement?.ts ?? 0;
    setConfig({
      marketMode: "matchesdiffers",
      matchDigit: target,
      stake: Number(stakeRef.current.toFixed(2)),
      durationTicks: Math.max(1, Math.round(durationTicks)),
    });
    const n = Math.max(1, Math.min(50, Math.round(contracts)));
    setDiffersStatus({ phase: "executing", note: `Differs ≠ ${target}` });
    logDiffersStep(`Executing ${n} × Differs ≠ ${target} on ${currentSymbol ?? "market"}`);
    bulkTrade("DIGITDIFF", n);
    window.setTimeout(() => setDiffersStatus({ phase: "analyzing" }), 600);
    firedRef.current += n;
    sinceSwitchRef.current += 1;
    setFired((f) => f + n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestTick, lastDigit]);


  // Settlement handler → martingale / reset.
  useEffect(() => {
    if (!lastSettlement) return;
    if (!pendingRef.current) return;
    if (lastSettlement.ts <= firedAtRef.current) return;
    const won = lastSettlement.won;
    if (won) {
      stakeRef.current = Math.max(0.35, stake);
      setWins((w) => w + 1);
    } else {
      stakeRef.current = Math.min(stakeRef.current * multiplier, maxStake);
      setLosses((l) => l + 1);
    }
    pendingRef.current = false;
    setPnl((p) => p + lastSettlement.profit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSettlement]);

  const numField = (
    id: string, label: string, value: number, onChange: (v: number) => void,
    opts?: { step?: number; min?: number; max?: number },
  ) => (
    <div className="space-y-0.5 rounded-md bg-white p-1.5 shadow-sm">
      <Label htmlFor={id} className="text-[10px] font-bold text-black">{label}</Label>
      <NumberInput id={id} step={opts?.step ?? 1} min={opts?.min} max={opts?.max}
        value={value} disabled={running} onChange={onChange}
        className="h-8 border-warning/20 bg-white font-mono text-xs font-semibold text-black focus-visible:ring-warning/60" />
    </div>
  );

  const best = analysis[0];

  return (
    <div
      className="differs-ai relative isolate w-full overflow-hidden rounded-xl border border-warning/55 p-4 shadow-2xl"
    >
      <img
        src={robotTraderImage}
        alt=""
        aria-hidden="true"
        className="differs-ai-robot pointer-events-none absolute inset-0 -z-20 h-full w-full"
      />
      <div className="differs-ai-shade pointer-events-none absolute inset-0 -z-10" />

      <div className="relative mb-3 flex items-center gap-2 border-b border-warning/35 pb-3 md:max-w-[58%]">
        <div className="flex h-9 w-9 items-center justify-center rounded-md bg-warning text-warning-foreground shadow-lg shadow-warning/25">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-black uppercase tracking-[0.08em] text-warning">Differs AI</h2>
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-differs-muted">Autonomous digit intelligence</p>
        </div>
        <span
          className={`rounded-md border px-2 py-1 text-[10px] font-black uppercase tracking-wider ${
            running ? "border-rise/60 bg-rise/20 text-rise" : "border-warning/30 bg-background/55 text-warning"
          }`}
        >
          {running ? "Live" : "Idle"}
        </span>
      </div>

      <div className="relative mb-3 grid grid-cols-4 gap-1.5 md:max-w-[58%]">
        <div className="rounded-md border border-warning/25 bg-differs-glass px-1.5 py-1.5 text-center backdrop-blur-sm">
          <p className="text-[9px] uppercase tracking-wider text-differs-muted">Last</p>
          <p className="font-mono text-sm font-extrabold tabular-nums">{lastDigit ?? "—"}</p>
        </div>
        <div className="rounded-md border border-warning/70 bg-warning/20 px-1.5 py-1.5 text-center backdrop-blur-sm">
          <p className="text-[9px] uppercase tracking-wider text-differs-muted">Target</p>
          <p className="font-mono text-sm font-extrabold tabular-nums text-warning">
            {target} <span className="text-[9px] font-normal text-muted-foreground">{(targetPct * 100).toFixed(0)}%</span>
          </p>
        </div>
        <div className="rounded-md border border-rise/40 bg-differs-glass px-1.5 py-1.5 text-center backdrop-blur-sm">
          <p className="text-[9px] uppercase tracking-wider text-differs-muted">Bot P/L</p>
          <p className="font-mono text-sm font-extrabold tabular-nums"
            style={{ color: pnl > 0 ? "var(--rise)" : pnl < 0 ? "var(--fall)" : "var(--foreground)" }}>
            {pnl >= 0 ? "+" : ""}{pnl.toFixed(2)}
          </p>
        </div>
        <div className="rounded-md border border-info/40 bg-differs-glass px-1.5 py-1.5 text-center backdrop-blur-sm">
          <p className="text-[9px] uppercase tracking-wider text-differs-muted">Session</p>
          <p className="font-mono text-sm font-extrabold tabular-nums"
            style={{ color: sessionPnL > 0 ? "var(--rise)" : sessionPnL < 0 ? "var(--fall)" : "var(--foreground)" }}>
            {sessionPnL >= 0 ? "+" : ""}{sessionPnL.toFixed(2)}
          </p>
        </div>
      </div>

      {/* Essential controls stay visible; all strategy tuning remains one tap away. */}
      <div className="relative mb-2 grid grid-cols-3 gap-1.5 rounded-md border border-warning/30 bg-differs-glass p-2 backdrop-blur-sm md:max-w-[58%]">
        {numField("df-stake", "Stake", stake, (v) => setStake(Math.max(0.35, v)), { step: 0.5 })}
        {numField("df-contracts", "Trades/tick", contracts, setContracts, { min: 1, max: 50 })}
        {numField("df-dur", "Ticks", durationTicks, setDurationTicks, { min: 1, max: 10 })}
      </div>

      <details className="group relative mb-3 rounded-md border border-warning/30 bg-differs-glass backdrop-blur-sm md:max-w-[58%]">
        <summary className="flex cursor-pointer list-none items-center justify-between px-2.5 py-2 text-[11px] font-bold text-warning [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-1.5"><Settings2 className="h-3 w-3 transition-transform group-open:rotate-90" /> Strategy settings</span>
          <span className="text-[9px] uppercase tracking-wider text-foreground/55">Optional</span>
        </summary>
        <div className="space-y-1.5 border-t border-warning/15 px-2.5 py-2">
          <div className="flex items-center justify-between rounded-md border border-warning/15 bg-background/50 px-2.5 py-1.5">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold text-differs-ink"><Target className="h-3 w-3 text-warning" /> AI auto-pick digit</p>
            <span className="rounded-md border border-rise/40 bg-rise/15 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-rise">Always on</span>
          </div>
          <div className="flex items-center justify-between rounded-md border border-warning/15 bg-background/50 px-2.5 py-1.5">
            <p className="flex min-w-0 items-center gap-1.5 text-[11px] font-semibold text-foreground">
              <Shuffle className="h-3 w-3 shrink-0 text-warning" /> Cross-volatility
              {autoSwitch && best && <span className="truncate font-mono text-[9px] font-normal text-foreground/55">★ {best.name} · ≠{best.digit}</span>}
            </p>
            <span className="rounded-md border border-rise/40 bg-rise/15 px-2 py-0.5 text-[9px] font-black uppercase tracking-wider text-rise">Always on</span>
          </div>
          <div className="grid grid-cols-3 gap-1.5 pt-1">
          {numField("df-mult", "Martingale ×", multiplier, setMultiplier, { step: 0.1, min: 1 })}
          {numField("df-tp", "Take profit", takeProfit, setTakeProfit, { min: 0, step: 1 })}
          {numField("df-sl", "Stop loss", stopLoss, setStopLoss, { min: 0, step: 1 })}
          {numField("df-max", "Max stake", maxStake, setMaxStake, { step: 1, min: 1 })}
          {numField("df-runs", "Runs (0=∞)", maxRuns, setMaxRuns, { min: 0, max: 1000 })}
          {numField("df-swevery", "Switch after", switchEvery, setSwitchEvery, { min: 1, max: 50 })}
          {numField("df-scan", "Scan window", scanTicks, setScanTicks, { min: 10, max: 500 })}
          {!autoPick && numField("df-manual", "Digit (0–9)", manualDigit, setManualDigit, { min: 0, max: 9 })}
          <div className="flex items-end justify-between pb-0.5">
            <p className="text-[10px] font-medium text-muted-foreground">Switch digits</p>
            <Switch checked={switchDigits} onCheckedChange={setSwitchDigits} disabled={!autoSwitch} className="scale-90" />
          </div>
          </div>
        </div>
      </details>





      <Button onClick={toggle} disabled={!connected}
        className={`relative h-11 w-full gap-2 rounded-md text-sm font-black uppercase tracking-wider shadow-lg md:max-w-[58%] ${
          running
            ? "bg-fall text-white shadow-fall/30 hover:bg-fall/90"
            : "border-2 border-warning bg-white text-black shadow-warning/25 hover:bg-warning/15"
        }`}>
        {running ? (<><Square className="h-4 w-4" /> Stop Differs AI</>) : (<><Play className="h-4 w-4" /> Start Differs AI</>)}
      </Button>


      <div className="relative mt-2 flex items-center justify-between text-[11px] text-differs-muted md:max-w-[58%]">
        <span className="flex items-center gap-1"><Activity className="h-3 w-3" /> {currentSymbol ?? "Select a symbol"}</span>
        <span>Fired: {fired}{maxRuns > 0 ? `/${maxRuns}` : ""} · W {wins} / L {losses}</span>
      </div>

      {!connected && (
        <p className="relative mt-2 text-center text-[11px] text-muted-foreground">Log in to your Deriv account to run this bot.</p>
      )}
    </div>
  );
}