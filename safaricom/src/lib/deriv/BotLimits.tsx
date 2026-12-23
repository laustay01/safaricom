import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { PartyPopper, ShieldAlert } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useDeriv } from "./DerivProvider";

type Hit = { kind: "tp" | "sl"; pnl: number } | null;

interface BotLimitsCtx {
  takeProfit: number;
  stopLoss: number;
  setTakeProfit: (v: number) => void;
  setStopLoss: (v: number) => void;
  /** Bumps whenever a limit is hit — bots watch this to auto-stop. */
  stopToken: number;
  /** True while the popup is up. Bots should treat this as "halt". */
  halted: boolean;
  /**
   * Lets a single bot announce that ITS OWN take-profit / stop-loss was hit.
   * Shows the popup but does NOT stop the other bots.
   */
  notifyLimit: (kind: "tp" | "sl", pnl: number) => void;
}

const Ctx = createContext<BotLimitsCtx | null>(null);

export function useBotLimits() {
  const c = useContext(Ctx);
  if (!c) throw new Error("useBotLimits must be used within BotLimitsProvider");
  return c;
}

/**
 * Cross-bot Take-Profit / Stop-Loss governor. Watches the shared
 * `sessionPnL` from DerivProvider and, the moment it crosses the configured
 * threshold, fires a global stop signal + a centered popup so every running
 * bot halts together.
 */
export function BotLimitsProvider({ children }: { children: ReactNode }) {
  const { sessionPnL, stopBot, trades } = useDeriv();
  // Global limits are OFF by default (0 = disabled) so each bot's own
  // target-profit field is the only thing that stops it.
  const [takeProfit, setTakeProfit] = useState(0);
  const [stopLoss, setStopLoss] = useState(0);
  const [stopToken, setStopToken] = useState(0);
  const [hit, setHit] = useState<Hit>(null);
  const [queued, setQueued] = useState<Hit>(null);
  const firedRef = useRef(false);
  const lastShownRef = useRef<Hit>(null);
  const shownOnceRef = useRef(false);
  const hasOpenTrades = trades.some((t) => t.status === "open");
  void hasOpenTrades;


  // Reset the fired flag whenever P/L drops back below the configured
  // threshold (e.g. after a reset), so the next run can fire again.
  const insideNeutralZone =
    (takeProfit <= 0 || sessionPnL < takeProfit) &&
    (stopLoss <= 0 || sessionPnL > -stopLoss);
  useEffect(() => {
    if (insideNeutralZone && !hit && !queued) {
      firedRef.current = false;
    }
  }, [insideNeutralZone, hit, queued]);

  // A queued global hit surfaces as soon as the popup slot is free. Per-bot
  // hits (notifyLimit) bypass the queue entirely so they show instantly.
  useEffect(() => {
    if (!queued || hit) return;
    setHit(queued);
    setQueued(null);
  }, [queued, hit]);

  useEffect(() => {
    if (firedRef.current) return;
    if (takeProfit > 0 && sessionPnL >= takeProfit) {
      firedRef.current = true;
      setQueued({ kind: "tp", pnl: sessionPnL });
      setStopToken((n) => n + 1);
      try { stopBot(); } catch { /* noop */ }
    } else if (stopLoss > 0 && sessionPnL <= -stopLoss) {
      firedRef.current = true;
      setQueued({ kind: "sl", pnl: sessionPnL });
      setStopToken((n) => n + 1);
      try { stopBot(); } catch { /* noop */ }
    }
  }, [sessionPnL, takeProfit, stopLoss, stopBot]);

  const close = useCallback(() => {
    setHit(null);
    setQueued(null);
    firedRef.current = false;
    lastShownRef.current = null;
    shownOnceRef.current = false;
  }, []);

  const notifyLimit = useCallback((kind: "tp" | "sl", pnl: number) => {
    // Ignore empty/zero results — they produced the stray "0.00" popup.
    if (!pnl) return;
    // Exactly one popup per limit event: while one is on screen (or already
    // shown for this event) nothing else can open another.
    if (shownOnceRef.current) return;
    shownOnceRef.current = true;
    lastShownRef.current = { kind, pnl };
    // Show immediately — do NOT wait for open contracts to settle.
    setHit({ kind, pnl });
    setQueued(null);
  }, []);


  return (
    <Ctx.Provider
      value={{
        takeProfit,
        stopLoss,
        setTakeProfit,
        setStopLoss,
        stopToken,
        halted: hit !== null,
        notifyLimit,
      }}
    >
      {children}
      <Dialog open={hit !== null} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className="w-[220px] max-w-[85vw] gap-1 rounded-xl p-3 sm:max-w-[220px]">
          <DialogHeader className="items-center gap-0.5 text-center">
            <DialogTitle className="flex items-center justify-center gap-1 text-center text-xs font-black uppercase tracking-wide">
              {hit?.kind === "tp" ? (
                <PartyPopper className="h-3.5 w-3.5" style={{ color: "var(--rise)" }} />
              ) : (
                <ShieldAlert className="h-3.5 w-3.5" style={{ color: "var(--fall)" }} />
              )}
              {hit?.kind === "tp" ? "Congratulations ROT" : "Stop loss hit"}
            </DialogTitle>
            <DialogDescription className="sr-only">
              {hit?.kind === "tp" ? "Target profit reached" : "Stop loss reached"}
            </DialogDescription>
          </DialogHeader>
          <p className="text-center text-[11px] font-black text-foreground">
            {hit?.kind === "tp" ? "Target profit hit" : "Stop loss reached"}
          </p>
          <p
            className="text-center font-mono text-base font-black tabular-nums"
            style={{ color: hit?.kind === "tp" ? "var(--rise)" : "var(--fall)" }}
          >
            {(hit?.pnl ?? 0) >= 0 ? "+" : ""}
            {(hit?.pnl ?? 0).toFixed(2)} USD
          </p>
          <DialogFooter className="mt-0.5">
            <Button size="sm" className="h-7 w-full rounded-full text-[11px] font-black" onClick={close}>
              OK
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Ctx.Provider>
  );
}

