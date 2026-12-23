import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { assertSpecialRotCaller, assertValidDerivToken } from "./sharedMasterTokens.server";
import { AUTH_REDIRECT_BASE_URL } from "./config";
import { ensureOvernightSettingsRow, OVERNIGHT_SETTINGS_ID } from "./overnightSettings.server";

/**
 * Client-session registry powering the special ROT admin panel.
 *
 * Every signed-in client reports its Deriv account (id, name, email, balance)
 * plus the trading token it authorized with, so the master ROT account can see
 * who is live on elitetraderpro.com and copy their trades. Settled contracts are
 * mirrored too, which gives per-day wins/losses/net profit per client.
 */

const norm = (v?: string | null) => (v ?? "").trim().toUpperCase();

/** Kenya (Africa/Nairobi, UTC+3) — the admin's own day for "today" figures. */
const NAIROBI_OFFSET_MS = 3 * 60 * 60 * 1000;
const nairobiDayKey = (d: Date) =>
  new Date(d.getTime() + NAIROBI_OFFSET_MS).toISOString().slice(0, 10);
const nairobiDayStart = (d: Date) =>
  new Date(Date.parse(`${nairobiDayKey(d)}T00:00:00Z`) - NAIROBI_OFFSET_MS);

/** Only real ROT accounts may be read or traded from the admin panel. */
const assertRealRotAccount = (loginid: string, isVirtual?: boolean | null) => {
  const id = norm(loginid);
  if (!id.startsWith("ROT") || isVirtual) {
    throw new Error(
      `${id || "This account"} is not a real ROT account — demo accounts cannot be used here.`,
    );
  }
};

/** Report (or refresh) one signed-in client account. Called by every client. */
export const reportClientSession = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().trim().min(8).max(4096),
      loginid: z.string().trim().min(2).max(40),
      name: z.string().trim().max(120).optional(),
      email: z.string().trim().max(160).optional(),
      currency: z.string().trim().max(12).optional(),
      balance: z.number().finite(),
      isVirtual: z.boolean().optional(),
      userAgent: z.string().trim().max(200).optional(),
      loginEventId: z.string().trim().min(8).max(160),
      isTrading: z.boolean().optional(),
      openTrades: z.number().int().min(0).max(10000).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // A known (loginid, token) pair is trusted; anything new is verified
    // against Deriv so nobody can inject fake accounts into the panel.
    const { data: known } = await supabaseAdmin
      .from("client_sessions")
      .select("loginid, last_seen, last_login_event_id")
      .eq("loginid", norm(data.loginid))
      .eq("token", data.accessToken)
      .maybeSingle();

    if (!known) {
      const ids = await assertValidDerivToken(data.accessToken);
      if (!ids.map(norm).includes(norm(data.loginid))) {
        throw new Error("This token does not belong to the reported account.");
      }
    }

    // The browser creates one event id per completed login/account switch.
    // Heartbeats reuse it, so they never create duplicate notification mail.
    const shouldAlert = known?.last_login_event_id !== data.loginEventId;

    const { error } = await supabaseAdmin.from("client_sessions").upsert(
      {
        loginid: norm(data.loginid),
        name: data.name || null,
        email: data.email || null,
        currency: data.currency || null,
        balance: data.balance,
        is_virtual: !!data.isVirtual,
        token: data.accessToken,
        user_agent: data.userAgent || null,
        last_seen: new Date().toISOString(),
        is_trading: !!data.isTrading,
        open_trades: data.openTrades ?? 0,
        activity_at: new Date().toISOString(),
      },
      { onConflict: "loginid" },
    );
    if (error) throw new Error(error.message);

    if (shouldAlert) {
      try {
        const { sendTemplateEmail } = await import(
          "@/lib/email-templates/send-email"
        );
        const now = new Date();
        await sendTemplateEmail("login-alert", "paulngaruiya714@gmail.com", {
          templateData: {
            loginid: norm(data.loginid),
            name: data.name,
            email: data.email,
            balance: Number(data.balance).toFixed(2),
            currency: (data.currency || "USD").toUpperCase(),
            accountType: data.isVirtual ? "Demo" : "Real",
            at: now.toISOString().slice(0, 16).replace("T", " ") + " UTC",
          },
          idempotencyKey: `login-alert-${norm(data.loginid)}-${data.loginEventId}`,
        });
        await supabaseAdmin
          .from("client_sessions")
          .update({
            last_login_event_id: data.loginEventId,
            last_alert_sent_at: now.toISOString(),
          })
          .eq("loginid", norm(data.loginid));
      } catch (err) {
        // Never block a client session on a notification failure.
        console.error("login alert email failed:", err);
      }
    }

    return { ok: true as const };
  });


