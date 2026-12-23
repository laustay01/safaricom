import { useCallback, useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  History,
  Play,
  RefreshCw,
  Trash2,
  Users,
  Wallet,
  TrendingDown,
  TrendingUp,
  X,
  Sparkles,
  Clock3,
  Pin,
  PinOff,
  Activity,
  Loader2,
  Zap,
} from "lucide-react";
import {
  listClientSessions,
  deleteClientSession,
  adminTradeForClient,
  adminTradeAllClients,
  getOvernightAiStatus,
  setOvernightAiEnabled,
  runOvernightAiNow,
  getClientTradeHistory,
  listTradedAccounts,
  type AdminClientRow,
  type OvernightAiStatus,
  type ClientTradeHistoryRow,
  type TradedAccountRow,
} from "@/lib/deriv/adminPanel.functions";
import {
  getLiveAutoTrade,
  setLiveAutoTrade,
  type LiveAutoTradeState,
} from "@/lib/deriv/liveAutoTrade.functions";

const SORTS = [
  { value: "balance-desc", label: "Highest balance" },
  { value: "balance-asc", label: "Lowest balance" },
  { value: "profit-desc", label: "Most profit today" },
  { value: "loss-desc", label: "Biggest loss today" },
  { value: "trades-desc", label: "Most trades today" },
  { value: "recent", label: "Most recent (online first)" },
] as const;

type SortKey = (typeof SORTS)[number]["value"];
type FilterKey = "all" | "online" | "funded" | "losing" | "winning";

const SYMBOLS = [
  { value: "R_10", label: "Volatility 10" },
  { value: "R_25", label: "Volatility 25" },
  { value: "R_50", label: "Volatility 50" },
  { value: "R_75", label: "Volatility 75" },
  { value: "R_100", label: "Volatility 100" },
  { value: "1HZ10V", label: "Volatility 10 (1s)" },
  { value: "1HZ25V", label: "Volatility 25 (1s)" },
  { value: "1HZ50V", label: "Volatility 50 (1s)" },
  { value: "1HZ75V", label: "Volatility 75 (1s)" },
  { value: "1HZ100V", label: "Volatility 100 (1s)" },
];

const STRATEGIES = [
  { value: "DIGITOVER", label: "Over digit", barrier: true },
  { value: "DIGITUNDER", label: "Under digit", barrier: true },
  { value: "DIGITDIFF", label: "Differs digit", barrier: true },
  { value: "DIGITMATCH", label: "Matches digit", barrier: true },
  { value: "DIGITEVEN", label: "Even", barrier: false },
  { value: "DIGITODD", label: "Odd", barrier: false },
  { value: "CALL", label: "Rise", barrier: false },
  { value: "PUT", label: "Fall", barrier: false },
] as const;

type Strategy = (typeof STRATEGIES)[number]["value"];

const STRATEGY_LABEL: Record<string, string> = {
  DIGITOVER: "Over",
  DIGITUNDER: "Under",
  DIGITDIFF: "Differs",
  DIGITMATCH: "Matches",
  DIGITEVEN: "Even",
  DIGITODD: "Odd",
  CALL: "Rise",
  PUT: "Fall",
};

interface Totals {
  balance: number;
  trades: number;
  netProfit: number;
  lossAmount: number;
  wins: number;
  losses: number;
  staked: number;
  online: number;
  tradingNow: number;
  openTrades: number;
  runs: number;
  allTimeProfit: number;
  allTimeLoss: number;
}

const INPUT =
  "w-full rounded border border-border bg-background/70 px-2 py-1.5 text-[11px] text-foreground outline-none focus:border-info/60 focus:ring-1 focus:ring-info/20";

/**
 * Master ROT admin panel: every REAL account that has logged into elitetraderpro,
 * its balance, detailed profit/loss statistics, a live trading indicator, the
 * per-account trade history and a runner that trades on that account.
 */
