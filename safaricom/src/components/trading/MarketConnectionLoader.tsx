import { ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const CANDLES = [36, 58, 42, 76, 54, 88, 64, 104, 72];

export function MarketConnectionLoader({
  title,
  detail,
  error,
  onBack,
  variant = "sync",
}: {
  title: string;
  detail: string;
  error?: string | null;
  onBack?: () => void;
  variant?: "launch" | "sync";
}) {
  return (
    <main className="connection-loader flex min-h-screen items-center justify-center overflow-hidden bg-background px-5">
      <div className="landing-market-grid absolute inset-0 opacity-25" />
      <div className="relative w-full max-w-lg text-center">
        {error ? (
          <div className="mx-auto max-w-sm rounded-md border border-fall/40 bg-card/80 p-6 shadow-2xl backdrop-blur-xl">
            <ShieldAlert className="mx-auto h-7 w-7 text-fall" />
            <h1 className="mt-3 text-lg font-semibold">Login failed</h1>
            <p className="mt-2 text-sm text-muted-foreground">{error}</p>
            {onBack && <Button onClick={onBack} className="mt-5 w-full">Back to login</Button>}
          </div>
        ) : (
          <>
            <div className={cn("connection-candles mx-auto flex h-44 max-w-sm items-end justify-center gap-2 border-b border-info/20 px-4", variant === "launch" && "connection-candles-launch")}>
              {CANDLES.map((height, index) => {
                const rise = (index + (variant === "launch" ? 1 : 0)) % 3 !== 0;
                return (
                  <span key={height} className="relative flex h-full flex-1 items-end justify-center">
                    <i className={cn("absolute bottom-0 w-px", rise ? "bg-rise/70" : "bg-fall/70")} style={{ height: height + 28 }} />
                    <i
                      className={cn("connection-candle w-full max-w-6 rounded-sm border", rise ? "border-rise/80 bg-rise/60" : "border-fall/80 bg-fall/60")}
                      style={{ height, animationDelay: `${index * 110}ms` }}
                    />
                  </span>
                );
              })}
              <span className="connection-scan absolute inset-y-0 w-px bg-info" />
            </div>
            <p className="mt-8 font-mono text-[10px] uppercase tracking-[0.2em] text-info">
              {variant === "launch" ? "Opening secure market gateway" : "Synchronizing trading session"}
            </p>
            <h1 className="mt-3 text-xl font-semibold text-foreground">{title}</h1>
            <p className="mt-2 text-sm text-muted-foreground">{detail}</p>
            <div className="mx-auto mt-5 flex w-16 justify-center gap-1.5">
              {[0, 1, 2].map((item) => <span key={item} className="connection-dot h-1.5 w-1.5 rounded-full bg-info" style={{ animationDelay: `${item * 180}ms` }} />)}
            </div>
          </>
        )}
      </div>
    </main>
  );
}