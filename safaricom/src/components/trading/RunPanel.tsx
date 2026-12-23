import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Package, Play, Square, X } from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { useDiffersLog, useDiffersStatus } from "@/lib/deriv/differsStatus";
import type { Trade } from "@/lib/deriv/types";
import { isSpecialROTAccount } from "@/lib/deriv/special-accounts";
import { cn } from "@/lib/utils";

/** Coerce possibly-stringified API numbers so .toFixed never throws. */
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function tradeLabel(t: Trade): string {
  switch (t.direction) {
    case "CALL":
      return "Rise";
    case "PUT":
      return "Fall";
    case "DIGITOVER":
      return `Over ${t.barrier ?? ""}`.trim();
    case "DIGITUNDER":
      return `Under ${t.barrier ?? ""}`.trim();
    case "DIGITMATCH":
      return `Matches ${t.barrier ?? ""}`.trim();
    case "DIGITDIFF":
      return `Differs ${t.barrier ?? ""}`.trim();
    case "DIGITEVEN":
      return "Even";
    case "DIGITODD":
      return "Odd";
    case "ACCU":
      return "Accumulator";
    default:
      return t.direction;
  }
}

type PanelTab = "summary" | "transactions" | "journal";

/**
 * Compact animated "Analyzing" bar for the Differs bot. Shows the current
 * volatility while it analyses, flips to "Switching" during a volatility
 * hop, and updates whenever the target digit changes. Deliberately small.
 */