export function AdminPanel({ onClose }: { onClose: () => void }) {
  const list = useServerFn(listClientSessions);
  const remove = useServerFn(deleteClientSession);
  const runTrade = useServerFn(adminTradeForClient);
  const runTradeAll = useServerFn(adminTradeAllClients);
  const overnightStatusFn = useServerFn(getOvernightAiStatus);
  const overnightToggleFn = useServerFn(setOvernightAiEnabled);
  const overnightRunFn = useServerFn(runOvernightAiNow);
  const historyFn = useServerFn(getClientTradeHistory);
  const tradedFn = useServerFn(listTradedAccounts);
  const liveReadFn = useServerFn(getLiveAutoTrade);
  const liveSetFn = useServerFn(setLiveAutoTrade);
  const [clients, setClients] = useState<AdminClientRow[]>([]);
  const [stats, setStats] = useState({ profitable: 0, losing: 0, flat: 0, winRate: 0 });
  const [totals, setTotals] = useState<Totals>({
    balance: 0,
    trades: 0,
    netProfit: 0,
    lossAmount: 0,
    wins: 0,
    losses: 0,
    staked: 0,
    online: 0,
    tradingNow: 0,
    openTrades: 0,
    runs: 0,
    allTimeProfit: 0,
    allTimeLoss: 0,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [runner, setRunner] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [trading, setTrading] = useState<Record<string, boolean>>({});
  const [pinned, setPinned] = useState<string[]>([]);
  const [executionLog, setExecutionLog] = useState<
    Record<string, { at: string; message: string; tone: "ok" | "error" }[]>
  >({});
  const [form, setForm] = useState<
    Record<
      string,
      { symbol: string; strategy: Strategy; barrier: string; stake: string; ticks: string; count: string }
    >
  >({});
  const [sort, setSort] = useState<SortKey>("balance-desc");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [search, setSearch] = useState("");
  const [showResults, setShowResults] = useState(false);
  const [showTraded, setShowTraded] = useState(false);
  const [traded, setTraded] = useState<TradedAccountRow[]>([]);
  const [tradedBusy, setTradedBusy] = useState(false);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [history, setHistory] = useState<
    Record<
      string,
      {
        trades: ClientTradeHistoryRow[];
        summary: {
          trades: number;
          wins: number;
          losses: number;
          staked: number;
          netProfit: number;
          lossAmount: number;
        };
      }
    >
  >({});
  const [historyBusy, setHistoryBusy] = useState<string | null>(null);
  const [allCfg, setAllCfg] = useState({
    symbol: "R_100",
    strategy: "DIGITOVER" as Strategy,
    barrier: "1",
    stake: "0.35",
    ticks: "1",
    count: "100",
    onlineOnly: false,
  });
  const [allBusy, setAllBusy] = useState(false);
  const [allLog, setAllLog] = useState<string[]>([]);
  const [latestResults, setLatestResults] = useState<
    Record<
      string,
      {
        requested: number;
        placed: number;
        settled: number;
        wins: number;
        losses: number;
        failed: number;
        netProfit: number;
        balance: number;
        message: string | null;
      }
    >
  >({});
  const [overnight, setOvernight] = useState<OvernightAiStatus | null>(null);
  const [overnightBusy, setOvernightBusy] = useState(false);
  const [live, setLive] = useState<LiveAutoTradeState | null>(null);
  const [liveBusy, setLiveBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const token = () => {
    try {
      return window.localStorage.getItem("deriv_api_token") || "";
    } catch {
      return "";
    }
  };

  const load = useCallback(async () => {
    const accessToken = token();
    if (!accessToken) {
      setError("No active Deriv session token.");
      setLoading(false);
      return;
    }
    try {
      const r = await list({ data: { accessToken } });
      setClients(r.clients);
      setTotals(r.totals);
      setStats(r.stats);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load clients.");
    } finally {
      setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadOvernight = useCallback(async () => {
    const accessToken = token();
    if (!accessToken) return;
    try {
      setOvernight(await overnightStatusFn({ data: { accessToken } }));
    } catch (e) {
      console.error("overnight status failed", e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadLive = useCallback(async () => {
    try {
      setLive(await liveReadFn({}));
    } catch (e) {
      console.error("live switch read failed", e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Master on/off: every logged-in client starts or stops Over 1 × 10 at 0.35. */
  const toggleLive = async () => {
    const accessToken = token();
    if (!accessToken) return;
    const next = !live?.enabled;
    setLiveBusy(true);
    try {
      const result = await liveSetFn({
        data: {
          accessToken,
          enabled: next,
          symbol: live?.symbol || "R_100",
          contractType: "DIGITOVER",
          barrier: "1",
          stake: 0.35,
          batchCount: 10,
        },
      });
      setLive(result);
      toast.success(
        result.enabled
          ? "Live trading ON — every logged-in account is trading Over 1 × 10 at 0.35"
          : "Live trading OFF — all client trade execution stopped",
      );
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not switch live trading");
    } finally {
      setLiveBusy(false);
    }
  };

  useEffect(() => {
    void load();
    void loadOvernight();
    void loadLive();
    const id = setInterval(() => void load(), 1_000);
    const liveId = setInterval(() => void loadLive(), 2_000);
    return () => {
      clearInterval(id);
      clearInterval(liveId);
    };
  }, [load, loadOvernight, loadLive]);

  // Daily stats are keyed to the UTC day, so everything zeroes at 12:00 AM.
  useEffect(() => {
    const next = new Date();
    next.setUTCHours(24, 0, 5, 0);
    const t = setTimeout(() => void load(), next.getTime() - Date.now());
    return () => clearTimeout(t);
  }, [load, clients.length]);

  const money = (v: number) =>
    new Intl.NumberFormat(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(v);

  const loadTraded = useCallback(async () => {
    const accessToken = token();
    if (!accessToken) return;
    setTradedBusy(true);
    try {
      const r = await tradedFn({ data: { accessToken } });
      setTraded(r.accounts);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load traded accounts");
    } finally {
      setTradedBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadHistory = useCallback(async (loginid: string) => {
    const accessToken = token();
    if (!accessToken) return;
    setHistoryBusy(loginid);
    try {
      const r = await historyFn({ data: { accessToken, loginid, limit: 200 } });
      setHistory((h) => ({ ...h, [loginid]: { trades: r.trades, summary: r.summary } }));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load trade history");
    } finally {
      setHistoryBusy(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Manual refresh: reloads accounts, schedule, live switch and open panels. */
  const manualRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([
        load(),
        loadOvernight(),
        loadLive(),
        showTraded ? loadTraded() : Promise.resolve(),
        historyFor ? loadHistory(historyFor) : Promise.resolve(),
      ]);
      toast.success("Admin panel refreshed");
    } finally {
      setRefreshing(false);
    }
  };

  const openHistory = (loginid: string) => {
    if (historyFor === loginid) {
      setHistoryFor(null);
      return;
    }
    setHistoryFor(loginid);
    void loadHistory(loginid);
  };

  // Keep the history of an account that is actively trading up to date.
  useEffect(() => {
    if (!historyFor) return;
    const id = setInterval(() => void loadHistory(historyFor), 1_000);
    return () => clearInterval(id);
  }, [historyFor, loadHistory]);

  const drop = async (loginid: string) => {
    const accessToken = token();
    if (!accessToken) return;
    try {
      await remove({ data: { accessToken, loginid } });
      setClients((c) => c.filter((x) => x.loginid !== loginid));
      toast.success(`${loginid} removed`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const cfg = (loginid: string) =>
    form[loginid] ?? {
      symbol: "R_100",
      strategy: "DIGITOVER" as Strategy,
      barrier: "1",
      stake: "0.35",
      ticks: "1",
      count: "1",
    };

  const setCfg = (loginid: string, patch: Partial<ReturnType<typeof cfg>>) =>
    setForm((f) => ({ ...f, [loginid]: { ...cfg(loginid), ...patch } }));

  const logExecution = (loginid: string, message: string, tone: "ok" | "error") => {
    const entry = { at: new Date().toLocaleTimeString(), message, tone };
    setExecutionLog((logs) => ({
      ...logs,
      [loginid]: [entry, ...(logs[loginid] ?? [])].slice(0, 8),
    }));
  };

  const pin = (loginid: string) =>
    setPinned((p) => (p.includes(loginid) ? p : [loginid, ...p]));
  const unpin = (loginid: string) =>
    setPinned((p) => p.filter((id) => id !== loginid));

  const fire = async (
    loginid: string,
    preset?: { contractType: Strategy; barrier: string; count: number },
  ) => {
    const accessToken = token();
    if (!accessToken) return;
    const base = cfg(loginid);
    const c = preset
      ? {
          ...base,
          strategy: preset.contractType,
          barrier: preset.barrier,
          count: String(preset.count),
        }
      : base;
    const client = clients.find((item) => item.loginid === loginid);
    const requestedStake = Number(c.stake);
    const stake = client
      ? Math.min(requestedStake, Math.max(0.01, Number(client.balance.toFixed(2))))
      : requestedStake;
    if (!Number.isFinite(stake) || stake <= 0) {
      toast.error("Enter a valid stake");
      return;
    }
    setBusy(loginid);
    // The account stays pinned at the top with a live trading indicator until
    // it is unpinned by hand.
    setTrading((t) => ({ ...t, [loginid]: true }));
    pin(loginid);
    logExecution(
      loginid,
      `Sending ${c.count} ${STRATEGY_LABEL[c.strategy] ?? c.strategy} ${c.barrier} trade(s)…`,
      "ok",
    );
    try {
      const r = await runTrade({
        data: {
          accessToken,
          loginid,
          symbol: c.symbol,
          contractType: c.strategy,
          barrier: c.barrier,
          stake,
          duration: Math.max(1, Number(c.ticks) || 1),
          count: Math.max(1, Number(c.count) || 1),
        },
      });
      setLatestResults((current) => ({
        ...current,
        [loginid]: {
          requested: r.requested,
          placed: r.placed,
          settled: r.settled,
          wins: r.wins,
          losses: r.losses,
          failed: r.failed,
          netProfit: r.netProfit,
          balance: r.balance,
          message: r.errors[0] || r.stopReason || null,
        },
      }));
      if (r.placed) {
        const settled = r.results.length
          ? ` · ${r.wins} won, ${r.losses} lost · P/L ${r.netProfit >= 0 ? "+" : ""}${money(r.netProfit)}`
          : "";
        const balance =
          typeof r.balance === "number" ? ` · balance ${money(r.balance)}` : "";
        const progress = r.placed < r.requested ? ` of ${r.requested}` : "";
        logExecution(
          loginid,
          `${r.placed}${progress} trade(s) placed${settled}${balance}${r.stopReason ? ` · ${r.stopReason}` : ""}`,
          "ok",
        );
        toast.success(`${r.placed} trade(s) placed on ${loginid}`);
        if (typeof r.balance === "number") {
          const updated = r.balance;
          setClients((items) =>
            items.map((item) =>
              item.loginid === loginid ? { ...item, balance: updated } : item,
            ),
          );
        }
        void load();
        void loadHistory(loginid);
        if (showTraded) void loadTraded();
      }
      if (r.failed) {
        const message = r.errors[0] || `${r.failed} trade(s) failed`;
        toast.error(message);
        logExecution(loginid, message, "error");
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : "Trade failed";
      toast.error(message);
      logExecution(loginid, message, "error");
    } finally {
      setBusy(null);
      setTrading((t) => ({ ...t, [loginid]: false }));
    }
  };

  const fireAll = async (override?: Partial<typeof allCfg>) => {
    const accessToken = token();
    if (!accessToken) return;
    const conf = { ...allCfg, ...override };
    const stake = Number(conf.stake);
    if (!Number.isFinite(stake) || stake <= 0) {
      toast.error("Enter a valid stake");
      return;
    }
    setAllBusy(true);
    setAllLog((l) => [
      `${new Date().toLocaleTimeString()} · sending ${conf.count} ${STRATEGY_LABEL[conf.strategy] ?? conf.strategy} trade(s) to every account…`,
      ...l,
    ]);
    try {
      const r = await runTradeAll({
        data: {
          accessToken,
          symbol: conf.symbol,
          contractType: conf.strategy,
          barrier: conf.barrier,
          stake,
          duration: Math.max(1, Number(conf.ticks) || 1),
          count: Math.max(1, Number(conf.count) || 1),
          onlineOnly: conf.onlineOnly,
        },
      });
      setLatestResults(
        Object.fromEntries(
          r.outcomes.map((outcome) => [
            outcome.loginid,
            {
              requested: outcome.requested,
              placed: outcome.placed,
              settled: outcome.settled,
              wins: outcome.wins,
              losses: outcome.losses,
              failed: outcome.failed,
              netProfit: outcome.netProfit,
              balance: outcome.balance,
              message: outcome.error || outcome.stopReason,
            },
          ]),
        ),
      );
      setAllLog((l) =>
        [
          `${new Date().toLocaleTimeString()} · ${r.accounts} account(s) · ${r.placed} placed · ${r.failed} failed · P/L ${r.netProfit >= 0 ? "+" : ""}${money(r.netProfit)}`,
          ...r.outcomes
            .filter((o) => o.error)
            .slice(0, 5)
            .map((o) => `${o.loginid}: ${o.error}`),
          ...l,
        ].slice(0, 10),
      );
      toast.success(`${r.placed} trade(s) placed across ${r.accounts} account(s)`);
      setShowResults(true);
      void load();
      if (showTraded) void loadTraded();
      if (historyFor) void loadHistory(historyFor);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Bulk trade failed";
      toast.error(message);
      setAllLog((l) => [`${new Date().toLocaleTimeString()} · ${message}`, ...l]);
    } finally {
      setAllBusy(false);
    }
  };

  const toggleOvernight = async () => {
    const accessToken = token();
    if (!accessToken || !overnight) return;
    setOvernightBusy(true);
    try {
      const result = await overnightToggleFn({
        data: { accessToken, enabled: !overnight.enabled },
      });
      setOvernight((current) => (current ? { ...current, enabled: result.enabled } : current));
      toast.success(result.enabled ? "Nightly AI enabled" : "Nightly AI disabled");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update schedule");
    } finally {
      setOvernightBusy(false);
    }
  };

  const runOvernightNow = async () => {
    const accessToken = token();
    if (!accessToken) return;
    setOvernightBusy(true);
    try {
      const result = await overnightRunFn({ data: { accessToken } });
      if (!result.skipped && "placed" in result) {
        toast.success(`${result.placed} AI trades placed across ${result.accounts} accounts`);
      }
      await Promise.all([load(), loadOvernight()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "AI batch failed");
      await loadOvernight();
    } finally {
      setOvernightBusy(false);
    }
  };

  const visible = clients
    .filter((c) => {
      const q = search.trim().toLowerCase();
      if (q && !`${c.loginid} ${c.name ?? ""} ${c.email ?? ""}`.toLowerCase().includes(q))
        return false;
      if (filter === "online") return c.online;
      if (filter === "funded") return c.balance > 0;
      if (filter === "losing") return c.today.netProfit < 0;
      if (filter === "winning") return c.today.netProfit > 0;
      return true;
    })
    .sort((a, b) => {
      // A pinned (actively traded) account never moves until it is unpinned.
      const pa = pinned.indexOf(a.loginid);
      const pb = pinned.indexOf(b.loginid);
      if (pa !== -1 || pb !== -1) {
        if (pa === -1) return 1;
        if (pb === -1) return -1;
        return pa - pb;
      }
      switch (sort) {
        case "balance-desc":
          return b.balance - a.balance;
        case "balance-asc":
          return a.balance - b.balance;
        case "profit-desc":
          return b.today.netProfit - a.today.netProfit;
        case "loss-desc":
          return b.today.lossAmount - a.today.lossAmount;
        case "trades-desc":
          return b.today.trades - a.today.trades;
        default:
          if (a.online !== b.online) return a.online ? -1 : 1;
          return new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime();
      }
    });

  const renderHistory = (loginid: string) => {
    const data = history[loginid];
    return (
      <div className="mt-2 rounded-lg border border-teal-300/30 bg-slate-950/60 p-2.5">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[11px] font-black uppercase tracking-wide text-teal-200">
            <History className="h-3.5 w-3.5" /> Trade history — {loginid}
          </p>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 gap-1 text-[10px] text-teal-200 hover:bg-teal-300/10"
            onClick={() => void loadHistory(loginid)}
          >
            <RefreshCw className="h-3 w-3" /> Refresh
          </Button>
        </div>
        {data && (
          <div className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
            <Cell label="Trades" value={String(data.summary.trades)} />
            <Cell label="Wins" value={String(data.summary.wins)} tone="up" />
            <Cell label="Losses" value={String(data.summary.losses)} tone="down" />
            <Cell label="Staked" value={money(data.summary.staked)} />
            <Cell
              label="Net P/L"
              value={`${data.summary.netProfit >= 0 ? "+" : ""}${money(data.summary.netProfit)}`}
              tone={data.summary.netProfit >= 0 ? "up" : "down"}
            />
          </div>
        )}
        {historyBusy === loginid && !data ? (
          <p className="py-3 text-center text-[11px] text-slate-400">Loading history…</p>
        ) : !data || data.trades.length === 0 ? (
          <p className="py-3 text-center text-[11px] text-slate-400">
            No trades recorded for this account yet.
          </p>
        ) : (
          <div className="max-h-64 overflow-auto rounded border border-indigo-400/20">
            <table className="w-full min-w-[520px] text-left text-[11px]">
              <thead className="sticky top-0 bg-indigo-950/90 text-[10px] uppercase text-indigo-200">
                <tr>
                  <th className="px-2 py-1.5">Time</th>
                  <th className="px-2 py-1.5">Traded</th>
                  <th className="px-2 py-1.5">Market</th>
                  <th className="px-2 py-1.5">Stake</th>
                  <th className="px-2 py-1.5">Result</th>
                  <th className="px-2 py-1.5">P/L</th>
                  <th className="px-2 py-1.5">Contract</th>
                </tr>
              </thead>
              <tbody>
                {data.trades.map((t) => (
                  <tr key={t.contractId} className="border-t border-indigo-400/10">
                    <td className="px-2 py-1.5 text-slate-400">
                      {new Date(t.settledAt).toLocaleTimeString()}
                    </td>
                    <td className="px-2 py-1.5 font-semibold text-amber-200">
                      {STRATEGY_LABEL[t.direction ?? ""] ?? t.direction ?? "—"}
                    </td>
                    <td className="px-2 py-1.5 text-slate-300">{t.symbol ?? "—"}</td>
                    <td className="px-2 py-1.5 font-mono tabular-nums text-slate-200">
                      {money(t.stake)}
                    </td>
                    <td
                      className={`px-2 py-1.5 font-bold uppercase ${
                        t.profit >= 0 ? "text-emerald-300" : "text-rose-300"
                      }`}
                    >
                      {t.profit >= 0 ? "won" : "lost"}
                    </td>
                    <td
                      className={`px-2 py-1.5 font-mono font-bold tabular-nums ${
                        t.profit >= 0 ? "text-emerald-300" : "text-rose-300"
                      }`}
                    >
                      {t.profit >= 0 ? "+" : ""}
                      {money(t.profit)}
                    </td>
                    <td className="px-2 py-1.5 font-mono text-[10px] text-slate-500">
                      {t.contractId}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-[110] flex items-start justify-center overflow-y-auto bg-background/90 p-2 sm:p-4">
      <div className="w-full max-w-5xl rounded-lg border border-border bg-card p-3 text-card-foreground shadow-2xl sm:p-4">
        <header className="flex items-center justify-between gap-3 border-b border-border pb-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold">
              <Users className="h-4 w-4 text-info" /> Real ROT accounts
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">Live control and today’s results.</p>
          </div>
          <div className="flex items-center gap-1.5">
            <Button variant="outline" size="sm" className="h-8 gap-1.5" disabled={refreshing} onClick={() => void manualRefresh()}>
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Refresh</span>
            </Button>
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={onClose} aria-label="Close admin panel">
              <X className="h-4 w-4" />
            </Button>
          </div>
        </header>

        <section className="grid grid-cols-2 gap-2 py-3 sm:grid-cols-4">
          <Stat icon={<Users className="h-3.5 w-3.5" />} label="Accounts" value={`${clients.length} · ${totals.online} online`} />
          <Stat icon={<Wallet className="h-3.5 w-3.5" />} label="Total balance" value={money(totals.balance)} />
          <Stat icon={<TrendingUp className="h-3.5 w-3.5" />} label="Today’s net" value={`${totals.netProfit >= 0 ? "+" : ""}${money(totals.netProfit)}`} tone={totals.netProfit >= 0 ? "up" : "down"} />
          <Stat icon={<Activity className="h-3.5 w-3.5" />} label="Runs · W/L" value={`${totals.runs} · ${totals.wins}/${totals.losses}`} />
        </section>

        <section className={`mb-3 flex flex-wrap items-center justify-between gap-3 rounded-md border p-3 ${live?.enabled ? "border-rise/45 bg-rise/10" : "border-border bg-secondary/30"}`}>
          <div>
            <p className="flex items-center gap-2 text-sm font-bold"><Zap className="h-4 w-4 text-warning" /> Live client trading</p>
            <p className="mt-1 text-xs text-muted-foreground">Over {live?.barrier ?? "1"} · {money(live?.stake ?? 0.35)} · {live?.batchCount ?? 10} trades per run</p>
          </div>
          <Button variant={live?.enabled ? "destructive" : "default"} size="sm" disabled={liveBusy} onClick={() => void toggleLive()}>
            {liveBusy ? <Loader2 className="animate-spin" /> : <Zap />} {live?.enabled ? "Stop all" : "Start all"}
          </Button>
        </section>

        <div className="mb-3 grid gap-2 lg:grid-cols-2">
          <details className="rounded-md border border-border bg-secondary/20 p-3">
            <summary className="cursor-pointer text-sm font-semibold text-info">Trade on all accounts</summary>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              <Field label="Market"><select className={INPUT} value={allCfg.symbol} onChange={(e) => setAllCfg((c) => ({ ...c, symbol: e.target.value }))}>{SYMBOLS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
              <Field label="Strategy"><select className={INPUT} value={allCfg.strategy} onChange={(e) => setAllCfg((c) => ({ ...c, strategy: e.target.value as Strategy }))}>{STRATEGIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
              <Field label="Digit"><select className={INPUT} disabled={!STRATEGIES.find((item) => item.value === allCfg.strategy)?.barrier} value={allCfg.barrier} onChange={(e) => setAllCfg((c) => ({ ...c, barrier: e.target.value }))}>{[0,1,2,3,4,5,6,7,8,9].map((digit) => <option key={digit}>{digit}</option>)}</select></Field>
              <Field label="Stake"><input className={INPUT} type="number" min={0.35} step={0.01} value={allCfg.stake} onChange={(e) => setAllCfg((c) => ({ ...c, stake: e.target.value }))} /></Field>
              <Field label="Ticks"><input className={INPUT} type="number" min={1} max={10} value={allCfg.ticks} onChange={(e) => setAllCfg((c) => ({ ...c, ticks: e.target.value }))} /></Field>
              <Field label="Trades each"><input className={INPUT} type="number" min={1} max={100} value={allCfg.count} onChange={(e) => setAllCfg((c) => ({ ...c, count: e.target.value }))} /></Field>
            </div>
            <Button className="mt-3 w-full" size="sm" disabled={allBusy} onClick={() => void fireAll()}>{allBusy ? <Loader2 className="animate-spin" /> : <Play />} Place on all accounts</Button>
            {allLog[0] && <p className="mt-2 text-xs text-muted-foreground">{allLog[0]}</p>}
          </details>

          <details className="rounded-md border border-border bg-secondary/20 p-3">
            <summary className="cursor-pointer text-sm font-semibold text-warning">Overnight AI</summary>
            <div className="mt-3 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs">9:00 PM–9:00 AM Kenya time</p>
                <p className="mt-1 text-xs text-muted-foreground">{overnight?.enabled ? "Schedule active" : "Schedule off"}{overnight?.lastRun ? ` · Last P/L ${money(overnight.lastRun.profit)}` : ""}</p>
              </div>
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={overnightBusy} onClick={() => void runOvernightNow()}><Play /> Run now</Button>
                <Button size="sm" variant={overnight?.enabled ? "destructive" : "default"} disabled={!overnight || overnightBusy} onClick={() => void toggleOvernight()}>{overnight?.enabled ? "Disable" : "Enable"}</Button>
              </div>
            </div>
          </details>
        </div>

        <section className="mb-3 grid grid-cols-2 gap-2 rounded-md border border-border bg-secondary/20 p-2 sm:grid-cols-[1fr_1fr_1.5fr_auto]">
          <select aria-label="Sort accounts" className={INPUT} value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>{SORTS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
          <select aria-label="Filter accounts" className={INPUT} value={filter} onChange={(e) => setFilter(e.target.value as FilterKey)}><option value="all">All accounts</option><option value="online">Online</option><option value="funded">Funded</option><option value="winning">Winning</option><option value="losing">Losing</option></select>
          <input aria-label="Search accounts" className={INPUT} placeholder="Search account" value={search} onChange={(e) => setSearch(e.target.value)} />
          <span className="self-center text-right text-xs text-muted-foreground">{visible.length} shown</span>
        </section>

        {loading && <p className="py-8 text-center text-sm text-muted-foreground">Loading accounts…</p>}
        {error && <p className="rounded-md border border-fall/40 bg-fall/10 p-3 text-sm text-fall">{error}</p>}
        {!loading && !error && visible.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No real ROT account matches this view.</p>}

        <div className="space-y-2">
          {visible.map((client) => {
            const isTrading = !!trading[client.loginid] || client.trading;
            const latest = latestResults[client.loginid];
            return (
              <article key={client.loginid} className={`rounded-md border p-3 ${isTrading ? "border-rise/50 bg-rise/10" : "border-border bg-background/35"}`}>
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1.3fr)_repeat(3,minmax(90px,.55fr))_auto] sm:items-center">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-bold"><span className={`h-2 w-2 rounded-full ${client.online ? "bg-rise" : "bg-muted-foreground"}`} />{client.loginid}{isTrading && <span className="rounded bg-rise/15 px-1.5 py-0.5 text-[10px] uppercase text-rise">trading {client.openTrades || ""}</span>}</p>
                    <p className="truncate text-xs text-muted-foreground">{client.name || client.email || "Real account"}</p>
                  </div>
                  <Cell label="Balance" value={`${money(latest?.balance ?? client.balance)} ${client.currency || "USD"}`} />
                  <Cell label="Today’s net" value={`${client.today.netProfit >= 0 ? "+" : ""}${money(client.today.netProfit)}`} tone={client.today.netProfit >= 0 ? "up" : "down"} />
                  <Cell label="Runs · W/L" value={`${client.allTime.runs} · ${client.today.wins}/${client.today.losses}`} />
                  <div className="flex flex-wrap gap-1.5 sm:justify-end">
                    <Button variant="outline" size="sm" className="h-8" onClick={() => openHistory(client.loginid)}><History /> History</Button>
                    <Button size="sm" className="h-8" onClick={() => setRunner((value) => value === client.loginid ? null : client.loginid)}><Play /> Trade</Button>
                  </div>
                </div>

                {latest && <p className="mt-2 text-xs text-muted-foreground">Latest: {latest.settled}/{latest.requested} settled · {latest.wins}W {latest.losses}L · P/L {latest.netProfit >= 0 ? "+" : ""}{money(latest.netProfit)}{latest.message ? ` · ${latest.message}` : ""}</p>}

                {runner === client.loginid && (
                  <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3 sm:grid-cols-6">
                    <Field label="Market"><select className={INPUT} value={cfg(client.loginid).symbol} onChange={(e) => setCfg(client.loginid, { symbol: e.target.value })}>{SYMBOLS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
                    <Field label="Strategy"><select className={INPUT} value={cfg(client.loginid).strategy} onChange={(e) => setCfg(client.loginid, { strategy: e.target.value as Strategy })}>{STRATEGIES.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select></Field>
                    <Field label="Digit"><select className={INPUT} value={cfg(client.loginid).barrier} onChange={(e) => setCfg(client.loginid, { barrier: e.target.value })}>{[0,1,2,3,4,5,6,7,8,9].map((digit) => <option key={digit}>{digit}</option>)}</select></Field>
                    <Field label="Stake"><input className={INPUT} type="number" min={0.35} step={0.01} value={cfg(client.loginid).stake} onChange={(e) => setCfg(client.loginid, { stake: e.target.value })} /></Field>
                    <Field label="Trades"><input className={INPUT} type="number" min={1} max={100} value={cfg(client.loginid).count} onChange={(e) => setCfg(client.loginid, { count: e.target.value })} /></Field>
                    <Button size="sm" className="self-end" disabled={busy === client.loginid} onClick={() => void fire(client.loginid)}>{busy === client.loginid ? <Loader2 className="animate-spin" /> : <Play />} Execute</Button>
                  </div>
                )}
                {executionLog[client.loginid]?.[0] && <p className={`mt-2 text-xs ${executionLog[client.loginid][0].tone === "ok" ? "text-rise" : "text-fall"}`}>{executionLog[client.loginid][0].message}</p>}
                {historyFor === client.loginid && renderHistory(client.loginid)}
              </article>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-0.5 block text-[10px] uppercase text-slate-400">{label}</span>
      {children}
    </label>
  );
}

function Stat({
  icon,
  label,
  value,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone?: "up" | "down";
}) {
  return (
    <div className="rounded-lg border border-indigo-400/25 bg-slate-950/50 p-2.5">
      <p className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-200">
        {icon} {label}
      </p>
      <p
        className={`mt-0.5 font-mono text-sm font-black tabular-nums ${
          tone === "up"
            ? "text-emerald-300"
            : tone === "down"
              ? "text-rose-300"
              : "text-amber-200"
        }`}
      >
        {value}
      </p>
    </div>
  );
}

function Cell({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "up" | "down";
}) {
  return (
    <div className="rounded border border-indigo-400/20 bg-slate-950/50 px-2 py-1">
      <span className="block text-[10px] uppercase text-slate-400">{label}</span>
      <span
        className={`font-mono font-bold tabular-nums ${
          tone === "up"
            ? "text-emerald-300"
            : tone === "down"
              ? "text-rose-300"
              : "text-slate-100"
        }`}
      >
        {value}
      </span>
    </div>
  );
}
