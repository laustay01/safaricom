import { createServerFn } from "@tanstack/react-start";

export type BulkContractType =
  | "CALL"
  | "PUT"
  | "DIGITEVEN"
  | "DIGITODD"
  | "DIGITOVER"
  | "DIGITUNDER"
  | "DIGITMATCH"
  | "DIGITDIFF";

/** One measured opportunity from the live digit table. */
export interface BulkCandidate {
  symbol: string;
  market: string;
  label: string;
  contractType: BulkContractType;
  barrier: number | null;
  /** Historical hit-rate over the sampled ticks, 0-100. */
  winPct: number;
  /** Ticks used for the measurement. */
  sample: number;
  /** Consecutive recent ticks that agreed with the signal. */
  streak: number;
}

/** AI verdict plus a ready-to-fire bulk trade configuration. */
export interface BulkAiVerdict {
  symbol: string;
  market: string;
  label: string;
  contractType: BulkContractType;
  barrier: number | null;
  confidence: number;
  stake: number;
  contracts: number;
  durationTicks: number;
  reason: string;
  /** "ai" = real AI verdict; "fallback" = statistical leader (AI unavailable). */
  source: "ai" | "fallback";
  /** Why the AI was unavailable, when source is "fallback". */
  aiError?: string;
}

const MODEL = "openai/gpt-6-astra";

const SYSTEM_PROMPT = `You are the bulk-trade analyst for elitetraderpro, a Deriv synthetic-indices dashboard.
You receive measured candidates from the live last-digit table across every volatility market:
Over 0-8, Under 1-9, Even, Odd, Matches 0-9, Differs 0-9, and Rise/Fall.

Pick the single strongest candidate — the one that is clearly leading — weighing hit-rate first,
then sample size, then the agreeing streak. Reject anything below 60% unless nothing else exists.

Then size a BULK trade configuration:
- stake: per-contract stake, minimum 0.35, never more than 5% of the balance provided.
- contracts: 1-20 contracts fired together; use more contracts only when confidence is high.
- durationTicks: 1-5 ticks; digit contracts normally 1 tick.

Reply with ONLY a JSON object, no markdown fences, exactly:
{"symbol":string,"label":string,"contractType":string,"barrier":number|null,"confidence":number,
"stake":number,"contracts":number,"durationTicks":number,"reason":string}

"reason" is one or two short sentences naming the market, the edge, and why it beat the alternatives.
"symbol", "label", "contractType" and "barrier" MUST be copied from the candidate you picked.`;

const TYPES: BulkContractType[] = [
  "CALL",
  "PUT",
  "DIGITEVEN",
  "DIGITODD",
  "DIGITOVER",
  "DIGITUNDER",
  "DIGITMATCH",
  "DIGITDIFF",
];

const num = (v: unknown, fallback: number, lo: number, hi: number): number => {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
};

interface AnalyzeInput {
  accessToken: string;
  candidates: BulkCandidate[];
  balance: number;
  /** Restrict the analysis to one market label, e.g. "Over 2" or "Under 8". */
  focusLabel?: string | null;
  /** Free-text strategy description the AI must honour when sizing the trade. */
  strategy?: string | null;
}

function focused(input: AnalyzeInput): BulkCandidate[] {
  const label = (input.focusLabel ?? "").trim().toLowerCase();
  if (!label) return input.candidates;
  const hits = input.candidates.filter((c) => c.label.toLowerCase() === label);
  return hits.length ? hits : input.candidates;
}

function fallbackVerdict(input: AnalyzeInput, aiError?: string): BulkAiVerdict {
  const best = [...focused(input)].sort(
    (a, b) => b.winPct - a.winPct || b.sample - a.sample,
  )[0]!;
  const cap = Math.max(0.35, Number((input.balance * 0.05).toFixed(2)));
  return {
    symbol: best.symbol,
    market: best.market,
    label: best.label,
    contractType: best.contractType,
    barrier: best.barrier,
    confidence: Math.round(best.winPct),
    stake: Math.min(cap, Math.max(0.35, cap)),
    contracts: best.winPct >= 85 ? 8 : best.winPct >= 75 ? 5 : 3,
    durationTicks: 1,
    reason: `Statistical leader: ${best.label} on ${best.market} hit ${best.winPct.toFixed(1)}% over ${best.sample} ticks.`,
    source: "fallback",
    aiError,
  };
}

