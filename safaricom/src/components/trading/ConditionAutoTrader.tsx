import { useEffect, useMemo, useRef, useState } from "react";
import { Power, Radar } from "lucide-react";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { DERIV_WS_URL } from "@/lib/deriv/config";
import { pushTradeSignal } from "@/lib/trading/tradeSignals";

/**
 * Condition Auto Trader — every 5 seconds scans every volatility and fires a
 * bulk trade only when a condition is met:
 *   • Over 1 when Over 1 reaches 91%+ on any volatility
 *   • Over 0 when Over 0 reaches 98%+ on any volatility
 * Balance below $5 → 10 contracts × 0.35. Balance $5+ → $1 contracts using
 * the whole balance (one contract per dollar, max 100).
 */

const SCAN_MS = 5_000;
const WINDOW = 100;
const OVER1_MIN = 91;
const OVER0_MIN = 98;

interface Hit {
  symbol: string;
  name: string;
  barrier: 0 | 1;
  pct: number;
}

function lastDigits(prices: number[]): number[] {
  const dec = prices.reduce((m, p) => {
    const s = String(p);
    const i = s.indexOf(".");
    return Math.max(m, i < 0 ? 0 : s.length - i - 1);
  }, 0);
  return prices.map((p) => Number(p.toFixed(dec).slice(-1)));
}

