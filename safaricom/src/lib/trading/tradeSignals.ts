import { useSyncExternalStore } from "react";

/** A trade fired by the auto trader / AI scanner, plotted on the AI Signals chart. */
export interface TradeSignal {
  id: string;
  symbol: string;
  epoch: number; // seconds
  side: "buy" | "sell";
  label: string; // e.g. "Over 1 ×10"
  source: "auto" | "scanner";
}

const MAX = 200;
let signals: TradeSignal[] = [];
const listeners = new Set<() => void>();

export function pushTradeSignal(signal: Omit<TradeSignal, "id" | "epoch"> & { epoch?: number }) {
  const entry: TradeSignal = {
    ...signal,
    epoch: signal.epoch ?? Math.floor(Date.now() / 1000),
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  };
  signals = [...signals, entry].slice(-MAX);
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const EMPTY: TradeSignal[] = [];
export function useTradeSignals() {
  return useSyncExternalStore(subscribe, () => signals, () => EMPTY);
}

/** Bullish contract types render as green up-arrows, the rest as down-arrows. */
export function sideForContract(contract: string): "buy" | "sell" {
  return /OVER|DIFF|EVEN|CALL|RISE|ACCU/i.test(contract) ? "buy" : "sell";
}
