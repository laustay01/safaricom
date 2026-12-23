import { useCallback, useEffect, useMemo, useState } from "react";
import { Brain, Loader2, Play, Target } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { NumberInput } from "@/components/trading/NumberInput";
import { analyzeBulkMarkets } from "@/lib/ai/bulkAnalysis.functions";
import type { BulkAiVerdict, BulkCandidate } from "@/lib/ai/bulkAnalysis.functions";
import type { TradeDirection } from "@/lib/deriv/types";

/** Build every measurable opportunity from one market's last-digit series. */
function candidatesFor(
  symbol: string,
  market: string,
  digits: number[],
  quotes: number[],
): BulkCandidate[] {
  const n = digits.length;
  const out: BulkCandidate[] = [];
  const counts = Array(10).fill(0) as number[];
  for (const d of digits) counts[d] += 1;

  const streakOf = (test: (d: number) => boolean) => {
    let s = 0;
    for (let i = digits.length - 1; i >= 0; i--) {
      if (!test(digits[i]!)) break;
      s += 1;
    }
    return s;
  };

  const push = (
    label: string,
    contractType: BulkCandidate["contractType"],
    barrier: number | null,
    hits: number,
    test: (d: number) => boolean,
  ) => {
    out.push({
      symbol,
      market,
      label,
      contractType,
      barrier,
      winPct: (hits / n) * 100,
      sample: n,
      streak: streakOf(test),
    });
  };

  // Over 0-8 and Under 1-9
  for (let b = 0; b <= 8; b++) {
    let over = 0;
    for (let d = b + 1; d <= 9; d++) over += counts[d]!;
    push(`Over ${b}`, "DIGITOVER", b, over, (d) => d > b);
  }
  for (let b = 1; b <= 9; b++) {
    let under = 0;
    for (let d = 0; d < b; d++) under += counts[d]!;
    push(`Under ${b}`, "DIGITUNDER", b, under, (d) => d < b);
  }

  // Even / Odd
  let even = 0;
  for (let d = 0; d <= 9; d += 2) even += counts[d]!;
  push("Even", "DIGITEVEN", null, even, (d) => d % 2 === 0);
  push("Odd", "DIGITODD", null, n - even, (d) => d % 2 === 1);

  // Matches / Differs per digit
  for (let d = 0; d <= 9; d++) {
    push(`Matches ${d}`, "DIGITMATCH", d, counts[d]!, (x) => x === d);
    push(`Differs ${d}`, "DIGITDIFF", d, n - counts[d]!, (x) => x !== d);
  }

  // Rise / Fall from the raw quote series
  let ups = 0;
  let moves = 0;
  for (let i = 1; i < quotes.length; i++) {
    const prev = quotes[i - 1]!;
    const cur = quotes[i]!;
    if (cur === prev) continue;
    moves += 1;
    if (cur > prev) ups += 1;
  }
  if (moves >= 10) {
    out.push({
      symbol,
      market,
      label: "Rise",
      contractType: "CALL",
      barrier: null,
      winPct: (ups / moves) * 100,
      sample: moves,
      streak: 0,
    });
    out.push({
      symbol,
      market,
      label: "Fall",
      contractType: "PUT",
      barrier: null,
      winPct: ((moves - ups) / moves) * 100,
      sample: moves,
      streak: 0,
    });
  }

  return out;
}

/**
 * AI market analyzer for the bulk trader: measures every Over/Under barrier,
 * Even/Odd, Matches/Differs digit and Rise/Fall across the volatilities, asks
 * the AI which one is leading, then applies its bulk trade configuration.
 */
