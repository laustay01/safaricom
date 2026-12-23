import { useEffect, useMemo, useRef, useState } from "react";
import * as Blockly from "blockly";
import {
  Play,
  Square,
  Pause,
  Hammer,
  RefreshCw,
  Undo2,
  Redo2,
  ZoomIn,
  ZoomOut,
  Maximize2,
  Save,
  FolderOpen,
  ChevronUp,
  ChevronDown,
  Terminal,
  ListChecks,
  BarChart3,
  Layers,
  Rocket,
  Info,
  Search,
  PanelRight,

} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import type { MarketMode, TradeDirection } from "@/lib/deriv/types";
import { toast } from "sonner";

/**
 * Visual Bot Builder — Blockly-based workspace inspired by professional
 * block automation platforms. Contains a floating left toolbar, a Blockly
 * canvas with custom Deriv-flavored blocks, a bottom run bar wired to the
 * DerivProvider, and an expandable console drawer.
 */

type ConsoleTab = "summary" | "transactions" | "journal";

interface LogLine {
  ts: number;
  level: "info" | "warn" | "error" | "success";
  msg: string;
}

const CONTRACT_OPTIONS: Array<[string, string]> = [
  ["Rise", "CALL"],
  ["Fall", "PUT"],
  ["Digit Over", "DIGITOVER"],
  ["Digit Under", "DIGITUNDER"],
  ["Digit Even", "DIGITEVEN"],
  ["Digit Odd", "DIGITODD"],
  ["Digit Matches", "DIGITMATCH"],
  ["Digit Differs", "DIGITDIFF"],
];

function contractToMode(t: string): MarketMode {
  if (t === "CALL" || t === "PUT") return "risefall";
  if (t === "DIGITOVER" || t === "DIGITUNDER") return "overunder";
  if (t === "DIGITEVEN" || t === "DIGITODD") return "evenodd";
  if (t === "DIGITMATCH" || t === "DIGITDIFF") return "matchesdiffers";
  return "risefall";
}

/**
 * Human-readable trade label for the Trades tab. Users asked to strip the
 * raw CALL/PUT tokens and instead show the digit / market being traded.
 */
function formatTradeLabel(direction: string, barrier?: number): string {
  switch (direction) {
    case "CALL":
      return "Rise";
    case "PUT":
      return "Fall";
    case "DIGITOVER":
      return `Over ${barrier ?? ""}`.trim();
    case "DIGITUNDER":
      return `Under ${barrier ?? ""}`.trim();
    case "DIGITEVEN":
      return "Even";
    case "DIGITODD":
      return "Odd";
    case "DIGITMATCH":
      return `Matches ${barrier ?? ""}`.trim();
    case "DIGITDIFF":
      return `Differs ${barrier ?? ""}`.trim();
    case "ACCU":
      return "Accumulator";
    default:
      return direction;
  }
}

// ── Blockly theme — mirrors Deriv Bot Builder (navy blocks, light canvas)
const DERIV_NAVY = "#17455e";
const nebulaTheme = Blockly.Theme.defineTheme("derivlike", {
  name: "derivlike",
  base: Blockly.Themes.Zelos ?? Blockly.Themes.Classic,
  componentStyles: {
    workspaceBackgroundColour: "#ffffff",
    toolboxBackgroundColour: "#ffffff",
    toolboxForegroundColour: "#101a29",
    flyoutBackgroundColour: "#f7f8fa",
    flyoutForegroundColour: "#101a29",
    flyoutOpacity: 1,
    scrollbarColour: "#d6dbe4",
    insertionMarkerColour: "#ff444f",
    insertionMarkerOpacity: 0.35,
    markerColour: "#ff444f",
    cursorColour: "#ff444f",
  },
  fontStyle: { family: "'IBM Plex Sans', system-ui, sans-serif", weight: "normal", size: 11 },
  blockStyles: {
    trade_style: { colourPrimary: DERIV_NAVY, colourSecondary: "#e8eaee", colourTertiary: "#0f3448" },
    purchase_style: { colourPrimary: DERIV_NAVY, colourSecondary: "#e8eaee", colourTertiary: "#0f3448" },
    sell_style: { colourPrimary: DERIV_NAVY, colourSecondary: "#e8eaee", colourTertiary: "#0f3448" },
    restart_style: { colourPrimary: DERIV_NAVY, colourSecondary: "#e8eaee", colourTertiary: "#0f3448" },
    risk_style: { colourPrimary: DERIV_NAVY, colourSecondary: "#e8eaee", colourTertiary: "#0f3448" },
  },
});