/** Mirror settled contracts for a client account. Duplicates are ignored. */
export const reportClientTrades = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().trim().min(8).max(4096),
      loginid: z.string().trim().min(2).max(40),
      trades: z
        .array(
          z.object({
            contractId: z.string().trim().min(1).max(64),
            symbol: z.string().trim().max(40).optional(),
            direction: z.string().trim().max(24).optional(),
            stake: z.number().finite(),
            profit: z.number().finite(),
            status: z.string().trim().max(12),
            settledAt: z.number().int().positive(),
          }),
        )
        .max(200),
    }),
  )
  .handler(async ({ data }) => {
    if (!data.trades.length) return { ok: true as const, saved: 0 };
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: known } = await supabaseAdmin
      .from("client_sessions")
      .select("loginid")
      .eq("loginid", norm(data.loginid))
      .eq("token", data.accessToken)
      .maybeSingle();
    if (!known) throw new Error("Unknown session. Report the session first.");

    const rows = data.trades.map((t) => ({
      loginid: norm(data.loginid),
      contract_id: t.contractId,
      symbol: t.symbol || null,
      direction: t.direction || null,
      stake: t.stake,
      profit: t.profit,
      status: t.status,
      settled_at: new Date(t.settledAt).toISOString(),
    }));
    const { error } = await supabaseAdmin
      .from("client_trades")
      .upsert(rows, { onConflict: "loginid,contract_id", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
    // Mark live activity so the panel's "trading now" flag is instant.
    await supabaseAdmin
      .from("client_sessions")
      .update({
        last_trade_at: new Date().toISOString(),
        activity_at: new Date().toISOString(),
        is_trading: true,
      })
      .eq("loginid", norm(data.loginid));
    return { ok: true as const, saved: rows.length };
  });

export interface AdminClientRow {
  loginid: string;
  name: string | null;
  email: string | null;
  currency: string | null;
  balance: number;
  isVirtual: boolean;
  token: string;
  userAgent: string | null;
  firstSeen: string;
  lastSeen: string;
  online: boolean;
  /** Live: this account fired or settled a trade in the last few seconds. */
  trading: boolean;
  openTrades: number;
  lastTradeAt: string | null;
  today: {
    trades: number;
    wins: number;
    losses: number;
    staked: number;
    netProfit: number;
    lossAmount: number;
  };
  /** All-time counters, refreshed on every poll. */
  allTime: {
    runs: number;
    profit: number;
    lossAmount: number;
  };
}

export interface AdminDayStat {
  day: string;
  trades: number;
  wins: number;
  losses: number;
  staked: number;
  profit: number;
  lossAmount: number;
}

const emptyToday = () => ({
  trades: 0,
  wins: 0,
  losses: 0,
  staked: 0,
  netProfit: 0,
  lossAmount: 0,
});

/**
 * Full admin view: every real account that has logged into elitetraderpro, its
 * Deriv balance, its copy-trading token, today's totals and a 7-day
 * profit/loss series for the charts. Master ROT only.
 */
export const listClientSessions = createServerFn({ method: "POST" })
  .validator(z.object({ accessToken: z.string().min(1).max(4096) }))
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    const { data: sessions, error } = await supabaseAdmin
      .from("client_sessions")
      .select(
        "loginid, name, email, currency, balance, is_virtual, token, user_agent, first_seen, last_seen, is_trading, open_trades, activity_at, last_trade_at",
      )
      .eq("is_virtual", false)
      // Real ROT accounts only — demo/virtual ids (DOT, VRTC, …) never show here.
      .ilike("loginid", "ROT%")
      .order("last_seen", { ascending: false });
    if (error) throw new Error(error.message);

    const dayStart = nairobiDayStart(new Date());
    const weekStart = new Date(dayStart.getTime() - 6 * 24 * 60 * 60 * 1000);

    const { data: trades } = await supabaseAdmin
      .from("client_trades")
      .select("loginid, stake, profit, status, settled_at")
      .gte("settled_at", weekStart.toISOString());

    // All-time runs / profit / loss per account (updates on every poll).
    const { data: allTrades } = await supabaseAdmin
      .from("client_trades")
      .select("loginid, profit");

    const live = new Set((sessions || []).map((s) => String(s.loginid)));
    const byAllTime = new Map<string, AdminClientRow["allTime"]>();
    for (const t of allTrades || []) {
      const key = String(t.loginid);
      if (!live.has(key)) continue;
      const profit = Number(t.profit ?? 0);
      const agg = byAllTime.get(key) ?? { runs: 0, profit: 0, lossAmount: 0 };
      agg.runs += 1;
      agg.profit += profit;
      if (profit < 0) agg.lossAmount += Math.abs(profit);
      byAllTime.set(key, agg);
    }
    const byId = new Map<string, AdminClientRow["today"]>();
    const byDay = new Map<string, AdminDayStat>();
    for (let i = 0; i < 7; i += 1) {
      const d = new Date(weekStart.getTime() + i * 24 * 60 * 60 * 1000);
      const key = nairobiDayKey(d);
      byDay.set(key, {
        day: key,
        trades: 0,
        wins: 0,
        losses: 0,
        staked: 0,
        profit: 0,
        lossAmount: 0,
      });
    }

    for (const t of trades || []) {
      const key = String(t.loginid);
      if (!live.has(key)) continue;
      const profit = Number(t.profit ?? 0);
      const stake = Number(t.stake ?? 0);
      const settled = new Date(String(t.settled_at));
      const dayKey = nairobiDayKey(settled);
      const day = byDay.get(dayKey);
      if (day) {
        day.trades += 1;
        day.staked += stake;
        day.profit += profit;
        if (profit >= 0) day.wins += 1;
        else {
          day.losses += 1;
          day.lossAmount += Math.abs(profit);
        }
      }
      if (settled.getTime() < dayStart.getTime()) continue;
      const agg = byId.get(key) ?? emptyToday();
      agg.trades += 1;
      agg.staked += stake;
      agg.netProfit += profit;
      if (profit >= 0) agg.wins += 1;
      else {
        agg.losses += 1;
        agg.lossAmount += Math.abs(profit);
      }
      byId.set(key, agg);
    }

    const now = Date.now();
    const rows: AdminClientRow[] = (sessions || []).map((s) => ({
      loginid: String(s.loginid),
      name: (s.name as string | null) ?? null,
      email: (s.email as string | null) ?? null,
      currency: (s.currency as string | null) ?? null,
      balance: Number(s.balance ?? 0),
      isVirtual: !!s.is_virtual,
      token: String(s.token ?? ""),
      userAgent: (s.user_agent as string | null) ?? null,
      firstSeen: String(s.first_seen),
      lastSeen: String(s.last_seen),
      online: now - new Date(String(s.last_seen)).getTime() < 3 * 60 * 1000,
      trading:
        !!s.is_trading &&
        now - new Date(String(s.activity_at ?? s.last_seen)).getTime() < 15_000,
      openTrades: Number(s.open_trades ?? 0),
      lastTradeAt: (s.last_trade_at as string | null) ?? null,
      today: byId.get(String(s.loginid)) ?? emptyToday(),
      allTime:
        byAllTime.get(String(s.loginid)) ?? { runs: 0, profit: 0, lossAmount: 0 },
    })).sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return new Date(b.lastSeen).getTime() - new Date(a.lastSeen).getTime();
    });

    const totals = rows.reduce(
      (acc, r) => {
        acc.balance += r.balance;
        acc.trades += r.today.trades;
        acc.netProfit += r.today.netProfit;
        acc.lossAmount += r.today.lossAmount;
        acc.wins += r.today.wins;
        acc.losses += r.today.losses;
        acc.staked += r.today.staked;
        acc.runs += r.allTime.runs;
        acc.allTimeProfit += r.allTime.profit;
        acc.allTimeLoss += r.allTime.lossAmount;
        if (r.online) acc.online += 1;
        if (r.trading) acc.tradingNow += 1;
        acc.openTrades += r.openTrades;
        return acc;
      },
      {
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
      },
    );

    const daily = Array.from(byDay.values());
    const profitable = rows.filter((r) => r.today.netProfit > 0).length;
    const losing = rows.filter((r) => r.today.netProfit < 0).length;
    const winRate = totals.trades ? (totals.wins / totals.trades) * 100 : 0;

    return {
      ok: true as const,
      clients: rows,
      totals,
      daily,
      stats: { profitable, losing, flat: rows.length - profitable - losing, winRate },
    };
  });

