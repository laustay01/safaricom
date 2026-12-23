import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useDeriv } from "@/lib/deriv/DerivProvider";

const MODES = [
  { mode: "risefall", label: "Rise / Fall" },
  { mode: "overunder", label: "Over / Under" },
  { mode: "matchesdiffers", label: "Matches / Differs" },
  { mode: "evenodd", label: "Even / Odd" },
  { mode: "accumulators", label: "Accumulators" },
] as const;

export function MarketModeSelector() {
  const { config, setConfig, botState } = useDeriv();
  const locked = botState !== "idle";

  return (
    <div>
      <Label className="sr-only text-xs text-muted-foreground sm:not-sr-only">Market</Label>
      <Select
        value={config.marketMode}
        disabled={locked}
        onValueChange={(v) =>
          setConfig({ marketMode: v as (typeof MODES)[number]["mode"] })
        }
      >
        <SelectTrigger className="mt-0 h-9 w-full border-gray-300 bg-white text-gray-900 sm:mt-1 [&_svg]:text-gray-700">
          <SelectValue placeholder="Select market" />
        </SelectTrigger>
        <SelectContent className="border-gray-200 bg-white text-gray-900">
          {MODES.map(({ mode, label }) => (
            <SelectItem
              key={mode}
              value={mode}
              className="text-gray-900 focus:bg-purple-100 focus:text-purple-900 data-[state=checked]:font-semibold"
            >
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}