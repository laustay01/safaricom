
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NumberInput } from "@/components/trading/NumberInput";
import {
  LineChart,
  BarChart3,
  Bot,
  LayoutDashboard,
  Layers,
  Boxes,
  Calculator,
  Copy,
  TrendingUp,
  Rocket,
  ShieldCheck,
  Zap,
  Gift,
  Gauge,
  Radar,
  Sparkles,
  Puzzle,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Toaster } from "@/components/ui/sonner";
import { DerivProvider, useDeriv } from "@/lib/deriv/DerivProvider";
import type { MarketMode } from "@/lib/deriv/types";
import { AccountBar } from "@/components/trading/AccountBar";
import { AppLoader } from "@/components/trading/AppLoader";
import { SymbolDropdown } from "@/components/trading/SymbolDropdown";
import { MarketModeSelector } from "@/components/trading/MarketModeSelector";
import { AccuSettings } from "@/components/trading/AccuSettings";
import { GlobalBotControls } from "@/components/trading/GlobalBotControls";
import { TickChart } from "@/components/trading/TickChart";
import { RiseFallGauge } from "@/components/trading/RiseFallGauge";
import { DigitAnalysis } from "@/components/trading/DigitAnalysis";
import { BotPanel } from "@/components/trading/BotPanel";
import { VisualBotBuilder } from "@/components/trading/VisualBotBuilder";
import { FreeBots } from "@/components/trading/FreeBots";
import { Over0Bot } from "@/components/trading/Over0Bot";
import { OverDigitBot } from "@/components/trading/OverDigitBot";
import { DiffersBot } from "@/components/trading/DiffersBot";
import { SpeedBot } from "@/components/trading/SpeedBot";
import { AutoSignalPanel } from "@/components/trading/AutoSignalPanel";
import { AutoTraderPanel } from "@/components/trading/AutoTraderPanel";
import { BotLimitsProvider, BotLimitsCard } from "@/lib/deriv/BotLimits";
import { BulkTrader } from "@/components/trading/BulkTrader";
import { AskAiTrade } from "@/components/trading/AskAiTrade";
import { RunPanel } from "@/components/trading/RunPanel";
import { CopyTrading } from "@/components/trading/CopyTrading";
import { AviatorGame } from "@/components/trading/AviatorGame";
import { AccumulatorSignals } from "@/components/trading/AccumulatorSignals";
import { FloatingAiScanner } from "@/components/trading/FloatingAiScanner";
import { RiskCalculator } from "@/components/trading/RiskCalculator";
import { QuantumSignalAnalyzer } from "@/components/trading/QuantumSignalAnalyzer";
import { DTraderPanel } from "@/components/trading/DTraderPanel";
import { DerivBotPanel } from "@/components/trading/DerivBotPanel";
import { WelcomeDialog } from "@/components/trading/WelcomeDialog";
import { Landing } from "@/components/trading/Landing";
import { InstallAppPrompt } from "@/components/trading/InstallAppPrompt";
import { ClientReporter } from "@/components/trading/ClientReporter";
import { LiveAutoTrader } from "@/components/trading/LiveAutoTrader";
import { ReferenceTradeSidebar } from "@/components/trading/ReferenceTradeSidebar";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "elitetrader Pro — Home of Automation | Deriv Auto Trading Bot" },
      {
        name: "description",
        content:
          "elitetrader Pro is the home of automation — it reads live tick pressure across all Deriv volatility markets and auto-trades Rise/Fall and Over/Under in the dominant direction with full risk controls.",
      },
      { property: "og:title", content: "elitetrader Pro — Home of Automation" },
      { property: "og:type", content: "website" },
      {
        property: "og:description",
        content:
          "elitetrader Pro — home of automation. Detect the dominating direction across all Deriv markets and auto-trade Rise/Fall and Over/Under with stop loss and take profit.",
      },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Index,
});

function Index() {
  return (
    <DerivProvider>
      <AppLoader />
      <BotLimitsProvider>
        <Gate />
      </BotLimitsProvider>
      <ClientReporter />
      <LiveAutoTrader />
      <Toaster position="top-center" duration={1000} />
      <InstallAppPrompt />
    </DerivProvider>
  );
}