/**
 * Per-bot Take-Profit / Stop-Loss watcher. Each bot passes its OWN running
 * P/L plus its own thresholds; when one is crossed only that bot is stopped
 * (via `onStop`) and the shared popup announces which limit fired.
 */
export function useOwnLimits(opts: {
  pnl: number;
  takeProfit: number;
  stopLoss: number;
  active: boolean;
  onStop: () => void;
}) {
  const { pnl, takeProfit, stopLoss, active, onStop } = opts;
  const { notifyLimit } = useBotLimits();
  const firedRef = useRef(false);

  useEffect(() => {
    if (!active) {
      firedRef.current = false;
      return;
    }
    if (firedRef.current) return;
    if (takeProfit > 0 && pnl >= takeProfit) {
      firedRef.current = true;
      notifyLimit("tp", pnl);
      onStop();
    } else if (stopLoss > 0 && pnl <= -stopLoss) {
      firedRef.current = true;
      notifyLimit("sl", pnl);
      onStop();
    }
  }, [pnl, takeProfit, stopLoss, active, notifyLimit, onStop]);
}

/**
 * Compact card to configure the shared Take-Profit / Stop-Loss that apply
 * across every bot (Over 0, Over Digit, Differs, …).
 */
export function BotLimitsCard() {
  const { takeProfit, stopLoss, setTakeProfit, setStopLoss } = useBotLimits();
  const { sessionPnL } = useDeriv();
  return (
    <div
      className="rounded-xl border border-border p-3"
      style={{ background: "var(--gradient-panel)" }}
    >
      <div className="mb-2 flex items-center justify-between">
        <div>
          <p className="text-xs font-bold text-foreground">Global Take-Profit / Stop-Loss</p>
          <p className="text-[10px] text-muted-foreground">
            Optional — leave at 0 to let each bot use only its own target profit.
          </p>
        </div>
        <div className="text-right">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">Session P/L</p>
          <p
            className="font-mono text-sm font-extrabold tabular-nums"
            style={{
              color: sessionPnL > 0 ? "var(--rise)" : sessionPnL < 0 ? "var(--fall)" : "var(--foreground)",
            }}
          >
            {sessionPnL >= 0 ? "+" : ""}
            {sessionPnL.toFixed(2)}
          </p>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1">
          <Label htmlFor="bl-tp" className="text-xs text-muted-foreground">
            Target profit (USD)
          </Label>
          <Input
            id="bl-tp"
            type="number"
            step={1}
            min={0}
            value={takeProfit}
            onChange={(e) => setTakeProfit(Math.max(0, Number(e.target.value)))}
            className="h-8 font-mono text-sm"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="bl-sl" className="text-xs text-muted-foreground">
            Stop loss (USD)
          </Label>
          <Input
            id="bl-sl"
            type="number"
            step={1}
            min={0}
            value={stopLoss}
            onChange={(e) => setStopLoss(Math.max(0, Number(e.target.value)))}
            className="h-8 font-mono text-sm"
          />
        </div>
      </div>
    </div>
  );
}