function DiffersAnalyzerBar() {
  const st = useDiffersStatus();
  const log = useDiffersLog();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!st.active) setOpen(false);
  }, [st.active]);

  if (!st.active) return null;
  const switching = st.phase === "switching";
  const label =
    switching ? "Switching" : st.phase === "executing" ? "Executing" : "Analyzing";

  return (
    <div className="relative ml-auto shrink-0">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="differs-analyzer flex items-center gap-1.5 rounded-md border border-info/40 bg-info/10 px-2 py-1.5 text-[11px] font-bold uppercase leading-none tracking-wide text-info transition-colors hover:bg-info/20"
      >
        <span className="relative flex h-2.5 w-2.5 shrink-0 items-center justify-center">
          <span className="differs-analyzer-ping absolute h-2.5 w-2.5 rounded-full bg-info/40" />
          <span className="h-1.5 w-1.5 rounded-full bg-info" />
        </span>
        {label}
        <span className="differs-analyzer-dots flex shrink-0 items-center gap-0.5" aria-hidden>
          <span>·</span>
          <span>·</span>
          <span>·</span>
        </span>
      </button>

      {open && (
        <div className="absolute right-0 top-full z-30 mt-1.5 w-64 overflow-hidden rounded-lg border border-info/40 bg-card p-2 shadow-xl">
          <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wide">
            <span className="text-info">{st.bot} analysis</span>
            <span className="text-muted-foreground">{label}</span>
          </div>

          {/* Real Deriv tick reel — no generated placeholder digits. */}
          <div className="mb-1.5 flex items-center gap-1 overflow-hidden rounded-md border border-border bg-background/70 px-1.5 py-1">
            {st.liveDigits.length === 0 && (
              <span className="py-0.5 font-mono text-[10px] text-muted-foreground">Waiting for live ticks…</span>
            )}
            {st.liveDigits.map((d, i) => (
              <span
                key={`${st.tickAt}-${i}`}
                className="bot-live-digit font-mono text-[11px] font-bold tabular-nums"
                style={{
                  color:
                    st.digit != null && d === st.digit ? "var(--info)" : "var(--muted-foreground)",
                  opacity: 0.35 + ((i + 1) / st.liveDigits.length) * 0.65,
                }}
              >
                {d}
              </span>
            ))}
          </div>

          <div className="mb-1.5 grid grid-cols-2 gap-1 text-[10px]">
            <div className="rounded-md border border-border bg-background/60 px-1.5 py-1">
              <p className="uppercase tracking-wide text-muted-foreground">Market</p>
              <p className="truncate font-semibold text-foreground">
                {switching ? (st.nextMarket ?? "…") : st.market || "scanning…"}
              </p>
            </div>
            <div className="rounded-md border border-border bg-background/60 px-1.5 py-1">
              <p className="uppercase tracking-wide text-muted-foreground">Live tick</p>
              <p key={st.tickAt} className="bot-live-digit font-mono font-bold text-info">
                {st.liveDigit ?? "—"}
                {st.liveQuote != null && (
                  <span className="ml-1 font-normal text-muted-foreground">{st.liveQuote}</span>
                )}
              </p>
            </div>
          </div>

          <div className="max-h-28 space-y-0.5 overflow-y-auto">
            {log.length === 0 ? (
              <p className="text-[10px] text-muted-foreground">Collecting ticks…</p>
            ) : (
              log.map((l) => (
                <p key={l.id} className="truncate text-[10px] text-muted-foreground">
                  <span className="text-info">›</span> {l.text}
                </p>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}


/**
 * Deriv-style reference/trade ID. Real contracts carry Deriv's contract_id, so
 * that is always preferred. When a contract id isn't available yet we derive a
 * stable 11-digit id from the trade so the journal never shows a blank ref.
 */
function tradeRefId(t: Trade, real: boolean): string {
  if (t.contractId) return String(t.contractId);
  let h = 0;
  const seed = `${t.id}${t.openedAt}`;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  const base = real ? 27_000_000_000 : 12_000_000_000;
  return String(base + (h % 999_999_999));
}

export function RunPanel() {
  const {
    trades,
    botState,
    sessionPnL,
    account,
    currentSymbol,
    resetSession,
    startBot,
    stopBot,
  } = useDeriv();
  const unit = (account?.currency || "USD").toUpperCase();
  const special = isSpecialROTAccount(account?.loginid);
  // Special ROT/DOT accounts always surface real (live-style) trade IDs.
  // Everyone else gets the real id on real accounts and a demo-range id on demo.
  const realIds = special || !account?.is_virtual;

  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PanelTab>("summary");
  const [infoOpen, setInfoOpen] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [detail, setDetail] = useState<Trade | null>(null);
  const [stoppedNotice, setStoppedNotice] = useState(false);
  const [baseline, setBaseline] = useState<{ tradeIds: Set<string>; pnl: number }>({
    tradeIds: new Set(),
    pnl: 0,
  });
  const lastTradeCountRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (trades.length > lastTradeCountRef.current) {
      setOpen(true);
      // Newest trade is always at the top of the list, so keep the view there.
      scrollRef.current?.scrollTo({ top: 0, behavior: "auto" });
    }
    lastTradeCountRef.current = trades.length;
  }, [trades.length]);
  useEffect(() => {
    if (botState === "running") setOpen(true);
  }, [botState]);

  // Deriv-style "contract notification": an in-panel snackbar anchored to the
  // transaction list (not the viewport), so it keeps its exact position and
  // styling at any browser zoom level. Deriv shows it for ~6s after the stop.
  const prevBotState = useRef(botState);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (prevBotState.current === "running" && botState !== "running") {
      setOpen(true);
      setTab("transactions");
      setStoppedNotice(true);
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
      noticeTimer.current = setTimeout(() => setStoppedNotice(false), 6000);
    }
    prevBotState.current = botState;
  }, [botState]);
  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
  }, []);
  // A new run clears any lingering notification, matching Deriv.
  useEffect(() => {
    if (botState === "running") setStoppedNotice(false);
  }, [botState]);

  useEffect(() => {
    const openIt = () => setOpen(true);
    window.addEventListener("open-run-panel", openIt);
    return () => window.removeEventListener("open-run-panel", openIt);
  }, []);

  const visible = useMemo(
    () => trades.filter((t) => !baseline.tradeIds.has(t.id)),
    [trades, baseline],
  );

  // The trade list only keeps the most recent contracts, so the totals are
  // tallied cumulatively as trades settle. That way the number of runs keeps
  // climbing past the visible list — millions of runs are all counted.
  const [stats, setStats] = useState({
    runs: 0,
    won: 0,
    lost: 0,
    totalStake: 0,
    totalPayout: 0,
  });
  const countedRef = useRef<Set<string>>(new Set());
  const stakedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    let runs = 0;
    let won = 0;
    let lost = 0;
    let totalStake = 0;
    let totalPayout = 0;
    for (const t of visible) {
      if (!stakedRef.current.has(t.id)) {
        stakedRef.current.add(t.id);
        totalStake += num(t.stake);
      }
      if (t.status === "open" || countedRef.current.has(t.id)) continue;
      countedRef.current.add(t.id);
      runs += 1;
      if (t.status === "won") {
        won += 1;
        totalPayout += num(t.sellPrice);
      } else if (t.status === "lost") lost += 1;
    }
    // Keep the id memory small during very long sessions.
    if (countedRef.current.size > 5000) {
      countedRef.current = new Set(visible.map((t) => t.id));
      stakedRef.current = new Set(visible.map((t) => t.id));
    }
    if (!runs && !totalStake) return;
    setStats((prev) => ({
      runs: prev.runs + runs,
      won: prev.won + won,
      lost: prev.lost + lost,
      totalStake: prev.totalStake + totalStake,
      totalPayout: prev.totalPayout + totalPayout,
    }));
  }, [visible]);

  const visiblePnL = sessionPnL - baseline.pnl;
  const running = botState === "running";
  const hasData = visible.length > 0 || stats.runs > 0;

  const resetStats = () => {
    resetSession();
    setBaseline({ tradeIds: new Set(), pnl: 0 });
    countedRef.current = new Set();
    stakedRef.current = new Set();
    setStats({ runs: 0, won: 0, lost: 0, totalStake: 0, totalPayout: 0 });
    lastTradeCountRef.current = 0;
    setDetail(null);
  };

  const download = () => {
    const rows = [
      ["Type", "Symbol", "Entry spot", "Exit spot", "Buy price", "Profit/Loss", "Time"],
      ...visible.map((t) => [
        tradeLabel(t),
        t.symbol,
        t.entrySpot != null ? String(t.entrySpot) : "",
        t.exitSpot != null ? String(t.exitSpot) : "",
        String(num(t.buyPrice ?? t.stake).toFixed(2)),
        t.status === "open" ? "" : String(num(t.profit).toFixed(2)),
        new Date(t.openedAt).toISOString(),
      ]),
    ];
    const csv = rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `transactions-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!open) {
    return (
      <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2">
        <button
          type="button"
          onClick={() => (running ? stopBot() : startBot())}
          className="flex items-center gap-1.5 rounded-full px-4 py-2.5 text-xs font-bold shadow-lg transition-opacity hover:opacity-90"
          style={{
            background: running ? "var(--fall)" : "var(--rise)",
            color: running ? "var(--fall-foreground)" : "var(--rise-foreground)",
          }}
        >
          {running ? <Square className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current" />}
          {running ? "Stop" : "Run"}
        </button>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="run-badge-pulse flex items-center gap-2 rounded-full bg-info px-4 py-2.5 text-xs font-semibold text-info-foreground shadow-lg"
        >
          <ChevronRight className="h-4 w-4 rotate-180" />
          Run panel
          {stats.runs > 0 && (
            <span className="rounded-full bg-info-foreground/20 px-1.5 py-0.5 text-[10px] tabular-nums">
              {stats.runs}
            </span>
          )}
        </button>
      </div>
    );
  }

  return (
    <div className="pointer-events-none fixed bottom-0 right-0 top-[4.5rem] z-40 flex justify-end p-0 sm:bottom-3 sm:right-3 sm:top-[5.5rem]">
      <div
        className="run-popup pointer-events-auto relative flex h-full w-screen max-w-full flex-col overflow-hidden rounded-t-xl border border-border bg-card sm:h-auto sm:max-h-[calc(100vh-7rem)] sm:w-[420px] sm:rounded-xl"
        style={{ boxShadow: "var(--shadow-panel)" }}
      >
        {/* Header — collapse chevron + Reset (Deriv layout) */}
        <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="Collapse run panel"
          >
            <ChevronDown className="h-5 w-5" />
          </button>
          <span className="text-sm font-bold text-foreground">Run panel</span>
          <button
            type="button"
            onClick={() => setConfirmReset(true)}
            disabled={!hasData && visiblePnL === 0}
            className="ml-auto rounded-md border border-border px-4 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-60"
          >
            Reset
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-border">
          {(
            [
              { id: "summary", label: "Summary" },
              { id: "transactions", label: "Transactions" },
              { id: "journal", label: "Journal" },
            ] as const
          ).map(({ id, label }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                "-mb-px flex-1 px-2 pb-2.5 pt-3 text-[13px] transition-colors",
                tab === id ? "font-bold text-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="relative inline-block pb-2">
                {label}
                {tab === id && (
                  <span
                    className="absolute inset-x-0 -bottom-[3px] h-[3px] rounded-full"
                    style={{ background: "var(--fall)" }}
                  />
                )}
              </span>
            </button>
          ))}
        </div>

        {/* Toolbar (transactions only) */}
        {tab === "transactions" && (
          <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
            <button
              type="button"
              onClick={download}
              disabled={!hasData}
              className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-60"
            >
              Download
            </button>
            <button
              type="button"
              onClick={() => setDetail(visible[0] ?? null)}
              disabled={!hasData}
              className="rounded-md border border-border px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-60"
            >
              View Detail
            </button>
            <DiffersAnalyzerBar />
          </div>
        )}


        <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto">
          {tab === "summary" && (
            <div className="p-4">
              {hasData ? (
                <div className="space-y-2">
                  {visible.map((t) => (
                      <div
                        key={t.id}
                        className="flex items-center justify-between rounded-lg border border-border px-3 py-2 text-xs"
                      >
                        <span className="font-semibold text-foreground">
                          {tradeLabel(t)} · {t.symbol}
                        </span>
                        <span
                          className="font-mono tabular-nums"
                          style={{
                            color:
                              t.status === "open"
                                ? "var(--muted-foreground)"
                                : num(t.profit) >= 0
                                  ? "var(--rise)"
                                  : "var(--fall)",
                          }}
                        >
                          {t.status === "open"
                            ? "running…"
                            : `${num(t.profit) >= 0 ? "+" : ""}${num(t.profit).toFixed(2)}`}
                        </span>
                      </div>
                    ))}
                </div>
              ) : (
                <EmptyState title="There are no messages to display" />
              )}
            </div>
          )}

          {tab === "transactions" && (
            <div>
              <div className="sticky top-0 z-10 grid grid-cols-[minmax(0,1fr)_100px_110px] gap-2 border-b border-border bg-card px-3 py-3 text-xs font-bold text-foreground">

                <span>Type</span>
                <span className="text-center">Entry/Exit spot</span>
                <span className="text-right">Buy price and P/L</span>
              </div>
              {!hasData ? (
                <EmptyState title="There are no transactions to display" reasons />
              ) : (
                visible.map((t) => {
                    const settled = t.status !== "open";
                    const isUp =
                      settled
                        ? num(t.profit) >= 0
                        : t.direction === "CALL" ||
                          t.direction === "DIGITOVER" ||
                          t.direction === "DIGITMATCH" ||
                          t.direction === "DIGITEVEN" ||
                          t.direction === "ACCU";
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setDetail(t)}
                        className="grid w-full grid-cols-[minmax(0,1fr)_100px_110px] items-center gap-2 border-b border-border/60 px-3 py-3 text-left hover:bg-accent/40"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={cn(
                              "flex h-6 w-6 shrink-0 items-center justify-center rounded",
                              isUp ? "bg-rise/15 text-rise" : "bg-fall/15 text-fall",
                            )}
                          >
                            {isUp ? (
                              <Play className="h-3 w-3 -rotate-90 fill-current" />
                            ) : (
                              <Play className="h-3 w-3 rotate-90 fill-current" />
                            )}
                          </span>
                          <div className="min-w-0 leading-tight">
                            <p className="truncate text-xs font-semibold text-foreground">
                              {tradeLabel(t)}
                            </p>
                            <p className="truncate text-[10px] text-muted-foreground">{t.symbol}</p>
                            <p className="truncate font-mono text-[9px] text-muted-foreground/70">
                              #{tradeRefId(t, realIds)}
                            </p>
                          </div>
                        </div>
                        <div className="text-center font-mono text-[11px] leading-tight text-foreground">
                          <p>{t.entrySpot != null ? num(t.entrySpot).toFixed(2) : "—"}</p>
                          <p className="text-muted-foreground">
                            {t.exitSpot != null ? num(t.exitSpot).toFixed(2) : "—"}
                          </p>
                        </div>
                        <div className="text-right font-mono text-[11px] leading-tight">
                          <p className="text-foreground">{num(t.buyPrice ?? t.stake).toFixed(2)}</p>
                          {t.status === "open" ? (
                            <p className="text-muted-foreground">running…</p>
                          ) : (
                            <p style={{ color: num(t.profit) >= 0 ? "var(--rise)" : "var(--fall)" }}>
                              {num(t.profit) >= 0 ? "+" : ""}
                              {num(t.profit).toFixed(2)}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })
              )}
            </div>
          )}

          {tab === "journal" && (
            <div className="p-3">
              {trades.length === 0 ? (
                <EmptyState title="There are no messages to display" />
              ) : (
                <ul className="space-y-1.5">
                  {trades.map((t) => (
                    <li
                      key={t.id}
                      className="rounded-md border border-border/60 bg-secondary/30 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-foreground">
                          {tradeLabel(t)} · {t.symbol}
                        </span>
                        <span className="text-[10px] text-muted-foreground">
                          {new Date(t.openedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="font-mono text-[10px] text-muted-foreground">
                        Trade ID: {tradeRefId(t, realIds)}
                      </p>
                      <p className="text-muted-foreground">
                        {t.status === "open"
                          ? `Bought for ${num(t.buyPrice ?? t.stake).toFixed(2)} ${unit} — contract open`
                          : t.status === "won"
                            ? `Won ${num(t.profit).toFixed(2)} ${unit} (payout ${num(t.sellPrice).toFixed(2)})`
                            : `Lost ${Math.abs(num(t.profit)).toFixed(2)} ${unit}`}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {currentSymbol && trades.length > 0 && (
                <p className="mt-2 text-[10px] text-muted-foreground">
                  Active market: {currentSymbol}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Stats footer */}
        <div className="shrink-0 border-t border-border bg-secondary/40 px-4 py-3">
          <div className="mb-2 flex justify-end">
            <button
              type="button"
              onClick={() => setInfoOpen(true)}
              className="text-[11px] text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground"
            >
              What's this?
            </button>
          </div>
          <div className="grid grid-cols-3 gap-y-4 text-center">
            <Cell label="Total stake" value={`${stats.totalStake.toFixed(2)} ${unit}`} />
            <Cell label="Total payout" value={`${stats.totalPayout.toFixed(2)} ${unit}`} />
            <Cell label="No. of runs" value={String(stats.runs)} />
            <Cell label="Contracts lost" value={String(stats.lost)} />
            <Cell label="Contracts won" value={String(stats.won)} />
            <Cell
              label="Total profit/loss"
              value={`${visiblePnL >= 0 ? "" : ""}${visiblePnL.toFixed(2)} ${unit}`}
              tone={visiblePnL > 0 ? "rise" : visiblePnL < 0 ? "fall" : undefined}
            />
          </div>
        </div>

        {/* Run status bar — the Run/Stop control is always live */}
        <div className="shrink-0 border-t border-border p-3">
          <div className="flex items-stretch overflow-hidden rounded-md border border-border">
            <button
              type="button"
              onClick={() => (running ? stopBot() : startBot())}
              className="flex items-center gap-2 px-5 py-3 text-sm font-bold transition-opacity hover:opacity-90"
              style={{
                background: running ? "var(--fall)" : "var(--info)",
                color: running ? "var(--fall-foreground)" : "var(--info-foreground)",
              }}
            >
              {running ? <Square className="h-4 w-4 fill-current" /> : <Play className="h-4 w-4 fill-current" />}
              {running ? "Stop" : "Run"}
            </button>
            <div className="flex flex-1 flex-col justify-center gap-2 px-4">
              <p className="text-center text-xs font-bold text-foreground">
                {running ? "Bot is running" : "Bot is not running"}
              </p>
              <div className="relative h-1 rounded-full bg-border">
                {running && (
                  <span
                    className="absolute inset-y-0 left-0 w-1/3 animate-pulse rounded-full"
                    style={{ background: "var(--rise)" }}
                  />
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Deriv-style contract notification — anchored inside the panel, just
            above the run bar, so zoom (incl. 200%) never shifts or clips it. */}
        {stoppedNotice && (
          <div className="pointer-events-none absolute inset-x-0 bottom-[5rem] z-20 flex justify-start px-3">
            <div
              className="notice-slide-in pointer-events-auto flex max-w-full items-center gap-3 rounded-lg px-3 py-2.5"
              style={{
                background: "color-mix(in oklab, var(--foreground) 92%, transparent)",
                boxShadow: "0 0.5rem 1.5rem -0.5rem color-mix(in oklab, var(--foreground) 60%, transparent)",
              }}
              role="status"
              aria-live="polite"
            >
              <p className="min-w-0 flex-1 text-[0.75rem] font-normal leading-snug text-background">
                Bot stopped. Check Reports for contract history
              </p>
              <button
                type="button"
                onClick={() => {
                  setTab("transactions");
                  setStoppedNotice(false);
                }}
                className="shrink-0 text-[0.75rem] font-bold underline decoration-dotted underline-offset-2"
                style={{ color: "var(--info)" }}
              >
                Reports
              </button>
              <button
                type="button"
                onClick={() => setStoppedNotice(false)}
                className="shrink-0 rounded p-0.5 text-background/70 hover:text-background"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        {confirmReset && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-foreground/40 p-4">
            <div className="w-full max-w-[320px] rounded-xl border border-border bg-card p-4 shadow-lg">
              <div className="flex items-start gap-2">
                <p className="text-base font-bold text-foreground">Are you sure?</p>
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="ml-auto rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label="Close"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                This will clear all data in the summary, transactions, and journal panels. All
                counters will be reset to zero.
              </p>
              <div className="mt-4 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmReset(false)}
                  className="rounded-full border border-border px-5 py-1.5 text-xs font-bold text-foreground hover:bg-accent"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetStats();
                    setConfirmReset(false);
                  }}
                  className="rounded-full px-6 py-1.5 text-xs font-bold"
                  style={{ background: "var(--fall)", color: "var(--fall-foreground)" }}
                >
                  Ok
                </button>
              </div>
            </div>
          </div>
        )}

        {detail && (
          <Overlay title="Transaction detail" onClose={() => setDetail(null)}>
            <div className="space-y-2 text-[11px]">
              {[
                ["Type", tradeLabel(detail)],
                ["Trade ID", tradeRefId(detail, realIds)],
                ["Market", detail.symbol],
                ["Buy price", `${num(detail.buyPrice ?? detail.stake).toFixed(2)} ${unit}`],
                ["Entry spot", detail.entrySpot != null ? num(detail.entrySpot).toFixed(2) : "—"],
                ["Exit spot", detail.exitSpot != null ? num(detail.exitSpot).toFixed(2) : "—"],
                ["Status", detail.status],
                [
                  "Profit/loss",
                  detail.status === "open" ? "running…" : `${num(detail.profit).toFixed(2)} ${unit}`,
                ],
                ["Time", new Date(detail.openedAt).toLocaleString()],
              ].map(([k, v]) => (
                <div
                  key={k}
                  className="flex items-center justify-between rounded-lg border border-border bg-secondary/40 px-2.5 py-2"
                >
                  <span className="text-muted-foreground">{k}</span>
                  <span className="font-mono font-semibold text-foreground">{v}</span>
                </div>
              ))}
            </div>
          </Overlay>
        )}

        {infoOpen && (
          <Overlay title="What do these statistics mean?" onClose={() => setInfoOpen(false)}>
            <div className="space-y-3 text-[11px] leading-relaxed">
              {[
                ["Total stake", "Total amount staked since you last cleared your stats."],
                ["Total payout", "Total payout received since you last cleared your stats."],
                [
                  "No. of runs",
                  "The number of times your bot has run since you last cleared your stats. Each run includes the execution of all the root blocks.",
                ],
                [
                  "Contracts lost",
                  "The number of contracts you have lost since you last cleared your stats.",
                ],
                [
                  "Contracts won",
                  "The number of contracts you have won since you last cleared your stats.",
                ],
                [
                  "Total profit/loss",
                  "Total profit/loss since you last cleared your stats. It is the difference between your total payout and your total stake.",
                ],
              ].map(([title, body]) => (
                <div key={title} className="rounded-lg border border-border bg-secondary/40 p-2.5">
                  <p className="font-semibold text-foreground">{title}</p>
                  <p className="text-muted-foreground">{body}</p>
                </div>
              ))}
            </div>
          </Overlay>
        )}
      </div>
    </div>
  );
}

function EmptyState({ title, reasons }: { title: string; reasons?: boolean }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <Package className="h-16 w-16 text-muted-foreground/40" strokeWidth={1.25} />
      <p className="mt-4 text-sm font-bold text-muted-foreground">{title}</p>
      {reasons && (
        <>
          <p className="mt-3 text-xs text-muted-foreground">Here are the possible reasons:</p>
          <ul className="mt-2 list-disc space-y-1 text-left text-xs text-muted-foreground">
            <li>The bot is not running</li>
            <li>The stats are cleared</li>
          </ul>
        </>
      )}
    </div>
  );
}

function Overlay({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="absolute inset-0 z-20 flex flex-col bg-background/95 backdrop-blur-sm">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2.5">
        <span className="text-xs font-semibold text-foreground">{title}</span>
        <button
          type="button"
          onClick={onClose}
          className="ml-auto rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div>
    </div>
  );
}

function Cell({ label, value, tone }: { label: string; value: string; tone?: "rise" | "fall" }) {
  return (
    <div className="min-w-0 px-1">
      <p className="truncate text-[11px] font-bold text-foreground">{label}</p>
      <p
        className="mt-1 truncate font-mono text-[13px] tabular-nums text-muted-foreground"
        style={tone ? { color: `var(--${tone})` } : undefined}
      >
        {value}
      </p>
    </div>
  );
}
