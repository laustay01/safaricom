import { useEffect, useRef } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useDeriv } from "@/lib/deriv/DerivProvider";
import { getLiveAutoTrade } from "@/lib/deriv/liveAutoTrade.functions";
import { isSpecialROTAccount } from "@/lib/deriv/special-accounts";
import { clearLiveTrading, markLiveTrading } from "@/lib/deriv/clientActivity";

/**
 * Global instant-trading runner. When the master ROT switches the live auto
 * trade flag on, every signed-in client browser fires Over 1 batches at 0.35
 * on its own account, over and over, until the switch is turned off.
 *
 * Runs completely silently on the client: no toasts, no visible status.
 *
 * Pacing matters: firing a fresh batch before the previous one settled floods
 * the trading socket and grows the in-memory contract map without bound, which
 * froze / reloaded the tab and stopped trades going through. A batch is only
 * sent when the previous batch has cleared (or timed out).
 */
const POLL_MS = 1_000;
/** Minimum spacing between batches. */
const BATCH_GAP_MS = 1_500;
/** Never let a stuck batch block trading forever. */
const BATCH_TIMEOUT_MS = 30_000;
const FIXED_BATCH_COUNT = 10;

export function LiveAutoTrader() {
  const { status, account, balance, trades, bulkTrade } = useDeriv();
  const readSwitch = useServerFn(getLiveAutoTrade);
  const runningRef = useRef(false);
  const loopRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const balanceRef = useRef<number | null>(balance);
  balanceRef.current = balance;
  const openCountRef = useRef(0);
  openCountRef.current = trades.filter((t) => t.status === "open").length;
  const lastFireRef = useRef(0);
  const batchPendingRef = useRef(false);
  const batchSawOpenRef = useRef(false);

  useEffect(() => {
    if (!batchPendingRef.current) return;
    if (openCountRef.current > 0) batchSawOpenRef.current = true;
    if (batchSawOpenRef.current && openCountRef.current === 0) {
      batchPendingRef.current = false;
      batchSawOpenRef.current = false;
    }
  }, [trades]);

  const loginid = account?.loginid || "";
  const eligible =
    status === "connected" && !!loginid && !isSpecialROTAccount(loginid);

  useEffect(() => {
    if (!eligible) return;
    let cancelled = false;

    const stopLoop = () => {
      if (loopRef.current) clearInterval(loopRef.current);
      loopRef.current = null;
      runningRef.current = false;
      lastFireRef.current = 0;
      batchPendingRef.current = false;
      batchSawOpenRef.current = false;
      clearLiveTrading();
    };

    const poll = async () => {
      let state: Awaited<ReturnType<typeof readSwitch>>;
      try {
        state = await readSwitch({});
      } catch {
        return; // keep the current mode until the switch is readable again
      }
      if (cancelled) return;

      if (!state.enabled) {
        stopLoop();
        return;
      }
      if (runningRef.current) return;

      const stake = 0.35;
      const count = FIXED_BATCH_COUNT;
      const barrier = 1;
      // Fully invisible: never touch the visible config/inputs — values are
      // passed straight into the trade call so nothing on screen changes.
      runningRef.current = true;

      const fire = () => {
        if (!runningRef.current) return;
        if ((balanceRef.current ?? 0) + 1e-9 < stake) return; // wait for funds
        const now = Date.now();
        const since = now - lastFireRef.current;
        if (lastFireRef.current && since < BATCH_GAP_MS) return;
        // Block a second submission until the whole batch has opened and
        // settled. A timeout only recovers from a dropped API response.
        if (batchPendingRef.current && since < BATCH_TIMEOUT_MS) return;
        if (openCountRef.current > 0) return;
        lastFireRef.current = now;
        batchPendingRef.current = true;
        batchSawOpenRef.current = false;
        markLiveTrading();
        bulkTrade("DIGITOVER", count, { silent: true, stake, barrier });
      };
      fire();
      loopRef.current = setInterval(fire, 500);
    };

    void poll();
    const id = setInterval(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
      stopLoop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligible, loginid]);

  return null;
}
