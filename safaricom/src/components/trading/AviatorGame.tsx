import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Plane, Rocket, History, Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import {
  playTakeoff,
  playCashout,
  playCrash,
  playFlyTick,
  primeAudio,
} from "@/lib/deriv/sound";
import { cn } from "@/lib/utils";

type Phase = "idle" | "flying" | "cashed" | "crashed";

const GROWTH_RATES = [1, 2, 3, 4, 5]; // percent per tick

/** Map a multiplier (>=1) to a point on the flight curve inside a 0..100 box. */
function curvePoint(mult: number): { x: number; y: number } {
  const m = Math.max(1, mult) - 1;
  const px = 5 + 88 * (1 - 1 / (1 + m * 0.55));
  const py = 92 - 82 * (1 - 1 / (1 + m * 0.75));
  return { x: px, y: py };
}

/** Build the SVG area path under the flight curve up to the given multiplier. */
function buildTrail(mult: number): string {
  const steps = 40;
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const mm = 1 + ((mult - 1) * i) / steps;
    const { x, y } = curvePoint(mm);
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return `M5,92 L${pts.join(" L")} L${curvePoint(mult).x.toFixed(2)},92 Z`;
}

function buildLine(mult: number): string {
  const steps = 40;
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const mm = 1 + ((mult - 1) * i) / steps;
    const { x, y } = curvePoint(mm);
    pts.push(`${x.toFixed(2)},${y.toFixed(2)}`);
  }
  return `M${pts.join(" L")}`;
}

const fmtMult = (m: number) => `${m.toFixed(2)}x`;
const fmtPrice = (p: number | null) =>
  p == null ? "—" : p.toLocaleString(undefined, { maximumFractionDigits: 5 });