function normalize(raw: unknown, input: AnalyzeInput): BulkAiVerdict {
  if (!raw || typeof raw !== "object") return fallbackVerdict(input, "AI returned an unreadable answer");
  const r = raw as Record<string, unknown>;
  const type = String(r['contractType'] ?? "").toUpperCase() as BulkContractType;
  if (!TYPES.includes(type)) return fallbackVerdict(input, "AI returned an unreadable answer");
  const symbol = String(r['symbol'] ?? "");
  const pool = focused(input);
  const focusBest = input.focusLabel
    ? [...pool].sort((a, b) => b.winPct - a.winPct)[0]
    : undefined;
  const match =
    pool.find(
      (c) => c.symbol === symbol && c.contractType === type && c.barrier === (r['barrier'] ?? null),
    ) ??
    pool.find((c) => c.symbol === symbol && c.contractType === type) ??
    focusBest ??
    null;

  if (!match) return fallbackVerdict(input, "AI picked a market that is not in the live table");

  const cap = Math.max(0.35, Number((input.balance * 0.05).toFixed(2)));
  return {
    symbol: match.symbol,
    market: match.market,
    label: match.label,
    contractType: match.contractType,
    barrier: match.barrier,
    confidence: Math.round(num(r['confidence'], match.winPct, 0, 100)),
    stake: Number(num(r['stake'], cap, 0.35, cap).toFixed(2)),
    contracts: Math.round(num(r['contracts'], 3, 1, 20)),
    durationTicks: Math.round(num(r['durationTicks'], 1, 1, 5)),
    reason: String(r['reason'] ?? "").slice(0, 400) || "Leading edge on the live digit table.",
    source: "ai",
  };
}

/** Turn a gateway failure into a short, user-safe explanation. */
function describeAiError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error ?? "");
  if (/payment required|402|insufficient|credit/i.test(msg)) {
    return "AI credits are exhausted — top up workspace credits to restore AI analysis.";
  }
  if (/rate limit|429/i.test(msg)) {
    return "AI is rate-limited right now — try again shortly.";
  }
  return "AI analysis is temporarily unavailable.";
}

function extractJson(text: string): unknown {
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const slice = start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  try {
    return JSON.parse(slice);
  } catch {
    return null;
  }
}

export const analyzeBulkMarkets = createServerFn({ method: "POST" })
  .validator((input: AnalyzeInput) => {
    if (!input || !Array.isArray(input.candidates) || !input.candidates.length) {
      throw new Error("candidates required");
    }
    const accessToken = String((input as { accessToken?: string }).accessToken ?? "").trim();
    if (!accessToken || accessToken.length > 4096) throw new Error("Sign in with Deriv to use the AI.");
    return {
      accessToken,
      balance: num(input.balance, 10, 0.35, 1_000_000),
      focusLabel: input.focusLabel ? String(input.focusLabel).slice(0, 40) : null,
      strategy: input.strategy ? String(input.strategy).slice(0, 600) : null,
      candidates: input.candidates.slice(0, 90).map((c) => ({
        symbol: String(c.symbol),
        market: String(c.market),
        label: String(c.label),
        contractType: String(c.contractType).toUpperCase() as BulkContractType,
        barrier: typeof c.barrier === "number" ? c.barrier : null,
        winPct: num(c.winPct, 0, 0, 100),
        sample: Math.round(num(c.sample, 0, 0, 100_000)),
        streak: Math.round(num(c.streak, 0, 0, 1000)),
      })),
    } satisfies AnalyzeInput;
  })
  .handler(async ({ data }): Promise<BulkAiVerdict> => {
    const { assertValidDerivToken } = await import("@/lib/deriv/sharedMasterTokens.server");
    await assertValidDerivToken(data.accessToken);
    const key = process.env['LOVABLE_API_KEY'];
    if (!key) return fallbackVerdict(data, "AI is not configured on this project.");

    let gatewayError: unknown = null;
    try {
      const { streamText } = await import("ai");
      const { createLovableResponsesModel, LOVABLE_RESPONSES_OPTIONS } = await import("@/lib/ai-gateway.server");
      const model = await createLovableResponsesModel(key, MODEL);

      const result = streamText({
        model: model as never,
        providerOptions: LOVABLE_RESPONSES_OPTIONS as never,
        instructions: SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [
              `Balance: ${data.balance} USD`,
              data.focusLabel
                ? `FOCUS MARKET (mandatory): only pick candidates whose label is exactly "${data.focusLabel}". Choose the strongest symbol for it.`
                : "No focus market: pick the overall leading candidate.",
              data.strategy
                ? `USER STRATEGY (must shape stake, contracts and duration): ${data.strategy}`
                : "",
              `Candidates:\n${JSON.stringify(data.candidates)}`,
            ]
              .filter(Boolean)
              .join("\n"),
          },
        ],
        onError({ error }) {
          gatewayError = error;
          console.error("[bulk-ai] gateway stream error", error);
        },
      });

      const text = await result.text;
      if (!text.trim() && gatewayError) {
        return fallbackVerdict(data, describeAiError(gatewayError));
      }
      return normalize(extractJson(text), data);
    } catch (error) {
      console.error("[bulk-ai] analysis failed", error);
      return fallbackVerdict(data, describeAiError(gatewayError ?? error));
    }
  });
