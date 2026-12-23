import { useEffect, useMemo, useRef, useState } from "react";
import { Zap, X, Play } from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { TradeDirection } from "@/lib/deriv/types";
import { toast } from "sonner";

type Strategy = "matchesdiffers" | "evenodd" | "overunder" | "risefall";

const STRATEGIES: { id: Strategy; label: string }[] = [
  { id: "matchesdiffers", label: "Matches & Differs" },
  { id: "evenodd", label: "Even & Odd" },
  { id: "overunder", label: "Over & Under" },
  { id: "risefall", label: "Rise & Fall" },
];

interface AnalysisResult {
  headline: string;
  lines: { text: string; tone?: "green" | "red" | "cyan" }[];
  direction: TradeDirection;
  barrier?: number;
  marketMode: "risefall" | "overunder" | "matchesdiffers" | "evenodd";
}

function lastDigit(quote: number, pip: number) {
  const decimals = Math.max(0, Math.round(-Math.log10(pip || 0.01)));
  const s = quote.toFixed(decimals);
  return Number(s[s.length - 1]);
}

function analyze(strategy: Strategy, quotes: number[], pip: number): AnalysisResult | null {
  if (quotes.length < 10) return null;
  const recent = quotes.slice(-30);
  const digits = recent.map((q) => lastDigit(q, pip));

  if (strategy === "matchesdiffers") {
    const counts: Record<number, number> = {};
    digits.forEach((d) => (counts[d] = (counts[d] || 0) + 1));
    let most = digits[0], least = digits[0], max = 0, min = Infinity;
    for (const [d, c] of Object.entries(counts)) {
      if (c > max) { max = c; most = Number(d); }
      if (c < min) { min = c; least = Number(d); }
    }
    const matchPct = ((max / digits.length) * 100).toFixed(1);
    const diffPct = ((min / digits.length) * 100).toFixed(1);
    return {
      headline: "MATCHES / DIFFERS SIGNAL",
      lines: [
        { text: `MATCH with ${most} (${matchPct}% frequency)`, tone: "green" },
        { text: `DIFFERS from ${least} (${diffPct}% frequency)`, tone: "red" },
        { text: `Recommended: DIFFERS ${least}`, tone: "cyan" },
      ],
      direction: "DIGITDIFF",
      barrier: least,
      marketMode: "matchesdiffers",
    };
  }

  if (strategy === "evenodd") {
    const even = digits.filter((d) => d % 2 === 0).length;
    const odd = digits.length - even;
    const evenPct = ((even / digits.length) * 100).toFixed(1);
    const oddPct = ((odd / digits.length) * 100).toFixed(1);
    const dominant = even > odd ? "EVEN" : "ODD";
    return {
      headline: `${dominant} DOMINANT`,
      lines: [
        { text: `EVEN ${evenPct}%`, tone: even > odd ? "green" : "red" },
        { text: `ODD ${oddPct}%`, tone: odd > even ? "green" : "red" },
        { text: `Entry: fire ${dominant} after 3 opposite in a row`, tone: "cyan" },
      ],
      direction: even > odd ? "DIGITEVEN" : "DIGITODD",
      marketMode: "evenodd",
    };
  }

  if (strategy === "overunder") {
    const over = digits.filter((d) => d >= 5).length;
    const under = digits.length - over;
    const overPct = ((over / digits.length) * 100).toFixed(1);
    const underPct = ((under / digits.length) * 100).toFixed(1);
    if (over >= under) {
      return {
        headline: "OVER DOMINANT",
        lines: [
          { text: `Digits ≥ 5 : ${overPct}%`, tone: "green" },
          { text: `Digits ≤ 4 : ${underPct}%`, tone: "red" },
          { text: `Recommended: OVER 1`, tone: "cyan" },
        ],
        direction: "DIGITOVER",
        barrier: 1,
        marketMode: "overunder",
      };
    }
    return {
      headline: "UNDER DOMINANT",
      lines: [
        { text: `Digits ≤ 4 : ${underPct}%`, tone: "green" },
        { text: `Digits ≥ 5 : ${overPct}%`, tone: "red" },
        { text: `Recommended: UNDER 8`, tone: "cyan" },
      ],
      direction: "DIGITUNDER",
      barrier: 8,
      marketMode: "overunder",
    };
  }

  // risefall
  let ups = 0, downs = 0;
  for (let i = 1; i < recent.length; i++) {
    if (recent[i] > recent[i - 1]) ups++;
    else if (recent[i] < recent[i - 1]) downs++;
  }
  const total = ups + downs || 1;
  const risePct = ((ups / total) * 100).toFixed(1);
  const fallPct = ((downs / total) * 100).toFixed(1);
  const rise = ups >= downs;
  return {
    headline: rise ? "MARKET WILL RISE" : "MARKET WILL FALL",
    lines: [
      { text: `RISE ${risePct}%`, tone: rise ? "green" : "red" },
      { text: `FALL ${fallPct}%`, tone: !rise ? "green" : "red" },
      { text: rise ? "Enter on breakout above resistance" : "Enter on breakdown below support", tone: "cyan" },
    ],
    direction: rise ? "CALL" : "PUT",
    marketMode: "risefall",
  };
}