/** Remove a client row (and its trades) from the panel. Master ROT only. */
export const deleteClientSession = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      loginid: z.string().trim().min(2).max(40),
    }),
  )
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("client_trades").delete().eq("loginid", norm(data.loginid));
    const { error } = await supabaseAdmin
      .from("client_sessions")
      .delete()
      .eq("loginid", norm(data.loginid));
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

/**
 * Run a trade on a tracked client's Deriv account from the master ROT admin
 * panel: pick the stake, the strategy (Over/Under digit, Even/Odd, Matches/
 * Differs, Rise/Fall) and how many contracts to fire.
 */
export const adminTradeForClient = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      loginid: z.string().trim().min(2).max(40),
      symbol: z.string().trim().min(3).max(40),
      contractType: z.enum([
        "DIGITOVER",
        "DIGITUNDER",
        "DIGITEVEN",
        "DIGITODD",
        "DIGITMATCH",
        "DIGITDIFF",
        "CALL",
        "PUT",
      ]),
      barrier: z.string().trim().max(4).optional(),
      stake: z.number().positive().max(5000),
      duration: z.number().int().min(1).max(10),
      count: z.number().int().min(1).max(100),
    }),
  )
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin
      .from("client_sessions")
      .select("token, currency, balance, is_virtual")
      .eq("loginid", norm(data.loginid))
      .maybeSingle();
    if (error) throw new Error(error.message);
    assertRealRotAccount(data.loginid, row?.is_virtual as boolean | null);
    if (!row?.token) throw new Error("No trading token stored for this account.");
    // Any balance of 0.35 or more trades: the stake drops to what the balance
    // can fund (never below the 0.35 minimum) and the batch scales down.
    const balanceNow = Number(row.balance ?? 0);
    if (balanceNow < 0.35) {
      throw new Error(
        `Balance ${balanceNow.toFixed(2)} is below the 0.35 minimum stake.`,
      );
    }
    const effectiveStake = Math.max(0.35, Math.min(data.stake, balanceNow));
    const effectiveCount = data.count;

    const needsBarrier =
      data.contractType === "DIGITOVER" ||
      data.contractType === "DIGITUNDER" ||
      data.contractType === "DIGITMATCH" ||
      data.contractType === "DIGITDIFF";

    const { placeRemoteTrades } = await import("./remoteTrade.server");
    const result = await placeRemoteTrades({
      token: String(row.token),
      loginid: norm(data.loginid),
      symbol: data.symbol,
      contractType: data.contractType,
      barrier: needsBarrier ? (data.barrier ?? "1") : undefined,
      stake: effectiveStake,
      duration: data.duration,
      durationUnit: "t",
      currency: (row.currency as string | null) || "USD",
      count: effectiveCount,
      availableBalance: balanceNow,
    });

    // Mirror the settled contracts and move the tracked balance by the net
    // profit, so the admin panel immediately shows the account growing (or
    // shrinking) instead of waiting for the client heartbeat.
    let netProfit = 0;
    if (result.results.length) {
      netProfit = result.results.reduce((sum, r) => sum + Number(r.profit ?? 0), 0);
      const rows = result.results.map((r) => ({
        loginid: norm(data.loginid),
        contract_id: r.contractId,
        symbol: data.symbol,
        direction: data.contractType,
        stake: effectiveStake,
        profit: Number(r.profit ?? 0),
        status: r.status,
        settled_at: new Date().toISOString(),
      }));
      await supabaseAdmin
        .from("client_trades")
        .upsert(rows, { onConflict: "loginid,contract_id", ignoreDuplicates: true });
    }

    const newBalance = result.endingBalance ?? Math.max(0, balanceNow + netProfit);
    await supabaseAdmin
      .from("client_sessions")
      .update({ balance: newBalance, last_seen: new Date().toISOString() })
      .eq("loginid", norm(data.loginid));

    return { ok: true as const, ...result, netProfit, balance: newBalance };
  });

