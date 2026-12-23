import { useState } from "react";
import { Settings2, TrendingUp, Play, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useDeriv } from "@/lib/deriv/DerivProvider";

const GROWTH_RATES = [1, 2, 3, 4, 5];

export function AccuSettings() {
  const { config, setConfig, botState, startBot, stopBot } = useDeriv();
  const [open, setOpen] = useState(false);
  const locked = botState !== "idle";
  if (config.marketMode !== "accumulators") return null;
  const growthPct = Math.round(config.growthRate * 100);
  const cashOutOn = config.accuTakeProfit > 0;
  const running = botState !== "idle";

  const handleRun = () => {
    startBot();
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="w-full justify-start gap-2">
          <Settings2 className="h-4 w-4" /> Accumulator Settings
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4 text-primary" /> Accumulator Settings
          </DialogTitle>
          <DialogDescription>
            Configure growth rate, lookback and cash-out rules before you start
            auto-trading. {locked && "Stop the bot to make changes."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {/* Growth rate */}
          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">Growth rate</Label>
            <div className="grid grid-cols-5 gap-1 rounded-lg border border-border bg-secondary/60 p-1">
              {GROWTH_RATES.map((r) => (
                <button
                  key={r}
                  type="button"
                  disabled={locked}
                  onClick={() => setConfig({ growthRate: r / 100 })}
                  className={`rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                    growthPct === r
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {r}%
                </button>
              ))}
            </div>
            <p className="text-[11px] text-muted-foreground">
              Payout grows {growthPct}% each tick the price stays in range. Higher
              rates pay more but break range sooner.
            </p>
          </div>

          {/* Lookback */}
          <div className="space-y-1.5">
            <Label htmlFor="accu-lookback" className="text-xs text-muted-foreground">
              Lookback (ticks)
            </Label>
            <Input
              id="accu-lookback"
              type="number"
              step={1}
              min={5}
              value={config.lookback}
              disabled={locked}
              onChange={(e) =>
                setConfig({
                  lookback: Math.max(5, Math.min(240, Math.round(Number(e.target.value)))),
                })
              }
              className="h-9 font-mono text-sm"
            />
            <p className="text-[11px] text-muted-foreground">
              How many recent ticks the volatility guard watches to detect a
              changing market.
            </p>
          </div>

          {/* Cash-out rules */}
          <div className="space-y-2 rounded-lg border border-border bg-secondary/40 p-3">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-foreground">Auto cash-out</p>
                <p className="text-[11px] text-muted-foreground">
                  Sell a contract automatically once it reaches target profit
                </p>
              </div>
              <Switch
                checked={cashOutOn}
                disabled={locked}
                onCheckedChange={(v) =>
                  setConfig({ accuTakeProfit: v ? config.accuTakeProfit || 10 : 0 })
                }
              />
            </div>
            {cashOutOn && (
              <div className="space-y-1.5">
                <Label
                  htmlFor="accu-cashout"
                  className="text-xs text-muted-foreground"
                >
                  Cash-out at profit ($)
                </Label>
                <Input
                  id="accu-cashout"
                  type="number"
                  step={1}
                  min={1}
                  value={config.accuTakeProfit}
                  disabled={locked}
                  onChange={(e) =>
                    setConfig({ accuTakeProfit: Math.max(1, Number(e.target.value)) })
                  }
                  className="h-9 font-mono text-sm"
                />
              </div>
            )}
          </div>

          {/* Session-level cash-out rules */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="accu-tp" className="text-xs text-muted-foreground">
                Session take profit ($)
              </Label>
              <Input
                id="accu-tp"
                type="number"
                step={1}
                value={config.takeProfit}
                disabled={locked}
                onChange={(e) =>
                  setConfig({ takeProfit: Math.max(0, Number(e.target.value)) })
                }
                className="h-9 font-mono text-sm"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="accu-sl" className="text-xs text-muted-foreground">
                Session stop loss ($)
              </Label>
              <Input
                id="accu-sl"
                type="number"
                step={1}
                value={config.stopLoss}
                disabled={locked}
                onChange={(e) =>
                  setConfig({ stopLoss: Math.max(0, Number(e.target.value)) })
                }
                className="h-9 font-mono text-sm"
              />
            </div>
          </div>

          {/* Stake */}
          <div className="space-y-1.5">
            <Label htmlFor="accu-stake" className="text-xs text-muted-foreground">
              Stake per contract ($)
            </Label>
            <Input
              id="accu-stake"
              type="number"
              step={1}
              min={1}
              value={config.stake}
              disabled={locked}
              onChange={(e) => setConfig({ stake: Math.max(1, Number(e.target.value)) })}
              className="h-9 font-mono text-sm"
            />
          </div>
        </div>

        <DialogFooter className="flex-col gap-2 sm:flex-col">
          {running ? (
            <Button
              variant="destructive"
              className="w-full gap-2"
              onClick={() => {
                stopBot();
                setOpen(false);
              }}
            >
              <Square className="h-4 w-4" /> Stop accumulator trading
            </Button>
          ) : (
            <Button className="w-full gap-2" onClick={handleRun}>
              <Play className="h-4 w-4" /> Run accumulator trading
            </Button>
          )}
          <Button variant="outline" className="w-full" onClick={() => setOpen(false)}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}