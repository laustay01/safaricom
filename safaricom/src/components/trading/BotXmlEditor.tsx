import { useEffect, useMemo, useState } from "react";
import { Save, X, Play, Settings2, AlertTriangle } from "lucide-react";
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
import { toast } from "sonner";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import type { BotConfig, DurationUnit, MarketMode } from "@/lib/deriv/types";
import { parseDerivBotXml } from "@/lib/deriv/derivBotXml";

const UNIT_LABELS: Record<DurationUnit, string> = { t: "ticks", s: "sec", m: "min", h: "hours" };

const MARKET_MODES: { value: MarketMode; label: string; category: string }[] = [
  { value: "risefall", label: "Rise / Fall", category: "Ups & Downs" },
  { value: "overunder", label: "Over / Under", category: "Digits" },
  { value: "matchesdiffers", label: "Matches / Differs", category: "Digits" },
  { value: "evenodd", label: "Even / Odd", category: "Digits" },
  { value: "accumulators", label: "Accumulators", category: "Accumulator" },
];

const CONTRACT_TYPES: Record<MarketMode, { value: string; label: string }[]> = {
  risefall: [
    { value: "CALL", label: "Rise" },
    { value: "PUT", label: "Fall" },
  ],
  overunder: [
    { value: "DIGITOVER", label: "Over" },
    { value: "DIGITUNDER", label: "Under" },
  ],
  matchesdiffers: [
    { value: "DIGITMATCH", label: "Matches" },
    { value: "DIGITDIFF", label: "Differs" },
  ],
  evenodd: [
    { value: "DIGITEVEN", label: "Even" },
    { value: "DIGITODD", label: "Odd" },
  ],
  accumulators: [{ value: "ACCU", label: "Accumulator" }],
};

