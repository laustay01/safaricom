import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Clock3, Sparkles, Radar, X, Play, TrendingUp, TrendingDown, Loader2, Zap } from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { DERIV_WS_URL } from "@/lib/deriv/config";
import { cn } from "@/lib/utils";
import { useNumberDraft } from "@/components/trading/NumberInput";
import { SignalArrow } from "@/components/trading/SignalArrow";
import { pushTradeSignal, sideForContract } from "@/lib/trading/tradeSignals";

const BUTTON_SIZE = 60;
const HISTORY = 200; // ticks kept per market for analysis

/** Human-readable signal label ("Over 1", "Differs 5", "Even", …). */
function signalLabel(direction: ScanResult["direction"], barrier: number): string {
  switch (direction) {
    case "DIGITOVER": return `Over ${barrier}`;
    case "DIGITUNDER": return `Under ${barrier}`;
    case "DIGITDIFF": return `Differs ${barrier}`;
    case "DIGITMATCH": return `Matches ${barrier}`;
    case "DIGITEVEN": return "Even";
    case "DIGITODD": return "Odd";
  }
}

/** Map a scan result to a DerivProvider config patch. */
function configFor(r: ScanResult) {
  switch (r.direction) {
    case "DIGITOVER": return { marketMode: "overunder" as const, overBarrier: r.barrier };
    case "DIGITUNDER": return { marketMode: "overunder" as const, underBarrier: r.barrier };
    case "DIGITDIFF":
    case "DIGITMATCH":
      return { marketMode: "matchesdiffers" as const, matchDigit: r.barrier };
    case "DIGITEVEN":
    case "DIGITODD":
      return { marketMode: "evenodd" as const };
  }
}

/** Barrier-preset filter for the scanner. `auto` searches all barriers. */
type PresetKey =
  | "auto"
  | "over0"
  | "over1"
  | "over2"
  | "under7"
  | "under8"
  | "under9"
  | "differs"
  | "even"
  | "odd";
const PRESETS: { key: PresetKey; label: string }[] = [
  { key: "auto", label: "Auto (best)" },
  { key: "over0", label: "Over 0" },
  { key: "over1", label: "Over 1" },
  { key: "over2", label: "Over 2" },
  { key: "under7", label: "Under 7" },
  { key: "under8", label: "Under 8" },
  { key: "under9", label: "Under 9" },
  { key: "differs", label: "Differs" },
  { key: "even", label: "Even" },
  { key: "odd", label: "Odd" },
];

const CONFIDENCE_LEVELS = [70, 80, 85, 90] as const;

interface ScanResult {
  symbol: string;
  display: string;
  /** recommended direction */
  direction:
    | "DIGITOVER"
    | "DIGITUNDER"
    | "DIGITDIFF"
    | "DIGITMATCH"
    | "DIGITEVEN"
    | "DIGITODD";
  /** recommended digit barrier */
  barrier: number;
  /** historical win-rate of the recommendation over the sampled window (0..1) */
  winRate: number;
  sampleSize: number;
  valid: boolean;
}

/**
 * Scans a rolling digit history and returns the single strongest
 * Over/Under recommendation for one market. For each candidate barrier we
 * measure how often the last digit landed on the winning side.
 */
function analyzeMarket(symbol: string, display: string, digits: number[]): ScanResult {
  const n = digits.length;
  let best: ScanResult = {
    symbol,
    display,
    direction: "DIGITOVER",
    barrier: 4,
    winRate: 0,
    sampleSize: n,
    valid: false,
  };
  if (n < 20) return best;

  // Over D wins when digit > D (barriers 0..8); Under D wins when digit < D (1..9).
  for (let d = 0; d <= 8; d++) {
    const wr = digits.filter((x) => x > d).length / n;
    if (wr > best.winRate) best = { ...best, direction: "DIGITOVER", barrier: d, winRate: wr };
  }
  for (let d = 1; d <= 9; d++) {
    const wr = digits.filter((x) => x < d).length / n;
    if (wr > best.winRate) best = { ...best, direction: "DIGITUNDER", barrier: d, winRate: wr };
  }
  // Differs D wins when digit != D. Also evaluate Matches (digit == D).
  for (let d = 0; d <= 9; d++) {
    const same = digits.filter((x) => x === d).length / n;
    const diff = 1 - same;
    if (diff > best.winRate) best = { ...best, direction: "DIGITDIFF", barrier: d, winRate: diff };
    if (same > best.winRate) best = { ...best, direction: "DIGITMATCH", barrier: d, winRate: same };
  }
  // Even / Odd: barrier is unused, kept at 0.
  const evenWR = digits.filter((x) => x % 2 === 0).length / n;
  const oddWR = 1 - evenWR;
  if (evenWR > best.winRate) best = { ...best, direction: "DIGITEVEN", barrier: 0, winRate: evenWR };
  if (oddWR > best.winRate) best = { ...best, direction: "DIGITODD", barrier: 0, winRate: oddWR };
  best.valid = best.winRate >= 0.85 && n >= 40;
  return best;
}

