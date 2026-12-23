import { useMemo } from "react";
import { Download, Gift, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

/**
 * Free bots catalog. Each entry compiles to a Deriv DBot XML with the
 * fields our parser understands (SYMBOL_LIST, TRADETYPE_LIST, PREDICTION,
 * AMOUNT, MARTINGALE_MULTIPLIER, DURATION). Loading a bot dispatches the
 * "load-free-bot" event so the Bot Builder tab can open its editor.
 */

type Family = "overunder" | "evenodd";

interface FreeBot {
  id: string;
  title: string;
  tagline: string;
  family: Family;
  contract: "DIGITOVER" | "DIGITUNDER" | "DIGITEVEN" | "DIGITODD";
  prediction?: number;
  symbol: string;
  symbolLabel: string;
  stake: number;
  martingale: number;
  duration: number;
  accent: {
    ring: string;
    text: string;
    grad: string;
    chip: string;
  };
}

const ACCENTS = Array.from({ length: 10 }, () => ({ ring: "border-[#D4AF37]/70", text: "text-[#D4AF37]", grad: "from-black via-black to-black", chip: "bg-[#D4AF37] text-black" }));

const BOTS: FreeBot[] = [
  { id: "over-1-v100", title: "Elite Over 1 Pro", tagline: "Fires DIGITOVER 1 on Volatility 100 with martingale recovery.", family: "overunder", contract: "DIGITOVER", prediction: 1, symbol: "R_100", symbolLabel: "Volatility 100", stake: 1, martingale: 2, duration: 1, accent: ACCENTS[0] },
  { id: "over-2-v75", title: "Elite Over 2 Ranger", tagline: "Analyzes last digits and only buys DIGITOVER 2 on strong streaks.", family: "overunder", contract: "DIGITOVER", prediction: 2, symbol: "R_75", symbolLabel: "Volatility 75", stake: 1, martingale: 2.1, duration: 1, accent: ACCENTS[1] },
  { id: "over-3-1hz100", title: "Elite Over 3 Turbo", tagline: "1-second index scalper for DIGITOVER 3 with tight martingale.", family: "overunder", contract: "DIGITOVER", prediction: 3, symbol: "1HZ100V", symbolLabel: "Volatility 100 (1s)", stake: 1, martingale: 2.2, duration: 1, accent: ACCENTS[2] },
  { id: "over-5-v50", title: "Elite Over 5 Balanced", tagline: "Trades the middle band — DIGITOVER 5 on Volatility 50.", family: "overunder", contract: "DIGITOVER", prediction: 5, symbol: "R_50", symbolLabel: "Volatility 50", stake: 1, martingale: 2, duration: 1, accent: ACCENTS[3] },
  { id: "under-8-v100", title: "Elite Under 8 Shield", tagline: "High-probability DIGITUNDER 8 with confirmation ticks.", family: "overunder", contract: "DIGITUNDER", prediction: 8, symbol: "R_100", symbolLabel: "Volatility 100", stake: 1, martingale: 2, duration: 1, accent: ACCENTS[4] },
  { id: "under-9-r100", title: "Elite Under 9 Elite", tagline: "The safest Under — DIGITUNDER 9 on Volatility 100.", family: "overunder", contract: "DIGITUNDER", prediction: 9, symbol: "R_100", symbolLabel: "Volatility 100", stake: 1, martingale: 1.8, duration: 1, accent: ACCENTS[5] },
  { id: "under-6-v25", title: "Elite Under 6 Scout", tagline: "Scans dips and buys DIGITUNDER 6 on Volatility 25.", family: "overunder", contract: "DIGITUNDER", prediction: 6, symbol: "R_25", symbolLabel: "Volatility 25", stake: 1, martingale: 2.1, duration: 1, accent: ACCENTS[6] },
  { id: "under-4-1hz25", title: "Elite Under 4 Precision", tagline: "Precision DIGITUNDER 4 on the 1-second Volatility 25.", family: "overunder", contract: "DIGITUNDER", prediction: 4, symbol: "1HZ25V", symbolLabel: "Volatility 25 (1s)", stake: 1, martingale: 2, duration: 1, accent: ACCENTS[7] },
  { id: "even-v100", title: "Elite Even Wave", tagline: "Rides even-digit dominance on Volatility 100.", family: "evenodd", contract: "DIGITEVEN", symbol: "R_100", symbolLabel: "Volatility 100", stake: 1, martingale: 2, duration: 1, accent: ACCENTS[8] },
  { id: "odd-1hz50", title: "Auto Odd Pulse", tagline: "Catches odd-digit runs on the 1-second Volatility 50.", family: "evenodd", contract: "DIGITODD", symbol: "1HZ50V", symbolLabel: "Volatility 50 (1s)", stake: 1, martingale: 2, duration: 1, accent: ACCENTS[9] },
];

function buildXml(b: FreeBot): string {
  const tradetypecat = b.family === "overunder" ? "overunder" : "evenodd";
  const predBlock =
    b.family === "overunder"
      ? `<value name="PREDICTION"><shadow type="math_number"><field name="NUM">${b.prediction}</field></shadow></value>`
      : "";
  return `<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true">
  <block type="trade_definition" id="trade_${b.id}" collapsed="false">
    <field name="MARKET_LIST">synthetic_index</field>
    <field name="SUBMARKET_LIST">random_index</field>
    <field name="SYMBOL_LIST">${b.symbol}</field>
    <field name="TRADETYPECAT_LIST">${tradetypecat}</field>
    <field name="TRADETYPE_LIST">${tradetypecat}</field>
    <field name="TYPE_LIST">${b.contract}</field>
    <field name="CANDLEINTERVAL_LIST">60</field>
    <field name="RESTARTONERROR">TRUE</field>
    <field name="RESTARTBUY">FALSE</field>
    <statement name="INITIALIZATION">
      <block type="variables_set"><field name="VAR">STAKE</field>
        <value name="VALUE"><shadow type="math_number"><field name="NUM">${b.stake}</field></shadow></value>
      </block>
    </statement>
    <statement name="SUBMARKET">
      <block type="trade_definition_tradeoptions">
        <field name="DURATIONTYPE_LIST">t</field>
        <field name="CURRENCY_LIST">USD</field>
        <value name="DURATION"><shadow type="math_number"><field name="NUM">${b.duration}</field></shadow></value>
        <value name="AMOUNT"><shadow type="math_number"><field name="NUM">${b.stake}</field></shadow></value>
        ${predBlock}
      </block>
    </statement>
  </block>
  <block type="before_purchase" id="purchase_${b.id}">
    <statement name="BEFOREPURCHASE_STACK">
      <block type="purchase"><field name="PURCHASE_LIST">${b.contract}</field></block>
    </statement>
  </block>
  <block type="after_purchase" id="after_${b.id}">
    <statement name="AFTERPURCHASE_STACK">
      <block type="controls_if"><value name="IF0"><block type="contract_check_result"><field name="CHECK_RESULT">loss</field></block></value>
        <statement name="DO0">
          <block type="variables_set"><field name="VAR">STAKE</field>
            <value name="VALUE"><block type="math_arithmetic"><field name="OP">MULTIPLY</field>
              <value name="A"><block type="variables_get"><field name="VAR">STAKE</field></block></value>
              <value name="B"><shadow type="math_number"><field name="NUM">${b.martingale}</field></shadow></value>
            </block></value>
          </block>
        </statement>
      </block>
      <block type="trade_again"></block>
    </statement>
  </block>
  <field name="MARTINGALE_MULTIPLIER">${b.martingale}</field>
</xml>`;
}

function BlockRow({
  color,
  label,
  value,
}: {
  color: string;
  label: string;
  value: string;
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="font-mono text-[10px] text-[#D4AF37]/80">{label}</span>
      <span className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-semibold ${color}`}>
        {value}
      </span>
    </div>
  );
}

function DerivBlockPreview({ bot }: { bot: FreeBot }) {
  const contractLabel =
    bot.contract === "DIGITOVER"
      ? `Over ${bot.prediction}`
      : bot.contract === "DIGITUNDER"
        ? `Under ${bot.prediction}`
        : bot.contract === "DIGITEVEN"
          ? "Even"
          : "Odd";
  return (
    <div className="space-y-2">
      {/* 1. Trade parameters (green) */}
      <div className="rounded-lg border-2 border-[#D4AF37]/70 bg-black p-2 shadow-[inset_0_0_20px_rgba(16,185,129,0.15)]">
        <p className="mb-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[#D4AF37]">
          1. Trade parameters
        </p>
        <div className="space-y-1">
          <BlockRow color="bg-black text-[#D4AF37]" label="Market:" value={`Synthetic › ${bot.symbolLabel}`} />
          <BlockRow color="bg-black text-[#D4AF37]" label="Trade Type:" value={bot.family === "overunder" ? "Digits › Over/Under" : "Digits › Even/Odd"} />
          <BlockRow color="bg-black text-[#D4AF37]" label="Contract:" value={contractLabel} />
          <BlockRow color="bg-black text-[#D4AF37]" label="Duration:" value={`${bot.duration} tick`} />
          <BlockRow color="bg-black/60 text-[#D4AF37]" label="Stake:" value={`$${bot.stake}`} />
          <BlockRow color="bg-black text-[#D4AF37]" label="Martingale:" value={`×${bot.martingale}`} />
        </div>
      </div>

      {/* 2. Purchase (orange) */}
      <div className="rounded-lg border-2 border-[#D4AF37]/70 bg-black p-2 shadow-[inset_0_0_20px_rgba(249,115,22,0.15)]">
        <p className="mb-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[#D4AF37]">
          2. Purchase conditions
        </p>
        <BlockRow color="bg-black text-[#D4AF37]" label="Purchase:" value={contractLabel} />
      </div>

      {/* 3. Restart trading (blue) */}
      <div className="rounded-lg border-2 border-[#D4AF37]/70 bg-black p-2 shadow-[inset_0_0_20px_rgba(14,165,233,0.15)]">
        <p className="mb-1.5 font-mono text-[10px] font-bold uppercase tracking-widest text-[#D4AF37]">
          3. Restart trading
        </p>
        <BlockRow color="bg-black text-[#D4AF37]" label="If loss:" value={`Stake × ${bot.martingale}`} />
        <BlockRow color="bg-black text-[#D4AF37]" label="If win:" value="Reset stake" />
      </div>
    </div>
  );
}

export function FreeBots({ onLoaded }: { onLoaded?: () => void }) {
  const bots = useMemo(() => BOTS, []);

  const loadBot = (b: FreeBot) => {
    const xml = buildXml(b);
    window.dispatchEvent(
      new CustomEvent("load-free-bot", {
        detail: { xml, name: `${b.title}.xml` },
      }),
    );
    // Hand the setup to the Bot Builder tab, which mounts after onLoaded().
    (window as unknown as { __pendingBuilderStrategy?: unknown }).__pendingBuilderStrategy = {
      symbol: b.symbol,
      contract: b.contract,
      barrier: b.prediction ?? 5,
      stake: b.stake,
      duration: b.duration,
    };
    toast.success(`${b.title} loaded — opening in Bot Builder`);
    onLoaded?.();
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border-2 border-[#D4AF37]/70 bg-black p-4 shadow-[0_0_25px_rgba(212,175,55,0.15)]">
        <div className="flex items-center gap-2">
          <div className="rounded-lg bg-[#D4AF37] p-2">
            <Gift className="h-5 w-5 text-black" />
          </div>
          <div>
            <h2 className="font-mono text-lg font-black tracking-tight text-[#D4AF37]">
              FREE AUTO-ANALYZING BOTS
            </h2>
            <p className="font-mono text-[11px] text-[#D4AF37]/80">
              10 ready-to-run XML bots · Over / Under / Even / Odd · load into the Bot Builder with one tap
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {bots.map((b) => (
          <div
            key={b.id}
            className={`relative overflow-hidden rounded-2xl border-2 ${b.accent.ring} bg-gradient-to-br ${b.accent.grad} p-3 shadow-lg transition-transform hover:-translate-y-0.5`}
          >
            <div className="mb-2 flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <Sparkles className={`h-3.5 w-3.5 ${b.accent.text}`} />
                  <p className={`font-mono text-[10px] font-bold uppercase tracking-widest ${b.accent.text}`}>
                    FREE BOT
                  </p>
                </div>
                <h3 className="mt-0.5 truncate text-sm font-extrabold text-[#D4AF37]">
                  {b.title}
                </h3>
                <p className="mt-0.5 line-clamp-2 text-[11px] text-[#D4AF37]/80">
                  {b.tagline}
                </p>
              </div>
              <span className={`shrink-0 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${b.accent.chip}`}>
                {b.symbolLabel.replace("Volatility ", "V")}
              </span>
            </div>

            <DerivBlockPreview bot={b} />

            <Button
              onClick={() => loadBot(b)}
              className="mt-3 h-9 w-full gap-1.5 bg-[#D4AF37] text-black text-sm font-bold hover:opacity-90"
            >
              <Download className="h-4 w-4" />
              Load into Bot Builder
            </Button>
          </div>
        ))}
      </div>
    </div>
  );
}