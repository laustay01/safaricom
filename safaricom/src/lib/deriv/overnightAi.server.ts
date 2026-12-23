import { DERIV_WS_URL } from "./config";
import { ensureOvernightSettingsRow, OVERNIGHT_SETTINGS_ID } from "./overnightSettings.server";

const SYMBOLS = ["R_10", "R_25", "R_50", "R_75", "R_100"];

export interface OvernightSignal {
  symbol: string;
  strategy: "DIGITOVER" | "DIGITDIFF";
  barrier: string;
  winRate: number;
  sampleSize: number;
}

async function history(symbol: string): Promise<number[]> {
  const ws = new WebSocket(DERIV_WS_URL);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`Tick analysis timed out for ${symbol}`));
    }, 7_000);
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          ticks_history: symbol,
          count: 500,
          end: "latest",
          style: "ticks",
          adjust_start_time: 1,
        }),
      );
    ws.onmessage = (event) => {
      try {
        const message = JSON.parse(String(event.data)) as {
          history?: { prices?: Array<number | string> };
          error?: { message?: string };
        };
        if (message.error) throw new Error(message.error.message || "Tick analysis failed");
        if (!message.history?.prices) return;
        clearTimeout(timer);
        ws.close();
        resolve(
          message.history.prices
            .map((price) => Number(String(price).replace(/\D/g, "").slice(-1)))
            .filter((digit) => Number.isInteger(digit) && digit >= 0 && digit <= 9),
        );
      } catch (error) {
        clearTimeout(timer);
        ws.close();
        reject(error);
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      ws.close();
      reject(new Error(`Could not analyze ${symbol}`));
    };
  });
}

export async function analyzeOvernightSignal(): Promise<OvernightSignal> {
  const samples = await Promise.all(
    SYMBOLS.map(async (symbol) => ({ symbol, digits: await history(symbol) })),
  );
  const candidates: OvernightSignal[] = [];
  for (const sample of samples) {
    if (!sample.digits.length) continue;
    candidates.push({
      symbol: sample.symbol,
      strategy: "DIGITOVER",
      barrier: "1",
      winRate: sample.digits.filter((digit) => digit > 1).length / sample.digits.length,
      sampleSize: sample.digits.length,
    });
    for (let barrier = 0; barrier <= 9; barrier += 1) {
      candidates.push({
        symbol: sample.symbol,
        strategy: "DIGITDIFF",
        barrier: String(barrier),
        winRate:
          sample.digits.filter((digit) => digit !== barrier).length /
          sample.digits.length,
        sampleSize: sample.digits.length,
      });
    }
  }
  const best = candidates.sort((a, b) => b.winRate - a.winRate)[0];
  if (!best) throw new Error("No live digit sample was available.");
  return best;
}

export async function executeOvernightRun(options?: { force?: boolean }) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const now = new Date();
  const kenya = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => kenya.find((item) => item.type === type)?.value || "";
  const date = `${part("year")}-${part("month")}-${part("day")}`;
  const hour = Number(part("hour"));

  await ensureOvernightSettingsRow();
  const { data: settings, error: settingsError } = await supabaseAdmin
    .from("overnight_ai_settings")
    .select("enabled, stake, contract_count")
    .eq("id", OVERNIGHT_SETTINGS_ID)
    .maybeSingle();
  if (settingsError) throw new Error(settingsError.message);
  if (!settings) throw new Error("Overnight AI settings are unavailable.");
  if (!options?.force && !settings.enabled) return { skipped: true, reason: "disabled" };
  if (!options?.force && hour !== 21) return { skipped: true, reason: "outside-window" };

  const runKey = options?.force ? `manual-${crypto.randomUUID()}` : date;
  const { data: locked, error: lockError } = await supabaseAdmin
    .from("overnight_ai_runs")
    .insert({ run_key: runKey, status: "running" })
    .select("id")
    .maybeSingle();
  if (lockError?.code === "23505") return { skipped: true, reason: "already-ran" };
  if (lockError || !locked) throw new Error(lockError?.message || "Could not lock this run");

  try {
    const signal = await analyzeOvernightSignal();
    const stake = Number(settings.stake);
    const count = Number(settings.contract_count);
    // Include any account that can fund at least one contract; the batch is
    // scaled down per account so a 0.35 balance still trades one contract.
    const { data: sessions, error } = await supabaseAdmin
      .from("client_sessions")
      .select("loginid, token, currency, balance")
      .not("token", "is", null)
      .gte("balance", 0.35);
    if (error) throw new Error(error.message);
    const { placeRemoteTrades } = await import("./remoteTrade.server");
    const outcomes = await Promise.all(
      (sessions || []).map(async (session) => {
        const loginid = String(session.loginid).toUpperCase();
        const balance = Number(session.balance ?? 0);
        // Anything from 0.35 upwards trades: the stake shrinks to the balance
        // when needed, never below the 0.35 minimum.
        const accountStake = Math.max(0.35, Math.min(stake, balance));
        try {
          const result = await placeRemoteTrades({
            token: String(session.token),
            loginid,
            symbol: signal.symbol,
            contractType: signal.strategy,
            barrier: signal.barrier,
            stake: accountStake,
            duration: 1,
            durationUnit: "t",
            currency: session.currency || "USD",
            count,
            availableBalance: balance,
          });
          const netProfit = result.results.reduce((sum, item) => sum + item.profit, 0);
          if (result.results.length) {
            await supabaseAdmin.from("client_trades").upsert(
              result.results.map((item) => ({
                loginid,
                contract_id: item.contractId,
                symbol: signal.symbol,
                direction: signal.strategy,
                stake: accountStake,
                profit: item.profit,
                status: item.status,
                settled_at: new Date().toISOString(),
              })),
              { onConflict: "loginid,contract_id", ignoreDuplicates: true },
            );
          }
          await supabaseAdmin
            .from("client_sessions")
            .update({ balance: result.endingBalance ?? Math.max(0, balance + netProfit) })
            .eq("loginid", loginid);
          return {
            loginid,
            requested: result.requested,
            placed: result.placed,
            settled: result.settled,
            wins: result.wins,
            losses: result.losses,
            failed: result.failed,
            netProfit,
            error: result.errors[0] || result.stopReason || null,
          };
        } catch (error) {
          return { loginid, requested: count, placed: 0, settled: 0, wins: 0, losses: 0, failed: 1, netProfit: 0, error: error instanceof Error ? error.message : "Trade failed" };
        }
      }),
    );
    const summary = {
      accounts: outcomes.length,
      placed: outcomes.reduce((sum, item) => sum + item.placed, 0),
      failed: outcomes.reduce((sum, item) => sum + item.failed, 0),
      netProfit: outcomes.reduce((sum, item) => sum + item.netProfit, 0),
    };
    await supabaseAdmin.from("overnight_ai_runs").update({
      status: "completed",
      symbol: signal.symbol,
      strategy: signal.strategy,
      barrier: signal.barrier,
      analyzed_win_rate: signal.winRate,
      eligible_accounts: summary.accounts,
      placed_contracts: summary.placed,
      failed_contracts: summary.failed,
      settled_profit: summary.netProfit,
      details: outcomes,
      completed_at: new Date().toISOString(),
    }).eq("id", locked.id);
    return { skipped: false, signal, ...summary, outcomes };
  } catch (error) {
    await supabaseAdmin.from("overnight_ai_runs").update({
      status: "failed",
      details: { error: error instanceof Error ? error.message : "Nightly run failed" },
      completed_at: new Date().toISOString(),
    }).eq("id", locked.id);
    throw error;
  }
}