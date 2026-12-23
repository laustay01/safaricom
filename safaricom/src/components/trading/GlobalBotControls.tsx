import { Pause, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeriv } from "@/lib/deriv/DerivProvider";

export function GlobalBotControls() {
  const { botState, startBot, pauseBot, resumeBot, stopBot, sessionPnL, status } =
    useDeriv();
  const connected = status === "connected";

  const stateLabel =
    botState === "running" ? "Running" : botState === "paused" ? "Paused" : "Idle";
  const stateColor =
    botState === "running"
      ? "var(--rise)"
      : botState === "paused"
        ? "var(--chart-4)"
        : "var(--muted-foreground)";

  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-2 sm:gap-3 sm:p-3"
      style={{ background: "var(--gradient-panel)" }}
    >
      <div className="flex items-center gap-2">
        <span
          className="h-2.5 w-2.5 rounded-full"
          style={{
            background: stateColor,
            boxShadow: botState === "running" ? "0 0 8px var(--rise)" : "none",
          }}
        />
        <div className="leading-tight">
          <p className="text-xs font-semibold text-foreground">Auto Trader</p>
          <p className="text-[11px] text-muted-foreground">{stateLabel}</p>
        </div>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <div className="mr-1 hidden text-right sm:block">
          <p className="text-[10px] uppercase tracking-wider text-muted-foreground">P / L</p>
          <p
            className="font-mono text-sm font-bold tabular-nums"
            style={{
              color:
                sessionPnL > 0
                  ? "var(--rise)"
                  : sessionPnL < 0
                    ? "var(--fall)"
                    : "var(--foreground)",
            }}
          >
            {sessionPnL >= 0 ? "+" : ""}
            {sessionPnL.toFixed(2)}
          </p>
        </div>

        {botState === "idle" && (
          <Button size="sm" className="h-8" disabled={!connected} onClick={startBot}>
            <Play className="h-4 w-4" /> Start
          </Button>
        )}
        {botState === "running" && (
          <Button size="sm" variant="secondary" onClick={pauseBot}>
            <Pause className="h-4 w-4" /> Pause
          </Button>
        )}
        {botState === "paused" && (
          <Button size="sm" onClick={resumeBot}>
            <Play className="h-4 w-4" /> Resume
          </Button>
        )}
        {botState !== "idle" && (
          <Button size="sm" variant="destructive" onClick={stopBot}>
            <Square className="h-4 w-4" /> Stop
          </Button>
        )}
      </div>
    </div>
  );
}