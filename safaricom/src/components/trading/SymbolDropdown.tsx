import { useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useDeriv } from "@/lib/deriv/DerivProvider";

export function SymbolDropdown() {
  const { symbols, currentSymbol, selectSymbol } = useDeriv();
  const [open, setOpen] = useState(false);

  const grouped = useMemo(() => {
    const map = new Map<string, typeof symbols>();
    for (const s of symbols) {
      const arr = map.get(s.market_display_name) || [];
      arr.push(s);
      map.set(s.market_display_name, arr);
    }
    return Array.from(map.entries());
  }, [symbols]);

  const current = symbols.find((s) => s.symbol === currentSymbol);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className="h-9 w-full justify-between"
        >
          <span className="truncate">
            {current ? current.display_name : symbols.length ? "Select market…" : "Loading…"}
          </span>
          <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command>
          <CommandInput placeholder="Search markets…" />
          <CommandList>
            <CommandEmpty>No markets found.</CommandEmpty>
            {grouped.map(([market, list]) => (
              <CommandGroup key={market} heading={market}>
                {list.map((s) => (
                  <CommandItem
                    key={s.symbol}
                    value={`${s.display_name} ${s.symbol}`}
                    onSelect={() => {
                      selectSymbol(s.symbol);
                      setOpen(false);
                    }}
                  >
                    <Check
                      className={`mr-2 h-4 w-4 ${
                        s.symbol === currentSymbol ? "opacity-100" : "opacity-0"
                      }`}
                    />
                    <span className="truncate">{s.display_name}</span>
                    {s.is_trading_suspended ? (
                      <span className="ml-auto text-[10px] text-fall">closed</span>
                    ) : null}
                  </CommandItem>
                ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}