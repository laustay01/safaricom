import { useEffect, useMemo, useRef, useState } from "react";
import { Activity, Gauge, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/trading/NumberInput";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { useBotLimits, useOwnLimits } from "@/lib/deriv/BotLimits";
import type { TradeDirection, MarketMode } from "@/lib/deriv/types";

/**
 * SpeedBot — high-speed digit trader.
 *
 * Supports DIGITOVER / DIGITUNDER / DIGITEVEN / DIGITODD / DIGITMATCH / DIGITDIFF
 * with martingale on loss, pre-loss vs. post-loss prediction switching for
 * Over/Under, "Alternate Even/Odd" and "Alternate on Loss" toggles, and a
 * live tape of the last 9 digits so you can eyeball the pattern.
 *
 * Wired to the shared DerivProvider so trades go through the same authorized
 * socket as the rest of the app — no separate auth path, no iframe.
 */

type TT = "DIGITOVER" | "DIGITUNDER" | "DIGITEVEN" | "DIGITODD" | "DIGITMATCH" | "DIGITDIFF";

const TRADE_TYPES: { value: TT; label: string }[] = [
  { value: "DIGITOVER", label: "Digits Over" },
  { value: "DIGITUNDER", label: "Digits Under" },
  { value: "DIGITEVEN", label: "Even" },
  { value: "DIGITODD", label: "Odd" },
  { value: "DIGITMATCH", label: "Matches" },
  { value: "DIGITDIFF", label: "Differs" },
];

const marketModeFor = (t: TT): MarketMode => {
  if (t === "DIGITOVER" || t === "DIGITUNDER") return "overunder";
  if (t === "DIGITEVEN" || t === "DIGITODD") return "evenodd";
  return "matchesdiffers";
};

export function SpeedBot() {
  const {
    lastDigit,
    lastSettlement,
    setConfig,
    bulkTrade,
    selectSymbol,
    currentSymbol,
    symbols,
    status,
  } = useDeriv();
  const { stopToken, halted } = useBotLimits();

  const connected = status === "connected";

  // Form state
  const [tradeType, setTradeType] = useState<TT>("DIGITOVER");
  const [ticks, setTicks] = useState(1);
  const [stake, setStake] = useState(0.5);
  const [multiplier, setMultiplier] = useState(1);
  const [maxStake, setMaxStake] = useState(20);
  const [stopLoss, setStopLoss] = useState(5);
  const [takeProfit, setTakeProfit] = useState(5);
  const [ouPredPreLoss, setOuPredPreLoss] = useState(5);
  const [ouPredPostLoss, setOuPredPostLoss] = useState(7);
  const [mdPrediction, setMdPrediction] = useState(5);
  const [altEvenOdd, setAltEvenOdd] = useState(false);
  const [altOnLoss, setAltOnLoss] = useState(false);

  // Runtime state
  const [running, setRunning] = useState(false);
  const [digits, setDigits] = useState<number[]>([]);
  const [pnl, setPnl] = useState(0);
  const [wins, setWins] = useState(0);
  const [losses, setLosses] = useState(0);
  const [consecWins, setConsecWins] = useState(0);
  const [consecLosses, setConsecLosses] = useState(0);
  const [fired, setFired] = useState(0);

  const runningRef = useRef(false);
  const pendingRef = useRef(false);
  const firedAtRef = useRef(0);
  const stakeRef = useRef(stake);
  const tradeTypeRef = useRef<TT>(tradeType);
  const lastLossRef = useRef(false);
  const baseStakeRef = useRef(stake);
  tradeTypeRef.current = tradeType;

  const digitSymbols = useMemo(
    () =>
      symbols.filter(
        (s) => /^R_/.test(s.symbol) || /^1HZ/.test(s.symbol) || /vol/i.test(s.display_name),
      ),
    [symbols],
  );

  const currentSymbolName = useMemo(
    () => symbols.find((s) => s.symbol === currentSymbol)?.display_name ?? currentSymbol ?? "—",
    [symbols, currentSymbol],
  );

  // Track recent digits for the tape
  useEffect(() => {
    if (lastDigit == null) return;
    setDigits((prev) => {
      const next = [...prev, lastDigit];
      if (next.length > 9) next.splice(0, next.length - 9);
      return next;
    });
  }, [lastDigit]);

  const fireOnce = () => {
    if (!runningRef.current || pendingRef.current) return;
    const tt = tradeTypeRef.current;

    // Push barrier + stake into shared config so bulkTrade uses them.
    const patch: Partial<import("@/lib/deriv/types").BotConfig> = {
      marketMode: marketModeFor(tt),
      stake: Number(stakeRef.current.toFixed(2)),
      durationTicks: Math.max(1, Math.min(10, Math.round(ticks))),
    };
    if (tt === "DIGITOVER") patch.overBarrier = Math.max(0, Math.min(8, ouPredPreLoss));
    if (tt === "DIGITUNDER") patch.underBarrier = Math.max(1, Math.min(9, lastLossRef.current ? ouPredPostLoss : ouPredPreLoss));
    if (tt === "DIGITOVER") patch.overBarrier = Math.max(0, Math.min(8, lastLossRef.current ? ouPredPostLoss : ouPredPreLoss));
    if (tt === "DIGITMATCH" || tt === "DIGITDIFF") patch.matchDigit = Math.max(0, Math.min(9, mdPrediction));
    setConfig(patch);

    pendingRef.current = true;
    firedAtRef.current = lastSettlement?.ts ?? 0;
    bulkTrade(tt as TradeDirection, 1);
    setFired((f) => f + 1);
  };

  // Auto re-fire whenever a trade settles (or right after start)
  useEffect(() => {
    if (!lastSettlement) return;
    if (!pendingRef.current) return;
    if (lastSettlement.ts <= firedAtRef.current) return;

    const won = lastSettlement.won;
    const profit = lastSettlement.profit;

    if (won) {
      stakeRef.current = Math.max(0.35, baseStakeRef.current);
      lastLossRef.current = false;
      setWins((w) => w + 1);
      setConsecWins((c) => c + 1);
      setConsecLosses(0);
    } else {
      stakeRef.current = Math.min(stakeRef.current * multiplier, maxStake);
      lastLossRef.current = true;
      setLosses((l) => l + 1);
      setConsecLosses((c) => c + 1);
      setConsecWins(0);
      // Alternate on loss: Over<->Under, Even<->Odd, Match<->Diff
      if (altOnLoss) {
        const flip: Record<TT, TT> = {
          DIGITOVER: "DIGITUNDER",
          DIGITUNDER: "DIGITOVER",
          DIGITEVEN: "DIGITODD",
          DIGITODD: "DIGITEVEN",
          DIGITMATCH: "DIGITDIFF",
          DIGITDIFF: "DIGITMATCH",
        };
        const next = flip[tradeTypeRef.current];
        tradeTypeRef.current = next;
        setTradeType(next);
      }
    }

    // Alternate Even/Odd every settled trade (independent of win/loss)
    if (altEvenOdd && (tradeTypeRef.current === "DIGITEVEN" || tradeTypeRef.current === "DIGITODD")) {
      const next: TT = tradeTypeRef.current === "DIGITEVEN" ? "DIGITODD" : "DIGITEVEN";
      tradeTypeRef.current = next;
      setTradeType(next);
    }

    pendingRef.current = false;

    setPnl((prev) => {
      const nextPnl = prev + profit;
      if (nextPnl >= takeProfit || nextPnl <= -stopLoss) {
        runningRef.current = false;
        setRunning(false);
        return nextPnl;
      }
      // Chain the next trade instantly
      queueMicrotask(fireOnce);
      return nextPnl;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSettlement]);

  // Global TP/SL governor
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


  const toggle = () => {
    if (running) {
      runningRef.current = false;
      setRunning(false);
      return;
    }
    if (halted || !connected) return;
    baseStakeRef.current = Math.max(0.35, stake);
    stakeRef.current = baseStakeRef.current;
    lastLossRef.current = false;
    pendingRef.current = false;
    setPnl(0);
    setWins(0);
    setLosses(0);
    setFired(0);
    setConsecWins(0);
    setConsecLosses(0);
    runningRef.current = true;
    setRunning(true);
    // Fire the first trade immediately
    queueMicrotask(fireOnce);
  };

  // Hint colouring for the digit tape based on current trade type / prediction
  const hintClass = (d: number): string => {
    const tt = tradeType;
    if (tt === "DIGITEVEN") return d % 2 === 0 ? "text-rise" : "text-fall";
    if (tt === "DIGITODD") return d % 2 !== 0 ? "text-rise" : "text-fall";
    const active = lastLossRef.current ? ouPredPostLoss : ouPredPreLoss;
    if (tt === "DIGITOVER") return d > active ? "text-rise" : d < active ? "text-fall" : "text-muted-foreground";
    if (tt === "DIGITUNDER") return d < active ? "text-rise" : d > active ? "text-fall" : "text-muted-foreground";
    if (tt === "DIGITMATCH") return d === mdPrediction ? "text-rise" : "text-fall";
    if (tt === "DIGITDIFF") return d !== mdPrediction ? "text-rise" : "text-fall";
    return "text-foreground";
  };

  const isOU = tradeType === "DIGITOVER" || tradeType === "DIGITUNDER";
  const isMD = tradeType === "DIGITMATCH" || tradeType === "DIGITDIFF";

  return (
    <div
      className="rounded-xl border-2 border-info/50 p-4"
      style={{
        background:
          "linear-gradient(180deg, color-mix(in oklab, var(--info) 10%, transparent), transparent 40%), var(--gradient-panel)",
        boxShadow: "0 0 24px -14px var(--info)",
      }}
    >
      <div className="mb-3 flex items-center gap-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-info/15 text-info">
          <Gauge className="h-4 w-4" />
        </div>
        <div>
          <h2 className="text-sm font-bold text-foreground">SpeedBot</h2>
          <p className="text-[11px] text-muted-foreground">
            High-speed automated digit trader
          </p>
        </div>
      </div>

      {/* Volatility + trade type */}
      <div className="mb-3 grid grid-cols-2 gap-2.5">
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Volatility</Label>
          <Select
            value={currentSymbol ?? ""}
            onValueChange={(v) => selectSymbol(v)}
            disabled={running}
          >
            <SelectTrigger className="h-8 text-sm">
              <SelectValue placeholder="Select" />
            </SelectTrigger>
            <SelectContent>
              {(digitSymbols.length ? digitSymbols : symbols).map((s) => (
                <SelectItem key={s.symbol} value={s.symbol}>
                  {s.display_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label className="text-xs text-muted-foreground">Trade type</Label>
          <Select
            value={tradeType}
            onValueChange={(v) => setTradeType(v as TT)}
            disabled={running}
          >
            <SelectTrigger className="h-8 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TRADE_TYPES.map((t) => (
                <SelectItem key={t.value} value={t.value}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Stake / Ticks / Martingale / Max */}
      <div className="mb-3 grid grid-cols-2 gap-2.5">
        <NumField id="sb-stake" label="Stake (USD)" value={stake} onChange={(v) => setStake(Math.max(0.35, v))} step={0.5} disabled={running} />
        <NumField id="sb-ticks" label="Ticks" value={ticks} onChange={(v) => setTicks(Math.max(1, Math.min(10, v)))} disabled={running} />
        <NumField id="sb-mult" label="Martingale ×" value={multiplier} onChange={(v) => setMultiplier(Math.max(1, v))} step={0.1} disabled={running} />
        <NumField id="sb-max" label="Max stake (USD)" value={maxStake} onChange={(v) => setMaxStake(Math.max(1, v))} disabled={running} />
        <NumField id="sb-sl" label="Stop loss (USD)" value={stopLoss} onChange={(v) => setStopLoss(Math.max(1, v))} disabled={running} />
        <NumField id="sb-tp" label="Take profit (USD)" value={takeProfit} onChange={(v) => setTakeProfit(Math.max(1, v))} disabled={running} />
      </div>

      {/* Strategy-specific inputs */}
      {isOU && (
        <div className="mb-3 grid grid-cols-2 gap-2.5">
          <NumField id="sb-pre" label="Over/Under (pre-loss)" value={ouPredPreLoss} onChange={(v) => setOuPredPreLoss(Math.max(0, Math.min(9, v)))} disabled={running} />
          <NumField id="sb-post" label="Over/Under (after loss)" value={ouPredPostLoss} onChange={(v) => setOuPredPostLoss(Math.max(0, Math.min(9, v)))} disabled={running} />
        </div>
      )}
      {isMD && (
        <div className="mb-3 grid grid-cols-2 gap-2.5">
          <NumField id="sb-md" label="Match/Diff digit" value={mdPrediction} onChange={(v) => setMdPrediction(Math.max(0, Math.min(9, v)))} disabled={running} />
        </div>
      )}

      {/* Toggles */}
      <div className="mb-3 grid grid-cols-2 gap-2">
        <label className="flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
          <span>Alternate Even/Odd</span>
          <Switch checked={altEvenOdd} onCheckedChange={setAltEvenOdd} disabled={running} />
        </label>
        <label className="flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
          <span>Alternate on Loss</span>
          <Switch checked={altOnLoss} onCheckedChange={setAltOnLoss} disabled={running} />
        </label>
      </div>

      {/* Digit tape */}
      <div className="mb-3 flex items-center justify-center gap-1">
        {(digits.length ? digits : Array.from({ length: 9 }, () => -1)).map((d, i) => (
          <div
            key={i}
            className={`flex h-8 w-8 items-center justify-center rounded-md border border-border bg-secondary/60 font-mono text-sm font-bold tabular-nums ${d >= 0 ? hintClass(d) : "text-muted-foreground/40"} ${
              i === (digits.length - 1) ? "ring-2 ring-info/70" : ""
            }`}
          >
            {d >= 0 ? d : "–"}
          </div>
        ))}
      </div>

      {/* Live stats */}
      <div className="mb-3 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-lg border border-border bg-secondary/50 px-2 py-2">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">P / L</p>
          <p
            className="font-mono text-base font-extrabold tabular-nums"
            style={{ color: pnl > 0 ? "var(--rise)" : pnl < 0 ? "var(--fall)" : "var(--foreground)" }}
          >
            {pnl >= 0 ? "+" : ""}
            {pnl.toFixed(2)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-secondary/50 px-2 py-2">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">W / L</p>
          <p className="font-mono text-base font-extrabold tabular-nums text-foreground">
            <span className="text-rise">{wins}</span> / <span className="text-fall">{losses}</span>
          </p>
        </div>
        <div className="rounded-lg border border-border bg-secondary/50 px-2 py-2">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Streak</p>
          <p className="font-mono text-base font-extrabold tabular-nums text-foreground">
            {consecWins > 0 ? <span className="text-rise">+{consecWins}</span> : consecLosses > 0 ? <span className="text-fall">-{consecLosses}</span> : "0"}
          </p>
        </div>
      </div>

      <Button
        onClick={toggle}
        disabled={!connected}
        className={`h-10 w-full gap-2 font-semibold ${
          running ? "bg-fall text-white hover:bg-fall/90" : "bg-info text-white hover:bg-info/90"
        }`}
      >
        {running ? (
          <>
            <Square className="h-4 w-4" /> Stop SpeedBot
          </>
        ) : (
          <>
            <Play className="h-4 w-4" /> Start SpeedBot
          </>
        )}
      </Button>

      <div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <Activity className="h-3 w-3" /> {currentSymbolName}
        </span>
        <span>
          {running ? <span className="text-info">● Running…</span> : "Idle"} · Trades: {fired}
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

function NumField(props: {
  id: string;
  label: string;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={props.id} className="text-xs text-muted-foreground">
        {props.label}
      </Label>
      <NumberInput
        id={props.id}
        step={props.step ?? 1}
        value={props.value}
        disabled={props.disabled}
        onChange={props.onChange}
        className="h-8 font-mono text-sm"
      />
    </div>
  );
}

export default SpeedBot;