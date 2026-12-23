import { useState } from "react";
import { ArrowDownRight, ArrowUpRight, Bot, Copy, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { cn } from "@/lib/utils";

const DURATIONS = [
  { label: "1t", value: 1, unit: "t" as const },
  { label: "2t", value: 2, unit: "t" as const },
  { label: "3t", value: 3, unit: "t" as const },
  { label: "5t", value: 5, unit: "t" as const },
  { label: "1m", value: 1, unit: "m" as const },
  { label: "2m", value: 2, unit: "m" as const },
  { label: "5m", value: 5, unit: "m" as const },
  { label: "15m", value: 15, unit: "m" as const },
];

export function ReferenceTradeSidebar() {
  const { account, balance, config, setConfig, bulkTrade, ticks } = useDeriv();
  const [tab, setTab] = useState<"charts" | "trades" | "history" | "settings">("charts");
  const latest = ticks[ticks.length - 1]?.quote;
  const currency = account?.currency || "USD";
  const amount = Math.max(0.35, config.stake);
  const updateStake = (next: number) => setConfig({ stake: Math.max(0.35, Number(next.toFixed(2))) });

  return (
    <aside className="flex min-h-[620px] flex-col border-l border-chart-grid-strong bg-chart-side text-chart-ink lg:w-[278px]">
      <div className="grid h-11 grid-cols-4 border-b border-chart-grid">
        {(["charts", "trades", "history", "settings"] as const).map((item) => (
          <Button key={item} type="button" variant="ghost" onClick={() => setTab(item)} className={cn("relative h-11 rounded-none px-1 text-[10px] capitalize text-chart-muted hover:bg-chart-grid/35 hover:text-chart-ink", tab === item && "font-semibold text-chart-accent after:absolute after:inset-x-1 after:bottom-0 after:h-0.5 after:bg-chart-accent")}>
            {item}
          </Button>
        ))}
      </div>

      <div className="flex flex-1 flex-col px-4 py-4">
        <div className="mb-5 flex h-16 items-center justify-center rounded-[24px] border border-chart-grid-strong bg-chart-surface shadow-sm">
          <span className="text-[23px] font-bold tabular-nums">{(balance ?? 0).toFixed(2)}</span>
          <span className="ml-1.5 text-[10px] font-semibold text-chart-muted">{currency}</span>
        </div>

        <label className="mb-1.5 text-[11px] font-medium uppercase text-chart-muted">Stake</label>
        <div className="mb-4 grid h-12 grid-cols-[42px_1fr_42px] overflow-hidden rounded-md border border-chart-grid-strong bg-chart-control">
          <Button type="button" variant="ghost" size="icon" className="h-full w-full rounded-none border-r border-chart-grid-strong text-chart-ink hover:bg-chart-grid/70" onClick={() => updateStake(amount - 0.35)} aria-label="Decrease stake"><Minus /></Button>
          <input aria-label="Stake" value={amount.toFixed(2)} onChange={(event) => updateStake(Number(event.target.value) || 0.35)} className="min-w-0 bg-transparent text-center font-mono text-lg outline-none" />
          <Button type="button" variant="ghost" size="icon" className="h-full w-full rounded-none border-l border-chart-grid-strong text-chart-ink hover:bg-chart-grid/70" onClick={() => updateStake(amount + 0.35)} aria-label="Increase stake"><Plus /></Button>
        </div>

        <span className="mb-1.5 text-[11px] font-medium uppercase text-chart-muted">Duration</span>
        <div className="grid grid-cols-4 gap-1">
          {DURATIONS.map((duration) => {
            const selected = config.durationTicks === duration.value && config.durationUnit === duration.unit;
            return <Button key={duration.label} type="button" variant="ghost" size="sm" onClick={() => setConfig({ durationTicks: duration.value, durationUnit: duration.unit })} className={cn("h-8 rounded-[3px] bg-chart-control px-1 text-[11px] text-chart-muted hover:bg-chart-grid-strong hover:text-chart-ink", selected && "bg-chart-accent text-primary-foreground hover:bg-chart-accent hover:text-primary-foreground")}>{duration.label}</Button>;
          })}
        </div>
        <Button type="button" variant="ghost" className="mt-2 h-8 w-full rounded-[3px] bg-chart-control text-[11px] text-chart-muted hover:bg-chart-grid-strong hover:text-chart-ink">Custom</Button>

        <div className="mt-6 grid grid-cols-2 gap-2">
          <Button type="button" onClick={() => bulkTrade("CALL", 1)} className="h-[70px] flex-col gap-1 rounded-lg bg-chart-buy text-primary-foreground shadow-lg hover:bg-chart-buy/90">
            <span className="flex items-center gap-2 text-sm font-bold"><ArrowUpRight /> Buy</span>
            <span className="font-mono text-[10px] opacity-80">{latest ?? "—"}</span>
          </Button>
          <Button type="button" onClick={() => bulkTrade("PUT", 1)} className="h-[70px] flex-col gap-1 rounded-lg bg-chart-sell text-primary-foreground shadow-lg hover:bg-chart-sell/90">
            <span className="flex items-center gap-2 text-sm font-bold"><ArrowDownRight /> Sell</span>
            <span className="font-mono text-[10px] opacity-80">{latest ?? "—"}</span>
          </Button>
        </div>

        <div className="mt-auto grid grid-cols-2 gap-1.5 pt-5">
          <Button type="button" variant="outline" className="h-9 rounded-full border-chart-accent/35 bg-chart-surface text-[10px] font-bold uppercase text-chart-accent hover:bg-chart-grid/50"><Bot /> Auto Trader</Button>
          <Button type="button" variant="outline" className="h-9 rounded-full border-chart-accent/35 bg-chart-surface text-[10px] font-bold uppercase text-chart-accent hover:bg-chart-grid/50"><Copy /> Copy Trades</Button>
        </div>
      </div>
    </aside>
  );
}