function Gate() {
  const { status, account } = useDeriv();
  const [mode, setMode] = useState<"choose" | "manual" | "auto">("choose");
  const [autoFamily, setAutoFamily] = useState<"auto" | MarketMode>("auto");

  // Keep the dashboard mounted while switching accounts.
  if (status !== "connected" && !account) return <Landing />;

  if (mode === "choose")
    return (
      <>
        <ModeChooser onPick={setMode} onSetFamily={setAutoFamily} />
        <WelcomeDialog />
      </>
    );

  if (mode === "auto")
    return (
      <>
        <div className="min-h-screen bg-background">
          <AccountBar />
          <main className="mx-auto w-full max-w-lg p-3">
            <AutoTraderPanel
              defaultFamily={autoFamily}
              onExit={() => setMode("manual")}
            />
          </main>
        </div>
        <RunPanel />
      </>
    );

  return (
    <>
      <Dashboard />
      <RunPanel />
      <FloatingAiScanner />
    </>
  );
}

export const AUTO_TARGET_KEY = "auto_trader_target";
export const AUTO_FAMILY_KEY = "auto_trader_family";

const MARKET_OPTIONS: {
  key: "auto" | MarketMode;
  label: string;
  desc: string;
}[] = [
  { key: "auto", label: "Auto (least risky)", desc: "Picks the best market from live ticks" },
  { key: "overunder", label: "Over / Under", desc: "Digit barrier above or below" },
  { key: "matchesdiffers", label: "Matches / Differs", desc: "Last digit differs from a target" },
  { key: "evenodd", label: "Even / Odd", desc: "Last digit even or odd" },
  { key: "risefall", label: "Rise / Fall", desc: "Next tick higher or lower" },
];