export function QuantumSignalAnalyzer() {
  const {
    symbols,
    currentSymbol,
    selectSymbol,
    ticks,
    setConfig,
    bulkTrade,
    status,
  } = useDeriv();

  const [strategy, setStrategy] = useState<Strategy>("matchesdiffers");
  const [result, setResult] = useState<AnalysisResult | null>(null);
  const [showPopup, setShowPopup] = useState(false);
  const [stake, setStake] = useState("1");
  const [mode, setMode] = useState<"single" | "bulk">("single");
  const [bulkCount, setBulkCount] = useState("5");
  const [scanLines, setScanLines] = useState<string[]>([]);
  const [phase, setPhase] = useState<"scanning" | "result" | "countdown" | "ready">("scanning");
  const [countdown, setCountdown] = useState(5);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const beepTimerRef = useRef<number | null>(null);

  const volSymbols = useMemo(
    () =>
      symbols.filter((s) =>
        /Volatility/i.test(s.display_name) || /^R_|^1HZ/i.test(s.symbol),
      ),
    [symbols],
  );

  const pip = useMemo(
    () => symbols.find((s) => s.symbol === currentSymbol)?.pip || 0.01,
    [symbols, currentSymbol],
  );

  const startBeep = () => {
    try {
      const AC = (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext);
      if (!audioCtxRef.current) audioCtxRef.current = new AC();
      const ctx = audioCtxRef.current;
      const tick = () => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "square";
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.05, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.08);
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + 0.09);
      };
      tick();
      beepTimerRef.current = window.setInterval(tick, 350);
    } catch { /* ignore */ }
  };
  const stopBeep = () => {
    if (beepTimerRef.current) {
      clearInterval(beepTimerRef.current);
      beepTimerRef.current = null;
    }
  };
  useEffect(() => () => stopBeep(), []);

  const randomLine = () => {
    const chars = "01!@#$%^&*()<>[]{}/\\|=+-_ABCDEF0123456789";
    let s = "";
    for (let i = 0; i < 42; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
  };

  const runAnalysis = () => {
    if (status !== "connected") {
      toast.error("Connect first");
      return;
    }
    if (ticks.length < 10) {
      toast.error("Not enough ticks yet — wait a few seconds");
      return;
    }
    const res = analyze(strategy, ticks.map((t) => t.quote), pip);
    if (!res) {
      toast.error("Analysis failed");
      return;
    }
    setResult(res);
    setShowPopup(true);
    setPhase("scanning");
    setScanLines([]);
    startBeep();
    // simulate matrix scan for ~2.5s
    let n = 0;
    const iv = window.setInterval(() => {
      setScanLines((prev) => [...prev.slice(-14), randomLine()]);
      n++;
      if (n >= 22) {
        clearInterval(iv);
        stopBeep();
        setPhase("result");
        // start countdown
        let c = 5;
        setCountdown(c);
        const cd = window.setInterval(() => {
          c--;
          setCountdown(c);
          if (c <= 0) {
            clearInterval(cd);
            setPhase("ready");
          }
        }, 1000);
      }
    }, 110);
  };

  const closePopup = () => {
    stopBeep();
    setShowPopup(false);
  };

  const executeTrade = () => {
    if (!result) return;
    if (!currentSymbol) {
      toast.error("Select a market first");
      return;
    }
    if (status !== "connected") {
      toast.error("Not connected — log in to Deriv first");
      return;
    }
    const stakeNum = Math.max(0.35, Number(stake) || 1);
    const count = mode === "bulk" ? Math.max(1, Math.min(50, Number(bulkCount) || 5)) : 1;
    setConfig({
      stake: stakeNum,
      bulkCount: count,
      marketMode: result.marketMode,
      ...(result.direction === "DIGITOVER" ? { overBarrier: result.barrier ?? 1 } : {}),
      ...(result.direction === "DIGITUNDER" ? { underBarrier: result.barrier ?? 8 } : {}),
      ...(result.direction === "DIGITMATCH" || result.direction === "DIGITDIFF"
        ? { matchDigit: result.barrier ?? 0 }
        : {}),
    });
    // eslint-disable-next-line no-console
    console.info("[Quantum] executing", {
      symbol: currentSymbol,
      direction: result.direction,
      barrier: result.barrier,
      stake: stakeNum,
      count,
    });
    bulkTrade(result.direction, count);
    // Ship strategy to the Visual Bot Builder; do not force-open the Run Panel.
    window.dispatchEvent(
      new CustomEvent("load-strategy-to-builder", {
        detail: {
          symbol: currentSymbol,
          contract: result.direction,
          barrier: result.barrier ?? 0,
          stake: stakeNum,
          duration: 1,
          autoRun: false,
        },
      }),
    );
    toast.success(`Firing ${count} × ${result.direction} @ ${stakeNum} USD`);
    closePopup();
  };

  const loadSignal = () => {
    if (!result) return;
    if (!currentSymbol) {
      toast.error("Select a market first");
      return;
    }
    const stakeNum = Math.max(0.35, Number(stake) || 1);
    const count = mode === "bulk" ? Math.max(1, Math.min(50, Number(bulkCount) || 5)) : 1;
    setConfig({
      stake: stakeNum,
      bulkCount: count,
      marketMode: result.marketMode,
      ...(result.direction === "DIGITOVER" ? { overBarrier: result.barrier ?? 1 } : {}),
      ...(result.direction === "DIGITUNDER" ? { underBarrier: result.barrier ?? 8 } : {}),
      ...(result.direction === "DIGITMATCH" || result.direction === "DIGITDIFF"
        ? { matchDigit: result.barrier ?? 0 }
        : {}),
    });
    toast.success(
      `Signal loaded: ${result.direction}${result.barrier != null ? " " + result.barrier : ""} @ ${stakeNum} USD × ${count}. Press Execute to fire.`,
    );
  };

  return (
    <div className="relative overflow-hidden rounded-xl border-[3px] border-cyan-400 bg-black/90 p-6 shadow-[0_0_40px_rgba(0,255,255,0.5)] backdrop-blur">
      {/* matrix rain background */}
      <MatrixRain />
      <div className="relative z-10 mb-4 flex items-center justify-center gap-2">
        <Zap className="h-5 w-5 text-cyan-400" />
        <h2 className="text-center font-mono text-2xl font-bold uppercase tracking-[0.25em] text-red-500 [text-shadow:_0_0_12px_rgb(239_68_68_/_70%)]">
          Quantum Signal Analyzer
        </h2>
      </div>

      <div className="relative z-10 mx-auto grid max-w-md gap-3">
        <div>
          <Label className="text-xs uppercase tracking-wider text-cyan-300">Strategy</Label>
          <Select value={strategy} onValueChange={(v) => setStrategy(v as Strategy)}>
            <SelectTrigger className="mt-1 border-cyan-500/40 bg-black/60 font-mono text-red-400">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STRATEGIES.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div>
          <Label className="text-xs uppercase tracking-wider text-cyan-300">Market</Label>
          <Select
            value={currentSymbol ?? ""}
            onValueChange={(v) => selectSymbol(v)}
          >
            <SelectTrigger className="mt-1 border-cyan-500/40 bg-black/60 font-mono text-red-400">
              <SelectValue placeholder="Select volatility" />
            </SelectTrigger>
            <SelectContent>
              {volSymbols.map((s) => (
                <SelectItem key={s.symbol} value={s.symbol}>{s.display_name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="grid grid-cols-2 gap-2 rounded-lg border border-cyan-500/30 bg-black/60 p-3 text-center font-mono text-cyan-300">
          <div>
            <div className="text-[10px] uppercase text-cyan-500">Latest Tick</div>
            <div className="text-lg font-bold">
              {ticks.length ? ticks[ticks.length - 1].quote.toFixed(Math.max(0, Math.round(-Math.log10(pip || 0.01)))) : "--"}
            </div>
          </div>
          <div>
            <div className="text-[10px] uppercase text-cyan-500">Last Digit</div>
            <div className="text-lg font-bold text-lime-400">
              {ticks.length ? lastDigit(ticks[ticks.length - 1].quote, pip) : "--"}
            </div>
          </div>
        </div>

        <Button
          onClick={runAnalysis}
          className="w-full bg-green-600 font-mono uppercase tracking-widest text-white hover:bg-green-500"
        >
          <Zap className="mr-2 h-4 w-4" /> Analyse
        </Button>
      </div>

      {showPopup && result && (
        <div className="fixed inset-0 z-[1000] flex items-stretch justify-center overflow-y-auto bg-black/85 p-2 sm:items-center sm:p-4">
          <div className="relative my-auto flex max-h-[96vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border-2 border-cyan-400 bg-black shadow-[0_0_40px_rgba(0,255,255,0.7)]">
            {/* terminal header */}
            <div className="flex items-center justify-between border-b border-cyan-500/40 bg-black px-3 py-2">
              <div className="flex gap-1.5">
                <span className="inline-block h-3 w-3 rounded-full bg-red-500" />
                <span className="inline-block h-3 w-3 rounded-full bg-yellow-400" />
                <span className="inline-block h-3 w-3 rounded-full bg-lime-400" />
              </div>
              <span className="font-mono text-xs uppercase tracking-widest text-cyan-300">
                Quantum Terminal
              </span>
              <button
                onClick={closePopup}
                className="rounded bg-red-600 px-2 py-1 text-xs font-bold text-white hover:bg-red-500"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 font-mono text-sm sm:p-4">
              {/* matrix scanning stream (always shown; keeps last lines) */}
              <div className="mb-3 max-h-32 overflow-hidden rounded border border-cyan-500/30 bg-black/60 p-2 text-[10px] leading-tight text-lime-400 sm:max-h-40 sm:text-[11px]">
                {scanLines.length === 0 ? (
                  <p className="text-cyan-400">▸ Connecting to quantum grid…</p>
                ) : (
                  scanLines.slice(-8).map((l, i) => <div key={i} className="truncate">{l}</div>)
                )}
              </div>

              {phase === "scanning" && (
                <p className="animate-pulse text-center text-cyan-300">
                  ▸ Scanning market matrix…
                </p>
              )}

              {phase !== "scanning" && (
                <>
                  <h3 className="mb-3 text-center text-xl font-bold uppercase tracking-widest text-cyan-300">
                    {result.headline}
                  </h3>
                  <div className="mb-3 space-y-1 rounded border border-cyan-500/30 bg-black/60 p-3">
                    {result.lines.map((l, i) => (
                      <p
                        key={i}
                        className={
                          l.tone === "green"
                            ? "text-lime-400"
                            : l.tone === "red"
                              ? "text-red-400"
                              : "text-cyan-300"
                        }
                      >
                        ▸ {l.text}
                      </p>
                    ))}
                  </div>
                  {phase === "result" && (
                    <p className="text-center text-yellow-300">
                      ▸ Running bot in {countdown} second{countdown === 1 ? "" : "s"}…
                    </p>
                  )}
                  {phase === "ready" && (
                    <p className="mb-2 text-center font-bold text-lime-400">▸ Bot activated!</p>
                  )}
                </>
              )}
            </div>

            {/* trade configuration — always visible at bottom */}
            <div className="border-t border-cyan-500/40 bg-black p-3">
              <p className="mb-2 text-center text-xs uppercase tracking-widest text-cyan-400">
                Trade Configuration
              </p>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-cyan-500">Stake (USD)</span>
                  <Input
                    inputMode="decimal"
                    value={stake}
                    onChange={(e) => setStake(e.target.value)}
                    className="h-9 border-cyan-500/40 bg-black font-mono text-lime-400"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px] uppercase text-cyan-500">Mode</span>
                  <Select value={mode} onValueChange={(v) => setMode(v as "single" | "bulk")}>
                    <SelectTrigger className="h-9 border-cyan-500/40 bg-black font-mono text-lime-400">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="single">Single</SelectItem>
                      <SelectItem value="bulk">Bulk</SelectItem>
                    </SelectContent>
                  </Select>
                </label>
                {mode === "bulk" && (
                  <label className="col-span-2 flex flex-col gap-1">
                    <span className="text-[10px] uppercase text-cyan-500">Bulk Count</span>
                    <Input
                      inputMode="numeric"
                      value={bulkCount}
                      onChange={(e) => setBulkCount(e.target.value)}
                      className="h-9 border-cyan-500/40 bg-black font-mono text-lime-400"
                    />
                  </label>
                )}
              </div>
              <Button
                onClick={executeTrade}
                disabled={phase === "scanning"}
                className="mt-3 w-full bg-green-600 font-mono uppercase tracking-widest text-white hover:bg-green-500 disabled:opacity-40"
              >
                <Play className="mr-2 h-4 w-4" /> Execute Trade
              </Button>
              <Button
                onClick={loadSignal}
                disabled={phase === "scanning"}
                className="mt-2 w-full bg-gradient-to-r from-fuchsia-600 via-violet-600 to-cyan-500 font-mono uppercase tracking-widest text-white hover:opacity-90 disabled:opacity-40"
              >
                <Zap className="mr-2 h-4 w-4" /> Load Signal to Bot
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function MatrixRain() {
  const [cols, setCols] = useState<string[]>([]);
  useEffect(() => {
    const chars = "01アイウエオｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄ$%#@!&";
    const make = () => {
      const arr: string[] = [];
      for (let i = 0; i < 26; i++) {
        let s = "";
        for (let j = 0; j < 24; j++) s += chars.charAt(Math.floor(Math.random() * chars.length));
        arr.push(s);
      }
      setCols(arr);
    };
    make();
    const iv = setInterval(make, 900);
    return () => clearInterval(iv);
  }, []);
  return (
    <div className="pointer-events-none absolute inset-0 z-0 select-none overflow-hidden opacity-25">
      <div className="grid h-full grid-cols-6 gap-1 font-mono text-[10px] leading-tight text-lime-500 sm:grid-cols-10">
        {cols.map((c, i) => (
          <div
            key={i}
            className="whitespace-pre animate-[matrix_6s_linear_infinite]"
            style={{ animationDelay: `${(i % 8) * -0.6}s` }}
          >
            {c.split("").join("\n")}
          </div>
        ))}
      </div>
      <style>{`@keyframes matrix { from { transform: translateY(-40%);} to { transform: translateY(40%);} }`}</style>
    </div>
  );
}