export function AviatorGame() {
  const {
    status,
    account,
    ticks,
    currentSymbol,
    symbols,
    trades,
    soundEnabled,
    setSoundEnabled,
    placeAccumulator,
    sellContract,
    selectSymbol,
  } = useDeriv();

  const connected = status === "connected";
  const [bet, setBet] = useState(1);
  const [growthPct, setGrowthPct] = useState(3);
  const [autoCashout, setAutoCashout] = useState(2);
  const [autoOn, setAutoOn] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [displayMult, setDisplayMult] = useState(1);
  const [history, setHistory] = useState<number[]>([]);
  const [resultText, setResultText] = useState<string>("");
  const [pending, setPending] = useState(false);
  const [entryPrice, setEntryPrice] = useState<number | null>(null);
  const [exitPrice, setExitPrice] = useState<number | null>(null);

  // Aviator always trades on the connected account (demo or real).
  const realMode = connected;

  // Refs shared with the animation frame + async handlers.
  const phaseRef = useRef<Phase>("idle");
  phaseRef.current = phase;
  const targetMultRef = useRef(1);
  const displayRef = useRef(1);
  const placedAtRef = useRef(0);
  const contractIdRef = useRef<number | null>(null);
  const entryPriceRef = useRef<number | null>(null);
  const betRef = useRef(1);
  betRef.current = bet;
  const growthRef = useRef(0.03);
  growthRef.current = growthPct / 100;
  const autoRef = useRef<{ on: boolean; at: number }>({ on: false, at: 2 });
  autoRef.current = { on: autoOn, at: autoCashout };
  const lastFlyTickRef = useRef(0);

  const symbolName = useMemo(() => {
    const s = symbols.find((x) => x.symbol === currentSymbol);
    return s?.display_name || currentSymbol || "—";
  }, [symbols, currentSymbol]);

  // Volatility indices are the markets that support Accumulator contracts.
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

  const settle = useCallback(
    (won: boolean, mult: number, profit: number) => {
      const m = Math.max(1, mult);
      const exit = ticks[ticks.length - 1]?.quote ?? entryPriceRef.current ?? null;
      setExitPrice(exit);
      setPhase(won ? "cashed" : "crashed");
      setHistory((prev) => [m, ...prev].slice(0, 18));
      contractIdRef.current = null;
      if (won) {
        setResultText(
          `Cashed out at ${fmtMult(m)} · +${profit.toFixed(2)} ${account?.currency || "USD"}`,
        );
        if (soundEnabled) playCashout();
      } else {
        setResultText(`Flew away at ${fmtMult(m)}`);
        if (soundEnabled) playCrash();
      }
      // Auto-return to idle so a new round can start.
      window.setTimeout(() => {
        if (phaseRef.current !== "flying") setPhase("idle");
      }, 2600);
    },
    [account?.currency, soundEnabled, ticks],
  );
  const settleRef = useRef(settle);
  settleRef.current = settle;

  const startRound = useCallback(() => {
    primeAudio();
    if (phaseRef.current === "flying" || pending) return;
    if (bet <= 0) return;
    if (!realMode || !currentSymbol) return;
    setResultText("");
    setDisplayMult(1);
    displayRef.current = 1;
    targetMultRef.current = 1;
    contractIdRef.current = null;
    placedAtRef.current = Date.now();
    const entry = ticks[ticks.length - 1]?.quote ?? null;
    entryPriceRef.current = entry;
    setEntryPrice(entry);
    setExitPrice(null);
    setPending(true);
    const tp =
      autoRef.current.on && autoRef.current.at > 1
        ? Number((bet * (autoRef.current.at - 1)).toFixed(2))
        : undefined;
    placeAccumulator({ stake: bet, growthRate: growthRef.current, takeProfit: tp });
    setPhase("flying");
    if (soundEnabled) playTakeoff();
    // Safety: if no contract shows up, abort the round.
    window.setTimeout(() => {
      if (phaseRef.current === "flying" && contractIdRef.current === null) {
        setPhase("idle");
        setResultText("Trade did not start — try again");
        setPending(false);
      }
    }, 5000);
  }, [bet, realMode, currentSymbol, placeAccumulator, ticks, soundEnabled, pending]);

  const cashOut = useCallback(() => {
    if (phaseRef.current !== "flying") return;
    if (contractIdRef.current != null) sellContract(contractIdRef.current);
    // Settlement (status "won") arrives via the trade stream.
  }, [sellContract]);

  // ── Read the live accumulator contract from the trade stream ──
  useEffect(() => {
    if (phase !== "flying") return;
    const t = trades.find(
      (x) => x.direction === "ACCU" && x.openedAt >= placedAtRef.current - 500,
    );
    if (!t) return;
    if (t.contractId != null) {
      contractIdRef.current = t.contractId;
      setPending(false);
    }
    const stake = t.stake || bet;
    const mult = Math.max(1, (stake + t.profit) / stake);
    targetMultRef.current = mult;
    if (t.status === "won") {
      settleRef.current(true, mult, t.profit);
    } else if (t.status === "lost") {
      settleRef.current(false, mult, t.profit);
    }
  }, [trades, phase, bet]);

  // ── Animation loop: smoothly ease the displayed multiplier + plane ──
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      if (phaseRef.current === "flying") {
        const target = targetMultRef.current;
        // Smooth, continuous climb toward the live contract multiplier.
        displayRef.current += (target - displayRef.current) * 0.16;
        if (displayRef.current < 1) displayRef.current = 1;
        setDisplayMult(displayRef.current);
        const now = performance.now();
        if (soundEnabled && now - lastFlyTickRef.current > 180) {
          lastFlyTickRef.current = now;
          playFlyTick();
        }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [soundEnabled]);

  const plane = curvePoint(displayMult);
  const flying = phase === "flying";
  const crashed = phase === "crashed";
  const cashed = phase === "cashed";
  const idle = phase === "idle";
  // Idle cruising spot — keeps the plane alive on screen between rounds.
  const pos = idle ? { x: 20, y: 52 } : plane;
  const currentCashout = (bet * displayMult).toFixed(2);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between rounded-xl border border-border bg-card/60 p-4 backdrop-blur">
        <div className="flex items-center gap-2">
          <Rocket className="h-5 w-5 text-fall" />
          <div>
            <h2 className="text-sm font-bold text-foreground">Accumulator Aviator</h2>
            <p className="text-[11px] text-muted-foreground">
              Watch the multiplier climb and cash out before it flies away —
              live Deriv Accumulator trades on your demo or real account.
            </p>
          </div>
        </div>
        <button
          onClick={() => setSoundEnabled(!soundEnabled)}
          className="rounded-lg border border-border p-2 text-muted-foreground hover:text-foreground"
          title={soundEnabled ? "Mute" : "Unmute"}
        >
          {soundEnabled ? (
            <Volume2 className="h-4 w-4" />
          ) : (
            <VolumeX className="h-4 w-4" />
          )}
        </button>
      </div>

      {/* Recent multipliers */}
      <div className="flex items-center gap-2 overflow-x-auto rounded-xl border border-border bg-card/40 px-3 py-2">
        <History className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        {history.length === 0 ? (
          <span className="text-[11px] text-muted-foreground">No rounds yet</span>
        ) : (
          history.map((m, i) => (
            <span
              key={i}
              className={cn(
                "shrink-0 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold",
                m >= 5
                  ? "bg-fall/15 text-fall"
                  : m >= 2
                    ? "bg-rise/15 text-rise"
                    : "bg-secondary text-muted-foreground",
              )}
            >
              {fmtMult(m)}
            </span>
          ))
        )}
      </div>

      {/* Flight stage */}
      <div
        className="relative aspect-[16/9] w-full overflow-hidden rounded-2xl border border-border"
        style={{
          background:
            "radial-gradient(120% 120% at 15% 100%, oklch(0.32 0.14 20 / 0.55), transparent 55%), radial-gradient(100% 100% at 100% 0%, oklch(0.28 0.12 280 / 0.45), transparent 60%), oklch(0.16 0.02 260)",
        }}
      >
        {/* Rotating starfield glow */}
        <div
          className="pointer-events-none absolute inset-0 opacity-40"
          style={{
            backgroundImage:
              "radial-gradient(1px 1px at 20% 30%, white, transparent), radial-gradient(1px 1px at 60% 70%, white, transparent), radial-gradient(1px 1px at 80% 20%, white, transparent), radial-gradient(1px 1px at 40% 80%, white, transparent), radial-gradient(1px 1px at 90% 50%, white, transparent)",
          }}
        />

        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className="absolute inset-0 h-full w-full"
        >
          <defs>
            <linearGradient id="aviTrail" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stopColor="oklch(0.62 0.24 20 / 0.05)" />
              <stop offset="100%" stopColor="oklch(0.62 0.24 20 / 0.35)" />
            </linearGradient>
          </defs>
          {(flying || crashed || cashed) && (
            <>
              <path d={buildTrail(displayMult)} fill="url(#aviTrail)" />
              <path
                d={buildLine(displayMult)}
                fill="none"
                stroke="oklch(0.68 0.24 20)"
                strokeWidth={0.9}
                strokeLinecap="round"
              />
            </>
          )}
        </svg>

        {/* The plane */}
        <div
          className={cn(
            "absolute transition-opacity",
            crashed ? "opacity-0 duration-700" : "opacity-100 duration-100",
            idle && "aviator-cruise",
          )}
          style={{
            left: `${pos.x}%`,
            top: `${pos.y}%`,
            transform: idle
              ? undefined
              : crashed
                ? "translate(120px, -120px) rotate(-20deg)"
                : `translate(-50%, -50%) rotate(${flying ? -28 : -20}deg)`,
            transition: idle
              ? undefined
              : crashed
                ? "transform 0.8s ease-in, opacity 0.7s"
                : "left 0.05s linear, top 0.05s linear, transform 0.2s ease-out",
          }}
        >
          <div className="relative">
            {(flying || idle) && (
              <span className="absolute right-full top-1/2 mr-0.5 h-1.5 w-8 -translate-y-1/2 animate-pulse rounded-full bg-gradient-to-l from-fall via-fall/60 to-transparent blur-[1px]" />
            )}
            <Plane
              className={cn(
                "h-10 w-10 drop-shadow-[0_2px_10px_rgba(0,0,0,0.6)]",
                cashed ? "text-rise" : "text-fall",
              )}
              fill="currentColor"
            />
          </div>
        </div>

        {/* Center multiplier / status */}
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          {phase === "idle" && (
            <p className="text-sm font-semibold text-white/70">
              Place a bet to launch
            </p>
          )}
          {flying && (
            <p className="font-mono text-5xl font-black text-white drop-shadow-[0_2px_12px_rgba(0,0,0,0.6)] sm:text-6xl">
              {fmtMult(displayMult)}
            </p>
          )}
          {crashed && (
            <div className="text-center">
              <p className="font-mono text-4xl font-black text-fall drop-shadow sm:text-5xl">
                {fmtMult(displayMult)}
              </p>
              <p className="mt-1 text-sm font-bold uppercase tracking-widest text-fall">
                Flew away
              </p>
              <p className="mt-2 font-mono text-xs text-white/80">
                In {fmtPrice(entryPrice)} → Out {fmtPrice(exitPrice)}
              </p>
            </div>
          )}
          {cashed && (
            <div className="text-center">
              <p className="font-mono text-4xl font-black text-rise drop-shadow sm:text-5xl">
                {fmtMult(displayMult)}
              </p>
              <p className="mt-1 text-sm font-bold uppercase tracking-widest text-rise">
                Cashed out
              </p>
              <p className="mt-2 font-mono text-xs text-white/80">
                In {fmtPrice(entryPrice)} → Out {fmtPrice(exitPrice)}
              </p>
            </div>
          )}
        </div>

        <div className="absolute left-3 top-3 rounded-lg bg-black/30 px-2 py-1 text-[10px] font-medium text-white/80 backdrop-blur">
          {symbolName}
        </div>
        {/* Live price ticker */}
        <div className="absolute right-3 top-3 rounded-lg bg-black/30 px-2 py-1 font-mono text-[10px] font-medium text-white/80 backdrop-blur">
          {fmtPrice(ticks[ticks.length - 1]?.quote ?? null)}
        </div>
      </div>

      {resultText && (
        <p
          className={cn(
            "text-center text-sm font-semibold",
            cashed ? "text-rise" : "text-fall",
          )}
        >
          {resultText}
        </p>
      )}

      {/* Controls */}
      <div className="rounded-xl border border-border bg-card/60 p-4 backdrop-blur">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Stake ($)</Label>
            <Input
              type="number"
              min={1}
              step={1}
              value={bet}
              disabled={flying}
              onChange={(e) => setBet(Math.max(0.35, Number(e.target.value)))}
              className="h-9 font-mono"
            />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Growth rate</Label>
            <div className="grid grid-cols-5 gap-0.5 rounded-lg border border-border bg-secondary/60 p-0.5">
              {GROWTH_RATES.map((r) => (
                <button
                  key={r}
                  type="button"
                  disabled={flying}
                  onClick={() => setGrowthPct(r)}
                  className={cn(
                    "rounded-md py-1.5 text-[11px] font-semibold transition-colors disabled:opacity-50",
                    growthPct === r
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {r}%
                </button>
              ))}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Auto cash-out</Label>
            <div className="flex items-center gap-2">
              <Switch checked={autoOn} disabled={flying} onCheckedChange={setAutoOn} />
              <Input
                type="number"
                min={1.1}
                step={0.1}
                value={autoCashout}
                disabled={flying || !autoOn}
                onChange={(e) =>
                  setAutoCashout(Math.max(1.1, Number(e.target.value)))
                }
                className="h-9 font-mono"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Volatility</Label>
            <Select
              value={currentSymbol ?? undefined}
              disabled={flying || volatilities.length === 0}
              onValueChange={(v) => selectSymbol(v)}
            >
              <SelectTrigger className="h-9">
                <SelectValue placeholder="Select…" />
              </SelectTrigger>
              <SelectContent>
                {volatilities.map((s) => (
                  <SelectItem key={s.symbol} value={s.symbol}>
                    {s.display_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="mt-4">
          {flying ? (
            <Button
              onClick={cashOut}
              className="h-12 w-full bg-rise text-base font-bold text-white hover:bg-rise/90"
            >
              Cash out {fmtMult(displayMult)} · {currentCashout}{" "}
              {account?.currency || "USD"}
            </Button>
          ) : (
            <Button
              onClick={startRound}
              disabled={pending || !connected || !currentSymbol}
              className="h-12 w-full bg-fall text-base font-bold text-white hover:bg-fall/90"
            >
              {!connected
                ? "Log in to trade"
                : pending
                  ? "Launching…"
                  : `Place bet · ${bet.toFixed(2)} ${account?.currency || "USD"}`}
            </Button>
          )}
        </div>
        {connected && (
          <p className="mt-2 text-center text-[11px] text-muted-foreground">
            Trades a real Accumulator on {symbolName} using your{" "}
            {account?.is_virtual ? "demo" : "real"} account. Cashing out sells
            the contract instantly.
          </p>
        )}
      </div>
    </div>
  );
}