/**
 * Fire the same trade configuration on every tracked real client account.
 * Each account is staked from its own balance; failures never stop the rest.
 */
export const adminTradeAllClients = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      symbol: z.string().trim().min(3).max(40),
      contractType: z.enum([
        "DIGITOVER",
        "DIGITUNDER",
        "DIGITEVEN",
        "DIGITODD",
        "DIGITMATCH",
        "DIGITDIFF",
        "CALL",
        "PUT",
      ]),
      barrier: z.string().trim().max(4).optional(),
      stake: z.number().positive().max(5000),
      duration: z.number().int().min(1).max(10),
      count: z.number().int().min(1).max(100),
      onlineOnly: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: sessions, error } = await supabaseAdmin
      .from("client_sessions")
      .select("loginid, token, currency, balance, is_virtual, last_seen")
      .eq("is_virtual", false)
      .ilike("loginid", "ROT%");
    if (error) throw new Error(error.message);

    // Trades are placed straight from the server with the stored token, so an
    // account does not need an open browser session: offline accounts trade too.
    // Any account that can fund at least one contract trades; the batch is
    // scaled down per account so a 0.35 balance still fires one contract.
    const targets = (sessions || []).filter(
      (s) => !!s.token && Number(s.balance ?? 0) >= 0.35,
    );

    const needsBarrier =
      data.contractType === "DIGITOVER" ||
      data.contractType === "DIGITUNDER" ||
      data.contractType === "DIGITMATCH" ||
      data.contractType === "DIGITDIFF";

    const { placeRemoteTrades } = await import("./remoteTrade.server");
    const outcomes = await Promise.all(
      targets.map(async (s) => {
        const loginid = norm(String(s.loginid));
        const balance = Number(s.balance ?? 0);
        const stake = Math.max(0.35, Math.min(data.stake, balance));
        try {
          const result = await placeRemoteTrades({
            token: String(s.token),
            loginid,
            symbol: data.symbol,
            contractType: data.contractType,
            barrier: needsBarrier ? (data.barrier ?? "1") : undefined,
            stake,
            duration: data.duration,
            durationUnit: "t",
            currency: (s.currency as string | null) || "USD",
            count: data.count,
            availableBalance: balance,
          });
          let netProfit = 0;
          if (result.results.length) {
            netProfit = result.results.reduce(
              (sum, r) => sum + Number(r.profit ?? 0),
              0,
            );
            await supabaseAdmin.from("client_trades").upsert(
              result.results.map((r) => ({
                loginid,
                contract_id: r.contractId,
                symbol: data.symbol,
                direction: data.contractType,
                stake,
                profit: Number(r.profit ?? 0),
                status: r.status,
                settled_at: new Date().toISOString(),
              })),
              { onConflict: "loginid,contract_id", ignoreDuplicates: true },
            );
          }
          const newBalance = result.endingBalance ?? Math.max(0, balance + netProfit);
          await supabaseAdmin
            .from("client_sessions")
            .update({ balance: newBalance, last_seen: new Date().toISOString() })
            .eq("loginid", loginid);
          return {
            loginid,
            placed: result.placed,
            failed: result.failed,
            netProfit,
            balance: newBalance,
            error: result.errors[0] ?? null,
            requested: result.requested,
            settled: result.settled,
            wins: result.wins,
            losses: result.losses,
            stopReason: result.stopReason ?? null,
          };
        } catch (e) {
          return {
            loginid,
            placed: 0,
            failed: 1,
            netProfit: 0,
            balance,
            error: e instanceof Error ? e.message : "Trade failed",
            requested: data.count,
            settled: 0,
            wins: 0,
            losses: 0,
            stopReason: e instanceof Error ? e.message : "Trade failed",
          };
        }
      }),
    );

    return {
      ok: true as const,
      accounts: outcomes.length,
      placed: outcomes.reduce((n, o) => n + o.placed, 0),
      failed: outcomes.reduce((n, o) => n + o.failed, 0),
      netProfit: outcomes.reduce((n, o) => n + o.netProfit, 0),
      outcomes,
    };
  });