function ModeChooser({
  onPick,
  onSetFamily,
}: {
  onPick: (m: "manual" | "auto") => void;
  onSetFamily: (f: "auto" | MarketMode) => void;
}) {
  const [marketOpen, setMarketOpen] = useState(false);
  const [askTarget, setAskTarget] = useState(false);

  const [selectedFamily, setSelectedFamily] = useState<"auto" | MarketMode>(() => {
    if (typeof window === "undefined") return "auto";
    const v = localStorage.getItem(AUTO_FAMILY_KEY);
    return MARKET_OPTIONS.some((m) => m.key === v)
      ? (v as "auto" | MarketMode)
      : "auto";
  });

  const [target, setTarget] = useState<number>(() => {
    if (typeof window === "undefined") return 50;
    const v = Number(localStorage.getItem(AUTO_TARGET_KEY));
    return Number.isFinite(v) && v > 0 ? v : 50;
  });

  const openMarketPicker = () => setMarketOpen(true);

  const selectFamily = (key: "auto" | MarketMode) => {
    setSelectedFamily(key);
    localStorage.setItem(AUTO_FAMILY_KEY, key);
    setMarketOpen(false);
    setAskTarget(true);
  };

  const confirmTarget = () => {
    const v = Math.max(0, Number(target));
    localStorage.setItem(AUTO_TARGET_KEY, String(v));
    setAskTarget(false);
    onSetFamily(selectedFamily);
    onPick("auto");
  };

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <AccountBar />

      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-3 p-4">
        <div className="text-center">
          <h1 className="text-xl font-bold text-foreground">
            How do you want to trade?
          </h1>
          <p className="mt-1 text-xs text-muted-foreground">
            Pick manual for the full toolkit, or let Auto Trader take over
            instantly.
          </p>
        </div>

        <button
          onClick={openMarketPicker}
          className="group relative overflow-hidden rounded-xl border-2 border-primary/60 bg-card p-4 text-left transition-all hover:border-primary hover:bg-primary/10"
          style={{
            boxShadow:
              "0 0 28px -12px color-mix(in oklab, var(--primary) 55%, transparent)",
          }}
        >
          <div
            className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full opacity-20 blur-2xl transition-opacity group-hover:opacity-40"
            style={{ background: "var(--primary)" }}
          />

          <span className="relative flex items-center gap-2 text-sm font-bold text-foreground">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/15 text-primary">
              <Rocket className="h-4 w-4" />
            </span>
            Auto Trader
          </span>

          <span className="relative mt-1 block text-xs text-muted-foreground">
            Trades the least-risky market instantly using 5% of your balance
            per trade (minimum 0.35).
          </span>
        </button>

        <button
          onClick={() => onPick("manual")}
          className="group relative overflow-hidden rounded-xl border border-border bg-card p-4 text-left transition-colors hover:bg-accent"
        >
          <span className="relative flex items-center gap-2 text-sm font-bold text-foreground">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-info/15 text-info">
              <LayoutDashboard className="h-4 w-4" />
            </span>
            Manual trading
          </span>

          <span className="relative mt-1 block text-xs text-muted-foreground">
            Full dashboard: bots, analysis, bulk trader and everything else.
          </span>
        </button>
      </main>

      <Dialog open={marketOpen} onOpenChange={setMarketOpen}>
        <DialogContent className="max-w-[320px] p-4">
          <DialogHeader>
            <DialogTitle className="text-sm font-black">
              Select market to trade
            </DialogTitle>
          </DialogHeader>

          <div className="flex flex-col gap-2">
            {MARKET_OPTIONS.map(({ key, label, desc }) => (
              <button
                key={key}
                type="button"
                onClick={() => selectFamily(key)}
                className={cn(
                  "rounded-xl border p-3 text-left transition-all",
                  selectedFamily === key
                    ? "border-primary bg-primary/10"
                    : "border-border bg-card hover:bg-accent"
                )}
              >
                <span className="block text-xs font-black text-foreground">
                  {label}
                </span>
                <span className="block text-[10px] font-bold text-muted-foreground">
                  {desc}
                </span>
              </button>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={askTarget} onOpenChange={setAskTarget}>
        <DialogContent className="max-w-[300px] p-4">
          <DialogHeader>
            <DialogTitle className="text-sm font-black">
              Set your target profit
            </DialogTitle>
          </DialogHeader>

          <NumberInput
            value={target}
            onChange={setTarget}
            min={0}
            step={1}
            className="h-9 text-sm font-black"
          />

          <p className="text-[10px] font-bold text-muted-foreground">
            Auto Trader stops the moment profit reaches this amount. Set 0 to
            run without a target.
          </p>

          <Button
            onClick={confirmTarget}
            className="h-9 w-full gap-2 font-black"
          >
            <Rocket className="h-4 w-4" /> Start Auto Trader
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Dashboard() {
  const { config } = useDeriv();

  const tabTone = (id: string): { from: string; to: string } => {
    const map: Record<string, { from: string; to: string }> = {
      dashboard: { from: "oklch(0.65 0.22 284)", to: "oklch(0.76 0.15 218)" },
      "bot-builder": { from: "oklch(0.68 0.22 284)", to: "oklch(0.60 0.22 300)" },
      "deriv-bot": { from: "oklch(0.65 0.22 24)", to: "oklch(0.68 0.22 284)" },
      charts: { from: "oklch(0.76 0.15 218)", to: "oklch(0.68 0.18 246)" },
      "bulk-trader": { from: "oklch(0.80 0.17 83)", to: "oklch(0.69 0.19 62)" },
      "trading-bots": { from: "oklch(0.73 0.18 162)", to: "oklch(0.66 0.17 188)" },
      "free-bots": { from: "oklch(0.73 0.18 162)", to: "oklch(0.76 0.15 218)" },
      "differs-bot": { from: "oklch(0.65 0.22 24)", to: "oklch(0.67 0.21 350)" },
      "speed-bot": { from: "oklch(0.76 0.15 218)", to: "oklch(0.65 0.22 284)" },
      "auto-signal": { from: "oklch(0.73 0.18 162)", to: "oklch(0.76 0.15 218)" },
      "ask-ai": { from: "oklch(0.65 0.22 284)", to: "oklch(0.76 0.15 218)" },
      analysis: { from: "oklch(0.76 0.15 218)", to: "oklch(0.65 0.22 284)" },
      risk: { from: "oklch(0.80 0.17 83)", to: "oklch(0.65 0.22 24)" },
      quantum: { from: "oklch(0.68 0.22 284)", to: "oklch(0.76 0.15 218)" },
      copy: { from: "oklch(0.73 0.18 162)", to: "oklch(0.76 0.15 218)" },
      aviator: { from: "oklch(0.65 0.22 24)", to: "oklch(0.80 0.17 83)" },
      dtrader: { from: "oklch(0.73 0.18 162)", to: "oklch(0.65 0.22 284)" },
    };

    return map[id] ?? {
      from: "oklch(0.65 0.22 284)",
      to: "oklch(0.76 0.15 218)",
    };
  };

  const digitMode =
    config.marketMode === "overunder" ||
    config.marketMode === "matchesdiffers" ||
    config.marketMode === "evenodd";

  const tabs = [
    { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
    { id: "bot-builder", label: "Bot Builder", icon: Bot },
    { id: "deriv-bot", label: "Deriv Bot", icon: Puzzle },
    { id: "charts", label: "Charts", icon: LineChart },
    { id: "bulk-trader", label: "Bulk Trader", icon: Layers },
    { id: "trading-bots", label: "Trading Bots", icon: Boxes },
    { id: "free-bots", label: "Free Bots", icon: Gift },
    { id: "differs-bot", label: "Differs AI", icon: ShieldCheck },
    { id: "speed-bot", label: "SpeedBot", icon: Gauge },
    { id: "auto-signal", label: "Auto Signal", icon: Radar },
    { id: "ask-ai", label: "Ask AI to Trade", icon: Sparkles },
    { id: "analysis", label: "Analysis Tool", icon: BarChart3 },
    { id: "risk", label: "Risk Calculator", icon: Calculator },
    { id: "quantum", label: "Quantum Analyzer", icon: Zap },
    { id: "copy", label: "Copy Trading", icon: Copy },
    { id: "aviator", label: "Aviator", icon: Rocket },
    { id: "dtrader", label: "DTrader", icon: TrendingUp },
  ] as const;

  type TabId = (typeof tabs)[number]["id"];
  const [activeTab, setActiveTab] = useState<TabId>("dashboard");

  return (
    <div
      className="flex min-h-screen max-w-full flex-col overflow-x-clip bg-black"
      style={{
        backgroundImage: "none",
        backgroundColor: "#000000",
      }}
    >
      <AccountBar />

      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col gap-2 p-2 sm:gap-3 sm:p-3">
        <nav
          role="tablist"
          aria-label="Views"
          className="dashboard-tabs sticky top-1 z-20 flex gap-1 overflow-x-auto rounded-lg border border-violet-700 bg-black p-1.5 shadow-lg backdrop-blur-xl sm:gap-1.5"
        >
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            const tone = tabTone(tab.id);

            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  "dashboard-tab flex h-10 flex-1 min-w-fit items-center justify-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-2 text-xs font-semibold transition-all sm:text-sm",
                  isActive
                    ? "border-white bg-white text-black shadow-md"
                    : "border-violet-600 bg-[#51218A] text-white hover:border-violet-300 hover:bg-[#6D28D9] hover:text-white"
                )}
                style={
                  isActive
                    ? {
                        backgroundImage: "none",
                        backgroundColor: "#FFFFFF",
                        color: "#000000",
                        boxShadow: `0 4px 14px -8px ${tone.from}`,
                      }
                    : undefined
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <div
          className={cn(
            "grid grid-cols-1 gap-3",
            activeTab !== "quantum" &&
              activeTab !== "bot-builder" &&
              activeTab !== "deriv-bot" &&
              activeTab !== "auto-signal" &&
              activeTab !== "ask-ai" &&
              activeTab !== "charts" &&
              "lg:grid-cols-[minmax(0,1fr)_340px]"
          )}
        >
          <div className="flex min-w-0 flex-col gap-2 sm:gap-3">
            {activeTab === "dashboard" && (
              <>
                <GlobalBotControls />

                <div
                  className={
                    digitMode
                      ? "grid w-full max-w-sm grid-cols-2 gap-2"
                      : "flex w-full max-w-sm flex-col gap-2"
                  }
                >
                  <SymbolDropdown />
                  <MarketModeSelector />
                  <AccuSettings />
                </div>

                <div
                  className={
                    digitMode
                      ? "min-h-[560px] sm:min-h-[600px] lg:min-h-[calc(100vh-13rem)]"
                      : "h-[420px] lg:h-[calc(100vh-15rem)]"
                  }
                >
                  <TickChart />
                </div>

                <RiseFallGauge />
                <DigitAnalysis />
              </>
            )}

            {activeTab === "charts" && (
              <div className="overflow-hidden rounded-[28px] border border-chart-grid-strong bg-chart-surface shadow-2xl lg:flex lg:h-[calc(100vh-8rem)]">
                <div className="h-[620px] min-w-0 flex-1 lg:h-auto">
                  <TickChart forceCandles />
                </div>
                <ReferenceTradeSidebar />
              </div>
            )}

            {activeTab === "analysis" && (
              <>
                <div className="grid w-full max-w-sm grid-cols-2 gap-2">
                  <SymbolDropdown />
                  <MarketModeSelector />
                </div>
                <DigitAnalysis />
                <RiseFallGauge />
              </>
            )}

            {activeTab === "bot-builder" && <VisualBotBuilder />}

            {activeTab === "deriv-bot" && (
              <div className="h-[calc(100dvh-9rem)] min-h-[480px]">
                <DerivBotPanel />
              </div>
            )}

            {activeTab === "trading-bots" && (
              <>
                <GlobalBotControls />
                <BotLimitsCard />

                <div
                  className={
                    digitMode
                      ? "grid w-full max-w-sm grid-cols-2 gap-2"
                      : "flex w-full max-w-sm flex-col gap-2"
                  }
                >
                  <SymbolDropdown />
                  <MarketModeSelector />
                  <AccuSettings />
                </div>

                <Over0Bot />
                <OverDigitBot />
                <DigitAnalysis />
              </>
            )}

            {activeTab === "differs-bot" && (
              <>
                <div className="grid w-full max-w-sm grid-cols-2 gap-2">
                  <SymbolDropdown />
                  <MarketModeSelector />
                </div>
                <DiffersBot />
                <DigitAnalysis />
              </>
            )}

            {activeTab === "speed-bot" && (
              <>
                <GlobalBotControls />
                <BotLimitsCard />
                <SpeedBot />
                <DigitAnalysis />
              </>
            )}

            {activeTab === "free-bots" && (
              <FreeBots onLoaded={() => setActiveTab("bot-builder")} />
            )}

            {activeTab === "auto-signal" && (
              <>
                <div className="grid w-full max-w-sm grid-cols-2 gap-2">
                  <SymbolDropdown />
                  <MarketModeSelector />
                </div>
                <AutoSignalPanel />
              </>
            )}

            {activeTab === "ask-ai" && <AskAiTrade />}

            {activeTab === "bulk-trader" && <BulkTrader />}

            {activeTab === "dtrader" && (
              <div className="h-[calc(100vh-11rem)]">
                <DTraderPanel />
              </div>
            )}

            {activeTab === "risk" && <RiskCalculator />}

            {activeTab === "quantum" && <QuantumSignalAnalyzer />}

            <div hidden={activeTab !== "copy"}>
              <CopyTrading />
            </div>

            {activeTab === "aviator" && (
              <>
                <AviatorGame />
                <AccumulatorSignals />
              </>
            )}
          </div>

          {activeTab !== "quantum" &&
            activeTab !== "bot-builder" &&
            activeTab !== "deriv-bot" &&
            activeTab !== "auto-signal" &&
            activeTab !== "ask-ai" &&
            activeTab !== "bulk-trader" &&
            activeTab !== "charts" && (
              <div className="flex flex-col gap-3">
                <BotPanel />
              </div>
            )}
        </div>
      </main>
    </div>
  );
}