export function BulkAiAnalyzer() {
  const {
    status,
    symbols,
    currentSymbol,
    selectSymbol,
    config,
    setConfig,
    bulkTrade,
    scanAllMarkets,
    getMarketDigits,
    balance,
  } = useDeriv();

  const connected = status === "connected";
  const [scope, setScope] = useState<"current" | "all">("all");
  const [minTicks, setMinTicks] = useState(60);
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState<BulkAiVerdict | null>(null);
  const [top, setTop] = useState<BulkCandidate[]>([]);
  const [focusLabel, setFocusLabel] = useState("");
  const [strategy, setStrategy] = useState("");

  useEffect(() => {
    if (connected && scope === "all") scanAllMarkets();
  }, [connected, scope, scanAllMarkets]);

  const nameOf = useCallback(
    (sym: string) => symbols.find((s) => s.symbol === sym)?.display_name ?? sym,
    [symbols],
  );

  const buildCandidates = useCallback((): BulkCandidate[] => {
    const markets = getMarketDigits().filter(
      (m) => m.digits.length >= Math.max(20, minTicks) &&
        (scope === "all" || m.symbol === currentSymbol),
    );
    const window = Math.max(20, minTicks);
    return markets.flatMap((m) =>
      candidatesFor(
        m.symbol,
        nameOf(m.symbol),
        m.digits.slice(-window),
        m.quotes.slice(-window),
      ),
    );
  }, [getMarketDigits, minTicks, scope, currentSymbol, nameOf]);

  const analyze = async () => {
    if (!connected) {
      toast.error("Connect first");
      return;
    }
    const candidates = buildCandidates();
    if (!candidates.length) {
      toast.error("Still collecting ticks — try again in a few seconds");
      return;
    }
    const scoped = focusLabel
      ? candidates.filter((c) => c.label === focusLabel)
      : candidates;
    const ranked = [...(scoped.length ? scoped : candidates)].sort(
      (a, b) => b.winPct - a.winPct,
    );
    setTop(ranked.slice(0, 6));
    // Instant result: statistical leader shown immediately.
    const best = ranked[0]!;
    const cap = Math.max(0.35, Number(((balance ?? 10) * 0.05).toFixed(2)));
    setVerdict({
      symbol: best.symbol,
      market: best.market,
      label: best.label,
      contractType: best.contractType,
      barrier: best.barrier,
      confidence: Math.round(best.winPct),
      stake: Number(Math.max(0.35, Math.min(cap, config.stake || 0.35)).toFixed(2)),
      contracts: best.winPct >= 85 ? 8 : best.winPct >= 75 ? 5 : 3,
      durationTicks: 1,
      reason: `Leader: ${best.label} on ${best.market} hit ${best.winPct.toFixed(1)}% over ${best.sample} ticks.`,
      source: "fallback",
    });
    // Refine silently in the background — no waiting.
    setBusy(true);
    analyzeBulkMarkets({
      data: {
        accessToken: (() => { try { return window.localStorage.getItem("deriv_api_token") || ""; } catch { return ""; } })(),
        candidates: ranked.slice(0, 80),
        balance: balance ?? 10,
        focusLabel: focusLabel || null,
        strategy: strategy.trim() || null,
      },
    })
      .then((result) => setVerdict(result))
      .catch((error) => console.error(error))
      .finally(() => setBusy(false));
  };

  const applyVerdict = (v: BulkAiVerdict) => {
    if (v.symbol !== currentSymbol) selectSymbol(v.symbol);
    const patch: Record<string, number> = {
      stake: v.stake,
      bulkCount: v.contracts,
      durationTicks: v.durationTicks,
    };
    if (v.barrier !== null) {
      if (v.contractType === "DIGITOVER" || v.contractType === "DIGITUNDER") {
        patch['overBarrier'] = v.barrier;
        patch['underBarrier'] = v.barrier;
      } else {
        patch['matchDigit'] = v.barrier;
      }
    }
    setConfig(patch);
    return patch;
  };

  const executeVerdict = () => {
    if (!verdict) return;
    applyVerdict(verdict);
    setTimeout(() => {
      bulkTrade(verdict.contractType as TradeDirection, verdict.contracts);
      toast.success(
        `Fired ${verdict.contracts} × ${verdict.label} on ${verdict.market}`,
      );
    }, 350);
  };

  const labelClass =
    "text-[11px] font-black uppercase tracking-wider text-muted-foreground";
  const selectClass =
    "h-10 w-full rounded-[3px] border-2 border-border bg-card px-3 text-[14px] font-black text-foreground outline-none";

  /** Every market one can focus the analyzer on. */
  const focusOptions = useMemo(() => {
    const overs = Array.from({ length: 9 }, (_, i) => `Over ${i}`);
    const unders = Array.from({ length: 9 }, (_, i) => `Under ${i + 1}`);
    const digits = Array.from({ length: 10 }, (_, i) => i);
    return [
      { group: "Over / Under", labels: [...overs, ...unders] },
      { group: "Even / Odd", labels: ["Even", "Odd"] },
      { group: "Matches", labels: digits.map((d) => `Matches ${d}`) },
      { group: "Differs", labels: digits.map((d) => `Differs ${d}`) },
      { group: "Rise / Fall", labels: ["Rise", "Fall"] },
    ];
  }, []);

  const tone = useMemo(() => {
    const c = verdict?.confidence ?? 0;
    return c >= 80 ? "var(--rise)" : c >= 65 ? "var(--info)" : "var(--fall)";
  }, [verdict]);

  return (
    <div className="mt-4 rounded-lg border-2 border-border bg-secondary/25 p-3">
      <div className="mb-3 flex items-center gap-2">
        <Brain className="h-4 w-4 text-info" />
        <h3 className="text-[13px] font-black uppercase tracking-wider">
          AI market analyzer
        </h3>
        <span className="ml-auto text-[11px] font-bold text-muted-foreground">
          Over / Under · Even / Odd · Matches / Differs · Rise / Fall
        </span>
      </div>

      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-3">
        <label className="grid gap-1.5">
          <span className={labelClass}>Market scope</span>
          <select
            className={selectClass}
            value={scope}
            onChange={(e) => setScope(e.target.value as "current" | "all")}
          >
            <option value="all">All volatilities</option>
            <option value="current">Selected market only</option>
          </select>
        </label>
        <label className="grid gap-1.5">
          <span className={labelClass}>Analysis ticks</span>
          <NumberInput
            min={20}
            max={150}
            integer
            value={minTicks}
            onChange={setMinTicks}
            className="h-10 text-center font-mono font-black"
          />
        </label>
        <div className="grid gap-1.5">
          <span className={labelClass}>Run</span>
          <Button
            type="button"
            onClick={analyze}
            disabled={!connected}
            className="h-10 font-black"
          >
            {busy ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Refining…
              </>
            ) : (
              <>
                <Brain className="mr-2 h-4 w-4" /> Analyze markets
              </>
            )}
          </Button>
        </div>
      </div>

      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="grid gap-1.5">
          <span className={labelClass}>Market focus</span>
          <select
            className={selectClass}
            value={focusLabel}
            onChange={(e) => setFocusLabel(e.target.value)}
          >
            <option value="">Leading market (auto)</option>
            {focusOptions.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.labels.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label className="grid gap-1.5">
          <span className={labelClass}>Strategy (describe it)</span>
          <textarea
            rows={2}
            value={strategy}
            onChange={(e) => setStrategy(e.target.value)}
            placeholder="e.g. fire 5 contracts of Over 2 with 1% stake, 1 tick, only above 80% hit-rate"
            className="w-full resize-none rounded-[3px] border-2 border-border bg-card px-3 py-2 text-[13px] font-bold text-foreground outline-none"
          />
        </label>
      </div>

      {top.length > 0 && (
        <div className="mb-3 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {top.map((c, i) => (
            <div
              key={`${c.symbol}-${c.label}-${i}`}
              className="rounded border border-border bg-card px-2 py-1.5"
            >
              <p className="truncate text-[10px] font-bold text-muted-foreground">
                {c.market}
              </p>
              <p className="flex items-center justify-between text-[12px] font-black">
                <span>{c.label}</span>
                <span className="font-mono" style={{ color: "var(--rise)" }}>
                  {c.winPct.toFixed(1)}%
                </span>
              </p>
            </div>
          ))}
        </div>
      )}

      {verdict && (
        <div className="rounded border-2 p-3" style={{ borderColor: tone }}>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Target className="h-4 w-4" style={{ color: tone }} />
            <strong className="text-[15px] font-black">
              {verdict.label} · {verdict.market}
            </strong>
            <span
              className="rounded px-2 py-0.5 font-mono text-[12px] font-black"
              style={{ background: tone, color: "var(--background)" }}
            >
              {verdict.confidence}% confidence
            </span>
            {verdict.source === "fallback" && (
              <span className="rounded border border-border bg-card px-2 py-0.5 text-[10px] font-black uppercase tracking-wider text-muted-foreground">
                Statistical pick
              </span>
            )}
          </div>
          {verdict.source === "fallback" && verdict.aiError && (
            <p className="mb-2 rounded border border-border bg-card px-2 py-1.5 text-[11px] font-bold text-muted-foreground">
              {verdict.aiError} Showing the statistical leader instead.
            </p>
          )}
          <p className="mb-3 text-[12px] font-bold text-muted-foreground">
            {verdict.reason}
          </p>
          <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              ["Contract", verdict.contractType.replace("DIGIT", "")],
              ["Barrier", verdict.barrier === null ? "—" : String(verdict.barrier)],
              ["Stake", `${verdict.stake.toFixed(2)}`],
              ["Contracts", `${verdict.contracts} × ${verdict.durationTicks}t`],
            ].map(([k, v]) => (
              <div key={k} className="rounded bg-card px-2 py-1.5">
                <p className={labelClass}>{k}</p>
                <p className="font-mono text-[14px] font-black">{v}</p>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="secondary"
              className="font-black"
              onClick={() => {
                applyVerdict(verdict);
                toast.success("Trade configuration loaded");
              }}
            >
              Load configuration
            </Button>
            <Button
              type="button"
              className="font-black"
              disabled={!connected}
              onClick={executeVerdict}
            >
              <Play className="mr-2 h-4 w-4" /> Execute bulk trade
            </Button>
          </div>
        </div>
      )}

      {!verdict && !busy && (
        <p className="text-center text-[11px] font-bold text-muted-foreground">
          Current bulk setup: {config.bulkCount} contracts × {config.stake.toFixed(2)} ·{" "}
          <Label className="inline text-[11px]">{config.durationTicks} tick(s)</Label>
        </p>
      )}
    </div>
  );
}
