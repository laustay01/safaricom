import { useEffect, useRef, useState } from "react";
import {
  Copy,
  Download,
  Inbox,
  Loader2,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Wallet,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  authorizeToken,
  clearCopiers,
  isPatToken,
  prewarmCopiers,
  setActiveCopiers,
  type Copier,
  type TokenAccount,
} from "@/lib/deriv/copyTrading";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { isSpecialROTAccount } from "@/lib/deriv/special-accounts";
import {
  deleteSharedMasterToken,
  listSharedMasterTokens,
  submitSharedMasterToken,
  type SharedMasterTokenRow,
} from "@/lib/deriv/sharedMasterTokens.functions";
import { cn } from "@/lib/utils";

const STORAGE_KEY = "copy_trading_tokens_v1";
const COPY_ENABLED_KEY = "copy_trading_enabled_v1";

interface StoredToken {
  id: string;
  label: string;
  token: string;
  account?: TokenAccount;
  error?: string;
  loading?: boolean;
}

interface PoolDetail {
  loading: boolean;
  account?: TokenAccount;
  error?: string;
  isPat?: boolean;
}

const mask = (t: string) =>
  t.length <= 6 ? "••••" : `${t.slice(0, 3)}••••${t.slice(-3)}`;

const fmt = (v: number, currency?: string) => {
  try {
    return (
      new Intl.NumberFormat(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(v) + (currency ? ` ${currency}` : "")
    );
  } catch {
    return `${v.toFixed(2)}${currency ? ` ${currency}` : ""}`;
  }
};

export function CopyTrading() {
  const [tokens, setTokens] = useState<StoredToken[]>([]);
  const [label, setLabel] = useState("");
  const [token, setToken] = useState("");
  const [adding, setAdding] = useState(false);
  const [copyEnabled, setCopyEnabled] = useState(true);
  const { account } = useDeriv();
  const isMasterAccount = isSpecialROTAccount(account?.loginid);

  // ── Shared master-token pool state ──────────────────────────────────────
  const [shareLabel, setShareLabel] = useState("");
  const [shareToken, setShareToken] = useState("");
  const [shareName, setShareName] = useState("");
  const [sharing, setSharing] = useState(false);
  const [shareSent, setShareSent] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  const [pool, setPool] = useState<SharedMasterTokenRow[]>([]);
  const [poolLoading, setPoolLoading] = useState(false);
  const [poolError, setPoolError] = useState<string | null>(null);
  const [poolDetails, setPoolDetails] = useState<Record<string, PoolDetail>>({});
  const poolDetailsRef = useRef<Record<string, PoolDetail>>({});

  const updatePoolDetail = (id: string, build: (prev?: PoolDetail) => PoolDetail) => {
    setPoolDetails((prev) => {
      const next = { ...prev, [id]: build(prev[id]) };
      poolDetailsRef.current = next;
      return next;
    });
  };

  const verifyPoolEntry = async (row: SharedMasterTokenRow) => {
    updatePoolDetail(row.id, (prev) => ({
      ...(prev || {}),
      loading: true,
      error: undefined,
    }));
    const res = await authorizeToken(row.token);
    updatePoolDetail(row.id, () => ({
      loading: false,
      account: res.ok ? res.main : undefined,
      error: res.ok ? undefined : res.error || "Invalid token",
      isPat: res.isPat,
    }));
  };

  const getAccessToken = () => {
    try {
      return (
        localStorage.getItem("master_pool_token") ||
        localStorage.getItem("deriv_api_token") ||
        ""
      );
    } catch {
      return "";
    }
  };

  const [masterTokenInput, setMasterTokenInput] = useState("");
  useEffect(() => {
    try {
      setMasterTokenInput(localStorage.getItem("master_pool_token") || "");
    } catch {
      /* ignore */
    }
  }, []);
  const saveMasterToken = (val: string) => {
    setMasterTokenInput(val);
    try {
      if (val.trim()) localStorage.setItem("master_pool_token", val.trim());
      else localStorage.removeItem("master_pool_token");
    } catch {
      /* ignore */
    }
  };

  // Show the inbox when the user's Deriv session is the master account OR
  // they have pasted a valid master token override (useful when OAuth
  // detection fails on mobile / different browsers).
  const isMaster = isMasterAccount || !!masterTokenInput.trim();

  const refreshPool = async () => {
    const accessToken = getAccessToken();
    if (!accessToken) {
      setPoolError("Sign in to your master account first");
      return;
    }
    setPoolLoading(true);
    setPoolError(null);
    try {
      const res = await listSharedMasterTokens({ data: { accessToken } });
      setPool(res.tokens);
      for (const row of res.tokens) {
        const existing = poolDetailsRef.current[row.id];
        if (!existing || (!existing.account && !existing.loading)) {
          void verifyPoolEntry(row);
        }
      }
    } catch (err) {
      setPoolError(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setPoolLoading(false);
    }
  };

  // Auto-load pool for the master account.
  useEffect(() => {
    if (isMaster) void refreshPool();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMaster, account?.loginid, masterTokenInput]);

  // Live inbox: poll every 3s while the master has the tab open, and refresh
  // immediately when the tab regains focus / becomes visible. This makes any
  // token a client submits appear on the master's screen within seconds
  // without requiring a manual refresh.
  useEffect(() => {
    if (!isMaster) return;
    let cancelled = false;
    const tick = () => {
      if (cancelled) return;
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshPool();
    };
    const interval = window.setInterval(tick, 1000);
    const onFocus = () => tick();
    const onVisible = () => {
      if (!document.hidden) tick();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMaster, account?.loginid, masterTokenInput]);

  const submitShared = async () => {
    const tok = shareToken.trim();
    if (!tok) return;
    setSharing(true);
    setShareError(null);
    try {
      await submitSharedMasterToken({
        data: {
          token: tok,
          label: shareLabel.trim() || undefined,
          submitterName: shareName.trim() || undefined,
        },
      });
      setShareSent(true);
      setShareToken("");
      setShareLabel("");
      setShareName("");
      setTimeout(() => setShareSent(false), 4000);
    } catch (err) {
      setShareError(err instanceof Error ? err.message : "Failed to send");
    } finally {
      setSharing(false);
    }
  };

  const importFromPool = (row: SharedMasterTokenRow) => {
    if (tokens.some((t) => t.token === row.token)) return;
    const id = crypto.randomUUID();
    const entry: StoredToken = {
      id,
      label:
        row.label || row.submitter_name
          ? `${row.label}${row.submitter_name ? ` · ${row.submitter_name}` : ""}`
          : `Client ${tokens.length + 1}`,
      token: row.token,
      loading: true,
    };
    setTokens((prev) => {
      const next = [...prev, entry];
      persist(next);
      return next;
    });
    void verify(id, row.token);
  };

  const removeFromPool = async (id: string) => {
    const accessToken = getAccessToken();
    if (!accessToken) return;
    try {
      await deleteSharedMasterToken({ data: { accessToken, id } });
      setPool((prev) => prev.filter((r) => r.id !== id));
    } catch (err) {
      setPoolError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  // Load the master copy-trading switch state once.
  useEffect(() => {
    try {
      setCopyEnabled(localStorage.getItem(COPY_ENABLED_KEY) !== "false");
    } catch {
      /* ignore */
    }
  }, []);

  // Whenever verified tokens or the master switch change, register (or clear)
  // the copier accounts that will mirror the master account's trades.
  useEffect(() => {
    if (!copyEnabled) {
      clearCopiers();
      return;
    }
    const copiers: Copier[] = tokens.flatMap((t) => {
      if (!t.account) return [];
      return [
        {
          token: t.token,
          accountId: t.account.loginid,
          currency: t.account.currency,
          kind: isPatToken(t.token) ? ("pat" as const) : ("legacy" as const),
        },
      ];
    });
    setActiveCopiers(copiers);
    if (copiers.length) prewarmCopiers();
  }, [tokens, copyEnabled]);

  const toggleCopy = (v: boolean) => {
    setCopyEnabled(v);
    try {
      localStorage.setItem(COPY_ENABLED_KEY, String(v));
    } catch {
      /* ignore */
    }
  };

  // Load persisted tokens (token strings only) once on mount.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as StoredToken[];
        setTokens(parsed.map((t) => ({ ...t, account: undefined, error: undefined })));
        parsed.forEach((t) => void verify(t.id, t.token));
      }
    } catch {
      /* ignore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const persist = (list: StoredToken[]) => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(
          list.map(({ id, label, token }) => ({ id, label, token })),
        ),
      );
    } catch {
      /* ignore */
    }
  };

  const setOne = (id: string, patch: Partial<StoredToken>) => {
    setTokens((prev) => {
      const next = prev.map((t) => (t.id === id ? { ...t, ...patch } : t));
      return next;
    });
  };

  const verify = async (id: string, tok: string) => {
    setOne(id, { loading: true, error: undefined });
    const res = await authorizeToken(tok);
    if (res.ok && res.main) {
      setOne(id, { loading: false, account: res.main, error: undefined });
    } else {
      setOne(id, { loading: false, account: undefined, error: res.error || "Invalid token" });
    }
  };

  const add = async () => {
    const tok = token.trim();
    if (!tok) return;
    setAdding(true);
    const id = crypto.randomUUID();
    const entry: StoredToken = {
      id,
      label: label.trim() || `Token ${tokens.length + 1}`,
      token: tok,
      loading: true,
    };
    setTokens((prev) => {
      const next = [...prev, entry];
      persist(next);
      return next;
    });
    setLabel("");
    setToken("");
    setAdding(false);
    await verify(id, tok);
  };

  const remove = (id: string) => {
    setTokens((prev) => {
      const next = prev.filter((t) => t.id !== id);
      persist(next);
      return next;
    });
  };

  const totalReal = tokens.reduce(
    (s, t) => s + (t.account && !t.account.is_virtual ? t.account.balance : 0),
    0,
  );
  const totalDemo = tokens.reduce(
    (s, t) => s + (t.account && t.account.is_virtual ? t.account.balance : 0),
    0,
  );
  const readyCopiers = tokens.filter((t) => t.account).length;

  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-xl border border-border bg-card/60 p-4 backdrop-blur">
        <div className="mb-1 flex items-center gap-2">
          <Copy className="h-4 w-4 text-info" />
          <h2 className="text-sm font-bold text-foreground">Copy Trading</h2>
        </div>
        <p className="text-xs text-muted-foreground">
          Add Deriv API tokens or Personal Access Tokens (pat_…) to link accounts
          for copy trading. Each token is verified live and shows its balance and
          whether it is a Real or Demo account. When copying is on, every trade
          you place is mirrored to these accounts.
        </p>

        <div className="mt-3 flex items-center justify-between rounded-lg border border-info/40 bg-info/5 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Radio className={cn("h-4 w-4", copyEnabled ? "text-rise" : "text-muted-foreground")} />
            <div>
              <p className="text-xs font-semibold text-foreground">Copy my trades</p>
              <p className="text-[11px] text-muted-foreground">
                {copyEnabled
                  ? `Mirroring your trades to ${readyCopiers} account${readyCopiers === 1 ? "" : "s"}`
                  : "Turn on to replicate your trades to the accounts below"}
              </p>
            </div>
          </div>
          <Switch checked={copyEnabled} onCheckedChange={toggleCopy} />
        </div>

        <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.6fr_auto]">
          <Input
            placeholder="Label (optional)"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className="h-9"
          />
          <Input
            placeholder="Deriv API token or pat_… token"
            value={token}
            type="password"
            autoComplete="off"
            onChange={(e) => setToken(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && add()}
            className="h-9 font-mono"
          />
          <Button onClick={add} disabled={adding || !token.trim()} className="h-9 shrink-0">
            {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            <span className="ml-1">Add token</span>
          </Button>
        </div>
      </div>

      {tokens.length > 0 && (
        <div className="grid grid-cols-2 gap-3">
          <div className="rounded-xl border border-rise/30 bg-rise/5 p-3">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Total real balance
            </p>
            <p className="font-mono text-lg font-bold text-rise">{fmt(totalReal)}</p>
          </div>
          <div className="rounded-xl border border-info/30 bg-info/5 p-3">
            <p className="text-[10px] uppercase tracking-wide text-muted-foreground">
              Total demo balance
            </p>
            <p className="font-mono text-lg font-bold text-info">{fmt(totalDemo)}</p>
          </div>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {tokens.length === 0 && (
          <div className="rounded-xl border border-dashed border-border p-8 text-center">
            <ShieldCheck className="mx-auto mb-2 h-6 w-6 text-muted-foreground" />
            <p className="text-sm text-muted-foreground">
              No tokens added yet. Paste a Deriv API token above to get started.
            </p>
          </div>
        )}

        {tokens.map((t) => (
          <div
            key={t.id}
            className="flex items-center gap-3 rounded-xl border border-border bg-card/60 p-3 backdrop-blur"
          >
            <span
              className={cn(
                "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg",
                t.account
                  ? t.account.is_virtual
                    ? "bg-info/15 text-info"
                    : "bg-rise/15 text-rise"
                  : "bg-secondary text-muted-foreground",
              )}
            >
              <Wallet className="h-5 w-5" />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <p className="truncate text-sm font-semibold text-foreground">{t.label}</p>
                {t.account && (
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
                      t.account.is_virtual
                        ? "bg-info/15 text-info"
                        : "bg-rise/15 text-rise",
                    )}
                  >
                    {t.account.is_virtual ? "Demo" : "Real"}
                  </span>
                )}
                {isPatToken(t.token) && (
                  <span className="rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-bold uppercase text-warning">
                    PAT
                  </span>
                )}
              </div>
              <p className="truncate font-mono text-[11px] text-muted-foreground">
                {t.account ? t.account.loginid : mask(t.token)}
              </p>
              {t.error && <p className="truncate text-[11px] text-fall">{t.error}</p>}
            </div>

            <div className="text-right">
              {t.loading ? (
                <Loader2 className="ml-auto h-4 w-4 animate-spin text-muted-foreground" />
              ) : t.account ? (
                <p className="font-mono text-sm font-bold text-foreground">
                  {fmt(t.account.balance, t.account.currency)}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">—</p>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8"
                onClick={() => verify(t.id, t.token)}
                title="Re-verify"
              >
                <RefreshCw className="h-4 w-4" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-8 w-8 text-fall hover:text-fall"
                onClick={() => remove(t.id)}
                title="Remove"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ))}
      </div>

      {/* ── Copy from Master ────────────────────────────────────────────── */}
      {!isMaster ? (
        <div className="rounded-xl border border-warning/40 bg-warning/5 p-4">
          <div className="mb-1 flex items-center gap-2">
            <Inbox className="h-4 w-4 text-warning" />
            <h2 className="text-sm font-bold text-foreground">
              Copy trade from the Master
            </h2>
          </div>
          <p className="text-xs text-muted-foreground">
            Send your Deriv API token (or pat_… token) to the master account so
            it can mirror your trades. Only the master account can see tokens
            submitted here.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_1.6fr_auto]">
            <Input
              placeholder="Your name (optional)"
              value={shareName}
              onChange={(e) => setShareName(e.target.value)}
              className="h-9"
            />
            <Input
              placeholder="Label (optional)"
              value={shareLabel}
              onChange={(e) => setShareLabel(e.target.value)}
              className="h-9"
            />
            <Input
              type="password"
              placeholder="Deriv API token or pat_… token"
              value={shareToken}
              onChange={(e) => setShareToken(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && submitShared()}
              className="h-9 font-mono"
            />
            <Button
              onClick={submitShared}
              disabled={sharing || !shareToken.trim()}
              className="h-9 shrink-0"
            >
              {sharing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Plus className="h-4 w-4" />
              )}
              <span className="ml-1">Send to master</span>
            </Button>
          </div>
          {shareSent && (
            <p className="mt-2 text-[11px] font-semibold text-rise">
              ✓ Token sent to the master account.
            </p>
          )}
          {shareError && (
            <p className="mt-2 text-[11px] text-fall">{shareError}</p>
          )}

          <details className="mt-3 rounded-lg border border-border bg-card/40 p-2">
            <summary className="cursor-pointer text-[11px] font-semibold text-muted-foreground">
              I'm the master — unlock the inbox
            </summary>
            <p className="mt-2 text-[11px] text-muted-foreground">
              Paste a Deriv API token (or pat_… token) for the master account
              to view every token submitted by clients on this device.
            </p>
            <Input
              type="password"
              placeholder="Master account API / pat_… token"
              value={masterTokenInput}
              onChange={(e) => saveMasterToken(e.target.value)}
              className="mt-2 h-9 font-mono"
            />
          </details>
        </div>
      ) : (
        <div className="rounded-xl border border-info/40 bg-info/5 p-4">
          <div className="mb-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Inbox className="h-4 w-4 text-info" />
              <h2 className="text-sm font-bold text-foreground">
                Tokens submitted by clients
              </h2>
              <span className="rounded-full bg-info/15 px-2 py-0.5 text-[10px] font-bold uppercase text-info">
                Master
              </span>
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="h-8"
              onClick={() => void refreshPool()}
              disabled={poolLoading}
            >
              {poolLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <RefreshCw className="h-4 w-4" />
              )}
              <span className="ml-1 text-xs">Refresh</span>
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Only visible to the master ROT account. Import a token to start
            mirroring that client's account.
          </p>
          {!isMasterAccount && (
            <div className="mt-2">
              <Input
                type="password"
                placeholder="Master API / pat_… token (saved on this device)"
                value={masterTokenInput}
                onChange={(e) => saveMasterToken(e.target.value)}
                className="h-9 font-mono"
              />
            </div>
          )}
          {poolError && (
            <p className="mt-2 text-[11px] text-fall">{poolError}</p>
          )}
          <div className="mt-3 flex flex-col gap-2">
            {pool.length === 0 && !poolLoading && (
              <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                No clients have submitted a token yet.
              </p>
            )}
            {pool.map((row) => {
              const already = tokens.some((t) => t.token === row.token);
              const det = poolDetails[row.id];
              const acc = det?.account;
              return (
                <div
                  key={row.id}
                  className="flex flex-col gap-3 rounded-lg border border-border bg-card/60 p-3 sm:flex-row sm:items-center"
                >
                  <span
                    className={cn(
                      "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg",
                      acc
                        ? acc.is_virtual
                          ? "bg-info/15 text-info"
                          : "bg-rise/15 text-rise"
                        : "bg-secondary text-muted-foreground",
                    )}
                  >
                    <Wallet className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1 self-stretch sm:self-auto">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-sm font-semibold text-foreground">
                        {row.label}
                      </p>
                      {row.submitter_name && (
                        <span className="text-xs font-normal text-muted-foreground">
                          · {row.submitter_name}
                        </span>
                      )}
                      {acc && (
                        <span
                          className={cn(
                            "rounded-full px-2 py-0.5 text-[10px] font-bold uppercase",
                            acc.is_virtual
                              ? "bg-info/15 text-info"
                              : "bg-rise/15 text-rise",
                          )}
                        >
                          {acc.is_virtual ? "Demo" : "Real"}
                        </span>
                      )}
                      {det?.isPat && (
                        <span className="rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-bold uppercase text-warning">
                          PAT
                        </span>
                      )}
                    </div>
                    <p className="truncate font-mono text-[11px] text-muted-foreground">
                      {acc ? acc.loginid : mask(row.token)} ·{" "}
                      {new Date(row.created_at).toLocaleString()}
                    </p>
                    <p className="mt-1 break-all rounded-md border border-border/70 bg-background/50 px-2 py-1 font-mono text-[10px] text-muted-foreground">
                      Token: {row.token}
                    </p>
                    {det?.error && (
                      <p className="truncate text-[11px] text-fall">{det.error}</p>
                    )}
                  </div>
                  <div className="min-w-[90px] self-stretch text-left sm:self-auto sm:text-right">
                    {det?.loading ? (
                      <Loader2 className="ml-auto h-4 w-4 animate-spin text-muted-foreground" />
                    ) : acc ? (
                      <p className="font-mono text-sm font-bold text-foreground">
                        {fmt(acc.balance, acc.currency)}
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">—</p>
                    )}
                  </div>
                  <div className="flex w-full flex-wrap items-center gap-1 sm:w-auto sm:flex-nowrap">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8"
                      onClick={() => void verifyPoolEntry(row)}
                      title="Re-verify"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-8"
                      onClick={() => importFromPool(row)}
                      disabled={already}
                    >
                      <Download className="h-4 w-4" />
                      <span className="ml-1 text-xs">
                        {already ? "Added" : "Import"}
                      </span>
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8"
                      onClick={() => void navigator.clipboard?.writeText(row.token)}
                    >
                      <Copy className="h-4 w-4" />
                      <span className="ml-1 text-xs">Copy</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-8 w-8 text-fall hover:text-fall"
                      onClick={() => void removeFromPool(row.id)}
                      title="Delete from pool"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
