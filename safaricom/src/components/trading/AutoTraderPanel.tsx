import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, Rocket, ShieldCheck, Square, Target } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/trading/NumberInput";
import { ConditionAutoTrader } from "@/components/trading/ConditionAutoTrader";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { getSpecialAccountConfig } from "@/lib/deriv/special-accounts";
import type { MarketMode, TradeDirection } from "@/lib/deriv/types";

/**
 * Auto Trader — fully hands-off mode offered right after login.
 * Stakes 5% of the account balance (never below 0.35) and trades the
 * least-risky family available from live tick statistics, one contract at a
 * time, starting instantly.
 */

interface Pick {
  family: MarketMode;
  label: string;
  pick: string;
  direction: TradeDirection;
  barrier?: number;
  /** confidence 0..1 */
  edge: number;
}

/** Minimum stake Deriv accepts on synthetics. */
const MIN_STAKE = 0.35;
/** Fraction of the account used per trade. */
const STAKE_FRACTION = 0.05;

export function AutoTraderPanel({
  onExit,
  defaultFamily = "auto",
}: {
  onExit?: () => void;
  defaultFamily?: "auto" | MarketMode;
}) {
  const {
    digitPct,
    riseRatio,
    balance,
    ticks,
    currentSymbol,
    status,
    setConfig,
    bulkTrade,
    lastSettlement,
    account,
    displayBalanceDelta,
  } = useDeriv();

  const connected = status === "connected";
  const tradable = connected;
  const [running, setRunning] = useState(false);
  const [pnl, setPnl] = useState(0);
  const [done, setDone] = useState(0);
  const [phase, setPhase] = useState<"idle" | "analyzing" | "trading">("idle");
  const [targetProfit, setTargetProfit] = useState(() => {
    if (typeof window === "undefined") return 50;
    const v = Number(localStorage.getItem("auto_trader_target"));
    return Number.isFinite(v) && v >= 0 ? v : 50;
  });
  /** Target-hit popup showing the client's full account id. */
  const [hitAmount, setHitAmount] = useState<number | null>(null);
  /** Speed mode: "fast" fires with no analyzing pause, "slow" keeps a beat. */
  const [speed, setSpeed] = useState<"fast" | "slow">("fast");
  const fastMode = speed === "fast";
  /** Market family preference — "auto" keeps the least-risky pick. */
  const [family, setFamily] = useState<"auto" | MarketMode>(defaultFamily);
  const fastRef = useRef(true);
  fastRef.current = fastMode;
  const targetRef = useRef(targetProfit);
  targetRef.current = targetProfit;
  const runningRef = useRef(false);
  const pendingRef = useRef(false);
  const firedAtRef = useRef(0);
  const pnlRef = useRef(0);
  const doneRef = useRef(0);
  const analyzeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targetHitRef = useRef(false);


  useEffect(() => {
    localStorage.setItem("auto_trader_target", String(targetProfit));
  }, [targetProfit]);

  const fullAccountId =
    getSpecialAccountConfig(account?.loginid)?.loginid ?? account?.loginid ?? "";

  /**
   * Balance the stake is sized from. Special ROT accounts size from the
   * balance shown in the header (raw − offset + synced delta), so 5% of a
   * set balance of 10 stakes 0.50.
   */
  const sizingBalance = useMemo(() => {
    const raw = Number(balance ?? 0);
    const cfg = getSpecialAccountConfig(account?.loginid);
    if (cfg) return Math.max(0, raw - cfg.subtract + displayBalanceDelta);
    return Math.max(0, raw);
  }, [balance, account?.loginid, displayBalanceDelta]);

  const stake = useMemo(
    () => Math.max(MIN_STAKE, Number((sizingBalance * STAKE_FRACTION).toFixed(2))),
    [sizingBalance],
  );

  /** Least-risky pick: widest digit coverage wins (Differs / Over-Under). */
  const pick = useMemo<Pick>(() => {
    let rarest = 0;
    digitPct.forEach((p, d) => {
      if (p < (digitPct[rarest] ?? 1)) rarest = d;
    });
    const differsEdge = 1 - (digitPct[rarest] ?? 0.1);

    let best = { kind: "Over" as "Over" | "Under", barrier: 0, p: 0 };
    for (let b = 0; b <= 3; b++) {
      const over = digitPct.reduce((a, p, d) => (d > b ? a + p : a), 0);
      if (over > best.p) best = { kind: "Over", barrier: b, p: over };
    }
    for (let b = 6; b <= 9; b++) {
      const under = digitPct.reduce((a, p, d) => (d < b ? a + p : a), 0);
      if (under > best.p) best = { kind: "Under", barrier: b, p: under };
    }

    const even = digitPct.reduce((a, p, d) => (d % 2 === 0 ? a + p : a), 0);
    const evenLeads = even >= 0.5;
    const eoEdge = Math.max(even, 1 - even);
    const rfEdge = Math.max(riseRatio, 1 - riseRatio);

    const candidates: Pick[] = [
      {
        family: "matchesdiffers",
        label: "Matches / Differs",
        pick: `Differs ${rarest}`,
        direction: "DIGITDIFF",
        barrier: rarest,
        edge: differsEdge,
      },
      {
        family: "overunder",
        label: "Over / Under",
        pick: `${best.kind} ${best.barrier}`,
        direction: best.kind === "Over" ? "DIGITOVER" : "DIGITUNDER",
        barrier: best.barrier,
        edge: best.p,
      },
      {
        family: "evenodd",
        label: "Even / Odd",
        pick: evenLeads ? "Even" : "Odd",
        direction: evenLeads ? "DIGITEVEN" : "DIGITODD",
        edge: eoEdge,
      },
      {
        family: "risefall",
        label: "Rise / Fall",
        pick: riseRatio >= 0.5 ? "Rise" : "Fall",
        direction: riseRatio >= 0.5 ? "CALL" : "PUT",
        edge: rfEdge,
      },
    ];
    if (family !== "auto") {
      const forced = candidates.find((c) => c.family === family);
      if (forced) return forced;
    }
    return candidates.reduce((a, b) => (b.edge > a.edge ? b : a), candidates[0]);
  }, [digitPct, riseRatio, family]);

  const pickRef = useRef(pick);
  pickRef.current = pick;
  const stakeRef = useRef(stake);
  stakeRef.current = stake;

  const fire = useCallback(() => {
    const p = pickRef.current;
    const useStake = Math.max(MIN_STAKE, stakeRef.current);
    setConfig({
      marketMode: p.family,
      stake: Number(useStake.toFixed(2)),
      durationTicks: 1,
      ...(p.family === "overunder"
        ? p.direction === "DIGITOVER"
          ? { overBarrier: p.barrier ?? 0 }
          : { underBarrier: p.barrier ?? 9 }
        : {}),
      ...(p.family === "matchesdiffers" ? { matchDigit: p.barrier ?? 0 } : {}),
    });
    pendingRef.current = true;
    firedAtRef.current = Date.now();
    setPhase("trading");
    bulkTrade(p.direction, 1);
  }, [setConfig, bulkTrade]);

  /**
   * Fast trades: fire immediately (no pause) and only flash the analyzing
   * state visually. Normal mode keeps a short analyzing beat.
   */
  const analyzeThenFire = useCallback(() => {
    if (!runningRef.current) return;
    if (analyzeTimerRef.current) clearTimeout(analyzeTimerRef.current);
    if (fastRef.current) {
      setPhase("analyzing");
      fire();
      return;
    }
    setPhase("analyzing");
    analyzeTimerRef.current = setTimeout(() => {
      if (!runningRef.current) return;
      fire();
    }, 400);
  }, [fire]);

  const start = useCallback(() => {
    pnlRef.current = 0;
    doneRef.current = 0;
    targetHitRef.current = false;
    setPnl(0);
    setDone(0);
    pendingRef.current = false;
    runningRef.current = true;
    setRunning(true);
    analyzeThenFire();
  }, [analyzeThenFire]);

  const stop = () => {
    runningRef.current = false;
    setRunning(false);
    setPhase("idle");
    if (analyzeTimerRef.current) clearTimeout(analyzeTimerRef.current);
  };


  // Start instantly once connected — fast mode does not wait for tick history.
  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (autoStartedRef.current) return;
    if (!tradable) return;
    if (!fastRef.current && ticks.length < 3) return;
    autoStartedRef.current = true;
    start();
  }, [tradable, ticks.length, start]);

  /**
   * Anti-stall watchdog: if a settlement never arrives (missed stream message
   * on some volatility symbols), clear the pending flag and fire again so the
   * bot never freezes mid-run.
   */
  useEffect(() => {
    const id = setInterval(() => {
      if (!runningRef.current) return;
      const waited = Date.now() - firedAtRef.current;
      if (pendingRef.current && waited > (fastRef.current ? 6000 : 12000)) {
        pendingRef.current = false;
        analyzeThenFire();
        return;
      }
      if (!pendingRef.current && waited > 1500) analyzeThenFire();
    }, 700);
    return () => clearInterval(id);
  }, [analyzeThenFire]);


  useEffect(() => {
    return () => {
      runningRef.current = false;
      if (analyzeTimerRef.current) clearTimeout(analyzeTimerRef.current);
    };
  }, []);

  // One contract at a time — the next fires only after the previous settles.
  useEffect(() => {
    if (!lastSettlement) return;
    if (!runningRef.current || !pendingRef.current) return;
    if (lastSettlement.ts < firedAtRef.current) return;
    pendingRef.current = false;
    pnlRef.current += lastSettlement.profit;
    doneRef.current += 1;
    setPnl(pnlRef.current);
    setDone(doneRef.current);
    // Stop if the target profit has been reached.
    if (targetRef.current > 0 && pnlRef.current >= targetRef.current && !targetHitRef.current) {
      targetHitRef.current = true;
      setHitAmount(pnlRef.current);
      stop();
      return;
    }
    // Re-analyze the market, then fire the next contract.
    if (runningRef.current) analyzeThenFire();

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSettlement]);

  return (
    <div
      className="rounded-xl border-2 border-rise/50 p-4"
      style={{
        background:
          "linear-gradient(180deg, color-mix(in oklab, var(--rise) 12%, transparent), transparent 45%), var(--gradient-panel)",
        boxShadow: "0 0 26px -16px var(--rise)",
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-rise/15 text-rise">
          <Rocket className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <h2 className="text-sm font-black text-foreground">Auto Trader</h2>
          <p className="text-[11px] font-bold text-muted-foreground">
            Hands-off: 5% of your balance per trade on the least-risky market
          </p>
        </div>
      </div>

      <ConditionAutoTrader />

      <div className="mb-3 grid grid-cols-2 gap-2">
        <div className="rounded-lg border border-border bg-secondary/40 p-2.5">
          <p className="text-[11px] font-bold text-muted-foreground">Stake per trade</p>
          <p className="font-mono text-lg font-black tabular-nums text-foreground">
            {stake.toFixed(2)}
          </p>
          <p className="text-[10px] font-bold text-muted-foreground">
            5% of {sizingBalance.toFixed(2)} · min {MIN_STAKE.toFixed(2)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-secondary/40 p-2.5">
          <p className="text-[11px] font-bold text-muted-foreground">Selected market</p>
          <p className="text-sm font-black text-rise">{pick.pick}</p>
          <p className="text-[10px] font-bold text-muted-foreground">
            {pick.label} · {Math.round(pick.edge * 100)}% coverage
          </p>
        </div>

        <div className="col-span-2 rounded-lg border border-border bg-secondary/40 p-2.5">
          <p className="mb-1.5 text-[11px] font-bold text-muted-foreground">Market</p>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ["overunder", "Over / Under"],
                ["matchesdiffers", "Matches / Differs"],
                ["evenodd", "Even / Odd"],
                ["risefall", "Rise / Fall"],
                ["auto", "Auto (least risky)"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFamily(key as "auto" | MarketMode)}
                className={`rounded-md border px-2 py-1 text-[10px] font-black uppercase tracking-wide transition-colors ${
                  family === key
                    ? "border-rise bg-rise/20 text-rise"
                    : "border-border bg-secondary/50 text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="col-span-2 flex items-center justify-between gap-2 rounded-lg border border-border bg-secondary/40 p-2.5">
          <div className="min-w-0">
            <p className="text-[11px] font-black text-foreground">Speed</p>
            <p className="text-[10px] font-bold text-muted-foreground">
              Fast: no pause, fires instantly on every volatility · Slow: short
              analyzing beat
            </p>
          </div>
          <div className="flex shrink-0 gap-1.5">
            {(["fast", "slow"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setSpeed(m)}
                className={`rounded-md border px-2.5 py-1 text-[10px] font-black uppercase tracking-wide ${
                  speed === m
                    ? "border-rise bg-rise/20 text-rise"
                    : "border-border bg-secondary/50 text-muted-foreground"
                }`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>


        <div className="col-span-2 rounded-lg border border-border bg-secondary/40 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="at-target" className="flex items-center gap-1.5 text-[11px] font-bold text-muted-foreground">
              <Target className="h-3.5 w-3.5 text-rise" /> Target profit
            </Label>
            <span className="font-mono text-[11px] font-black text-foreground">
              {pnl.toFixed(2)} / {targetProfit.toFixed(2)}
            </span>
          </div>
          <NumberInput
            id="at-target"
            value={targetProfit}
            onChange={setTargetProfit}
            min={0}
            step={1}
            className="mt-1.5 h-8 text-xs font-black"
          />
          <p className="mt-1 text-[10px] font-bold text-muted-foreground">
            Auto Trader stops the moment P/L reaches this value. Set 0 to run forever.
          </p>
        </div>
      </div>

      {/* Futuristic execution status loader */}
      {running && (
        <div className="relative mb-3 overflow-hidden rounded-lg border border-rise/40 bg-secondary/30 p-3">
          <div
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
              background:
                "linear-gradient(90deg, transparent, color-mix(in oklab, var(--rise) 45%, transparent), transparent)",
              animation: "at-sweep 1.4s linear infinite",
            }}
          />
          <div className="relative flex items-center gap-3">
            <span className="relative flex h-7 w-7 items-center justify-center">
              <span
                className="absolute inset-0 rounded-full border-2 border-transparent"
                style={{
                  borderTopColor: phase === "trading" ? "var(--fall)" : "var(--rise)",
                  borderRightColor: "color-mix(in oklab, var(--rise) 35%, transparent)",
                  animation: "spin 0.8s linear infinite",
                }}
              />
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  background: phase === "trading" ? "var(--fall)" : "var(--rise)",
                  animation: "pulse 1s ease-in-out infinite",
                }}
              />
            </span>
            <div className="min-w-0 flex-1">
              <p className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-foreground">
                {phase === "trading" ? "Trading" : "Analyzing"}
                <span className="text-rise">
                  {phase === "trading" ? " · executing contract" : " for best markets"}
                </span>
              </p>
              <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-border">
                <div
                  className="h-full w-1/3 rounded-full"
                  style={{
                    background:
                      phase === "trading"
                        ? "linear-gradient(90deg, transparent, var(--fall), transparent)"
                        : "linear-gradient(90deg, transparent, var(--rise), transparent)",
                    animation: "at-scan 1.1s ease-in-out infinite",
                  }}
                />
              </div>
              <p className="mt-1 font-mono text-[10px] text-muted-foreground">
                {phase === "trading"
                  ? `${pick.label} → ${pick.pick} · stake ${stake.toFixed(2)}`
                  : `scanning ${ticks.length} ticks · ${currentSymbol ?? "—"}`}
              </p>
            </div>
          </div>
          <style>{`
            @keyframes at-sweep { 0% { transform: translateX(-100%); } 100% { transform: translateX(100%); } }
            @keyframes at-scan { 0% { transform: translateX(-110%); } 100% { transform: translateX(310%); } }
          `}</style>
        </div>
      )}

      <div className="mb-3 flex items-center gap-2 rounded-lg border border-border bg-secondary/30 p-2.5 text-[11px] font-bold text-muted-foreground">
        <ShieldCheck className="h-3.5 w-3.5 text-rise" />
        {`Real and demo accounts use the ${MIN_STAKE.toFixed(2)} minimum stake.`}
      </div>

      <Button
        onClick={running ? stop : start}
        disabled={!tradable}
        className={`h-11 w-full gap-2 font-black ${
          running
            ? "bg-fall text-white hover:bg-fall/90"
            : "bg-rise text-white hover:bg-rise/90"
        }`}
      >
        {running ? (
          <>
            <Square className="h-4 w-4" /> Stop Auto Trader
          </>
        ) : (
          <>
            <Rocket className="h-4 w-4" /> Start Auto Trader
          </>
        )}
      </Button>

      <div className="mt-2 flex items-center justify-between text-[11px] font-bold text-muted-foreground">
        <span className="flex items-center gap-1">
          <Activity className="h-3 w-3" /> {currentSymbol ?? "—"} · {ticks.length} ticks
        </span>
        <span>
          Trades {done} · P/L{" "}
          <span
            className="font-mono font-black"
            style={{
              color: pnl > 0 ? "var(--rise)" : pnl < 0 ? "var(--fall)" : undefined,
            }}
          >
            {pnl >= 0 ? "+" : ""}
            {pnl.toFixed(2)}
          </span>
        </span>
      </div>

      <Dialog open={hitAmount != null} onOpenChange={() => setHitAmount(null)}>
        <DialogContent className="max-w-[280px] p-4 text-center">
          <DialogHeader>
            <DialogTitle className="text-sm font-black">
              Target hit — {fullAccountId}
            </DialogTitle>
          </DialogHeader>
          <p className="font-mono text-2xl font-black text-rise">
            +{(hitAmount ?? 0).toFixed(2)}
          </p>
          <p className="text-[11px] font-black text-muted-foreground">
            Target profit of {targetProfit.toFixed(2)} achieved on {fullAccountId}.
          </p>
          <Button
            onClick={() => setHitAmount(null)}
            className="h-9 w-full font-black"
          >
            OK
          </Button>
        </DialogContent>
      </Dialog>

      {onExit && (
        <Button
          variant="outline"
          onClick={() => {
            stop();
            onExit();
          }}
          className="mt-3 h-9 w-full text-xs font-black"
        >
          Switch to manual trading
        </Button>
      )}
    </div>
  );
}