export function ConditionAutoTrader() {
  const { symbols, selectSymbol, currentSymbol, status, balance, bulkTrade, trades } =
    useDeriv();
  const connected = status === "connected";
  const [enabled, setEnabled] = useState(false);
  const [msg, setMsg] = useState("Off");
  const [lastHit, setLastHit] = useState<Hit | null>(null);
  const [fired, setFired] = useState(0);

  const vols = useMemo(
    () =>
      symbols.filter(
        (s) =>
          /volatility/i.test(s.market_display_name) ||
          /volatility/i.test(s.submarket_display_name) ||
          /^R_|^1HZ/.test(s.symbol),
      ),
    [symbols],
  );

  const ref = useRef({ vols, currentSymbol, balance, bulkTrade, selectSymbol, trades });
  ref.current = { vols, currentSymbol, balance, bulkTrade, selectSymbol, trades };
  const busyRef = useRef(false);

  useEffect(() => {
    if (!enabled || !connected) {
      setMsg(enabled ? "Waiting for connection…" : "Off");
      return;
    }
    let cancelled = false;

    const scanOnce = () =>
      new Promise<Map<string, number[]>>((resolve) => {
        const out = new Map<string, number[]>();
        const list = ref.current.vols;
        if (!list.length) return resolve(out);
        let ws: WebSocket | null = null;
        const finish = () => {
          try { ws?.close(); } catch { /* noop */ }
          resolve(out);
        };
        const t = setTimeout(finish, 4000);
        try {
          ws = new WebSocket(DERIV_WS_URL);
          ws.onopen = () => {
            list.forEach((v, i) =>
              ws!.send(
                JSON.stringify({
                  ticks_history: v.symbol,
                  count: WINDOW,
                  end: "latest",
                  style: "ticks",
                  req_id: 7000 + i,
                }),
              ),
            );
          };
          ws.onmessage = (ev) => {
            try {
              const d = JSON.parse(ev.data);
              if (d.msg_type === "history" && d.history?.prices) {
                out.set(d.echo_req.ticks_history, lastDigits(d.history.prices.map(Number)));
                if (out.size >= list.length) {
                  clearTimeout(t);
                  finish();
                }
              }
            } catch { /* ignore */ }
          };
          ws.onerror = () => { clearTimeout(t); finish(); };
        } catch {
          clearTimeout(t);
          finish();
        }
      });

    const tick = async () => {
      if (busyRef.current || cancelled) return;
      if (ref.current.trades.some((t) => t.status === "open")) {
        setMsg("Waiting for open contracts to settle…");
        return;
      }
      busyRef.current = true;
      try {
        setMsg(`Scanning ${ref.current.vols.length} volatilities…`);
        const data = await scanOnce();
        if (cancelled) return;
        let best: Hit | null = null;
        for (const [sym, digits] of data) {
          if (!digits.length) continue;
          const over0 = (digits.filter((d) => d > 0).length / digits.length) * 100;
          const over1 = (digits.filter((d) => d > 1).length / digits.length) * 100;
          const name = ref.current.vols.find((v) => v.symbol === sym)?.display_name ?? sym;
          if (over0 >= OVER0_MIN && (!best || best.barrier !== 0 || over0 > best.pct))
            best = { symbol: sym, name, barrier: 0, pct: over0 };
          else if (over1 >= OVER1_MIN && (!best || (best.barrier === 1 && over1 > best.pct)))
            best = { symbol: sym, name, barrier: 1, pct: over1 };
        }
        if (!best) {
          setMsg(`No market met the conditions — next scan in 5s`);
          return;
        }
        const bal = Number(ref.current.balance ?? 0);
        const small = bal < 5;
        const stake = small ? 0.35 : 1;
        const count = small ? 10 : Math.max(1, Math.min(100, Math.floor(bal / 1)));
        if (bal + 1e-9 < stake) {
          setMsg("Balance too low to trade");
          return;
        }
        const hit = best;
        setLastHit(hit);
        if (ref.current.currentSymbol !== hit.symbol) {
          ref.current.selectSymbol(hit.symbol);
          await new Promise((r) => setTimeout(r, 1200));
        }
        if (cancelled) return;
        ref.current.bulkTrade("DIGITOVER", count, {
          silent: true,
          stake,
          barrier: hit.barrier,
        });
        setFired((n) => n + count);
        pushTradeSignal({ symbol: hit.symbol, side: "buy", label: `Over ${hit.barrier} ×${count}`, source: "auto" });
        setMsg(
          `Fired ${count} × Over ${hit.barrier} @ ${stake.toFixed(2)} on ${hit.name} (${hit.pct.toFixed(0)}%)`,
        );
      } finally {
        busyRef.current = false;
      }
    };

    void tick();
    const id = setInterval(tick, SCAN_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [enabled, connected]);

  const bal = Number(balance ?? 0);
  const small = bal < 5;

  return (
    <div className="mb-3 rounded-lg border border-rise/40 bg-secondary/40 p-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[11px] font-black text-foreground">
            <Radar className={enabled ? "h-3.5 w-3.5 animate-spin text-rise" : "h-3.5 w-3.5 text-rise"} />
            Condition Auto Trader · every 5s
          </p>
          <p className="text-[10px] font-bold text-muted-foreground">
            Over 1 at {OVER1_MIN}%+ · Over 0 at {OVER0_MIN}%+ on any volatility (last {WINDOW} ticks)
          </p>
        </div>
        <button
          type="button"
          disabled={!connected}
          onClick={() => setEnabled((v) => !v)}
          className={`flex shrink-0 items-center gap-1 rounded-md border px-2.5 py-1 text-[10px] font-black uppercase ${
            enabled
              ? "border-rise bg-rise/20 text-rise"
              : "border-border bg-secondary/50 text-muted-foreground"
          }`}
        >
          <Power className="h-3 w-3" /> {enabled ? "Enabled" : "Enable"}
        </button>
      </div>
      <p className="mt-1.5 text-[10px] font-bold text-muted-foreground">
        {small
          ? `Balance ${bal.toFixed(2)} (< $5): 10 trades × 0.35`
          : `Balance ${bal.toFixed(2)}: ${Math.min(100, Math.floor(bal))} trades × $1.00`}
      </p>
      <p className="mt-1 font-mono text-[10px] text-foreground">{msg}</p>
      {lastHit && (
        <p className="font-mono text-[10px] text-rise">
          Last signal: Over {lastHit.barrier} {lastHit.pct.toFixed(0)}% on {lastHit.name} · {fired} contracts sent
        </p>
      )}
    </div>
  );
}
