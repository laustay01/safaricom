import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronsDown,
  ChevronsUp,
  Equal,
  Layers,
  Pause,
  Play,
  Radar,
  Shuffle,
  Sparkles,
  Square,
  Upload,
  Zap,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import type { BotConfig, DurationUnit } from "@/lib/deriv/types";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { BotXmlEditor } from "./BotXmlEditor";

const TIME_FRAMES: { unit: DurationUnit; label: string }[] = [
  { unit: "t", label: "Ticks" },
  { unit: "s", label: "Sec" },
  { unit: "m", label: "Min" },
  { unit: "h", label: "Hour" },
];

function NumField({
  id,
  label,
  value,
  step,
  onChange,
  disabled,
}: {
  id: keyof BotConfig;
  label: string;
  value: number;
  step?: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        step={step ?? 1}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
        className="h-8 font-mono text-sm"
      />
    </div>
  );
}

export function BotPanel() {
  const {
    config,
    setConfig,
    botState,
    startBot,
    pauseBot,
    resumeBot,
    stopBot,
    sessionPnL,
    bulkTrade,
    bulkAuto,
    status,
    confirmProgress,
    selectSymbol,
    symbols,
  } = useDeriv();
  const locked = botState !== "idle";
  const connected = status === "connected";
  const overUnder = config.marketMode === "overunder";
  const matchesDiffers = config.marketMode === "matchesdiffers";
  const evenOdd = config.marketMode === "evenodd";
  const accumulators = config.marketMode === "accumulators";
  const isDigitMode = overUnder || matchesDiffers || evenOdd;
  const fixedDuration = isDigitMode || accumulators;

  const [disclaimerPos, setDisclaimerPos] = useState({ x: 0, y: 0 });
  const startRef = useRef({ x: 0, y: 0 });
  const xmlInputRef = useRef<HTMLInputElement>(null);
  const [editorXml, setEditorXml] = useState<{ xml: string; name: string } | null>(null);
  // Persisted "loaded bot" card so the imported XML remains editable and
  // runnable from the panel after Apply.
  const [loadedBot, setLoadedBot] = useState<
    { xml: string; name: string; summary: string; symbol: string } | null
  >(null);

  // Listen for free-bot loads dispatched from the Free Bots tab so the
  // builder editor opens automatically with the selected strategy.
  useEffect(() => {
    const onLoad = (e: Event) => {
      const detail = (e as CustomEvent<{ xml: string; name: string }>).detail;
      if (!detail?.xml) return;
      setEditorXml({ xml: detail.xml, name: detail.name });
    };
    window.addEventListener("load-free-bot", onLoad as EventListener);
    return () => window.removeEventListener("load-free-bot", onLoad as EventListener);
  }, []);

  const onImportXML = async (file: File) => {
    try {
      const text = await file.text();
      // Sanity check: must be XML with at least one <block> or <xml> root.
      if (!/<xml|<block/i.test(text)) {
        toast.error("That file doesn't look like a Deriv bot XML.");
        return;
      }
      setEditorXml({ xml: text, name: file.name });
      toast.success(`${file.name} loaded — edit blocks then Apply.`);
    } catch (e) {
      toast.error(`Import failed: ${(e as Error).message}`);
    }
  };
  const draggingRef = useRef(false);
  const movedRef = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);


  const onDisclaimerPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    draggingRef.current = true;
    movedRef.current = false;
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    startRef.current = { x: e.clientX, y: e.clientY };
  };

  const onDisclaimerPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!draggingRef.current) return;
    e.preventDefault();
    const dx = e.clientX - startRef.current.x;
    const dy = e.clientY - startRef.current.y;
    if (Math.abs(dx) > 0 || Math.abs(dy) > 0) movedRef.current = true;
    const nextX = disclaimerPos.x + dx;
    const nextY = disclaimerPos.y + dy;
    e.currentTarget.style.transform = `translate3d(${nextX}px, ${nextY}px, 0)`;
    setDisclaimerPos({ x: nextX, y: nextY });
    startRef.current = { x: e.clientX, y: e.clientY };
  };

  const onDisclaimerPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    draggingRef.current = false;
    (e.target as Element).releasePointerCapture(e.pointerId);
  };

  return (
    <div
      ref={panelRef}
      className="relative rounded-xl border border-border p-4"
      style={{ background: "var(--gradient-panel)" }}
    >
      <Dialog>
        <DialogTrigger asChild>
          <Button
            variant="outline"
            title="Risk Disclaimer — drag to move"
            className="absolute top-3 right-3 z-10 h-9 cursor-move touch-none select-none gap-1.5 rounded-full border-warning/50 bg-warning px-3 text-xs font-semibold text-warning-foreground shadow-lg backdrop-blur-sm will-change-transform hover:bg-warning/90 hover:text-warning-foreground"
            style={{ transform: `translate3d(${disclaimerPos.x}px, ${disclaimerPos.y}px, 0)` }}
            onPointerDown={onDisclaimerPointerDown}
            onPointerMove={onDisclaimerPointerMove}
            onPointerUp={onDisclaimerPointerUp}
            onClick={(e) => {
              if (movedRef.current) {
                e.preventDefault();
                e.stopPropagation();
                movedRef.current = false;
              }
            }}
          >
            <AlertTriangle className="h-4 w-4" />
            Risk Disclaimer
          </Button>
        </DialogTrigger>

        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-warning">
              <AlertTriangle className="h-5 w-5" />
              Risk Disclaimer
            </DialogTitle>
            <DialogDescription asChild>
              <div className="space-y-3 text-sm text-muted-foreground">
                <p className="font-semibold text-foreground">Important Risk Warning</p>
                <p>
                  Deriv offers complex derivatives, such as options and contracts for difference
                  (&quot;CFDs&quot;). These products may not be suitable for all clients, and trading them puts you at risk.
                </p>
                <p>
                  Please make sure that you understand the following risks before trading Deriv products:
                </p>
                <ul className="list-disc space-y-1 pl-5">
                  <li>
                    You may lose some or all of the money you invest in the trade.
                  </li>
                  <li>
                    If your trade involves currency conversion, exchange rates will affect your profit and loss.
                  </li>
                </ul>
                <p className="font-semibold text-foreground">
                  You should never trade with borrowed money or with money that you cannot afford to lose.
                </p>
              </div>
            </DialogDescription>
          </DialogHeader>
        </DialogContent>
      </Dialog>

      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-foreground">Auto Trader</h2>
        <div>
          <input
            ref={xmlInputRef}
            type="file"
            accept=".xml,text/xml,application/xml"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportXML(f);
              e.target.value = "";
            }}
          />
          <Button
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => xmlInputRef.current?.click()}
            className="h-8 gap-1.5 border-fuchsia-500/50 bg-gradient-to-r from-fuchsia-600/20 to-cyan-500/20 text-xs font-semibold text-fuchsia-300 hover:from-fuchsia-600/30 hover:to-cyan-500/30"
          >
            <Upload className="h-3.5 w-3.5" />
            Import XML Bot
          </Button>
        </div>
      </div>

      {loadedBot && (
        <div className="mb-4 rounded-xl border border-fuchsia-500/40 bg-gradient-to-br from-fuchsia-950/40 via-slate-950/60 to-cyan-950/40 p-3 shadow-[0_0_25px_rgba(217,70,239,0.25)]">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-mono text-[10px] uppercase tracking-widest text-fuchsia-300">
                Loaded Bot
              </p>
              <p className="truncate text-sm font-semibold text-white">{loadedBot.name}</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-cyan-300">
                {loadedBot.summary}
              </p>
            </div>
            <div className="flex flex-col gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 border-fuchsia-500/60 bg-fuchsia-500/10 px-2 text-[11px] font-semibold text-fuchsia-200 hover:bg-fuchsia-500/20"
                onClick={() => setEditorXml({ xml: loadedBot.xml, name: loadedBot.name })}
              >
                Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-[10px] text-white/60 hover:text-white"
                onClick={() => setLoadedBot(null)}
              >
                Clear
              </Button>
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            {botState === "running" ? (
              <Button
                size="sm"
                onClick={pauseBot}
                className="h-8 flex-1 gap-1.5 bg-amber-500 text-black hover:bg-amber-400"
              >
                <Pause className="h-3.5 w-3.5" />
                Pause
              </Button>
            ) : botState === "paused" ? (
              <Button
                size="sm"
                onClick={resumeBot}
                className="h-8 flex-1 gap-1.5 bg-emerald-500 text-black hover:bg-emerald-400"
              >
                <Play className="h-3.5 w-3.5" />
                Resume
              </Button>
            ) : (
              <Button
                size="sm"
                onClick={startBot}
                disabled={!connected}
                className="h-8 flex-1 gap-1.5 bg-gradient-to-r from-emerald-500 to-cyan-500 text-black hover:opacity-90"
              >
                <Play className="h-3.5 w-3.5" />
                Run Bot
              </Button>
            )}
            {botState !== "idle" && (
              <Button
                size="sm"
                variant="outline"
                onClick={stopBot}
                className="h-8 gap-1.5 border-red-500/60 bg-red-500/10 text-red-300 hover:bg-red-500/20"
              >
                <Square className="h-3.5 w-3.5" />
                Stop
              </Button>
            )}
          </div>
        </div>
      )}

      <div
        className="mb-4 flex flex-col items-center justify-center rounded-xl border border-border px-3 py-4"
        style={{ background: "var(--secondary)" }}
      >
        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          Profit / Loss
        </span>
        <span
          className="font-mono text-4xl font-extrabold tabular-nums"
          style={{
            color:
              sessionPnL > 0
                ? "var(--rise)"
                : sessionPnL < 0
                  ? "var(--fall)"
                  : "var(--foreground)",
          }}
        >
          {sessionPnL >= 0 ? "+" : ""}
          {sessionPnL.toFixed(2)}
        </span>
      </div>

      <div className="mb-3 flex items-center justify-between rounded-lg border border-primary/40 bg-primary/5 px-3 py-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          <div>
            <p className="text-xs font-medium text-foreground">Smart Auto Trader</p>
            <p className="text-[11px] text-muted-foreground">
              Picks the strongest of Rise / Fall / Over / Under / Matches / Differs
            </p>
          </div>
        </div>
        <Switch
          checked={config.smartMode}
          disabled={locked}
          onCheckedChange={(v) => setConfig({ smartMode: v })}
        />
      </div>

      <div className="mb-3 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Radar className="h-3.5 w-3.5 text-primary" />
            <div>
              <p className="text-xs font-medium text-foreground">Differs Scanner</p>
              <p className="text-[11px] text-muted-foreground">
                Scans every volatility for the rarest digit and auto-trades Differs
              </p>
            </div>
          </div>
          <Switch
            checked={config.differsScanner}
            disabled={locked}
            onCheckedChange={(v) => setConfig({ differsScanner: v })}
          />
        </div>
        {config.differsScanner && (
          <>
            <div className="mt-2.5 grid grid-cols-2 gap-2.5">
              <NumField
                id="differsMinPct"
                label="Min differs win %"
                value={config.differsMinPct}
                step={1}
                disabled={locked}
                onChange={(v) =>
                  setConfig({ differsMinPct: Math.max(50, Math.min(100, Math.round(v))) })
                }
              />
              <NumField
                id="bulkCount"
                label="Bulk contracts"
                value={config.bulkCount}
                disabled={locked || !config.autoBulk}
                onChange={(v) =>
                  setConfig({ bulkCount: Math.max(1, Math.min(100, Math.round(v))) })
                }
              />
            </div>
            <div className="mt-2.5 flex items-center justify-between rounded-md border border-border bg-secondary/50 px-2.5 py-1.5">
              <div>
                <p className="text-[11px] font-medium text-foreground">Auto bulk</p>
                <p className="text-[10px] text-muted-foreground">
                  Fire {config.bulkCount} contract{config.bulkCount > 1 ? "s" : ""} per signal
                </p>
              </div>
              <Switch
                checked={config.autoBulk}
                disabled={locked}
                onCheckedChange={(v) => setConfig({ autoBulk: v })}
              />
            </div>
            <div className="mt-2.5 flex items-center justify-between rounded-md border border-border bg-secondary/50 px-2.5 py-1.5">
              <div>
                <p className="text-[11px] font-medium text-foreground">Confirm digit</p>
                <p className="text-[10px] text-muted-foreground">
                  Wait for the digit to hold {config.confirmTicks} scan
                  {config.confirmTicks > 1 ? "s" : ""} before trading
                </p>
              </div>
              <Switch
                checked={config.confirmDigit}
                disabled={locked}
                onCheckedChange={(v) => setConfig({ confirmDigit: v })}
              />
            </div>
            {config.confirmDigit && (
              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                <NumField
                  id="confirmTicks"
                  label="Confirm scans"
                  value={config.confirmTicks}
                  step={1}
                  disabled={locked}
                  onChange={(v) =>
                    setConfig({ confirmTicks: Math.max(1, Math.min(20, Math.round(v))) })
                  }
                />
                <div className="flex flex-col justify-end">
                  <Label className="text-xs text-muted-foreground">Confirming</Label>
                  <div className="flex h-8 items-center gap-1.5 rounded-md border border-border bg-secondary/60 px-2.5">
                    <span className="font-mono text-sm tabular-nums text-foreground">
                      {confirmProgress}/{config.confirmTicks}
                    </span>
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-border">
                      <div
                        className="h-full rounded-full bg-primary transition-all"
                        style={{
                          width: `${Math.min(100, (confirmProgress / Math.max(1, config.confirmTicks)) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}
            <p className="mt-2 text-[11px] text-muted-foreground">
              Only fires at {config.differsMinPct}%+ edge (use 95–100% for the safest
              Differs trades). Symbol and predicted digit switch automatically.
            </p>
          </>
        )}
      </div>

      <div className="mb-3">
        <Label className="text-xs text-muted-foreground">Time frame</Label>
        <div className="mt-1 grid grid-cols-4 gap-1 rounded-lg border border-border bg-secondary/60 p-1">
          {TIME_FRAMES.map(({ unit, label }) => (
            <button
              key={unit}
              type="button"
              disabled={locked || fixedDuration}
              onClick={() => setConfig({ durationUnit: unit })}
              className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                config.durationUnit === unit
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {isDigitMode && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Digit trades (Over/Under, Matches/Differs, Even/Odd) always use ticks.
          </p>
        )}
        {accumulators && (
          <p className="mt-1 text-[11px] text-muted-foreground">
            Accumulators have no duration — they grow each tick the price stays in
            range.
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2.5">
        <NumField
          id="stake"
          label="Stake"
          value={config.stake}
          step={1}
          disabled={locked}
          onChange={(v) => setConfig({ stake: v })}
        />
        <NumField
          id="durationTicks"
          label={`Duration (${isDigitMode ? "ticks" : TIME_FRAMES.find((f) => f.unit === config.durationUnit)?.label.toLowerCase()})`}
          value={config.durationTicks}
          disabled={locked}
          onChange={(v) => setConfig({ durationTicks: v })}
        />
        <NumField
          id="lookback"
          label="Lookback"
          value={config.lookback}
          disabled={locked}
          onChange={(v) => setConfig({ lookback: v })}
        />
        <NumField
          id="threshold"
          label="Edge threshold"
          value={config.threshold}
          step={0.05}
          disabled={locked}
          onChange={(v) => setConfig({ threshold: v })}
        />
        <NumField
          id="stopLoss"
          label="Stop loss"
          value={config.stopLoss}
          disabled={locked}
          onChange={(v) => setConfig({ stopLoss: v })}
        />
        <NumField
          id="takeProfit"
          label="Take profit"
          value={config.takeProfit}
          disabled={locked}
          onChange={(v) => setConfig({ takeProfit: v })}
        />
      </div>

      {overUnder && (
        <div className="mt-2.5 grid grid-cols-2 gap-2.5">
          <NumField
            id="overBarrier"
            label="Over digit (0-9)"
            value={config.overBarrier}
            disabled={locked}
            onChange={(v) =>
              setConfig({ overBarrier: Math.max(0, Math.min(9, Math.round(v))) })
            }
          />
          <NumField
            id="underBarrier"
            label="Under digit (0-9)"
            value={config.underBarrier}
            disabled={locked}
            onChange={(v) =>
              setConfig({ underBarrier: Math.max(0, Math.min(9, Math.round(v))) })
            }
          />
        </div>
      )}

      {matchesDiffers && (
        <div className="mt-2.5">
          <NumField
            id="matchDigit"
            label="Predicted digit (0-9)"
            value={config.matchDigit}
            disabled={locked}
            onChange={(v) =>
              setConfig({ matchDigit: Math.max(0, Math.min(9, Math.round(v))) })
            }
          />
          <p className="mt-1 text-[11px] text-muted-foreground">
            Matches wins if the last digit equals {config.matchDigit}; Differs wins
            if it doesn&apos;t.
          </p>
        </div>
      )}

      {evenOdd && (
        <p className="mt-2.5 text-[11px] text-muted-foreground">
          Even wins when the last digit is 0,2,4,6,8; Odd wins when it&apos;s
          1,3,5,7,9. The bot trades whichever side dominates the lookback window.
        </p>
      )}

      {accumulators && (
        <div className="mt-2.5 grid grid-cols-2 gap-2.5">
          <NumField
            id="growthRate"
            label="Growth rate (%)"
            value={Math.round(config.growthRate * 100)}
            step={1}
            disabled={locked}
            onChange={(v) =>
              setConfig({
                growthRate: Math.max(1, Math.min(5, Math.round(v))) / 100,
              })
            }
          />
          <NumField
            id="accuTakeProfit"
            label="Cash-out at profit (0=off)"
            value={config.accuTakeProfit}
            step={1}
            disabled={locked}
            onChange={(v) => setConfig({ accuTakeProfit: Math.max(0, v) })}
          />
        </div>
      )}

      <div className="mt-3 flex items-center justify-between rounded-lg border border-border bg-secondary/50 px-3 py-2">
        <div>
          <p className="text-xs font-medium text-foreground">Martingale</p>
          <p className="text-[11px] text-muted-foreground">Recover losses by scaling stake</p>
        </div>
        <Switch
          checked={config.useMartingale}
          disabled={locked}
          onCheckedChange={(v) => setConfig({ useMartingale: v })}
        />
      </div>

      {config.useMartingale && (
        <div className="mt-2.5 grid grid-cols-2 gap-2.5">
          <NumField
            id="multiplier"
            label="Multiplier"
            value={config.multiplier}
            step={0.1}
            disabled={locked}
            onChange={(v) => setConfig({ multiplier: v })}
          />
          <NumField
            id="maxStake"
            label="Max stake"
            value={config.maxStake}
            disabled={locked}
            onChange={(v) => setConfig({ maxStake: v })}
          />
        </div>
      )}

      <div className="mt-3 flex items-center justify-between rounded-lg border border-border bg-secondary/50 px-3 py-2">
        <div>
          <p className="text-xs font-medium text-foreground">Stop on dominance flip</p>
          <p className="text-[11px] text-muted-foreground">
            Halt when the trend reverses or fades
          </p>
        </div>
        <Switch
          checked={config.stopOnFlip}
          disabled={locked}
          onCheckedChange={(v) => setConfig({ stopOnFlip: v })}
        />
      </div>

      <div className="mt-2.5">
        <NumField
          id="volGuard"
          label="Volatility guard % (0 = off)"
          value={config.volGuard}
          step={25}
          disabled={locked}
          onChange={(v) => setConfig({ volGuard: Math.max(0, v) })}
        />
      </div>

      <div className="mt-4 flex gap-2">
        {botState === "idle" && (
          <Button className="flex-1" onClick={startBot}>
            <Play className="h-4 w-4" /> Start
          </Button>
        )}
        {botState === "running" && (
          <Button variant="secondary" className="flex-1" onClick={pauseBot}>
            <Pause className="h-4 w-4" /> Pause
          </Button>
        )}
        {botState === "paused" && (
          <Button className="flex-1" onClick={resumeBot}>
            <Play className="h-4 w-4" /> Resume
          </Button>
        )}
        {botState !== "idle" && (
          <Button variant="destructive" className="flex-1" onClick={stopBot}>
            <Square className="h-4 w-4" /> Stop
          </Button>
        )}
      </div>

      <div className="mt-4 rounded-lg border border-border bg-secondary/40 p-3">
        <div className="mb-2 flex items-center gap-1.5">
          <Layers className="h-3.5 w-3.5 text-muted-foreground" />
          <p className="text-xs font-semibold text-foreground">Bulk Trading</p>
        </div>
        <div className="mb-2 flex items-end gap-2">
          <div className="w-20">
            <NumField
              id="bulkCount"
              label="Contracts"
              value={config.bulkCount}
              onChange={(v) => setConfig({ bulkCount: Math.max(1, Math.min(100, Math.round(v))) })}
            />
          </div>
          <Button className="flex-1" disabled={!connected} onClick={() => bulkAuto()}>
            <Zap className="h-4 w-4" /> Bulk Auto (follow market)
          </Button>
        </div>
        {accumulators ? (
          <Button
            className="w-full"
            disabled={!connected}
            onClick={() => bulkTrade("ACCU")}
            style={{ background: "var(--rise)", color: "var(--background)" }}
          >
            <Layers className="h-4 w-4" /> Bulk Accumulators ({Math.round(config.growthRate * 100)}%)
          </Button>
        ) : (
          <div className="flex items-end gap-2">
            <Button
              className="flex-1"
              disabled={!connected}
              onClick={() =>
                bulkTrade(
                  matchesDiffers
                    ? "DIGITMATCH"
                    : overUnder
                      ? "DIGITOVER"
                      : evenOdd
                        ? "DIGITEVEN"
                        : "CALL",
                )
              }
              style={{ background: "var(--rise)", color: "var(--background)" }}
            >
              {matchesDiffers ? (
                <>
                  <Equal className="h-4 w-4" /> Bulk Matches {config.matchDigit}
                </>
              ) : overUnder ? (
                <>
                  <ChevronsUp className="h-4 w-4" /> Bulk Over {config.overBarrier}
                </>
              ) : evenOdd ? (
                <>
                  <Equal className="h-4 w-4" /> Bulk Even
                </>
              ) : (
                <>
                  <ArrowUp className="h-4 w-4" /> Bulk Rise
                </>
              )}
            </Button>
            <Button
              className="flex-1"
              disabled={!connected}
              onClick={() =>
                bulkTrade(
                  matchesDiffers
                    ? "DIGITDIFF"
                    : overUnder
                      ? "DIGITUNDER"
                      : evenOdd
                        ? "DIGITODD"
                        : "PUT",
                )
              }
              style={{ background: "var(--fall)", color: "var(--background)" }}
            >
              {matchesDiffers ? (
                <>
                  <Shuffle className="h-4 w-4" /> Bulk Differs {config.matchDigit}
                </>
              ) : overUnder ? (
                <>
                  <ChevronsDown className="h-4 w-4" /> Bulk Under {config.underBarrier}
                </>
              ) : evenOdd ? (
                <>
                  <Shuffle className="h-4 w-4" /> Bulk Odd
                </>
              ) : (
                <>
                  <ArrowDown className="h-4 w-4" /> Bulk Fall
                </>
              )}
            </Button>
          </div>
        )}
        <p className="mt-2 text-[11px] text-muted-foreground">
          Bulk fires {config.bulkCount} contract{config.bulkCount > 1 ? "s" : ""} on the
          same tick (up to 100), near-instant one-shot buys. Bulk Auto follows the dominating side; manual buttons force one.
        </p>
      </div>
      {editorXml && (
        <BotXmlEditor
          xml={editorXml.xml}
          fileName={editorXml.name}
          onClose={() => setEditorXml(null)}
          onApplied={({ summary, symbol }) =>
            setLoadedBot({
              xml: editorXml.xml,
              name: editorXml.name,
              summary,
              symbol,
            })
          }
        />
      )}
    </div>
  );
}