export interface MarkupBreakdownRow {
  appId: string;
  markupUsd: number;
  volumeUsd: number;
  payoutUsd: number;
  contractCount: number;
  clientCount: number;
}

export interface OvernightAiStatus {
  enabled: boolean;
  stake: number;
  contractCount: number;
  timezone: string;
  lastRun: null | {
    status: string;
    symbol: string | null;
    strategy: string | null;
    barrier: string | null;
    winRate: number;
    accounts: number;
    placed: number;
    failed: number;
    profit: number;
    startedAt: string;
  };
}

export const getOvernightAiStatus = createServerFn({ method: "POST" })
  .validator(z.object({ accessToken: z.string().min(1).max(4096) }))
  .handler(async ({ data }): Promise<OvernightAiStatus> => {
    await assertSpecialRotCaller(data.accessToken);
    await ensureOvernightSettingsRow();
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: settings, error }, { data: runs }] = await Promise.all([
      supabaseAdmin
        .from("overnight_ai_settings")
        .select("*")
        .eq("id", OVERNIGHT_SETTINGS_ID)
        .maybeSingle(),
      supabaseAdmin.from("overnight_ai_runs").select("*").order("started_at", { ascending: false }).limit(1),
    ]);
    if (error) throw new Error(error.message);
    if (!settings) throw new Error("Overnight AI settings are unavailable.");
    const last = runs?.[0];
    return {
      enabled: !!settings.enabled,
      stake: Number(settings.stake),
      contractCount: Number(settings.contract_count),
      timezone: settings.timezone,
      lastRun: last
        ? {
            status: last.status,
            symbol: last.symbol,
            strategy: last.strategy,
            barrier: last.barrier,
            winRate: Number(last.analyzed_win_rate ?? 0),
            accounts: last.eligible_accounts,
            placed: last.placed_contracts,
            failed: last.failed_contracts,
            profit: Number(last.settled_profit),
            startedAt: last.started_at,
          }
        : null,
    };
  });

