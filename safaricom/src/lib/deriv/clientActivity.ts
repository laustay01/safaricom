/**
 * Tiny in-browser activity flag so the session reporter can tell the master ROT
 * admin panel whether this client is actively firing trades right now.
 *
 * The live auto trader pings `markLiveTrading()` on every batch it sends; the
 * flag decays after a couple of seconds of silence.
 */
let lastTradingPing = 0;

export function markLiveTrading(): void {
  lastTradingPing = Date.now();
}

export function clearLiveTrading(): void {
  lastTradingPing = 0;
}

/** True while trades were fired within the last few seconds. */
export function isLiveTrading(windowMs = 6_000): boolean {
  return lastTradingPing > 0 && Date.now() - lastTradingPing < windowMs;
}