export function BotXmlEditor({
  xml,
  fileName,
  onClose,
  onApplied,
}: {
  xml: string;
  fileName: string;
  onClose: () => void;
  onApplied?: (info: { summary: string; symbol: string }) => void;
}) {
  const { setConfig, selectSymbol, symbols } = useDeriv();

  // Pre-fill from the imported XML so users tweak, not start from scratch.
  const parsed = useMemo(() => parseDerivBotXml(xml), [xml]);
  const initial = parsed.patch;
  const initialMode = initial.marketMode ?? "overunder";

  const [marketMode, setMarketMode] = useState<MarketMode>(initialMode);
  const [symbol, setSymbol] = useState<string>(parsed.symbol ?? "");
  const [contractType, setContractType] = useState<string>(
    CONTRACT_TYPES[initialMode].some((c) => c.value === parsed.contractType)
      ? (parsed.contractType as string)
      : CONTRACT_TYPES[initialMode][0].value,
  );
  const [stake, setStake] = useState<number>(initial.stake ?? 1);
  const [durationTicks, setDurationTicks] = useState<number>(initial.durationTicks ?? 5);
  const [durationUnit] = useState<DurationUnit>(initial.durationUnit ?? "t");
  const [multiplier, setMultiplier] = useState<number>(initial.multiplier ?? 2);
  const [useMartingale, setUseMartingale] = useState<boolean>(initial.useMartingale ?? false);
  const [overBarrier, setOverBarrier] = useState<number>(initial.overBarrier ?? 1);
  const [underBarrier, setUnderBarrier] = useState<number>(initial.underBarrier ?? 8);
  const [matchDigit, setMatchDigit] = useState<number>(initial.matchDigit ?? 5);

  // If the user switches trade type family, reset the contract type to a valid one.
  useEffect(() => {
    if (!CONTRACT_TYPES[marketMode].some((c) => c.value === contractType)) {
      setContractType(CONTRACT_TYPES[marketMode][0].value);
    }
  }, [marketMode, contractType]);

  // Prevent body scroll while open.
  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);

  const digits = Array.from({ length: 10 }, (_, i) => i);
  const showOverBarrier = marketMode === "overunder" && contractType === "DIGITOVER";
  const showUnderBarrier = marketMode === "overunder" && contractType === "DIGITUNDER";
  const showMatchDigit = marketMode === "matchesdiffers";
  const isDigitMode =
    marketMode === "overunder" || marketMode === "matchesdiffers" || marketMode === "evenodd";

  // Group symbols by market for a Deriv-style dropdown.
  const symbolGroups = useMemo(() => {
    const g: Record<string, typeof symbols> = {};
    for (const s of symbols) (g[s.market_display_name] ||= []).push(s);
    return g;
  }, [symbols]);

  const applyToBot = () => {
    if (!symbol) {
      toast.error("Pick a volatility first.");
      return;
    }
    const patch: Partial<BotConfig> = {
      marketMode,
      stake,
      durationTicks: Math.max(1, Math.round(durationTicks)),
      multiplier,
      useMartingale,
    };
    if (marketMode === "overunder") {
      patch.overBarrier = overBarrier;
      patch.underBarrier = underBarrier;
    }
    if (marketMode === "matchesdiffers") patch.matchDigit = matchDigit;
    // Rise/Fall can run on seconds/minutes/hours; digit contracts are tick-only.
    if (marketMode === "risefall") patch.durationUnit = durationUnit;
    setConfig(patch);
    if (symbols.some((s) => s.symbol === symbol)) selectSymbol(symbol);
    toast.success(`Bot configured from ${fileName}`);
    onApplied?.({ summary, symbol });
    onClose();
  };

  const contractLabel =
    CONTRACT_TYPES[marketMode].find((c) => c.value === contractType)?.label ?? contractType;
  const summary = (() => {
    const sym = symbols.find((s) => s.symbol === symbol)?.display_name ?? symbol ?? "—";
    if (marketMode === "overunder")
      return `${contractLabel} ${contractType === "DIGITOVER" ? overBarrier : underBarrier} on ${sym}`;
    if (marketMode === "matchesdiffers") return `${contractLabel} ${matchDigit} on ${sym}`;
    return `${contractLabel} on ${sym}`;
  })();

  return (
    <div className="fixed inset-0 z-[1200] flex items-stretch justify-center overflow-y-auto bg-black/85 p-2 sm:items-center sm:p-4">
      <div className="relative my-auto flex max-h-[96vh] w-full max-w-md flex-col overflow-hidden rounded-lg border-2 border-fuchsia-500/60 bg-slate-950 shadow-[0_0_40px_rgba(217,70,239,0.45)]">
        {/* header */}
        <div className="flex items-center justify-between border-b border-fuchsia-500/40 bg-gradient-to-r from-fuchsia-950/70 via-slate-950 to-cyan-950/70 px-4 py-2.5">
          <div className="flex items-center gap-2">
            <Settings2 className="h-5 w-5 text-fuchsia-400" />
            <div>
              <p className="font-mono text-sm font-bold text-fuchsia-200">Edit Bot Settings</p>
              <p className="truncate font-mono text-[11px] text-cyan-300/80">{fileName}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded bg-red-600 px-2 py-1 text-xs font-bold text-white hover:bg-red-500"
            aria-label="Close editor"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* body */}
        <div className="flex-1 overflow-y-auto bg-slate-950 p-4 space-y-3">
          {parsed.notes.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-950/30 p-2.5">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-amber-200">
                <AlertTriangle className="h-3.5 w-3.5" /> Not carried over from the file
              </p>
              <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[11px] leading-snug text-amber-100/80">
                {parsed.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="space-y-1">
            <Label className="text-xs uppercase tracking-wider text-cyan-300">Trade type</Label>
            <Select value={marketMode} onValueChange={(v) => setMarketMode(v as MarketMode)}>
              <SelectTrigger className="h-9 border-cyan-500/40 bg-black/60 text-sm text-white">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MARKET_MODES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}{" "}
                    <span className="text-muted-foreground">· {m.category}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1">
            <Label className="text-xs uppercase tracking-wider text-cyan-300">Contract type</Label>
            <div className="grid grid-cols-2 gap-2">
              {CONTRACT_TYPES[marketMode].map((c) => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => setContractType(c.value)}
                  className={`h-9 rounded-md border px-2 text-sm font-semibold transition ${
                    contractType === c.value
                      ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                      : "border-white/10 bg-black/40 text-white/70 hover:bg-black/60"
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-xs uppercase tracking-wider text-cyan-300">Volatility</Label>
            <Select value={symbol} onValueChange={setSymbol}>
              <SelectTrigger className="h-9 border-cyan-500/40 bg-black/60 text-sm text-white">
                <SelectValue placeholder="Select volatility" />
              </SelectTrigger>
              <SelectContent className="max-h-80">
                {Object.entries(symbolGroups).map(([market, list]) => (
                  <div key={market}>
                    <p className="px-2 pt-2 pb-1 font-mono text-[10px] uppercase tracking-widest text-fuchsia-400">
                      {market}
                    </p>
                    {list.map((s) => (
                      <SelectItem key={s.symbol} value={s.symbol}>
                        {s.display_name}
                      </SelectItem>
                    ))}
                  </div>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label className="text-xs uppercase tracking-wider text-cyan-300">Stake</Label>
              <Input
                type="number"
                min={0.35}
                step={0.5}
                value={stake}
                onChange={(e) => setStake(Number(e.target.value))}
                className="h-9 border-white/10 bg-black/60 font-mono text-sm text-lime-300"
              />
            </div>
            {isDigitMode ? (
              <div className="space-y-1">
                <Label className="text-xs uppercase tracking-wider text-cyan-300">Ticks</Label>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={durationTicks}
                  onChange={(e) => setDurationTicks(Number(e.target.value))}
                  className="h-9 border-white/10 bg-black/60 font-mono text-sm text-lime-300"
                />
              </div>
            ) : (
              <div className="space-y-1">
                <Label className="text-xs uppercase tracking-wider text-cyan-300">
                  Duration ({UNIT_LABELS[marketMode === "risefall" ? durationUnit : "t"]})
                </Label>
                <Input
                  type="number"
                  min={1}
                  value={durationTicks}
                  onChange={(e) => setDurationTicks(Number(e.target.value))}
                  className="h-9 border-white/10 bg-black/60 font-mono text-sm text-lime-300"
                />
              </div>
            )}
          </div>

          {(showOverBarrier || showUnderBarrier || showMatchDigit) && (
            <div className="space-y-1">
              <Label className="text-xs uppercase tracking-wider text-cyan-300">
                {showOverBarrier ? "Over digit" : showUnderBarrier ? "Under digit" : "Predicted digit"}
              </Label>
              <div className="grid grid-cols-10 gap-1">
                {digits.map((d) => {
                  const active = showOverBarrier
                    ? overBarrier === d
                    : showUnderBarrier
                      ? underBarrier === d
                      : matchDigit === d;
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => {
                        if (showOverBarrier) setOverBarrier(d);
                        else if (showUnderBarrier) setUnderBarrier(d);
                        else setMatchDigit(d);
                      }}
                      className={`h-9 rounded font-mono text-sm font-bold transition ${
                        active
                          ? "bg-fuchsia-500 text-white shadow-[0_0_10px_rgba(217,70,239,0.6)]"
                          : "bg-black/50 text-white/60 hover:bg-black/70"
                      }`}
                    >
                      {d}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="rounded-md border border-white/10 bg-black/40 p-2.5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-white">Martingale</p>
                <p className="text-[10px] text-white/50">Multiply stake after a loss</p>
              </div>
              <button
                type="button"
                onClick={() => setUseMartingale((v) => !v)}
                className={`h-6 w-11 rounded-full transition ${
                  useMartingale ? "bg-emerald-500" : "bg-white/20"
                }`}
              >
                <span
                  className={`block h-5 w-5 translate-y-0.5 rounded-full bg-white transition-transform ${
                    useMartingale ? "translate-x-[22px]" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>
            {useMartingale && (
              <div className="mt-2 space-y-1">
                <Label className="text-[10px] uppercase tracking-wider text-white/60">
                  Multiplier
                </Label>
                <Input
                  type="number"
                  min={1}
                  step={0.1}
                  value={multiplier}
                  onChange={(e) => setMultiplier(Number(e.target.value))}
                  className="h-8 border-white/10 bg-black/60 font-mono text-sm text-lime-300"
                />
              </div>
            )}
          </div>

          <div className="rounded-md border border-emerald-500/40 bg-emerald-950/30 p-2.5">
            <div className="flex items-center gap-1.5 text-emerald-300">
              <Play className="h-3.5 w-3.5" />
              <span className="font-mono text-xs">{summary}</span>
            </div>
            <p className="mt-1 font-mono text-[10px] text-emerald-200/70">
              Stake ${stake} · {durationTicks} {isDigitMode ? "ticks" : "units"}
              {useMartingale ? ` · Martingale ×${multiplier}` : ""}
            </p>
          </div>
        </div>

        {/* footer */}
        <div className="border-t border-fuchsia-500/40 bg-slate-950/80 p-3">
          <Button
            onClick={applyToBot}
            className="h-10 w-full gap-1.5 bg-gradient-to-r from-emerald-600 to-cyan-500 text-sm font-semibold text-white hover:opacity-90"
          >
            <Save className="h-4 w-4" />
            Apply to Bot
          </Button>
        </div>
      </div>
    </div>
  );
}