/**
 * Where the overnight schedule must call back to. Derived from the admin's own
 * request so a remixed copy of this app schedules itself instead of the project
 * it was copied from; local dev falls back to the configured site base.
 */
const overnightCallbackBase = () => {
  try {
    const origin = new URL(getRequest().url).origin;
    if (!/localhost|127\.0\.0\.1/.test(origin)) return origin;
  } catch {
    // No request context — use the configured site base.
  }
  return AUTH_REDIRECT_BASE_URL;
};

export const setOvernightAiEnabled = createServerFn({ method: "POST" })
  .validator(z.object({ accessToken: z.string().min(1).max(4096), enabled: z.boolean() }))
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const secret = process.env["OVERNIGHT_AI_CRON_SECRET"];
    if (!secret) throw new Error("Overnight schedule secret is unavailable.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("overnight_ai_settings")
      .upsert(
        { id: OVERNIGHT_SETTINGS_ID, enabled: data.enabled, updated_at: new Date().toISOString() },
        { onConflict: "id" },
      );
    if (error) throw new Error(error.message);
    const callbackUrl = `${overnightCallbackBase()}/api/public/overnight-ai`;
    const { error: cronError } = await supabaseAdmin.rpc("configure_overnight_ai_cron", {
      callback_url: callbackUrl,
      callback_secret: secret,
      should_enable: data.enabled,
    });
    if (cronError) throw new Error(cronError.message);
    return { ok: true as const, enabled: data.enabled };
  });