/** Force a specific preset and measure its win-rate. */
function analyzeMarketPreset(
  symbol: string,
  display: string,
  digits: number[],
  preset: Exclude<PresetKey, "auto">,
): ScanResult {
  const n = digits.length;
  let direction: ScanResult["direction"];
  let barrier = 0;
  if (preset === "differs") {
    const counts = Array.from({ length: 10 }, (_, digit) =>
      digits.filter((value) => value === digit).length,
    );
    barrier = counts.indexOf(Math.min(...counts));
    direction = "DIGITDIFF";
  } else if (preset === "even" || preset === "odd") {
    direction = preset === "even" ? "DIGITEVEN" : "DIGITODD";
  } else {
    const parsed = Number(preset.replace(/\D/g, ""));
    barrier = Number.isFinite(parsed) ? parsed : 0;
    direction = preset.startsWith("over") ? "DIGITOVER" : "DIGITUNDER";
  }
  const hits = digits.filter((digit) => {
    if (direction === "DIGITOVER") return digit > barrier;
    if (direction === "DIGITUNDER") return digit < barrier;
    if (direction === "DIGITDIFF") return digit !== barrier;
    if (direction === "DIGITEVEN") return digit % 2 === 0;
    return digit % 2 === 1;
  }).length;
  const wr = n === 0 ? 0 : hits / n;
  return {
    symbol,
    display,
    direction,
    barrier,
    winRate: wr,
    sampleSize: n,
    valid: wr >= 0.8 && n >= 40,
  };
}

