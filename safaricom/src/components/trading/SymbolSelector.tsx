import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useDeriv } from "@/lib/deriv/DerivProvider";

export function SymbolSelector() {
  const { symbols, currentSymbol, selectSymbol } = useDeriv();
  const [q, setQ] = useState("");

  const grouped = useMemo(() => {
    const filtered = symbols.filter(
      (s) =>
        s.display_name.toLowerCase().includes(q.toLowerCase()) ||
        s.symbol.toLowerCase().includes(q.toLowerCase()),
    );
    const map = new Map<string, typeof filtered>();
    for (const s of filtered) {
      const arr = map.get(s.market_display_name) || [];
      arr.push(s);
      map.set(s.market_display_name, arr);
    }
    return Array.from(map.entries());
  }, [symbols, q]);

  return (
    <div
      className="flex h-full flex-col rounded-xl border border-border"
      style={{ background: "var(--gradient-panel)" }}
    >
      <div className="border-b border-border p-3">
        <h2 className="mb-2 text-sm font-semibold text-foreground">Markets</h2>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search symbols…"
            className="pl-9"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {grouped.length === 0 && (
          <p className="px-2 py-6 text-center text-xs text-muted-foreground">
            {symbols.length ? "No matches" : "Loading markets…"}
          </p>
        )}
        {grouped.map(([market, list]) => (
          <div key={market} className="mb-3">
            <p className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {market}
            </p>
            {list.map((s) => {
              const active = s.symbol === currentSymbol;
              return (
                <button
                  key={s.symbol}
                  onClick={() => selectSymbol(s.symbol)}
                  className={`flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm transition-colors ${
                    active
                      ? "bg-primary/15 text-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  }`}
                >
                  <span className="truncate">{s.display_name}</span>
                  {s.is_trading_suspended ? (
                    <span className="text-[10px] text-fall">closed</span>
                  ) : active ? (
                    <span className="h-2 w-2 rounded-full bg-primary" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}