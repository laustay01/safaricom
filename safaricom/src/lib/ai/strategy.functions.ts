import { createServerFn } from "@tanstack/react-start";

export type AiContractType =
  | "CALL"
  | "PUT"
  | "DIGITEVEN"
  | "DIGITODD"
  | "DIGITOVER"
  | "DIGITUNDER"
  | "DIGITMATCH"
  | "DIGITDIFF";

export interface AiStrategyStep {
  /** Contract fired at this recovery level. */
  contractType: AiContractType;
  /** Digit barrier / prediction (0-9) when the contract type needs one. */
  barrier: number | null;
  /** Stake multiplier applied to the base stake at this level (martingale). */
  stakeMultiplier: number;
  /** Short human label, e.g. "Recovery 1 — Over 4". */
  label: string;
}

export interface AiStrategy {
  name: string;
  /** Deriv symbol such as R_100, or null to keep the currently selected market. */
  symbol: string | null;
  baseStake: number;
  durationTicks: number;
  /** Ladder: step 0 is the entry trade, later steps are recovery legs. */
  steps: AiStrategyStep[];
  /** Multiplier used when the ladder runs out of explicit steps. */
  martingaleMultiplier: number;
  /** Reset to step 0 after a win (true) or keep advancing (false). */
  resetOnWin: boolean;
  takeProfit: number;
  stopLoss: number;
  /** Plain-language recap of exactly how the bot will trade. */
  explanation: string;
}

export interface AiStrategyReply {
  /** Chat answer rendered as markdown. */
  reply: string;
  /** Executable strategy, when the message described one. */
  strategy: AiStrategy | null;
}

const MODEL = "openai/gpt-6-astra";

const SYSTEM_PROMPT = `You are the strategy engine for elitetraderpro, a Deriv synthetic-indices trading dashboard.
The user describes a trading strategy in plain language (any language). You translate it into an
executable ladder and explain it back clearly.

Contract types you may use:
CALL (rise), PUT (fall), DIGITEVEN, DIGITODD, DIGITOVER, DIGITUNDER, DIGITMATCH, DIGITDIFF.
DIGITOVER/DIGITUNDER need a barrier 0-8. DIGITMATCH/DIGITDIFF need a prediction 0-9.
CALL/PUT/DIGITEVEN/DIGITODD use barrier null.

The ladder works like this: step 0 is the entry trade. On a LOSS the bot moves to the next step
(the recovery leg). On a WIN it returns to step 0 when resetOnWin is true. Each step carries its own
stakeMultiplier relative to the base stake — a "martingale of 1" means multiplier 1 (flat stake),
"martingale 2" doubles on each recovery leg. When the user describes switching markets after losses
(e.g. over/under -> even/odd -> rise/fall), make each switch its own step.

Symbols: R_10, R_25, R_50, R_75, R_100, 1HZ10V, 1HZ25V, 1HZ50V, 1HZ75V, 1HZ100V. Use null when the
user does not name a market.

Always reply with ONLY a JSON object, no markdown fences, shaped exactly:
{"reply": string, "strategy": {"name": string, "symbol": string|null, "baseStake": number,
"durationTicks": number, "steps": [{"contractType": string, "barrier": number|null,
"stakeMultiplier": number, "label": string}], "martingaleMultiplier": number, "resetOnWin": boolean,
"takeProfit": number, "stopLoss": number, "explanation": string}|null}

"reply" is friendly markdown that recaps the ladder step by step and names any assumption you made.
Set strategy to null only when the user is chatting or asking a question with no strategy in it.
Defaults when unspecified: baseStake 1, durationTicks 1, takeProfit 5, stopLoss 5, resetOnWin true.`;