// ── Register custom blocks (idempotent) ──────────────────────────────
let BLOCKS_REGISTERED = false;
function registerBlocks(symbols: Array<[string, string]>) {
  if (BLOCKS_REGISTERED) return;
  BLOCKS_REGISTERED = true;

  Blockly.Blocks["trade_parameters"] = {
    init() {
      this.appendDummyInput().appendField("1. Trade parameters");
      this.appendDummyInput()
        .appendField("Market")
        .appendField(
          new Blockly.FieldDropdown(symbols.length ? symbols : [["Volatility 100", "R_100"]]),
          "SYMBOL",
        );
      this.appendDummyInput()
        .appendField("Contract")
        .appendField(new Blockly.FieldDropdown(CONTRACT_OPTIONS), "CONTRACT");
      this.appendDummyInput()
        .appendField("Digit / Barrier")
        .appendField(new Blockly.FieldNumber(5, 0, 9, 1), "BARRIER");
      this.appendDummyInput()
        .appendField("Duration (ticks)")
        .appendField(new Blockly.FieldNumber(1, 1, 10, 1), "DURATION");
      this.appendDummyInput()
        .appendField("Stake ($)")
        .appendField(new Blockly.FieldNumber(1, 0.35, 100000, 0.01), "STAKE");
      this.appendDummyInput()
        .appendField("Martingale")
        .appendField(new Blockly.FieldNumber(2, 1, 10, 0.1), "MULT");
      this.setStyle("trade_style");
      this.setTooltip("Root trade configuration — feeds the execution engine.");
      this.setDeletable(false);
      this.setNextStatement(true, null);
    },
  };

  Blockly.Blocks["purchase_when"] = {
    init() {
      this.appendDummyInput().appendField("2. Purchase conditions");
      this.appendDummyInput().appendField(
        new Blockly.FieldDropdown([
          ["dominant match", "DOMINANT"],
          ["every tick", "EVERY"],
          ["after N losses", "AFTER_LOSS"],
        ]),
        "TRIGGER",
      );
      this.setStyle("purchase_style");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
    },
  };

  Blockly.Blocks["sell_when"] = {
    init() {
      this.appendDummyInput().appendField("3. Sell conditions");
      this.appendDummyInput()
        .appendField(
          new Blockly.FieldDropdown([
            ["profit ≥", "TP"],
            ["loss ≥", "SL"],
            ["contract expires", "EXPIRY"],
          ]),
          "MODE",
        )
        .appendField(new Blockly.FieldNumber(2, 0, 100000, 0.5), "VALUE");
      this.setStyle("sell_style");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
    },
  };

  Blockly.Blocks["restart_on"] = {
    init() {
      this.appendDummyInput().appendField("4. Restart trading conditions");
      this.appendDummyInput().appendField(
        new Blockly.FieldDropdown([
          ["Win — reset stake", "WIN"],
          ["Loss — martingale", "LOSS"],
          ["Error — retry", "ERROR"],
        ]),
        "EVENT",
      );
      this.setStyle("restart_style");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
    },
  };

  Blockly.Blocks["risk_limits"] = {
    init() {
      this.appendDummyInput().appendField("5. Risk limits");
      this.appendDummyInput()
        .appendField("Stop Loss ($)")
        .appendField(new Blockly.FieldNumber(50, 0, 1e6, 1), "SL");
      this.appendDummyInput()
        .appendField("Take Profit ($)")
        .appendField(new Blockly.FieldNumber(100, 0, 1e6, 1), "TP");
      this.appendDummyInput()
        .appendField("Max Stake ($)")
        .appendField(new Blockly.FieldNumber(40, 0, 1e6, 1), "MAX");
      this.setStyle("risk_style");
      this.setPreviousStatement(true, null);
      this.setNextStatement(true, null);
    },
  };
}

/**
 * Deriv-style "Blocks menu": flat sections at the top, collapsible
 * Analysis / Utility groups at the bottom. Clicking an item drops that
 * block onto the canvas (the Deriv flyout equivalent).
 */
interface MenuItem {
  label: string;
  type: string;
}
interface MenuGroup {
  label: string;
  collapsible?: boolean;
  items: MenuItem[];
}

const BLOCKS_MENU: MenuGroup[] = [
  { label: "Trade parameters", items: [{ label: "Trade parameters", type: "trade_parameters" }] },
  { label: "Purchase conditions", items: [{ label: "Purchase contract", type: "purchase_when" }] },
  { label: "Sell conditions (optional)", items: [{ label: "Sell contract", type: "sell_when" }] },
  {
    label: "Restart trading conditions",
    items: [{ label: "Trade again", type: "restart_on" }],
  },
  {
    label: "Analysis",
    collapsible: true,
    items: [{ label: "Risk limits", type: "risk_limits" }],
  },
  {
    label: "Utility",
    collapsible: true,
    items: [
      { label: "Risk limits", type: "risk_limits" },
      { label: "Purchase contract", type: "purchase_when" },
    ],
  },
];


// Read compile config from Blockly workspace.
interface CompiledStrategy {
  symbol: string;
  contract: TradeDirection;
  barrier: number;
  duration: number;
  stake: number;
  mult: number;
  sl?: number;
  tp?: number;
  maxStake?: number;
}

function compileWorkspace(ws: Blockly.WorkspaceSvg): CompiledStrategy | null {
  const trade = ws.getBlocksByType("trade_parameters", false)[0];
  if (!trade) return null;
  const risk = ws.getBlocksByType("risk_limits", false)[0];
  return {
    symbol: String(trade.getFieldValue("SYMBOL")),
    contract: String(trade.getFieldValue("CONTRACT")) as TradeDirection,
    barrier: Number(trade.getFieldValue("BARRIER")),
    duration: Number(trade.getFieldValue("DURATION")),
    stake: Number(trade.getFieldValue("STAKE")),
    mult: Number(trade.getFieldValue("MULT")),
    sl: risk ? Number(risk.getFieldValue("SL")) : undefined,
    tp: risk ? Number(risk.getFieldValue("TP")) : undefined,
    maxStake: risk ? Number(risk.getFieldValue("MAX")) : undefined,
  };
}

