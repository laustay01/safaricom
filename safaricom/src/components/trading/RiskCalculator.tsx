import { useMemo, useState } from "react";
import { Calculator, Percent, ShieldCheck, TrendingDown, TrendingUp } from "lucide-react";
import { Input } from "@/components/ui/input";
import { useDeriv } from "@/lib/deriv/DerivProvider";

const fmt = (v: number) =>
  new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(v);

export function RiskCalculator() {
  const { balance } = useDeriv();
  const [bal, setBal] = useState<string>(balance != null ? String(balance) : "1000");
  const [riskPct, setRiskPct] = useState("2");
  const [payout, setPayout] = useState("95");
  const [martingale, setMartingale] = useState("2");
  const [losses, setLosses] = useState("5");

  const r = useMemo(() => {
    const B = Number(bal) || 0;
    const risk = (Number(riskPct) || 0) / 100;
    const p = (Number(payout) || 0) / 100;
    const m = Number(martingale) || 1;
    const n = Math.max(0, Math.floor(Number(losses) || 0));

    const baseStake = B * risk;
    const winProfit = baseStake * p;

    // Martingale ladder: stake grows by factor m each consecutive loss.
    let stake = baseStake;
    let cumulative = 0;
    const ladder: { step: number; stake: number; cumulative: number }[] = [];
    for (let i = 0; i < n; i++) {
      cumulative += stake;
      ladder.push({ step: i + 1, stake, cumulative });
      stake *= m;
    }
    const maxDrawdown = cumulative;
    const drawdownPct = B > 0 ? (maxDrawdown / B) * 100 : 0;

    return { baseStake, winProfit, ladder, maxDrawdown, drawdownPct };
  }, [bal, riskPct, payout, martingale, losses]);

  return (
    <div className="flex flex-col gap-3">
      <MartingaleCalculator />

      <div className="rounded-xl border border-border bg-card/60 p-4 backdrop-blur">
        <div className="mb-3 flex items-center gap-2">
          <Calculator className="h-4 w-4 text-info" />
          <h2 className="text-sm font-bold text-foreground">Risk Calculator</h2>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <Field label="Balance (USD)" value={bal} onChange={setBal} />
          <Field label="Risk per trade %" value={riskPct} onChange={setRiskPct} />
          <Field label="Payout %" value={payout} onChange={setPayout} />
          <Field label="Martingale ×" value={martingale} onChange={setMartingale} />
          <Field label="Loss streak" value={losses} onChange={setLosses} />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card
          icon={<TrendingUp className="h-4 w-4 text-rise" />}
          label="Base stake"
          value={`${fmt(r.baseStake)} USD`}
        />
        <Card
          icon={<TrendingUp className="h-4 w-4 text-rise" />}
          label="Profit per win"
          value={`+${fmt(r.winProfit)} USD`}
          tone="rise"
        />
        <Card
          icon={<TrendingDown className="h-4 w-4 text-fall" />}
          label={`Max drawdown (${r.ladder.length} losses)`}
          value={`-${fmt(r.maxDrawdown)} USD`}
          tone="fall"
          sub={`${r.drawdownPct.toFixed(1)}% of balance`}
        />
      </div>

      {r.ladder.length > 0 && (
        <div className="rounded-xl border border-border bg-card/60 p-2 backdrop-blur">
          <div className="grid grid-cols-3 gap-2 border-b border-border px-2 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            <span>Loss #</span>
            <span className="text-right">Stake</span>
            <span className="text-right">Cumulative loss</span>
          </div>
          {r.ladder.map((row) => (
            <div
              key={row.step}
              className="grid grid-cols-3 gap-2 border-b border-border/40 px-2 py-1.5 text-xs last:border-0"
            >
              <span className="text-foreground">{row.step}</span>
              <span className="text-right font-mono text-foreground">{fmt(row.stake)}</span>
              <span className="text-right font-mono text-fall">-{fmt(row.cumulative)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</span>
      <Input
        inputMode="decimal"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 font-mono"
      />
    </label>
  );
}

function MartingaleCalculator() {
  const [capital, setCapital] = useState("1000");

  const { stake, takeProfit, stopLoss } = useMemo(() => {
    const cap = Math.max(0, Number(capital) || 0);
    const s = cap * 0.02;
    const tp = s * 5;
    // Stop loss: sum of 4 martingale stakes, doubling each loss.
    let sl = 0;
    let cur = s;
    for (let i = 0; i < 4; i++) {
      sl += cur;
      cur *= 2;
    }
    return { stake: s, takeProfit: tp, stopLoss: sl };
  }, [capital]);

  return (
    <div className="rounded-xl border border-border bg-card/60 p-4 backdrop-blur">
      <div className="mb-3 flex items-center gap-2">
        <Percent className="h-4 w-4 text-info" />
        <h2 className="text-sm font-bold text-foreground">Martingale Calculator</h2>
      </div>

      <label className="flex flex-col gap-1">
        <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
          Initial Capital (USD)
        </span>
        <Input
          type="number"
          min="0"
          step="0.01"
          inputMode="decimal"
          value={capital}
          onChange={(e) => setCapital(e.target.value)}
          placeholder="Enter capital"
          className="h-9 font-mono"
        />
      </label>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card
          icon={<Calculator className="h-4 w-4 text-info" />}
          label="Stake (2% of capital)"
          value={`${fmt(stake)} USD`}
        />
        <Card
          icon={<TrendingUp className="h-4 w-4 text-rise" />}
          label="Take Profit (5× stake)"
          value={`+${fmt(takeProfit)} USD`}
          tone="rise"
        />
        <Card
          icon={<ShieldCheck className="h-4 w-4 text-fall" />}
          label="Stop Loss (4 losses sum)"
          value={`-${fmt(stopLoss)} USD`}
          tone="fall"
        />
      </div>
    </div>
  );
}

function Card({
  icon,
  label,
  value,
  tone,
  sub,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone?: "rise" | "fall";
  sub?: string;
}) {
  return (
    <div className="rounded-xl border border-border bg-card/60 p-3 backdrop-blur">
      <div className="mb-1 flex items-center gap-1.5">
        {icon}
        <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{label}</p>
      </div>
      <p
        className="font-mono text-lg font-bold text-foreground"
        style={
          tone === "rise"
            ? { color: "var(--rise)" }
            : tone === "fall"
              ? { color: "var(--fall)" }
              : undefined
        }
      >
        {value}
      </p>
      {sub && <p className="text-[10px] text-muted-foreground">{sub}</p>}
    </div>
  );
}
