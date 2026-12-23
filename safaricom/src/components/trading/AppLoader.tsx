import { useEffect, useRef, useState } from "react";

const STATUS = ["Connecting market feed", "Calibrating signals", "Preparing trading desk", "Terminal ready"];
const CANDLES = [
  { height: 34, wick: 58, rise: true },
  { height: 55, wick: 79, rise: true },
  { height: 29, wick: 62, rise: false },
  { height: 70, wick: 96, rise: true },
  { height: 44, wick: 72, rise: false },
  { height: 82, wick: 112, rise: true },
  { height: 58, wick: 91, rise: true },
];

/** Matches the CSS timeline in styles.css: 2.1s progress + 0.3s fade-out. */
const LOADER_DONE_MS = 2400;
/** Extra time before the JS safety net removes the loader on its own. */
const SAFETY_MARGIN_MS = 1000;

/**
 * Splash shown on first load. Progress, status text and the fade-out are all
 * CSS animations (see `.app-loader` in styles.css), so the loader runs from
 * the first paint of the server-rendered HTML and always finishes, no matter
 * how long the JS bundle takes to download and hydrate. JS only unmounts it,
 * and also removes it if the CSS animation never ran (stale stylesheet after a
 * hot update, animations disabled by the browser).
 */
export function AppLoader() {
  const [show, setShow] = useState(true);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // If hydration happened after the exit animation already ended, the
    // animationend event fired before React was listening — unmount now.
    const el = ref.current;
    if (el && getComputedStyle(el).visibility === "hidden") {
      setShow(false);
      return;
    }
    // Safety net, timed from page navigation start like the CSS timeline.
    const remaining = Math.max(0, LOADER_DONE_MS + SAFETY_MARGIN_MS - performance.now());
    const id = window.setTimeout(() => setShow(false), remaining);
    return () => window.clearTimeout(id);
  }, []);

  if (!show) return null;

  return (
    <div
      ref={ref}
      className="app-loader fixed inset-0 z-[100] select-none overflow-hidden bg-background"
      role="status"
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget && e.animationName === "loader-exit") setShow(false);
      }}
    >
      <span className="sr-only">Loading elitetrader Pro</span>
      <div className="landing-market-grid absolute inset-0 opacity-20" />
      <div className="loader-market-glow absolute inset-0" />

      <div className="relative flex min-h-full items-center px-6 sm:px-12 lg:px-20" aria-hidden="true">
        <div className="w-full max-w-md">
          <div className="mb-10 flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-md border border-info/30 bg-background/50 font-mono text-sm font-bold text-info">DF</span>
            <div>
              <p className="text-sm font-bold uppercase tracking-[0.14em]">elitetrader Pro</p>
              <p className="font-mono text-[9px] uppercase tracking-[0.2em] text-muted-foreground">Market system</p>
            </div>
          </div>

          <div className="loader-candles relative flex h-40 items-end gap-3 overflow-hidden border-b border-foreground/10 px-2">
            {CANDLES.map((candle, index) => (
              <div key={index} className="relative flex h-full flex-1 items-end justify-center">
                <span className={`absolute bottom-0 w-px ${candle.rise ? "bg-rise/60" : "bg-fall/60"}`} style={{ height: candle.wick }} />
                <span
                  className={`loader-candle relative w-full max-w-7 rounded-[2px] border ${candle.rise ? "border-rise/70 bg-rise/55" : "border-fall/70 bg-fall/55"}`}
                  style={{ height: candle.height, animationDelay: `${index * 90}ms` }}
                />
              </div>
            ))}
            <span className="loader-scan-line absolute inset-y-0 w-px bg-info" />
          </div>

          <div className="mt-8 flex items-end justify-between gap-6">
            <div>
              <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-info">System initialization</p>
              {/* Inline styles are the no-CSS fallback (first status only); the
                  CSS status animations override them as the timeline runs. */}
              <p className="loader-status mt-2 text-xl font-medium" style={{ display: "grid" }}>
                {STATUS.map((label, index) => (
                  <span key={label} style={{ gridArea: "1 / 1", visibility: index === 0 ? "visible" : "hidden" }}>
                    {label}
                  </span>
                ))}
              </p>
            </div>
            <p className="loader-pct font-mono text-2xl font-bold tabular-nums" />
          </div>
          <div className="mt-5 h-px overflow-hidden bg-foreground/10">
            <div className="loader-bar h-full bg-info" />
          </div>
        </div>
      </div>
    </div>
  );
}