function extractJson(text: string): AiStrategyReply {
  const cleaned = text
    .replace(/^\s*```(?:json)?/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  const slice = start >= 0 && end > start ? cleaned.slice(start, end + 1) : cleaned;
  try {
    const parsed = JSON.parse(slice) as Partial<AiStrategyReply>;
    return {
      reply: typeof parsed.reply === "string" && parsed.reply ? parsed.reply : text,
      strategy: normalizeStrategy(parsed.strategy ?? null),
    };
  } catch {
    return { reply: text, strategy: null };
  }
}

const TYPES: AiContractType[] = [
  "CALL",
  "PUT",
  "DIGITEVEN",
  "DIGITODD",
  "DIGITOVER",
  "DIGITUNDER",
  "DIGITMATCH",
  "DIGITDIFF",
];

function num(v: unknown, fallback: number, lo: number, hi: number): number {
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(lo, Math.min(hi, n));
}

function normalizeStrategy(raw: unknown): AiStrategy | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Record<string, unknown>;
  const rawSteps = Array.isArray(s['steps']) ? (s['steps'] as unknown[]) : [];
  const steps: AiStrategyStep[] = rawSteps
    .map((item, i) => {
      const st = (item ?? {}) as Record<string, unknown>;
      const type = String(st['contractType'] ?? "").toUpperCase() as AiContractType;
      if (!TYPES.includes(type)) return null;
      const needsBarrier =
        type === "DIGITOVER" ||
        type === "DIGITUNDER" ||
        type === "DIGITMATCH" ||
        type === "DIGITDIFF";
      const maxBarrier = type === "DIGITOVER" || type === "DIGITUNDER" ? 8 : 9;
      return {
        contractType: type,
        barrier: needsBarrier ? Math.round(num(st['barrier'], 0, 0, maxBarrier)) : null,
        stakeMultiplier: num(st['stakeMultiplier'], 1, 0.1, 100),
        label: String(st['label'] ?? `Step ${i + 1}`),
      } satisfies AiStrategyStep;
    })
    .filter((v): v is AiStrategyStep => v !== null);

  if (!steps.length) return null;

  return {
    name: String(s['name'] ?? "AI strategy"),
    symbol: typeof s['symbol'] === "string" && s['symbol'] ? String(s['symbol']) : null,
    baseStake: num(s['baseStake'], 1, 0.35, 10000),
    durationTicks: Math.round(num(s['durationTicks'], 1, 1, 10)),
    steps,
    martingaleMultiplier: num(s['martingaleMultiplier'], 1, 1, 10),
    resetOnWin: s['resetOnWin'] !== false,
    takeProfit: num(s['takeProfit'], 5, 0, 100000),
    stopLoss: num(s['stopLoss'], 5, 0, 100000),
    explanation: String(s['explanation'] ?? ""),
  };
}

interface ChatInput {
  accessToken: string;
  messages: { role: "user" | "assistant"; content: string }[];
}

export const generateTradingStrategy = createServerFn({ method: "POST" })
  .validator((input: ChatInput) => {
    if (!input || !Array.isArray(input.messages) || !input.messages.length) {
      throw new Error("messages required");
    }
    const accessToken = String(input.accessToken ?? "").trim();
    if (!accessToken || accessToken.length > 4096) throw new Error("Sign in with Deriv to use the AI.");
    // Only the caller's own (user-role) messages are forwarded: clients cannot
    // inject fake assistant turns into the model's context.
    const messages = input.messages
      .filter((m) => m && m.role !== "assistant")
      .slice(-20)
      .map((m) => ({ role: "user" as const, content: String(m.content ?? "").slice(0, 4000) }))
      .filter((m) => m.content.trim());
    if (!messages.length) throw new Error("messages required");
    return { accessToken, messages };
  })
  .handler(async ({ data }): Promise<AiStrategyReply> => {
    const { assertValidDerivToken } = await import("@/lib/deriv/sharedMasterTokens.server");
    await assertValidDerivToken(data.accessToken);
    const key = process.env['LOVABLE_API_KEY'];
    if (!key) throw new Error("AI is not configured on this project.");

    const { streamText } = await import("ai");
    const { createLovableResponsesModel, LOVABLE_RESPONSES_OPTIONS } = await import("@/lib/ai-gateway.server");
    const model = await createLovableResponsesModel(key, MODEL);

    const result = streamText({
      model: model as never,
        providerOptions: LOVABLE_RESPONSES_OPTIONS as never,
      instructions: SYSTEM_PROMPT,
      messages: data.messages,
      onError({ error }) {
        console.error("[ask-ai] gateway stream error", error);
      },
    });

    const text = await result.text;
    return extractJson(text);
  });
