import { ChevronDown, LogOut, Moon, Power, RotateCcw, Sun, Users, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { LoginButton } from "@/components/trading/LoginButton";
import {
  getDisplayAccount,
  getSpecialAccountConfig,
  CONFIGURED_ROT_LOGINID,
  CONFIGURED_DOT_LOGINID,
  SHOW_AS_ROT_KEY,


} from "@/lib/deriv/special-accounts";
import { useServerFn } from "@tanstack/react-start";
import { resetDemoBalance } from "@/lib/deriv/derivApi.functions";
import { useTheme } from "@/lib/use-theme";
import { useEffect, useState } from "react";
import { AdminPanel } from "@/components/trading/AdminPanel";

/** Small US flag pill used to mark Real accounts. */
function RealFlag({ className = "" }: { className?: string }) {
  return (
    <span
      title="Real account"
      aria-label="Real account"
      className={`relative inline-block h-4 w-6 shrink-0 overflow-hidden rounded-sm border border-border/70 ${className}`}
      style={{
        background:
          "repeating-linear-gradient(to bottom, #b22234 0 1.6px, #ffffff 1.6px 3.2px)",
      }}
    >
      <span
        className="absolute left-0 top-0 block h-2 w-2.5"
        style={{ background: "#3c3b6e" }}
      />
    </span>
  );
}

/** Small flag pill used to mark the Demo view. */
function DemoFlag({ className = "" }: { className?: string }) {
  return (
    <span
      title="Demo account"
      aria-label="Demo account"
      className={`relative inline-block h-4 w-6 shrink-0 overflow-hidden rounded-sm border border-border/70 ${className}`}
      style={{ background: "linear-gradient(to bottom, #f97316, #f59e0b)" }}
    >
      <span
        className="absolute left-0 top-0 block h-2 w-2.5"
        style={{ background: "#111827" }}
      />
    </span>
  );
}

/**
 * Display-only demo balance. The base is editable (default 10,000 USD) and the
 * shown value tracks live P/L from the moment demo view was armed, so wins and
 * losses move the header and the dropdown. Trading always runs on the special
 * ROT (real) account.
 */
const DEMO_DEFAULT_BALANCE = 10000;
const DEMO_VIEW_KEY = "display_demo_view";
const DEMO_BASE_KEY = "display_demo_base";
const DEMO_ANCHOR_KEY = "display_demo_anchor";
/**
 * Special ROT balance mode:
 *  - "manual"    → the balance you type in (lightning) is used as-is.
 *  - "simulated" → ROT balance = live DOT balance - configured offset, so
 *                  10,000 demo shows 2,000 and every demo increase follows.
 */
const ROT_MODE_KEY = "rot_balance_mode";
type RotMode = "manual" | "simulated";







export function AccountBar() {
  const {
    account,
    accounts,
    balance,
    disconnect,
    switchAccount,
    setRotDisplayBalance,
    status,
    displayBalanceDelta,
  } = useDeriv();
  const { theme, toggle } = useTheme();
  const connected = status === "connected";
  const switching = status === "connecting";
  const [pickerOpen, setPickerOpen] = useState(false);
  const [setterOpen, setSetterOpen] = useState(false);
  const [setterValue, setSetterValue] = useState("");
  const [adminOpen, setAdminOpen] = useState(false);
  // Client-side demo reset: shows the fresh Deriv demo balance right away.
  const [resetDemoValue, setResetDemoValue] = useState<number | null>(null);
  const [resetting, setResetting] = useState(false);
  const resetDemoFn = useServerFn(resetDemoBalance);
  // Display-only demo view: shows an editable demo balance that still moves
  // with live P/L, while every trade executes on the special ROT account.
  const [demoView, setDemoView] = useState(false);
  const [demoBase, setDemoBase] = useState(DEMO_DEFAULT_BALANCE);
  const [demoAnchor, setDemoAnchor] = useState<number | null>(null);
  const [rotMode, setRotMode] = useState<RotMode>("manual");
  const applyRotMode = (m: RotMode) => {
    setRotMode(m);
    try {
      window.localStorage.setItem(ROT_MODE_KEY, m);
    } catch {}
  };
  useEffect(() => {
    try {
      if (window.localStorage.getItem(ROT_MODE_KEY) === "simulated")
        setRotMode("simulated");
      setDemoView(window.localStorage.getItem(DEMO_VIEW_KEY) === "1");
      const b = Number(window.localStorage.getItem(DEMO_BASE_KEY));
      if (Number.isFinite(b) && b > 0) setDemoBase(b);
      const a = window.localStorage.getItem(DEMO_ANCHOR_KEY);
      if (a !== null && Number.isFinite(Number(a))) setDemoAnchor(Number(a));
    } catch {}
  }, []);
  const persistDemo = (base: number, anchor: number | null) => {
    setDemoBase(base);
    setDemoAnchor(anchor);
    try {
      window.localStorage.setItem(DEMO_BASE_KEY, String(base));
      if (anchor === null) window.localStorage.removeItem(DEMO_ANCHOR_KEY);
      else window.localStorage.setItem(DEMO_ANCHOR_KEY, String(anchor));
    } catch {}
  };
  const applyDemoView = (v: boolean) => {
    setDemoView(v);
    try {
      window.localStorage.setItem(DEMO_VIEW_KEY, v ? "1" : "0");
    } catch {}
  };


  // Real-accounts-only platform: the special DOT is always presented as its
  // ROT (real) face; the raw DOT/demo face is never shown.
  const specialCfg = getSpecialAccountConfig(account?.loginid);
  const activeActualDemo = !!account?.is_virtual && !specialCfg;
  useEffect(() => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(SHOW_AS_ROT_KEY, "rot");
    }
  }, []);

  // Prefer the live streamed balance, but fall back to the balance that came
  // back with the REST account list so the header never sits on dots once an
  // account is loaded.
  const shownBalance =
    balance !== null && balance !== undefined
      ? balance
      : account?.balance ?? null;

  const display = getDisplayAccount(account?.loginid, shownBalance, false);
  // For the special ROT face use the UNCLAMPED offset base so every live
  // balance change (stake out, profit in) moves the displayed number, and so a
  // manually set balance renders back exactly as it was set.
  const realDisplayedBalance =
    shownBalance !== null
      ? Math.max(
          0,
          specialCfg
            ? // Simulated mode is the pure formula (demo - offset), so a demo
              // reset to 10,000 shows 2,000 and every increase follows it.
              // Manual mode adds the balance you set with the lightning button.
              Number(shownBalance) -
              specialCfg.subtract +
              (rotMode === "simulated" ? 0 : displayBalanceDelta)
            : display.balance,
        )
      : null;

  // Demo balance = editable base + live P/L since demo view was armed, so it
  // increases on wins and decreases on losses in the header and the dropdown.
  const demoDisplayedBalance = Math.max(
    0,
    demoBase +
      (demoAnchor !== null && realDisplayedBalance !== null
        ? realDisplayedBalance - demoAnchor
        : 0),
  );

  // Arm the anchor the first time demo view is active with a live balance.
  useEffect(() => {
    if (demoView && demoAnchor === null && realDisplayedBalance !== null) {
      persistDemo(demoBase, realDisplayedBalance);
    }
  }, [demoView, demoAnchor, realDisplayedBalance, demoBase]);

  // The client's real Deriv demo account and its actual Deriv balance.
  const clientDemoAccount = accounts.find(
    (a) => a.account_type === "demo" && a.account_id !== CONFIGURED_DOT_LOGINID,
  );
  const derivDemoBalance =
    resetDemoValue !== null
      ? resetDemoValue
      : clientDemoAccount
        ? Number(clientDemoAccount.balance)
        : null;

  // Clients (non-special accounts) always see the untouched Deriv numbers: the
  // real balance streamed from Deriv, and — in the demo view — their actual
  // Deriv demo balance. Only the special ROT face uses the synthetic demo base.
  const displayedBalance = activeActualDemo
    ? shownBalance
    : demoView
      ? specialCfg
        ? demoDisplayedBalance
        : derivDemoBalance
      : realDisplayedBalance;




  const formatBalance = (value: number, currency?: string) => {
    try {
      return new Intl.NumberFormat(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(value) + (currency ? ` ${currency}` : "");
    } catch {
      return `${value.toFixed(2)}${currency ? ` ${currency}` : ""}`;
    }
  };

  // Build the Real / Demo entry lists for the tabbed picker.
  type PickerItem = {
    key: string;
    value: string;
    loginid: string;
    is_virtual: boolean;
    balance: number;
    currency?: string;
  };
  const realItems: PickerItem[] = [];
  {
    const seen = new Set<string>();
    for (const a of accounts) {
      if (a.account_id === CONFIGURED_ROT_LOGINID) continue;
      const cfg = getSpecialAccountConfig(a.account_id);
      // Prefer the live streamed balance for the account currently in use so
      // the dropdown and the header always show the same number.
      const isActive = account?.loginid === a.account_id;
      const raw =
        isActive && shownBalance !== null && shownBalance !== undefined
          ? Number(shownBalance)
          : Number(a.balance);
      if (cfg && a.account_id === cfg.demoAccountId) {
        const rotKey = `rot-${cfg.loginid}`;
        if (!seen.has(rotKey)) {
          seen.add(rotKey);
          realItems.push({
            key: rotKey,
            value: rotKey,
            loginid: cfg.loginid,
            is_virtual: false,
            balance: Math.max(0, raw - cfg.subtract + displayBalanceDelta),
            currency: a.currency,
          });
        }
      } else {
        // Real accounts only — demo accounts are never listed.
        if (a.account_type === "demo") continue;
        if (seen.has(a.account_id)) continue;
        seen.add(a.account_id);
        realItems.push({
          key: a.account_id,
          value: a.account_id,
          loginid: a.account_id,
          is_virtual: false,
          balance: raw,
          currency: a.currency,
        });
      }
    }
  }

  const handlePick = (v: string) => {
    const isDemoPick =
      v === "demo-view" ||
      accounts.some((a) => a.account_id === v && a.account_type === "demo");
    if (isDemoPick) {
      if (specialCfg) {
        // Special ROT face keeps the synthetic demo view.
        applyDemoView(true);
        if (account?.loginid !== CONFIGURED_DOT_LOGINID) {
          switchAccount(CONFIGURED_DOT_LOGINID);
        }
      } else {
        // Ordinary clients move onto their actual Deriv demo account so trades
        // are really placed there.
        applyDemoView(false);
        const target =
          v === "demo-view" ? clientDemoAccount?.account_id : v;
        if (target && account?.loginid !== target) switchAccount(target);
      }
      setPickerOpen(false);
      return;
    }


    applyDemoView(false);
    if (v.startsWith("rot-")) {
      const cfg = specialCfg;
      if (cfg && account?.loginid !== cfg.demoAccountId) {
        switchAccount(cfg.demoAccountId);
      }
    } else {
      switchAccount(v);
    }
    setPickerOpen(false);
  };

  const actualDemo = accounts.find(
    (a) => a.account_type === "demo" && a.account_id !== CONFIGURED_DOT_LOGINID,
  );
  const demoItem: PickerItem | null = actualDemo
    ? {
        key: actualDemo.account_id,
        value: actualDemo.account_id,
        loginid: actualDemo.account_id,
        is_virtual: true,
        // Always the actual Deriv demo balance (refreshed after a reset).
        balance: derivDemoBalance ?? Number(actualDemo.balance),
        currency: actualDemo.currency,
      }
    : null;



  const AccountRow = ({ it, active }: { it: PickerItem; active: boolean }) => (
    <button
      type="button"
      onClick={() => handlePick(it.value)}
      className={`flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left transition ${
        active
          ? "border-primary/60 bg-primary/10"
          : "border-border/60 bg-secondary/40 hover:bg-secondary"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2.5">
        {it.is_virtual ? <DemoFlag /> : <RealFlag />}

        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-foreground">
            {it.currency || "USD"}
          </p>
          <p className="truncate text-[11px] text-muted-foreground">{it.loginid}</p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <span className="whitespace-nowrap font-mono text-sm font-semibold text-foreground">
          {formatBalance(it.balance, it.currency || "USD")}
        </span>
      </div>
    </button>
  );


  return (
    <>
    <header className="sticky top-0 z-50 flex flex-nowrap items-center justify-between gap-2 overflow-hidden border-b border-border bg-card/90 px-3 py-2 backdrop-blur sm:gap-3 sm:px-4 sm:py-3">
      <div className="flex min-w-0 shrink items-center gap-2 sm:gap-3">
        <button
          type="button"
          onClick={() => {
            // Only the special ROT face can set a balance; clients cannot.
            if (!specialCfg) return;
            setSetterValue(
              demoView
                ? demoDisplayedBalance.toFixed(2)
                : realDisplayedBalance !== null
                  ? realDisplayedBalance.toFixed(2)
                  : "",
            );
            setSetterOpen(true);
          }}
          aria-label={specialCfg ? "Set balance" : "elitetraderpro"}
          title={specialCfg ? "Set balance" : "elitetraderpro"}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground ${
            specialCfg ? "transition hover:brightness-110 active:scale-95" : "cursor-default"
          }`}

        >
          <Zap className="h-4 w-4" />
        </button>

        <div className="min-w-0 max-[360px]:hidden">
          <p className="truncate text-sm font-bold leading-tight text-foreground">elitetraderpro</p>
          <p className="flex items-center gap-1 truncate text-[11px] text-muted-foreground">
            <span
              className={`inline-block h-2 w-2 rounded-full align-middle ${
                status === "connected" || account?.loginid
                  ? "bg-rise"
                  : status === "connecting"
                    ? "bg-warning animate-pulse"
                    : "bg-muted-foreground"
              }`}
            />
            {status === "connected" || account?.loginid
              ? "Connected"
              : status === "connecting"
                ? "Connecting…"
                : "Offline"}
          </p>
        </div>
      </div>

      <div className="flex min-w-0 flex-shrink items-center gap-1.5 sm:gap-3">
        <Button
          variant="outline"
          size="icon"
          className="h-9 w-9 shrink-0 border-border bg-black text-white hover:bg-black/90 hover:text-white"
          onClick={toggle}
          aria-label="Toggle theme"
          title={theme === "dark" ? "Switch to white theme" : "Switch to black theme"}
        >
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
        {connected || switching ? (
          <>
            <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  disabled={switching}
                  className="flex h-9 shrink-0 flex-nowrap items-center gap-2 whitespace-nowrap rounded-lg border border-black bg-black px-2.5 text-white transition hover:bg-black/90 sm:px-3"
                >
                  {activeActualDemo || demoView ? <DemoFlag /> : <RealFlag />}
                  <span className="whitespace-nowrap font-mono text-sm font-black text-white tabular-nums">
                    {displayedBalance !== null
                      ? new Intl.NumberFormat(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        }).format(displayedBalance)
                      : switching
                        ? "…"
                        : "—"}
                  </span>
                  <span className="whitespace-nowrap text-xs text-white/70">
                    {account?.currency || "USD"}
                  </span>
                  <ChevronDown className="h-4 w-4 text-white/70" />
                </button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-[320px] p-0">
                <Tabs defaultValue={activeActualDemo || demoView ? "demo" : "real"} className="w-full">
                  <TabsList className="grid h-11 w-full grid-cols-2 gap-1 rounded-none rounded-t-md bg-secondary/35 p-1">
                    <TabsTrigger
                      value="real"
                      className="rounded-sm border border-transparent bg-transparent text-sm font-semibold data-[state=active]:border-rise/40 data-[state=active]:bg-rise/15 data-[state=active]:text-rise data-[state=active]:shadow-sm"
                    >
                      Real
                    </TabsTrigger>
                    <TabsTrigger
                      value="demo"
                      className="rounded-sm border border-transparent bg-transparent text-sm font-semibold data-[state=active]:border-info/40 data-[state=active]:bg-info/15 data-[state=active]:text-info data-[state=active]:shadow-sm"
                    >
                      Demo
                    </TabsTrigger>
                  </TabsList>
                  <TabsContent value="real" className="mt-0 space-y-2 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Deriv account{realItems.length === 1 ? "" : "s"}
                    </p>
                    {realItems.length === 0 && (
                      <p className="py-3 text-center text-xs text-muted-foreground">No real accounts</p>
                    )}
                    {realItems.map((it) => (
                      <AccountRow
                        key={it.key}
                        it={it}
                        active={!demoView && display.loginid === it.loginid}
                      />
                    ))}
                  </TabsContent>
                  <TabsContent value="demo" className="mt-0 space-y-2 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Demo account
                    </p>
                    {demoItem ? (
                      <>
                        <AccountRow
                          it={demoItem}
                          active={demoView || activeActualDemo}
                        />
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={resetting}
                          className="h-9 w-full gap-2 text-xs font-semibold"
                          onClick={async () => {
                            if (resetting) return;
                            setResetting(true);
                            try {
                              const token =
                                window.localStorage.getItem("deriv_api_token") || "";
                              if (token) {
                                const r = await resetDemoFn({
                                  data: {
                                    accessToken: token,
                                    accountId: demoItem.loginid,
                                  },
                                });
                                if (r.balance !== null && r.balance !== undefined) {
                                  setResetDemoValue(Number(r.balance));
                                }
                              }
                            } catch {
                              /* stay silent */
                            } finally {
                              setResetting(false);
                            }
                          }}
                        >
                          <RotateCcw className="h-4 w-4" />
                          {resetting ? "Resetting…" : "Reset demo balance"}
                        </Button>
                      </>
                    ) : (
                      <p className="py-3 text-center text-xs text-muted-foreground">
                        No Deriv demo account is linked to this login.
                      </p>
                    )}


                  </TabsContent>


                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      disconnect();
                    }}
                    className="flex w-full items-center gap-2 border-t border-border px-4 py-3 text-sm font-medium text-foreground hover:bg-secondary"
                  >
                    <LogOut className="h-4 w-4" />
                    Log out
                  </button>
                </Tabs>
              </PopoverContent>
            </Popover>
            <Button variant="outline" size="sm" className="h-9 shrink-0 border-border bg-black px-2 text-white hover:bg-black/90 hover:text-white sm:hidden" onClick={disconnect} aria-label="Disconnect">
              <Power className="h-4 w-4" />
            </Button>
          </>
        ) : (
          <LoginButton />
        )}
      </div>
    </header>

      {setterOpen && specialCfg && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-[280px] rounded-xl border border-border bg-card p-4 shadow-xl">
            <p className="mb-1 flex items-center gap-2 text-sm font-bold text-foreground">
              <Zap className="h-4 w-4 text-primary" />{" "}
              {demoView ? "Set demo balance" : "Set balance"}
            </p>
            <p className="mb-3 text-[11px] text-muted-foreground">
              {demoView
                ? "Demo balance then moves with your trade results."
                : rotMode === "simulated"
                  ? `Simulated: balance = demo balance − ${specialCfg.subtract.toLocaleString()} (10,000 shows 2,000).`
                  : "Applies to this account on every device."}
            </p>

            {!demoView && (
              <div className="mb-3 grid grid-cols-2 gap-1 rounded-lg border border-border bg-secondary/30 p-1">
                <button
                  type="button"
                  onClick={() => applyRotMode("manual")}
                  className={`h-8 rounded-md text-[11px] font-bold transition ${
                    rotMode === "manual"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground"
                  }`}
                >
                  Set my own
                </button>
                <button
                  type="button"
                  onClick={() => applyRotMode("simulated")}
                  className={`h-8 rounded-md text-[11px] font-bold transition ${
                    rotMode === "simulated"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground"
                  }`}
                >
                  Simulated
                </button>
              </div>
            )}

            {(demoView || rotMode === "manual") && (
              <input
                autoFocus
                inputMode="decimal"
                value={setterValue}
                onChange={(e) => setSetterValue(e.target.value.replace(/[^0-9.]/g, ""))}
                placeholder="0.00"
                className="mb-3 h-10 w-full rounded-lg border border-border bg-secondary/40 px-3 font-mono text-base font-bold tabular-nums text-foreground outline-none focus:border-primary"
              />
            )}
            {specialCfg && (
              <Button
                variant="outline"
                className="mb-2 h-9 w-full gap-2 text-xs font-bold"
                onClick={() => {
                  setSetterOpen(false);
                  setAdminOpen(true);
                }}
              >
                <Users className="h-4 w-4" /> Admin panel
              </Button>
            )}
            <div className="flex gap-2">
              <Button
                variant="outline"
                className="h-9 flex-1 text-xs"
                onClick={() => setSetterOpen(false)}
              >
                Cancel
              </Button>
              <Button
                className="h-9 flex-1 text-xs"
                onClick={() => {
                  if (!demoView && rotMode === "simulated") {
                    // Nothing to type: the balance follows the demo balance.
                    setSetterOpen(false);
                    return;
                  }
                  const v = Number(setterValue);
                  if (!Number.isFinite(v)) return;
                  if (demoView) {
                    // Re-base the demo balance and re-anchor it to the live
                    // balance so it keeps moving with P/L from here.
                    persistDemo(v, realDisplayedBalance);
                  } else {
                    setRotDisplayBalance(v);
                  }
                  setSetterOpen(false);
                }}
              >

                Apply
              </Button>
            </div>
          </div>
        </div>
      )}

      {adminOpen && specialCfg && <AdminPanel onClose={() => setAdminOpen(false)} />}
    </>
  );
}