export function FloatingAiScanner() {
  const { symbols, selectSymbol, setConfig, status, bulkTrade } = useDeriv();
  const connected = status === "connected";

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

  const symbolKey = useMemo(
    () => volatilities.map((v) => v.symbol).sort().join(","),
    [volatilities],
  );

  // ── Rolling digit history per market (dedicated public socket) ──────────
  const digitsRef = useRef<Map<string, number[]>>(new Map());

  useEffect(() => {
    if (volatilities.length === 0) return;
    let closed = false;
    let ws: WebSocket;
    let reqId = 1;
    const open = () => {
      ws = new WebSocket(DERIV_WS_URL);
      ws.onopen = () => {
        for (const v of volatilities) {
          ws.send(JSON.stringify({ ticks: v.symbol, subscribe: 1, req_id: reqId++ }));
        }
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.msg_type === "tick" && data.tick) {
            const sym = data.tick.symbol as string;
            const quote = String(data.tick.quote ?? "");
            const digit = Number(quote.slice(-1));
            if (!sym || Number.isNaN(digit)) return;
            const buf = digitsRef.current.get(sym) ?? [];
            buf.push(digit);
            if (buf.length > HISTORY) buf.shift();
            digitsRef.current.set(sym, buf);
          }
        } catch {
          /* ignore */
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

  // ── UI state ────────────────────────────────────────────────────────────
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [results, setResults] = useState<ScanResult[]>([]);
  const [statusMsg, setStatusMsg] = useState("Tap Deep Scan to analyze all volatility markets.");

  // Trade-configuration step shown after picking a market.
  const [selected, setSelected] = useState<ScanResult | null>(null);
  const [stake, setStake] = useState(1);
  const [tradeMode, setTradeMode] = useState<"single" | "bulk">("single");
  const [bulkCount, setBulkCount] = useState(3);
  const stakeField = useNumberDraft({ value: stake, onChange: setStake, min: 0.35 });
  const bulkField = useNumberDraft({
    value: bulkCount,
    onChange: setBulkCount,
    min: 1,
    max: 100,
    integer: true,
  });
  const [preset, setPreset] = useState<PresetKey>("auto");
  const [minimumConfidence, setMinimumConfidence] = useState(80);
  const [lastScannedAt, setLastScannedAt] = useState<Date | null>(null);
  // Auto-Trade: continuously scans every ~5s and, when a preset dominates,
  // loads the strategy into the Visual Bot Builder and auto-starts trading.
  const [autoTrade, setAutoTrade] = useState(false);

  const runScan = async () => {
    if (volatilities.length === 0) {
      setStatusMsg("No markets available yet — waiting for connection.");
      return;
    }
    setScanning(true);
    setResults([]);
    setStatusMsg("Deep scanning markets…");

    // Fetch a fresh 500-tick history for every volatility in one burst so the
    // scan always has enough samples even if the passive tick stream is slow.
    const started = Date.now();
    await new Promise<void>((resolve) => {
      let ws: WebSocket | null = null;
      const remaining = new Set(volatilities.map((v) => v.symbol));
      const done = () => {
        try { ws?.close(); } catch { /* noop */ }
        resolve();
      };
      const timeout = setTimeout(done, 6000);
      try {
        ws = new WebSocket(DERIV_WS_URL);
        ws.onopen = () => {
          let rid = 9000;
          for (const v of volatilities) {
            ws!.send(JSON.stringify({
              ticks_history: v.symbol,
              adjust_start_time: 1,
              count: 500,
              end: "latest",
              style: "ticks",
              req_id: rid++,
            }));
          }
        };
        ws.onmessage = (ev) => {
          try {
            const data = JSON.parse(ev.data);
            if (data.msg_type === "history" && data.history?.prices && data.echo_req?.ticks_history) {
              const sym = data.echo_req.ticks_history as string;
              const prices: number[] = data.history.prices;
              const digits = prices.map((p) => Number(String(p).slice(-1))).filter((d) => !Number.isNaN(d));
              digitsRef.current.set(sym, digits);
              remaining.delete(sym);
              setStatusMsg(`Deep scanning ${volatilities.length - remaining.size}/${volatilities.length} markets…`);
              if (remaining.size === 0) {
                clearTimeout(timeout);
                done();
              }
            }
          } catch { /* ignore */ }
        };
        ws.onerror = () => { clearTimeout(timeout); done(); };
      } catch {
        clearTimeout(timeout);
        resolve();
      }
    });
    const waited = Date.now() - started;

    const scanned = volatilities.map((v) => {
      const digits = digitsRef.current.get(v.symbol) ?? [];
      return preset === "auto"
        ? analyzeMarket(v.symbol, v.display_name, digits)
        : analyzeMarketPreset(v.symbol, v.display_name, digits, preset);
    });
    scanned.sort((a, b) => b.winRate - a.winRate);
    setResults(scanned);
    setLastScannedAt(new Date());
    const top = scanned[0];
    setStatusMsg(
      top && top.sampleSize >= 20
        ? `Best: ${top.display} — ${signalLabel(top.direction, top.barrier)} @ ${(top.winRate * 100).toFixed(0)}%`
        : `Not enough tick data after ${(waited / 1000).toFixed(1)}s — try again.`,
    );
    setScanning(false);
  };

  const openConfig = (r: ScanResult) => {
    setSelected(r);
  };

  const executeTrade = () => {
    if (!selected) return;
    const r = selected;
    const s = Math.max(0.35, stake);
    const count = tradeMode === "bulk" ? Math.max(1, bulkCount) : 1;
    if (status !== "connected") {
      setStatusMsg("Not connected — log in to Deriv first.");
      return;
    }
    selectSymbol(r.symbol);
    // Commit market + stake + barrier synchronously so bulkTrade sees them.
    setConfig({ stake: s, ...configFor(r) });
    // Fire the trade(s) immediately and force the Run Panel to open so the
    // user sees them stream in.
    // eslint-disable-next-line no-console
    console.info("[AI Scanner] executing", {
      symbol: r.symbol,
      direction: r.direction,
      barrier: r.barrier,
      stake: s,
      count,
    });
    bulkTrade(r.direction, count);
    // Push the same strategy into the Visual Bot Builder so trades stream
    // there. Do NOT open the Run Panel — user asked to keep it fixed and
    // only show trades in the bot builder's trades tab.
    window.dispatchEvent(
      new CustomEvent("load-strategy-to-builder", {
        detail: {
          symbol: r.symbol,
          contract: r.direction,
          barrier: r.barrier,
          stake: s,
          duration: 1,
          autoRun: false,
        },
      }),
    );
    pushTradeSignal({ symbol: r.symbol, side: sideForContract(r.direction), label: `${signalLabel(r.direction, r.barrier)} ×${count}`, source: "scanner" });
    setStatusMsg(
      `Executed ${count} × ${signalLabel(r.direction, r.barrier)} on ${r.display} @ $${s.toFixed(2)}.`,
    );
    setSelected(null);
    setOpen(false);
  };

  // ── Auto-Trade loop ─────────────────────────────────────────────────────
  // Every ~5s: scan every volatility with the currently selected preset (or
  // Auto), pick the strongest signal, and if it clears the win-rate bar push
  // it into the Visual Bot Builder and start trading automatically.
  useEffect(() => {
    if (!autoTrade) return;
    let cancelled = false;
    const lastFired = { key: "", ts: 0 };
    const tick = () => {
      if (cancelled) return;
      if (status !== "connected" || volatilities.length === 0) return;
      const scanned = volatilities.map((v) => {
        const digits = digitsRef.current.get(v.symbol) ?? [];
        return preset === "auto"
          ? analyzeMarket(v.symbol, v.display_name, digits)
          : analyzeMarketPreset(v.symbol, v.display_name, digits, preset);
      });
      scanned.sort((a, b) => b.winRate - a.winRate);
      setResults(scanned);
      setLastScannedAt(new Date());
      const top = scanned[0];
      if (!top || top.sampleSize < 40) {
        setStatusMsg("Auto-Trade: collecting ticks…");
        return;
      }
      const threshold = Math.max(preset === "auto" ? 0.85 : 0.8, minimumConfidence / 100);
      if (top.winRate < threshold) {
        setStatusMsg(
          `Auto-Trade: watching ${top.display} — ${Math.round(top.winRate * 100)}% (needs ${Math.round(threshold * 100)}%)`,
        );
        return;
      }
      // Debounce firing the same market/barrier back-to-back within 8s.
      const key = `${top.symbol}:${top.direction}:${top.barrier}`;
      const now = Date.now();
      if (key === lastFired.key && now - lastFired.ts < 8000) return;
      lastFired.key = key;
      lastFired.ts = now;

      selectSymbol(top.symbol);
      setConfig({ stake: Math.max(0.35, stake), ...configFor(top) });
      // Ship the strategy to the Visual Bot Builder and auto-run.
      window.dispatchEvent(
        new CustomEvent("load-strategy-to-builder", {
          detail: {
            symbol: top.symbol,
            contract: top.direction,
            barrier: top.barrier,
            stake: Math.max(0.35, stake),
            duration: 1,
            autoRun: true,
          },
        }),
      );
      pushTradeSignal({ symbol: top.symbol, side: sideForContract(top.direction), label: signalLabel(top.direction, top.barrier), source: "scanner" });
      // eslint-disable-next-line no-console
      console.info("[AI Auto-Trade] firing", top);
      setStatusMsg(
        `Auto-Trade → ${signalLabel(top.direction, top.barrier)} on ${top.display} @ ${Math.round(top.winRate * 100)}%`,
      );
    };
    tick();
    const id = setInterval(tick, 5000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [autoTrade, preset, minimumConfidence, status, volatilities, stake, setConfig, selectSymbol]);

  const visibleResults = useMemo(
    () => results.filter((result) => result.winRate * 100 >= minimumConfidence),
    [results, minimumConfidence],
  );
  const topSignal = visibleResults[0] ?? results[0] ?? null;

  // ── Draggable floating button ─────────────────────────────────────────────
  const [pos, setPos] = useState({ x: 20, y: 20 });
  const dragging = useRef(false);
  const moved = useRef(false);
  const off = useRef({ x: 0, y: 0 });

  useEffect(() => {
    setPos({
      x: window.innerWidth - BUTTON_SIZE - 16,
      y: window.innerHeight - BUTTON_SIZE - 120,
    });
  }, []);

  useEffect(() => {
    const clamp = (v: number, max: number) => Math.max(8, Math.min(max, v));
    const move = (cx: number, cy: number) => {
      if (!dragging.current) return;
      moved.current = true;
      setPos({
        x: clamp(cx - off.current.x, window.innerWidth - BUTTON_SIZE - 8),
        y: clamp(cy - off.current.y, window.innerHeight - BUTTON_SIZE - 8),
      });
    };
    const mm = (e: MouseEvent) => move(e.clientX, e.clientY);
    const tm = (e: TouchEvent) => {
      if (!dragging.current || e.touches.length === 0) return;
      e.preventDefault();
      move(e.touches[0].clientX, e.touches[0].clientY);
    };
    const end = () => {
      dragging.current = false;
    };
    window.addEventListener("mousemove", mm);
    window.addEventListener("mouseup", end);
    window.addEventListener("touchmove", tm, { passive: false });
    window.addEventListener("touchend", end);
    return () => {
      window.removeEventListener("mousemove", mm);
      window.removeEventListener("mouseup", end);
      window.removeEventListener("touchmove", tm);
      window.removeEventListener("touchend", end);
    };
  }, []);

  const startDrag = (cx: number, cy: number) => {
    dragging.current = true;
    moved.current = false;
    off.current = { x: cx - pos.x, y: cy - pos.y };
  };

  return (
    <>
      {/* Full-screen deep-scan loader */}
      {scanning && (
        <div className="fixed inset-0 z-[70] flex flex-col items-center justify-center bg-black/80 backdrop-blur-md">
          <div className="relative flex h-28 w-28 items-center justify-center">
            <span className="absolute inset-0 animate-ping rounded-full bg-violet-500/30" />
            <span className="absolute inset-2 animate-pulse rounded-full bg-gradient-to-br from-violet-500 via-blue-500 to-cyan-400 opacity-70" />
            <Radar className="relative h-10 w-10 animate-spin text-white [animation-duration:2s]" />
          </div>
          <p className="mt-6 text-sm font-bold tracking-wide text-white">
            AI DEEP SCAN
          </p>
          <p className="mt-1 max-w-xs text-center text-xs text-white/70">{statusMsg}</p>
        </div>
      )}

      {/* Floating button */}
      <button
        aria-label="AI market scanner"
        onMouseDown={(e) => startDrag(e.clientX, e.clientY)}
        onTouchStart={(e) => startDrag(e.touches[0].clientX, e.touches[0].clientY)}
        onClick={() => {
          if (moved.current) return;
          setOpen(true);
        }}
        style={{ left: pos.x, top: pos.y, width: BUTTON_SIZE, height: BUTTON_SIZE }}
        className="fixed z-50 flex select-none items-center justify-center rounded-full border border-info/40 text-white shadow-lg shadow-info/30 transition-transform active:scale-95"
      >
        <span
          className="absolute inset-0 rounded-full"
          style={{ background: "linear-gradient(135deg,#8b5cf6 0%,#3b82f6 55%,#22d3ee 100%)" }}
        />
        <span className="absolute inset-0 rounded-full ring-2 ring-violet-300/40" />
        <span className="relative flex flex-col items-center leading-none">
          <Sparkles className="h-5 w-5" />
          <span className="mt-0.5 text-[9px] font-extrabold tracking-wider">AI</span>
        </span>
      </button>

      {/* Modal */}
      {open && (
        <div
          className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 p-2 backdrop-blur-sm sm:items-center"
          onClick={() => setOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md overflow-hidden rounded-2xl border border-border shadow-2xl"
            style={{ background: "var(--gradient-panel)" }}
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-info/15 text-info">
                  <Radar className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-foreground">AI Market Scanner</h2>
                  <p className="text-[11px] text-muted-foreground">
                    Finds the strongest Over/Under digit signal live
                  </p>
                </div>
              </div>
              <button
                onClick={() => setOpen(false)}
                className="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                aria-label="Close scanner"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Body */}
            {selected ? (
              /* ── Trade configuration step ─────────────────────────────── */
              <div className="max-h-[70vh] space-y-3 overflow-y-auto p-4">
                <button
                  onClick={() => setSelected(null)}
                  className="text-[11px] font-medium text-info hover:underline"
                >
                  ← Back to results
                </button>

                <div className="rounded-lg border border-rise/40 bg-rise/10 px-3 py-2.5">
                  <p className="truncate text-sm font-bold text-foreground">{selected.display}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {signalLabel(selected.direction, selected.barrier)} ·{" "}
                    {Math.round(selected.winRate * 100)}% win-rate
                  </p>
                </div>

                {/* Stake input */}
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Stake (USD)</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0.35}
                    step={0.5}
                    {...stakeField}
                    className="h-9 w-full rounded-lg border border-border bg-secondary/40 px-3 font-mono text-sm text-foreground outline-none focus:border-info"
                  />
                </div>

                {/* Single / Bulk mode */}
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">Trade mode</label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setTradeMode("single")}
                      className={cn(
                        "h-9 rounded-lg border text-xs font-semibold transition-colors",
                        tradeMode === "single"
                          ? "border-info bg-info text-info-foreground shadow-sm ring-2 ring-info/30"
                          : "border-border bg-card text-foreground hover:border-info/60 hover:bg-secondary",
                      )}
                    >
                      Single
                    </button>
                    <button
                      onClick={() => setTradeMode("bulk")}
                      className={cn(
                        "h-9 rounded-lg border text-xs font-semibold transition-colors",
                        tradeMode === "bulk"
                          ? "border-info bg-info text-info-foreground shadow-sm ring-2 ring-info/30"
                          : "border-border bg-card text-foreground hover:border-info/60 hover:bg-secondary",
                      )}
                    >
                      Bulk
                    </button>
                  </div>
                </div>

                {/* Bulk count */}
                {tradeMode === "bulk" && (
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Contracts per burst
                    </label>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={100}
                      step={1}
                      {...bulkField}
                      className="h-9 w-full rounded-lg border border-border bg-secondary/40 px-3 font-mono text-sm text-foreground outline-none focus:border-info"
                    />
                  </div>
                )}

                <button
                  onClick={executeTrade}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-rise font-semibold text-white transition-colors hover:bg-rise/90"
                >
                  <Play className="h-4 w-4" />
                  {tradeMode === "bulk" ? `Execute ${bulkCount} Trades` : "Execute Trade"}
                </button>
              </div>
            ) : (
            <div className="max-h-[70vh] space-y-3 overflow-y-auto p-4">
              <div className="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-center text-[11px] text-muted-foreground">
                {statusMsg}
              </div>

              {/* Barrier preset filter */}
              <div className="space-y-1">
                <p className="text-[11px] font-medium text-muted-foreground">Signal focus</p>
                <div className="flex flex-wrap gap-1.5">
                  {PRESETS.map((p) => (
                    <button
                      key={p.key}
                      onClick={() => setPreset(p.key)}
                      aria-pressed={preset === p.key}
                      className={cn(
                        "flex h-8 min-w-[68px] flex-1 items-center justify-center gap-1 rounded-md border px-2 text-[10px] font-bold transition-colors",
                        preset === p.key
                          ? "border-info bg-info text-info-foreground shadow-sm ring-2 ring-info/30"
                          : "border-border bg-card text-foreground hover:border-info/60 hover:bg-secondary",
                      )}
                    >
                      {preset === p.key && <Check className="h-3 w-3 shrink-0" />}
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <p className="text-[11px] font-medium text-muted-foreground">Minimum confidence</p>
                  <span className="font-mono text-[11px] font-bold text-info">{minimumConfidence}%+</span>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {CONFIDENCE_LEVELS.map((level) => (
                    <button
                      key={level}
                      type="button"
                      aria-pressed={minimumConfidence === level}
                      onClick={() => setMinimumConfidence(level)}
                      className={cn(
                        "h-8 rounded-md border text-[11px] font-bold transition-colors",
                        minimumConfidence === level
                          ? "border-rise bg-rise text-primary-foreground shadow-sm ring-2 ring-rise/30"
                          : "border-border bg-card text-foreground hover:border-rise/60 hover:bg-secondary",
                      )}
                    >
                      {level}%
                    </button>
                  ))}
                </div>
              </div>

              <button
                onClick={runScan}
                disabled={!connected || scanning}
                className="flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-info font-semibold text-info-foreground transition-colors hover:bg-info/90 disabled:opacity-50"
              >
                {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Radar className="h-4 w-4" />}
                {scanning ? "Scanning Markets…" : "Deep Scan Markets"}
              </button>

              {/* Auto-Trade toggle: streams to the Visual Bot Builder every 5s */}
              <button
                onClick={() => setAutoTrade((v) => !v)}
                disabled={!connected}
                className={cn(
                  "flex h-10 w-full items-center justify-center gap-2 rounded-lg border font-semibold transition-colors disabled:opacity-50",
                  autoTrade
                    ? "border-rise bg-rise text-primary-foreground shadow-sm ring-2 ring-rise/30"
                    : "border-border bg-card text-foreground hover:border-rise/60 hover:bg-secondary",
                )}
              >
                <Zap className={cn("h-4 w-4", autoTrade && "animate-pulse")} />
                {autoTrade ? "Auto-Trade: ON (scans every 5s)" : "Enable Auto-Trade"}
              </button>

              {topSignal && (
                <div className="grid grid-cols-3 gap-1.5 rounded-[4px] border border-chart-grid bg-chart-surface p-2 text-chart-ink">
                  <div className="min-w-0">
                    <p className="text-[9px] font-bold uppercase text-muted-foreground">Top signal</p>
                    <p className="flex items-center gap-1 truncate text-[11px] font-bold" style={{ color: sideForContract(topSignal.direction) === "buy" ? "var(--chart-signal-buy)" : "var(--chart-signal-sell)" }}>
                      <SignalArrow up={sideForContract(topSignal.direction) === "buy"} size={12} />
                      {signalLabel(topSignal.direction, topSignal.barrier)}
                    </p>
                    <p className="truncate text-[9px] font-semibold text-muted-foreground">
                      {topSignal.display}
                    </p>
                  </div>
                  <div>
                    <p className="text-[9px] font-bold uppercase text-muted-foreground">Confidence</p>
                    <p className="font-mono text-[11px] font-bold text-rise">
                      {Math.round(topSignal.winRate * 100)}% · {topSignal.sampleSize}t
                    </p>
                  </div>
                  <div>
                    <p className="flex items-center gap-1 text-[9px] font-bold uppercase text-muted-foreground">
                      <Clock3 className="h-2.5 w-2.5" /> Updated
                    </p>
                    <p className="font-mono text-[11px] font-bold text-foreground">
                      {lastScannedAt?.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }) ?? "—"}
                    </p>
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-1.5">
                {results.length === 0 ? (
                  <p className="py-6 text-center text-[11px] text-muted-foreground">
                    {connected ? "Run a scan to see ranked signals." : "Log in / connect to scan markets."}
                  </p>
                ) : visibleResults.length === 0 ? (
                  <p className="rounded-lg border border-border bg-card py-5 text-center text-[11px] text-muted-foreground">
                    No signals meet {minimumConfidence}% yet. Choose a lower confidence level or scan again.
                  </p>
                ) : (
                  visibleResults.map((r) => {
                    const pct = Math.round(r.winRate * 100);
                    const isBull =
                      r.direction === "DIGITOVER" ||
                      r.direction === "DIGITDIFF" ||
                      r.direction === "DIGITEVEN";
                    const enough = r.sampleSize >= 40;
                    return (
                      <button
                        key={r.symbol}
                        onClick={() => enough && openConfig(r)}
                        disabled={!enough}
                        className={cn(
                          "flex items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors disabled:opacity-40",
                          r.valid
                            ? "border-chart-signal-buy/50 bg-chart-signal-buy/10 hover:bg-chart-signal-buy/15"
                            : "border-border bg-secondary/40 hover:bg-secondary/60",
                        )}
                      >
                        <span className="flex h-7 w-7 shrink-0 flex-col items-center justify-center rounded-[3px] bg-chart-surface">
                          <SignalArrow up={isBull} size={14} />
                          <span className="text-[7px] font-extrabold leading-none" style={{ color: isBull ? "var(--chart-signal-buy)" : "var(--chart-signal-sell)" }}>{isBull ? "BUY" : "SELL"}</span>
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-semibold text-foreground">
                            {r.display}
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            {signalLabel(r.direction, r.barrier)} · {enough ? `${r.sampleSize} ticks` : "collecting…"}
                          </span>
                        </span>
                        <span
                          className={cn(
                            "shrink-0 font-mono text-sm font-extrabold tabular-nums",
                            r.valid ? "text-chart-signal-buy" : "text-foreground",
                          )}
                        >
                          {enough ? `${pct}%` : "—"}
                        </span>
                        {enough && (
                          <Play className="h-3.5 w-3.5 shrink-0 text-info" />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
            )}

            <p className="border-t border-border px-4 py-2 text-[10px] text-muted-foreground">
              Win-rate reflects how often recent ticks favoured the signal. Tap a
              result to load its market &amp; barrier. Not financial advice.
            </p>
          </div>
        </div>
      )}
    </>
  );
}