export function VisualBotBuilder() {
  const { symbols, setConfig, startBot, stopBot, pauseBot, resumeBot, botState, trades, status } =
    useDeriv();
  const wsHost = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<Blockly.WorkspaceSvg | null>(null);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<ConsoleTab>("summary");
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [compiled, setCompiled] = useState<CompiledStrategy | null>(null);
  const [menuOpen, setMenuOpen] = useState(true);
  const [menuSearch, setMenuSearch] = useState("");
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  const [panelOpen, setPanelOpen] = useState(false);


  const addLog = (level: LogLine["level"], msg: string) =>
    setLogs((l) => [{ ts: Date.now(), level, msg }, ...l].slice(0, 400));

  const symbolOptions = useMemo<Array<[string, string]>>(() => {
    return symbols
      .filter((s) => /^(R_|1HZ)/.test(s.symbol))
      .map((s) => [s.display_name, s.symbol]);
  }, [symbols]);

  // Initialize Blockly once symbols are ready
  useEffect(() => {
    if (!wsHost.current || wsRef.current) return;
    registerBlocks(symbolOptions);
    const ws = Blockly.inject(wsHost.current, {
      // Deriv renders its own "Blocks menu" sidebar, so the built-in
      // category toolbox is disabled and replaced by our sidebar below.
      theme: nebulaTheme,
      grid: { spacing: 24, length: 3, colour: "#eef1f5", snap: true },
      zoom: {
        controls: true,
        wheel: true,
        startScale: 1.0,
        maxScale: 2.0,
        minScale: 0.3,
        scaleSpeed: 1.2,
        pinch: true,
      },
      trashcan: true,
      renderer: "zelos",
      move: { scrollbars: true, drag: true, wheel: false },

    });
    wsRef.current = ws;

    // Seed workspace with a Trade Parameters block
    const seed = ws.newBlock("trade_parameters");
    seed.initSvg();
    seed.render();
    seed.moveBy(120, 60);

    const risk = ws.newBlock("risk_limits");
    risk.initSvg();
    risk.render();
    risk.moveBy(120, 340);

    addLog("info", "Visual workspace ready. Drag blocks to design your strategy.");

    const resize = () => Blockly.svgResize(ws);
    window.addEventListener("resize", resize);

    // ── Listen for external strategy loads (AI Scanner / Quantum) ──────
    const onLoad = (e: Event) => {
      const ce = e as CustomEvent<{
        symbol: string;
        contract: TradeDirection;
        barrier: number;
        stake: number;
        duration?: number;
        autoRun?: boolean;
      }>;
      const d = ce.detail;
      if (!d || !wsRef.current) return;
      const trade = wsRef.current.getBlocksByType("trade_parameters", false)[0];
      if (!trade) return;
      try {
        trade.setFieldValue(d.symbol, "SYMBOL");
      } catch {
        /* symbol not in dropdown — ignore */
      }
      trade.setFieldValue(d.contract, "CONTRACT");
      trade.setFieldValue(String(d.barrier ?? 5), "BARRIER");
      trade.setFieldValue(String(d.duration ?? 1), "DURATION");
      trade.setFieldValue(String(Math.max(0.35, d.stake ?? 1)), "STAKE");
      addLog(
        "success",
        `AI loaded strategy → ${d.contract} on ${d.symbol} · $${d.stake}${d.autoRun ? " (auto-run)" : ""}`,
      );
      setTimeout(() => wsRef.current?.zoomToFit(), 30);
      if (d.autoRun) setTimeout(() => doRunRef.current?.(), 60);
    };
    window.addEventListener("load-strategy-to-builder", onLoad as EventListener);
    // A Free Bot picked before this tab mounted leaves its setup pending.
    const w = window as unknown as { __pendingBuilderStrategy?: unknown };
    if (w.__pendingBuilderStrategy) {
      const detail = w.__pendingBuilderStrategy;
      w.__pendingBuilderStrategy = undefined;
      setTimeout(() => onLoad(new CustomEvent("load-strategy-to-builder", { detail })), 0);
    }

    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("load-strategy-to-builder", onLoad as EventListener);
      ws.dispose();
      wsRef.current = null;
      BLOCKS_REGISTERED = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolOptions.length]);

  // Keep a ref to the latest run handler so the event listener (registered
  // once on mount) can trigger auto-run without stale closures.
  const doRunRef = useRef<(() => void) | null>(null);

  // Toolbar handlers
  const doZoom = (dir: 1 | -1) => wsRef.current?.zoomCenter(dir);
  const doFit = () => wsRef.current?.zoomToFit();
  const doUndo = () => wsRef.current?.undo(false);
  const doRedo = () => wsRef.current?.undo(true);
  const doClear = () => {
    if (!wsRef.current) return;
    if (confirm("Clear the entire workspace?")) {
      wsRef.current.clear();
      addLog("warn", "Workspace cleared.");
    }
  };
  const doSave = () => {
    if (!wsRef.current) return;
    const state = Blockly.serialization.workspaces.save(wsRef.current);
    localStorage.setItem("visual-bot-workspace", JSON.stringify(state));
    toast.success("Workspace saved locally");
    addLog("success", "Workspace saved to local storage.");
  };
  const doLoad = () => {
    if (!wsRef.current) return;
    const raw = localStorage.getItem("visual-bot-workspace");
    if (!raw) return toast.error("No saved workspace");
    try {
      Blockly.serialization.workspaces.load(JSON.parse(raw), wsRef.current);
      // Auto-zoom-to-fit so the entire loaded strategy is visible at once,
      // mirroring Deriv Bot's behaviour.
      setTimeout(() => wsRef.current?.zoomToFit(), 50);
      toast.success("Workspace loaded");
      addLog("success", "Workspace loaded from local storage.");
    } catch {
      toast.error("Failed to load workspace");
    }
  };

  const doCompile = () => {
    if (!wsRef.current) return null;
    const c = compileWorkspace(wsRef.current);
    if (!c) {
      toast.error("Add a Trade Parameters block first");
      addLog("error", "Compile failed: missing Trade Parameters block.");
      return null;
    }
    setCompiled(c);
    addLog(
      "success",
      `Compiled → ${c.contract} on ${c.symbol} · stake $${c.stake} · ×${c.mult} · ${c.duration}t`,
    );
    return c;
  };

  const doRun = () => {
    const c = doCompile();
    if (!c) return;
    if (status !== "connected") {
      toast.error("Not connected — log in first");
      addLog("error", "Cannot run: socket not connected.");
      return;
    }
    setConfig({
      stake: c.stake,
      durationTicks: c.duration,
      durationUnit: "t",
      multiplier: c.mult,
      useMartingale: c.mult > 1,
      marketMode: contractToMode(c.contract),
      overBarrier: c.contract === "DIGITOVER" ? c.barrier : undefined as any,
      underBarrier: c.contract === "DIGITUNDER" ? c.barrier : undefined as any,
      matchDigit:
        c.contract === "DIGITMATCH" || c.contract === "DIGITDIFF" ? c.barrier : undefined as any,
      stopLoss: c.sl ?? 50,
      takeProfit: c.tp ?? 100,
      maxStake: c.maxStake ?? 40,
    });
    startBot();
    addLog("info", "Bot started via Visual Builder.");
  };
  // Expose the latest doRun to the mount-time event listener.
  doRunRef.current = doRun;

  const doStop = () => {
    stopBot();
    addLog("warn", "Bot stopped.");
  };
  const doPause = () => {
    if (botState === "paused") {
      resumeBot();
      addLog("info", "Bot resumed.");
    } else {
      pauseBot();
      addLog("info", "Bot paused.");
    }
  };

  // Update log line when a settlement flips (tail latest trades)
  useEffect(() => {
    const latest = trades[0];
    if (!latest || latest.status === "open") return;
    addLog(
      latest.status === "won" ? "success" : "error",
      `${latest.direction} · ${latest.symbol} · ${latest.status === "won" ? "+" : ""}${latest.profit.toFixed(2)}`,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trades[0]?.id, trades[0]?.status]);

  const runtimeStats = useMemo(() => {
    const closed = trades.filter((t) => t.status !== "open");
    const wins = closed.filter((t) => t.status === "won").length;
    const losses = closed.filter((t) => t.status === "lost").length;
    const pnl = closed.reduce((a, t) => a + (Number(t.profit) || 0), 0);
    return { total: closed.length, wins, losses, pnl };
  }, [trades]);

  const addBlock = (type: string) => {
    const ws = wsRef.current;
    if (!ws) return;
    const b = ws.newBlock(type);
    b.initSvg();
    b.render();
    const metrics = ws.getMetricsManager().getViewMetrics(true);
    b.moveBy(metrics.left + 60, metrics.top + 60);
    ws.centerOnBlock(b.id);
    addLog("info", `Added block: ${type.replace(/_/g, " ")}`);
  };

  const quickStrategy = () => {
    if (!wsRef.current) return;
    wsRef.current.clear();
    const seed = wsRef.current.newBlock("trade_parameters");
    seed.initSvg(); seed.render(); seed.moveBy(40, 40);
    const p = wsRef.current.newBlock("purchase_when");
    p.initSvg(); p.render(); p.moveBy(40, 420);
    const s = wsRef.current.newBlock("sell_when");
    s.initSvg(); s.render(); s.moveBy(520, 40);
    const r = wsRef.current.newBlock("restart_on");
    r.initSvg(); r.render(); r.moveBy(520, 220);
    setTimeout(() => wsRef.current?.zoomToFit(), 30);
    addLog("info", "Quick strategy scaffolded.");
  };

  const visibleMenu = useMemo(() => {
    const q = menuSearch.trim().toLowerCase();
    if (!q) return BLOCKS_MENU;
    return BLOCKS_MENU.map((g) => ({
      ...g,
      collapsible: false,
      items: g.items.filter(
        (i) => i.label.toLowerCase().includes(q) || g.label.toLowerCase().includes(q),
      ),
    })).filter((g) => g.items.length > 0);
  }, [menuSearch]);

  return (
    <div className="relative flex h-[calc(100vh-11rem)] min-h-[640px] w-full overflow-hidden rounded-lg border border-[#e2e2e5] bg-white">
      {/* ── Left rail: Quick strategy + Blocks menu (Deriv DBot layout) ── */}
      <aside className="hidden w-[236px] shrink-0 flex-col bg-white md:flex">
        <div className="px-4 pt-[18px]">
          <button
            onClick={quickStrategy}
            className="h-11 w-full rounded-[4px] bg-[#ff444e] text-[15px] font-semibold text-white transition-colors hover:bg-[#e63640]"
          >
            Quick strategy
          </button>
        </div>

        <button
          onClick={() => setMenuOpen((v) => !v)}
          className="mx-4 mt-3 flex h-[50px] items-center justify-between rounded-[4px] bg-[#f2f2f4] px-4 text-left transition-colors hover:bg-[#e7e7ea]"
        >
          <span className="text-[15px] font-semibold text-[#333]">Blocks menu</span>
          {menuOpen ? (
            <ChevronUp className="h-3.5 w-3.5 text-[#666]" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 text-[#666]" />
          )}
        </button>


        {menuOpen && (
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div className="p-3">
              <div className="flex items-center gap-2 rounded-lg border border-[#d6dbe4] px-3 py-2">
                <Search className="h-4 w-4 text-[#8a95a1]" />
                <input
                  value={menuSearch}
                  onChange={(e) => setMenuSearch(e.target.value)}
                  placeholder="Search"
                  className="w-full bg-transparent text-sm text-[#101a29] outline-none placeholder:text-[#8a95a1]"
                />
              </div>
            </div>
            {visibleMenu.map((g) => {
              const collapsed = g.collapsible && !openGroups.includes(g.label);
              return (
                <div key={g.label} className="border-b border-[#e6e9ec]">
                  <button
                    onClick={() =>
                      g.collapsible
                        ? setOpenGroups((o) =>
                            o.includes(g.label) ? o.filter((x) => x !== g.label) : [...o, g.label],
                          )
                        : addBlock(g.items[0].type)
                    }
                    className="flex w-full items-center justify-between px-4 py-3.5 text-left text-[14px] font-bold text-[#101a29] hover:bg-[#f7f8fa]"
                  >
                    {g.label}
                    {g.collapsible &&
                      (collapsed ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronUp className="h-4 w-4" />
                      ))}
                  </button>
                  {g.collapsible && !collapsed && (
                    <div className="pb-2">
                      {g.items.map((i) => (
                        <button
                          key={i.label + i.type}
                          onClick={() => addBlock(i.type)}
                          className="block w-full px-6 py-2 text-left text-[13px] text-[#3a4a5c] hover:bg-[#f7f8fa]"
                        >
                          {i.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </aside>

      {/* ── Main column: top controls (toolbar + Run status), canvas ── */}
      <div className="flex min-w-0 flex-1 flex-col bg-[#f4f4f5] pr-0 md:pr-6">
        {/* Top controls row — Deriv layout: icon toolbar left, Run group right */}
        <div className="relative z-10 hidden flex-wrap items-center justify-between gap-3 pb-5 pt-[18px] md:flex">
          <div className="flex h-11 items-center gap-1 rounded-md border border-[#e2e2e5] bg-white px-2.5">
            <ToolBtn icon={RefreshCw} label="Refresh" onClick={doClear} />
            <ToolBtn icon={FolderOpen} label="Load XML" onClick={doLoad} />
            <ToolBtn icon={Save} label="Save XML" onClick={doSave} />
            <ToolBtn icon={ListChecks} label="Reorganize blocks" onClick={doFit} />
            <span className="mx-1.5 h-[22px] w-px bg-[#e2e2e5]" />
            <ToolBtn
              icon={BarChart3}
              label="Charts"
              onClick={() => toast.info("Open the Charts tab for live analysis")}
            />
            <ToolBtn icon={Hammer} label="Compile" onClick={doCompile} />
            <span className="mx-1.5 h-[22px] w-px bg-[#e2e2e5]" />
            <ToolBtn icon={Undo2} label="Undo" onClick={doUndo} />
            <ToolBtn icon={Redo2} label="Redo" onClick={doRedo} />
            <span className="mx-1.5 h-[22px] w-px bg-[#e2e2e5]" />
            <ToolBtn icon={ZoomIn} label="Zoom in" onClick={() => doZoom(1)} />
            <ToolBtn icon={ZoomOut} label="Zoom out" onClick={() => doZoom(-1)} />
            <ToolBtn icon={Maximize2} label="Fit to screen" onClick={doFit} />
            <span className="mx-1.5 h-[22px] w-px bg-[#e2e2e5]" />
            <ToolBtn
              icon={PanelRight}
              label={panelOpen ? "Hide run panel" : "Show run panel"}
              onClick={() => setPanelOpen((v) => !v)}
            />
          </div>

          <div className="flex h-11 items-stretch">
            <button
              onClick={doRun}
              disabled={botState === "running"}
              className="flex w-24 items-center justify-center gap-1.5 rounded-l-md bg-[#4bc0ae] text-[15px] font-semibold text-white transition-colors hover:bg-[#3ba99a] disabled:opacity-60"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Run
            </button>
            <div className="flex w-[340px] max-w-[52vw] flex-col items-center justify-center gap-1.5 rounded-r-md border border-l-0 border-[#e2e2e5] bg-white px-3">
              <span className="text-[13px] font-semibold text-[#444]">
                {botState === "running"
                  ? "Bot is running"
                  : botState === "paused"
                    ? "Bot is paused"
                    : "Bot is not running"}
              </span>
              <span className="h-1 w-full overflow-hidden rounded-sm bg-[#edeef0]">
                <span
                  className="block h-full bg-[#4bc0ae] transition-[width] duration-300"
                  style={{ width: botState === "running" ? "45%" : "0%" }}
                />
              </span>
            </div>
          </div>
        </div>

        <div className="relative min-h-0 flex-1 overflow-hidden md:rounded-md">
          <div ref={wsHost} className="absolute inset-0" />

          {/* Mobile blocks-menu launcher */}
          <button
            onClick={quickStrategy}
            className="absolute bottom-3 left-3 z-10 rounded-[4px] bg-[#ff444e] px-4 py-2 text-xs font-semibold text-white md:hidden"
          >
            Quick strategy
          </button>

          <span
            className={`absolute right-3 top-3 z-10 rounded-full px-2.5 py-1 text-[11px] font-semibold ${
              status === "connected" ? "bg-[#e8f5ec] text-[#0a7d3f]" : "bg-[#fdecec] text-[#c40c14]"
            }`}
          >
            {status === "connected" ? "Connected" : status}
          </span>

          {/* Compiled strategy floating card */}
          {compiled && (
            <div className="pointer-events-none absolute right-3 top-12 max-w-[250px] rounded-md border border-[#e2e2e5] bg-white/95 p-2.5 shadow-md">
              <div className="mb-1 flex items-center gap-1.5">
                <ListChecks className="h-3.5 w-3.5 text-[#0a4a6b]" />
                <p className="font-mono text-[10px] font-bold uppercase tracking-widest text-[#0a4a6b]">
                  Compiled Strategy
                </p>
              </div>
              <ul className="space-y-0.5 font-mono text-[11px] text-[#3a4a5c]">
                <li>Symbol: <span className="font-bold text-[#0a4a6b]">{compiled.symbol}</span></li>
                <li>Contract: <span className="font-bold text-[#0a4a6b]">{compiled.contract}</span></li>
                <li>Duration: {compiled.duration}t</li>
                <li>Stake: <span className="font-bold text-[#0a7d3f]">${compiled.stake}</span></li>
                <li>Martingale: ×{compiled.mult}</li>
                {compiled.sl != null && <li>SL: ${compiled.sl} · TP: ${compiled.tp}</li>}
              </ul>
            </div>
          )}
        </div>


      {/* Bottom Run Bar (mobile) — Deriv teal Run button + status strip */}
      <div className="relative z-10 flex flex-wrap items-center gap-2 border-t border-[#d6dbe4] bg-white px-3 py-2 md:hidden">

        <Button
          onClick={doRun}
          disabled={botState === "running"}
          className="h-10 gap-2 rounded-none bg-[#00a79e] px-6 text-[15px] font-bold text-white hover:bg-[#00958d]"
        >
          <Play className="h-4 w-4 fill-current" />
          Run
        </Button>
        <div className="flex h-10 min-w-[180px] flex-1 flex-col items-center justify-center rounded-sm border border-[#d6dbe4] px-4">
          <span className="text-[13px] font-bold text-[#101a29]">
            {botState === "running"
              ? "Bot is running"
              : botState === "paused"
                ? "Bot is paused"
                : "Bot is not running"}
          </span>
          <div className="mt-1 flex w-full items-center gap-1">
            <span className="h-1.5 w-1.5 rounded-full bg-[#d6dbe4]" />
            <span
              className={`h-[2px] flex-1 ${botState === "running" ? "bg-[#00a79e]" : "bg-[#e6e9ec]"}`}
            />
            <span className="h-1.5 w-1.5 rounded-full bg-[#d6dbe4]" />
            <span
              className={`h-[2px] flex-1 ${botState === "running" ? "bg-[#00a79e]" : "bg-[#e6e9ec]"}`}
            />
            <span className="h-1.5 w-1.5 rounded-full bg-[#d6dbe4]" />
          </div>
        </div>
        <Button
          onClick={doPause}
          disabled={botState === "idle"}
          variant="outline"
          className="h-10 gap-2 rounded-sm border-[#d6dbe4] bg-white text-[#0e3b5c] hover:bg-[#f2f4f7]"
        >
          <Pause className="h-4 w-4" />
          {botState === "paused" ? "Resume" : "Pause"}
        </Button>
        <Button
          onClick={doStop}
          disabled={botState === "idle"}
          variant="outline"
          className="h-10 gap-2 rounded-sm border-[#ff444f]/60 bg-white text-[#c40c14] hover:bg-[#fdecec]"
        >
          <Square className="h-4 w-4" />
          Stop
        </Button>

        <div className="ml-auto flex flex-wrap items-center gap-3 font-mono text-[11px] text-[#3a4a5c]">

          <span>
            Trades: <span className="font-bold text-[#0e3b5c]">{runtimeStats.total}</span>
          </span>
          <span>
            W/L:{" "}
            <span className="font-bold text-[#0a7d3f]">{runtimeStats.wins}</span>/
            <span className="font-bold text-[#c40c14]">{runtimeStats.losses}</span>
          </span>
          <span>
            PnL:{" "}
            <span className={runtimeStats.pnl >= 0 ? "font-bold text-[#0a7d3f]" : "font-bold text-[#c40c14]"}>
              {runtimeStats.pnl >= 0 ? "+" : ""}${runtimeStats.pnl.toFixed(2)}
            </span>
          </span>
          <button
            onClick={() => setDrawerOpen((o) => !o)}
            className="flex items-center gap-1 rounded-md border border-[#d6dbe4] px-2 py-1 text-[10px] hover:bg-[#f2f4f7]"
          >
            <Terminal className="h-3.5 w-3.5" /> Console
            {drawerOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Console drawer */}
      {drawerOpen && (
        <div className="relative z-10 flex h-48 shrink-0 flex-col border-t border-[#d6dbe4] bg-[#f7f8fa] md:hidden">
          <div className="flex items-center gap-1 border-b border-[#d6dbe4] px-2 py-1">
            {(
              [
                { id: "summary", label: "Summary", Icon: BarChart3 },
                { id: "transactions", label: "Transactions", Icon: Layers },
                { id: "journal", label: "Journal", Icon: Terminal },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                onClick={() => setDrawerTab(id)}
                className={`flex items-center gap-1.5 rounded-md px-2 py-1 font-mono text-[11px] ${
                  drawerTab === id
                    ? "bg-white font-bold text-[#0e3b5c] shadow-sm"
                    : "text-[#5c6b7a] hover:bg-white/70 hover:text-[#0e3b5c]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
            <div className="ml-auto flex items-center gap-1 font-mono text-[10px] text-[#8a95a1]">
              <Info className="h-3 w-3" /> live
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-2 font-mono text-[11px]">
            {drawerTab === "journal" && (
              <div className="space-y-0.5">
                {logs.length === 0 && <p className="text-[#8a95a1]">No logs yet.</p>}
                {logs.map((l, i) => (
                  <div key={i} className="flex gap-2">
                    <span className="text-[#8a95a1]">
                      {new Date(l.ts).toLocaleTimeString()}
                    </span>
                    <span
                      className={
                        l.level === "success"
                          ? "text-[#0a7d3f]"
                          : l.level === "warn"
                            ? "text-[#b06f00]"
                            : l.level === "error"
                              ? "text-[#c40c14]"
                              : "text-[#0e3b5c]"
                      }
                    >
                      [{l.level}]
                    </span>
                    <span className="text-[#28353f]">{l.msg}</span>
                  </div>
                ))}
              </div>
            )}
            {drawerTab === "transactions" && (
              <div className="space-y-0.5">
                {trades.length === 0 && <p className="text-[#8a95a1]">No trades yet.</p>}
                {trades.slice(0, 60).map((t) => (
                  <div key={t.id} className="flex justify-between gap-2">
                    <span className="text-[#8a95a1]">{new Date(t.openedAt).toLocaleTimeString()}</span>
                    <span className="font-bold text-[#0e3b5c]">{formatTradeLabel(t.direction, t.barrier)}</span>
                    <span className="text-[#5c6b7a]">{t.symbol}</span>
                    <span
                      className={
                        t.status === "open"
                          ? "text-[#b06f00]"
                          : Number(t.profit) >= 0
                            ? "text-[#0a7d3f]"
                            : "text-[#c40c14]"
                      }
                    >
                      {t.status === "open"
                        ? "running…"
                        : `${Number(t.profit) >= 0 ? "+" : ""}${Number(t.profit).toFixed(2)}`}
                    </span>
                  </div>
                ))}
              </div>
            )}
            {drawerTab === "summary" && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <StatBox label="Trades" value={String(runtimeStats.total)} tone="cyan" />
                <StatBox label="Wins" value={String(runtimeStats.wins)} tone="emerald" />
                <StatBox label="Losses" value={String(runtimeStats.losses)} tone="rose" />
                <StatBox
                  label="Net PnL"
                  value={`${runtimeStats.pnl >= 0 ? "+" : ""}$${runtimeStats.pnl.toFixed(2)}`}
                  tone={runtimeStats.pnl >= 0 ? "emerald" : "rose"}
                />
              </div>
            )}
          </div>
        </div>
      )}
      </div>

      {/* ── Right run panel (Deriv DBot): Run bar + Summary / Transactions / Journal ── */}
      <aside
        className={`w-[300px] shrink-0 flex-col border-l border-[#e2e2e5] bg-white ${
          panelOpen ? "hidden md:flex" : "hidden"
        }`}
      >

        <div className="flex items-stretch gap-0 border-b border-[#d6dbe4]">
          <button
            onClick={doRun}
            disabled={botState === "running"}
            className="flex items-center gap-2 bg-[#00a79e] px-5 text-[15px] font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <Play className="h-4 w-4 fill-current" />
            Run
          </button>
          <div className="flex flex-1 flex-col items-center justify-center border-l border-[#d6dbe4] py-2">
            <span className="text-[13px] font-bold text-[#101a29]">
              {botState === "running"
                ? "Bot is running"
                : botState === "paused"
                  ? "Bot is paused"
                  : "Bot is not running"}
            </span>
            <div className="mt-1 flex w-[80%] items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-[#d6dbe4]" />
              <span className={`h-[2px] flex-1 ${botState === "running" ? "bg-[#00a79e]" : "bg-[#e6e9ec]"}`} />
              <span className="h-1.5 w-1.5 rounded-full bg-[#d6dbe4]" />
              <span className={`h-[2px] flex-1 ${botState === "running" ? "bg-[#00a79e]" : "bg-[#e6e9ec]"}`} />
              <span className="h-1.5 w-1.5 rounded-full bg-[#d6dbe4]" />
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 border-b border-[#d6dbe4] px-2">
          {(
            [
              { id: "summary", label: "Summary" },
              { id: "transactions", label: "Transactions" },
              { id: "journal", label: "Journal" },
            ] as const
          ).map(({ id, label }) => (
            <button
              key={id}
              onClick={() => setDrawerTab(id)}
              className={`px-3 py-2.5 text-[13px] ${
                drawerTab === id
                  ? "border-b-2 border-[#ff444f] font-bold text-[#101a29]"
                  : "text-[#5c6b7a] hover:text-[#101a29]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-[#f7f8fa] p-3 text-[12px]">
          {drawerTab === "summary" && runtimeStats.total === 0 && (
            <p className="mt-16 text-center text-[13px] leading-relaxed text-[#5c6b7a]">
              When you&apos;re ready to trade, hit <span className="font-bold">Run</span>. You&apos;ll be able to
              track your bot&apos;s performance here.
            </p>
          )}
          {drawerTab === "summary" && runtimeStats.total > 0 && (
            <div className="space-y-2">
              {trades.slice(0, 40).map((t) => (
                <div key={t.id} className="flex items-center justify-between rounded-md bg-white px-2 py-1.5">
                  <span className="font-bold text-[#101a29]">{formatTradeLabel(t.direction, t.barrier)}</span>
                  <span className="text-[#5c6b7a]">{t.symbol}</span>
                  <span
                    className={
                      t.status === "open"
                        ? "text-[#b06f00]"
                        : Number(t.profit) >= 0
                          ? "font-bold text-[#0a7d3f]"
                          : "font-bold text-[#c40c14]"
                    }
                  >
                    {t.status === "open"
                      ? "running…"
                      : `${Number(t.profit) >= 0 ? "+" : ""}${Number(t.profit).toFixed(2)}`}
                  </span>
                </div>
              ))}
            </div>
          )}
          {drawerTab === "transactions" && (
            <div className="space-y-1">
              {trades.length === 0 && <p className="text-[#8a95a1]">No transactions yet.</p>}
              {trades.slice(0, 60).map((t) => (
                <div key={t.id} className="flex items-center justify-between gap-2 rounded-md bg-white px-2 py-1.5">
                  <span className="text-[#8a95a1]">{new Date(t.openedAt).toLocaleTimeString()}</span>
                  <span className="font-bold text-[#101a29]">{formatTradeLabel(t.direction, t.barrier)}</span>
                  <span
                    className={
                      t.status === "open"
                        ? "text-[#b06f00]"
                        : Number(t.profit) >= 0
                          ? "text-[#0a7d3f]"
                          : "text-[#c40c14]"
                    }
                  >
                    {t.status === "open"
                      ? "…"
                      : `${Number(t.profit) >= 0 ? "+" : ""}${Number(t.profit).toFixed(2)}`}
                  </span>
                </div>
              ))}
            </div>
          )}
          {drawerTab === "journal" && (
            <div className="space-y-1 font-mono text-[11px]">
              {logs.length === 0 && <p className="text-[#8a95a1]">No journal entries yet.</p>}
              {logs.map((l, i) => (
                <div key={i} className="rounded-md bg-white px-2 py-1.5">
                  <span className="mr-2 text-[#8a95a1]">{new Date(l.ts).toLocaleTimeString()}</span>
                  <span className="text-[#28353f]">{l.msg}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border-t border-[#d6dbe4] bg-white p-3">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div>
              <p className="text-[11px] text-[#5c6b7a]">Total stake</p>
              <p className="text-[12px] font-bold text-[#101a29]">
                {trades.reduce((a, t) => a + (Number(t.buyPrice ?? t.stake) || 0), 0).toFixed(2)} USD
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#5c6b7a]">Total payout</p>
              <p className="text-[12px] font-bold text-[#101a29]">
                {trades.reduce((a, t) => a + (Number(t.sellPrice ?? 0) || 0), 0).toFixed(2)} USD
              </p>
            </div>
            <div>
              <p className="text-[11px] text-[#5c6b7a]">No. of runs</p>
              <p className="text-[12px] font-bold text-[#101a29]">{runtimeStats.total}</p>
            </div>
            <div>
              <p className="text-[11px] text-[#5c6b7a]">Contracts lost</p>
              <p className="text-[12px] font-bold text-[#c40c14]">{runtimeStats.losses}</p>
            </div>
            <div>
              <p className="text-[11px] text-[#5c6b7a]">Contracts won</p>
              <p className="text-[12px] font-bold text-[#0a7d3f]">{runtimeStats.wins}</p>
            </div>
            <div>
              <p className="text-[11px] text-[#5c6b7a]">Total profit/loss</p>
              <p
                className={`text-[12px] font-bold ${
                  runtimeStats.pnl >= 0 ? "text-[#0a7d3f]" : "text-[#c40c14]"
                }`}
              >
                {runtimeStats.pnl >= 0 ? "" : "-"}
                {Math.abs(runtimeStats.pnl).toFixed(2)} USD
              </p>
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <Button
              onClick={doPause}
              disabled={botState === "idle"}
              variant="outline"
              className="h-9 flex-1 gap-1.5 rounded-sm border-[#d6dbe4] bg-white text-[12px] text-[#0e3b5c] hover:bg-[#f2f4f7]"
            >
              <Pause className="h-3.5 w-3.5" />
              {botState === "paused" ? "Resume" : "Pause"}
            </Button>
            <Button
              onClick={doStop}
              disabled={botState === "idle"}
              variant="outline"
              className="h-9 flex-1 gap-1.5 rounded-sm border-[#ff444f]/60 bg-white text-[12px] text-[#c40c14] hover:bg-[#fdecec]"
            >
              <Square className="h-3.5 w-3.5" />
              Stop
            </Button>
          </div>
        </div>
      </aside>
    </div>


  );
}

function ToolBtn({
  icon: Icon,
  label,
  onClick,
  tone,
}: {
  icon: typeof Rocket;
  label: string;
  onClick: () => void;
  tone?: "danger";
}) {
  return (
    <button
      onClick={onClick}
      title={label}
      className={`group relative flex h-[30px] w-[30px] items-center justify-center rounded-[4px] border transition ${
        tone === "danger"
          ? "border-[#ff444e]/40 bg-[#fdecec] text-[#c40c14] hover:bg-[#fbdada]"
          : "border-transparent bg-transparent text-[#6b6b75] hover:bg-[#f2f2f4] hover:text-[#111]"
      }`}
    >
      <Icon className="h-[17px] w-[17px]" />
      <span className="pointer-events-none absolute top-9 z-20 hidden whitespace-nowrap rounded-md border border-[#e2e2e5] bg-white px-2 py-1 text-[10px] text-[#333] shadow-md group-hover:block">

        {label}
      </span>
    </button>
  );
}

function StatBox({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: "cyan" | "emerald" | "rose";
}) {
  const map = {
    cyan: "border-cyan-400/40 bg-cyan-500/10 text-cyan-200",
    emerald: "border-emerald-400/40 bg-emerald-500/10 text-emerald-200",
    rose: "border-rose-400/40 bg-rose-500/10 text-rose-200",
  } as const;
  return (
    <div className={`rounded-lg border p-2 ${map[tone]}`}>
      <p className="font-mono text-[10px] uppercase tracking-widest opacity-70">{label}</p>
      <p className="font-mono text-sm font-bold">{value}</p>
    </div>
  );
}