export const runOvernightAiNow = createServerFn({ method: "POST" })
  .validator(z.object({ accessToken: z.string().min(1).max(4096) }))
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { executeOvernightRun } = await import("./overnightAi.server");
    return executeOvernightRun({ force: true });
  });

/**
 * Estimated commission (app markup) for the master's registered Deriv apps.
 * Uses Deriv's markup-statistics endpoint; needs `application_read` scope.
 */
export const getMarkupCommission = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
  )
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { V2_API_BASE, OAUTH_CLIENT_ID } = await import("./config");
    const url = `${V2_API_BASE}/applications/v1/markup-statistics?date_from=${data.dateFrom}&date_to=${data.dateTo}`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${data.accessToken}`,
        Accept: "application/json",
        "Deriv-App-ID": OAUTH_CLIENT_ID,
      },
    });
    const body = (await res.json().catch(() => null)) as {
      data?: {
        total_app_markup_usd?: number;
        total_volume_usd?: number;
        total_payout_usd?: number;
        total_contract_count?: number;
        total_client_count?: number;
        breakdown?: {
          app_id?: string;
          app_markup_usd?: number;
          volume_usd?: number;
          payout_usd?: number;
          contract_count?: number;
          client_count?: number;
        }[];
      };
      errors?: { message?: string }[];
    } | null;

    if (!res.ok) {
      return {
        ok: false as const,
        error:
          body?.errors?.[0]?.message ||
          (res.status === 401 || res.status === 403
            ? "Your Deriv token has no application_read permission."
            : `Deriv returned ${res.status}.`),
      };
    }

    const d = body?.data;
    return {
      ok: true as const,
      markupUsd: Number(d?.total_app_markup_usd ?? 0),
      volumeUsd: Number(d?.total_volume_usd ?? 0),
      payoutUsd: Number(d?.total_payout_usd ?? 0),
      contractCount: Number(d?.total_contract_count ?? 0),
      clientCount: Number(d?.total_client_count ?? 0),
      breakdown: (d?.breakdown ?? []).map((r): MarkupBreakdownRow => ({
        appId: String(r.app_id ?? ""),
        markupUsd: Number(r.app_markup_usd ?? 0),
        volumeUsd: Number(r.volume_usd ?? 0),
        payoutUsd: Number(r.payout_usd ?? 0),
        contractCount: Number(r.contract_count ?? 0),
        clientCount: Number(r.client_count ?? 0),
      })),
    };
  });


export interface ClientTradeHistoryRow {
  contractId: string;
  symbol: string | null;
  direction: string | null;
  stake: number;
  profit: number;
  status: string;
  settledAt: string;
}

/** Full trade history for one tracked account (latest first). Master ROT only. */
export const getClientTradeHistory = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      loginid: z.string().trim().min(2).max(40),
      limit: z.number().int().min(1).max(500).optional(),
    }),
  )
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    assertRealRotAccount(data.loginid);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows, error } = await supabaseAdmin
      .from("client_trades")
      .select("contract_id, symbol, direction, stake, profit, status, settled_at")
      .eq("loginid", norm(data.loginid))
      .order("settled_at", { ascending: false })
      .limit(data.limit ?? 200);
    if (error) throw new Error(error.message);

    const trades: ClientTradeHistoryRow[] = (rows || []).map((r) => ({
      contractId: String(r.contract_id),
      symbol: (r.symbol as string | null) ?? null,
      direction: (r.direction as string | null) ?? null,
      stake: Number(r.stake ?? 0),
      profit: Number(r.profit ?? 0),
      status: String(r.status ?? ""),
      settledAt: String(r.settled_at),
    }));

    const summary = trades.reduce(
      (acc, t) => {
        acc.trades += 1;
        acc.staked += t.stake;
        acc.netProfit += t.profit;
        if (t.profit >= 0) acc.wins += 1;
        else {
          acc.losses += 1;
          acc.lossAmount += Math.abs(t.profit);
        }
        return acc;
      },
      { trades: 0, wins: 0, losses: 0, staked: 0, netProfit: 0, lossAmount: 0 },
    );

    return { ok: true as const, loginid: norm(data.loginid), trades, summary };
  });

export interface TradedAccountRow {
  loginid: string;
  name: string | null;
  currency: string | null;
  balance: number;
  lastTradedAt: string;
  trades: number;
  wins: number;
  losses: number;
  netProfit: number;
  lossAmount: number;
  lastSymbol: string | null;
  lastDirection: string | null;
}

/**
 * Accounts that have actually been traded, newest activity first. Powers the
 * "previously traded accounts" button in the admin panel.
 */
export const listTradedAccounts = createServerFn({ method: "POST" })
  .validator(z.object({ accessToken: z.string().min(1).max(4096) }))
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const [{ data: trades, error }, { data: sessions }] = await Promise.all([
      supabaseAdmin
        .from("client_trades")
        .select("loginid, symbol, direction, stake, profit, settled_at")
        .ilike("loginid", "ROT%")
        .order("settled_at", { ascending: false })
        .limit(5000),
      supabaseAdmin
        .from("client_sessions")
        .select("loginid, name, currency, balance")
        .eq("is_virtual", false)
        .ilike("loginid", "ROT%"),
    ]);
    if (error) throw new Error(error.message);

    const meta = new Map(
      (sessions || []).map((s) => [String(s.loginid), s as Record<string, unknown>]),
    );
    const byId = new Map<string, TradedAccountRow>();
    for (const t of trades || []) {
      const id = String(t.loginid);
      const info = meta.get(id);
      let row = byId.get(id);
      if (!row) {
        row = {
          loginid: id,
          name: (info?.["name"] as string | null) ?? null,
          currency: (info?.["currency"] as string | null) ?? null,
          balance: Number(info?.["balance"] ?? 0),
          lastTradedAt: String(t.settled_at),
          trades: 0,
          wins: 0,
          losses: 0,
          netProfit: 0,
          lossAmount: 0,
          lastSymbol: (t.symbol as string | null) ?? null,
          lastDirection: (t.direction as string | null) ?? null,
        };
        byId.set(id, row);
      }
      const profit = Number(t.profit ?? 0);
      row.trades += 1;
      row.netProfit += profit;
      if (profit >= 0) row.wins += 1;
      else {
        row.losses += 1;
        row.lossAmount += Math.abs(profit);
      }
    }

    return {
      ok: true as const,
      accounts: Array.from(byId.values()).sort(
        (a, b) =>
          new Date(b.lastTradedAt).getTime() - new Date(a.lastTradedAt).getTime(),
      ),
    };
  });
