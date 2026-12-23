import { useEffect, useRef } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import {
  reportClientSession,
  reportClientTrades,
} from "@/lib/deriv/adminPanel.functions";
import { isLiveTrading } from "@/lib/deriv/clientActivity";

/**
 * Reports the signed-in client account (id, name, email, live balance, trading
 * token), whether it is trading right now, and its settled trades so the master
 * ROT admin panel updates in real time.
 */
const HEARTBEAT_MS = 3_000;
const TRADE_FLUSH_MS = 1_500;

export function ClientReporter() {
  const { status, account, balance, trades } = useDeriv();
  const report = useServerFn(reportClientSession);
  const pushTrades = useServerFn(reportClientTrades);
  const registeredRef = useRef(false);
  const loginEventRef = useRef("");
  const sentRef = useRef<Set<string>>(new Set());
  const balanceRef = useRef<number | null>(balance);
  balanceRef.current = balance;
  const tradesRef = useRef(trades);
  tradesRef.current = trades;

  const loginid = account?.loginid || "";
  const connected = status === "connected" && !!loginid;

  const token = () => {
    try {
      return window.localStorage.getItem("deriv_api_token") || "";
    } catch {
      return "";
    }
  };

  // Session heartbeat: keeps the panel's "online now" list, balances and the
  // live "trading now" indicator fresh.
  useEffect(() => {
    if (!connected) return;
    let cancelled = false;
    let inFlight = false;
    registeredRef.current = false;
    loginEventRef.current =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${loginid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

    const beat = async () => {
      const accessToken = token();
      if (!accessToken || cancelled || inFlight) return;
      const open = tradesRef.current.filter((t) => t.status === "open").length;
      inFlight = true;
      try {
        await report({
          data: {
            accessToken,
            loginid,
            name: account?.email ? account.email.split("@")[0] : undefined,
            email: account?.email,
            currency: account?.currency,
            balance: Number(balanceRef.current ?? account?.balance ?? 0),
            isVirtual: !!account?.is_virtual,
            userAgent:
              typeof navigator !== "undefined"
                ? navigator.userAgent.slice(0, 200)
                : undefined,
            loginEventId: loginEventRef.current,
            isTrading: isLiveTrading() || open > 0,
            openTrades: open,
          },
        });
        registeredRef.current = true;
      } catch {
        /* offline or token not verifiable — retry on next beat */
      } finally {
        inFlight = false;
      }
    };

    void beat();
    const id = setInterval(beat, HEARTBEAT_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, loginid]);

  // Mirror settled contracts in batches so daily P/L is visible to the admin.
  useEffect(() => {
    if (!connected) return;
    let inFlight = false;
    const flush = async () => {
      if (!registeredRef.current || inFlight) return;
      const accessToken = token();
      if (!accessToken) return;
      const pending = tradesRef.current
        .filter(
          (t) =>
            t.status !== "open" &&
            !sentRef.current.has(String(t.contractId ?? t.id)),
        )
        .slice(0, 200)
        .map((t) => ({
          contractId: String(t.contractId ?? t.id),
          symbol: t.symbol,
          direction: t.direction,
          stake: Number(t.buyPrice ?? t.stake ?? 0),
          profit: Number(t.profit ?? 0),
          status: t.status,
          settledAt: t.openedAt || Date.now(),
        }));
      if (!pending.length) return;
      inFlight = true;
      try {
        await pushTrades({ data: { accessToken, loginid, trades: pending } });
        for (const t of pending) sentRef.current.add(t.contractId);
      } catch {
        /* retry on the next tick */
      } finally {
        inFlight = false;
      }
    };
    void flush();
    const id = setInterval(flush, TRADE_FLUSH_MS);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected, loginid, trades.length]);

  return null;
}
