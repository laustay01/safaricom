import type { BotConfig, DurationUnit, MarketMode } from "./types";

/**
 * Read a Deriv Bot (Blockly) export into Auto Trader settings.
 *
 * Deriv Bot keeps most numbers in `<value name="AMOUNT|DURATION|PREDICTION">`
 * slots holding a number block, or a variable set elsewhere, not in plain
 * `<field>`s. A real `<block>` in a slot overrides its placeholder `<shadow>`.
 * Anything that can't be read as a fixed number (asked at start, calculated
 * by procedures, custom logic) is listed in `notes` instead of guessed.
 */
export interface ParsedDerivBot {
  patch: Partial<BotConfig>;
  symbol?: string;
  /** First contract the bot buys, e.g. DIGITOVER. */
  contractType?: string;
  /** Things in the file that the Auto Trader settings don't carry over. */
  notes: string[];
}

const TRADETYPE_TO_MODE: Record<string, MarketMode> = {
  callput: "risefall",
  risefall: "risefall",
  callputequal: "risefall",
  overunder: "overunder",
  matchesdiffers: "matchesdiffers",
  evenodd: "evenodd",
  accumulator: "accumulators",
  accumulators: "accumulators",
};

const CONTRACT_TO_MODE: Record<string, MarketMode> = {
  CALL: "risefall",
  PUT: "risefall",
  CALLE: "risefall",
  PUTE: "risefall",
  DIGITOVER: "overunder",
  DIGITUNDER: "overunder",
  DIGITMATCH: "matchesdiffers",
  DIGITDIFF: "matchesdiffers",
  DIGITEVEN: "evenodd",
  DIGITODD: "evenodd",
  ACCU: "accumulators",
};

/** Blocks that only describe the trade; anything else is the bot's own logic. */
const SETUP_BLOCKS = new Set([
  "trade_definition",
  "trade_definition_market",
  "trade_definition_tradetype",
  "trade_definition_contracttype",
  "trade_definition_candleinterval",
  "trade_definition_restartbuysell",
  "trade_definition_restartonerror",
  "trade_definition_tradeoptions",
  "trade_definition_accumulator",
  "trade",
  "market",
  "tradeOptions",
  "before_purchase",
  "during_purchase",
  "after_purchase",
  "purchase",
  "trade_again",
  "check_sell",
  "controls_if",
  "math_number",
  "math_number_positive",
  "variables_set",
  "variables_get",
  "text",
  "logic_boolean",
]);

/** Variable names that hold a starting stake, incl. namespaced strategy ones. */
const STAKE_NAME = /(^|:)\s*(initial[\s_]*)?(stake|amount)$/i;

/** Blocks used by a plain "multiply stake after a loss" martingale. */
const MARTINGALE_PATTERN_BLOCKS = new Set(["contract_check_result", "math_arithmetic"]);

const DURATION_UNITS = new Set<DurationUnit>(["t", "s", "m", "h"]);
const UNIT_NAMES: Record<string, string> = { t: "ticks", s: "seconds", m: "minutes", h: "hours", d: "days" };

/** The block in a `<value>` slot: a real block wins over the placeholder shadow. */
function slotBlock(value: Element | undefined): Element | undefined {
  if (!value) return undefined;
  const kids = Array.from(value.children);
  return kids.find((el) => el.localName === "block") ?? kids.find((el) => el.localName === "shadow");
}

function ownField(block: Element, name: string): string | undefined {
  const field = Array.from(block.children).find(
    (el) => el.localName === "field" && el.getAttribute("name") === name,
  );
  return field?.textContent?.trim() || undefined;
}

export function parseDerivBotXml(xml: string): ParsedDerivBot {
  const notes: string[] = [];
  const patch: Partial<BotConfig> = {};
  const doc = new DOMParser().parseFromString(xml, "text/xml");
  if (doc.getElementsByTagName("parsererror").length) {
    return { patch, notes: ["The file isn't valid XML, so nothing could be read from it."] };
  }

  const blocks = Array.from(doc.getElementsByTagName("block"));
  const values = Array.from(doc.getElementsByTagName("value"));
  const fields = Array.from(doc.getElementsByTagName("field"));
  const firstField = (name: string) =>
    fields.find((el) => el.getAttribute("name") === name)?.textContent?.trim() || undefined;

  // First literal number assigned to each variable (its starting value), and
  // which variables are asked for when the bot starts.
  const numericVars = new Map<string, number>();
  const promptedVars = new Set<string>();
  for (const block of blocks) {
    if (block.getAttribute("type") !== "variables_set") continue;
    const name = ownField(block, "VAR");
    if (!name) continue;
    const valueSlot = Array.from(block.children).find(
      (el) => el.localName === "value" && el.getAttribute("name") === "VALUE",
    );
    const inner = slotBlock(valueSlot);
    const type = inner?.getAttribute("type") ?? "";
    if (type.startsWith("math_number") && !numericVars.has(name)) {
      const n = Number(ownField(inner!, "NUM"));
      if (Number.isFinite(n)) numericVars.set(name, n);
    } else if (type.startsWith("text_prompt")) {
      promptedVars.add(name);
    }
  }

  /** Resolve a trade slot to a number, or say why it can't be. */
  const readSlot = (name: string): { value?: number; why?: string } => {
    const slot = values.find((el) => el.getAttribute("name") === name);
    if (!slot) return {};
    const inner = slotBlock(slot);
    const type = inner?.getAttribute("type") ?? "";
    if (type.startsWith("math_number")) {
      const n = Number(ownField(inner!, "NUM"));
      return Number.isFinite(n) ? { value: n } : { why: "isn't a number" };
    }
    if (type === "variables_get") {
      const variable = ownField(inner!, "VAR") ?? "";
      if (numericVars.has(variable)) return { value: numericVars.get(variable) };
      if (promptedVars.has(variable)) return { why: `is asked for when the bot starts ("${variable}")` };
      return { why: `comes from the variable "${variable}", which the bot calculates` };
    }
    if (type.startsWith("procedures_")) return { why: "is calculated by the bot's own procedure" };
    return { why: type ? `is calculated by the bot (${type} block)` : "is empty in the file" };
  };

  // Market
  const symbol = firstField("SYMBOL_LIST");

  // Contract types the bot buys
  const purchases = Array.from(
    new Set(
      fields
        .filter((el) => el.getAttribute("name") === "PURCHASE_LIST")
        .map((el) => el.textContent?.trim() || "")
        .filter(Boolean),
    ),
  );
  const contractType = purchases[0];

  // Trade type → Auto Trader market mode
  const tradeType = (firstField("TRADETYPE_LIST") ?? "").toLowerCase();
  const mode = TRADETYPE_TO_MODE[tradeType] ?? (contractType ? CONTRACT_TO_MODE[contractType] : undefined);
  if (mode) patch.marketMode = mode;
  else if (tradeType) notes.push(`Trade type "${tradeType}" isn't supported by the Auto Trader. Pick one here.`);
  else if (!symbol) notes.push("The file has no market or trade type set yet. Pick them here.");
  if (purchases.length > 1) {
    notes.push(`The bot switches between ${purchases.join(" / ")} with its own logic. Pick the contract here.`);
  }

  // Stake. Strategies often compute it in a procedure from a starting value
  // kept in a variable such as "STAKE", "Initial Stake" or "dalembert:amount".
  const amount = readSlot("AMOUNT");
  let stake = amount.value;
  if (stake == null) stake = Array.from(numericVars).find(([n]) => STAKE_NAME.test(n))?.[1];
  if (stake != null && stake > 0) {
    patch.stake = stake;
  } else {
    const prompted = Array.from(promptedVars).find((n) => STAKE_NAME.test(n));
    if (prompted) notes.push(`Stake is asked for when the bot starts ("${prompted}"). Set it here.`);
    else if (amount.why) notes.push(`Stake ${amount.why}. Set it here.`);
  }

  // Duration (Rise/Fall can use any unit; digit contracts are tick-only)
  const unit = (firstField("DURATIONTYPE_LIST") ?? "t").toLowerCase();
  const duration = readSlot("DURATION");
  if (mode !== "accumulators") {
    if (duration.value != null && duration.value > 0) {
      if (mode === "risefall" && DURATION_UNITS.has(unit as DurationUnit)) {
        patch.durationUnit = unit as DurationUnit;
        patch.durationTicks = Math.max(1, Math.round(duration.value));
      } else if (unit === "t") {
        patch.durationTicks = Math.max(1, Math.round(duration.value));
      } else {
        notes.push(`Duration is ${duration.value} ${UNIT_NAMES[unit] ?? unit}, which the Auto Trader can't use for this trade type. Set ticks here.`);
      }
    } else if (duration.why) {
      notes.push(`Duration ${duration.why}. Set it here.`);
    }
  }

  // Prediction / barrier digit
  const prediction = readSlot("PREDICTION");
  if (prediction.value != null) {
    const digit = Math.max(0, Math.min(9, Math.round(prediction.value)));
    if (mode === "overunder") {
      const over = purchases.includes("DIGITOVER") || !purchases.includes("DIGITUNDER");
      const under = purchases.includes("DIGITUNDER");
      if (over) patch.overBarrier = digit;
      if (under) patch.underBarrier = digit;
    } else if (mode === "matchesdiffers") {
      patch.matchDigit = digit;
    }
  } else if (prediction.why && (mode === "overunder" || mode === "matchesdiffers")) {
    notes.push(`Prediction ${prediction.why}. Set it here.`);
  }

  // Martingale: a user-facing variable like "Martingale" or "Multiplier" > 1.
  // Namespaced quick-strategy internals ("martingale:size") start at 1 and are
  // computed later, so they don't count.
  // elitetrader's own Free Bots also write it as a plain MARTINGALE_MULTIPLIER field.
  const martingaleVar = Array.from(numericVars).find(
    ([n, v]) => !n.includes(":") && /martingale|multiplier/i.test(n) && v > 1,
  )?.[1];
  const martingaleField = Number(firstField("MARTINGALE_MULTIPLIER") ?? firstField("MULTIPLIER"));
  const martingale = martingaleVar ?? (martingaleField > 1 ? martingaleField : undefined);
  if (martingale) {
    patch.multiplier = martingale;
    patch.useMartingale = true;
  } else if (Array.from(promptedVars).some((n) => /martingale|multiplier|size/i.test(n))) {
    notes.push("The martingale size is asked for when the bot starts. Set it here if you want martingale.");
  }

  // Everything that isn't plain trade setup is the bot's own logic.
  const logicTypes = Array.from(
    new Set(blocks.map((b) => b.getAttribute("type") || "").filter((t) => t && !SETUP_BLOCKS.has(t))),
  );
  // "Multiply the stake after a loss" is exactly what the Auto Trader's own
  // martingale does, so that pattern alone isn't logic it skips.
  const onlyMartingale =
    patch.useMartingale && logicTypes.every((t) => MARTINGALE_PATTERN_BLOCKS.has(t));
  if (logicTypes.length && !onlyMartingale) {
    const sample = logicTypes.slice(0, 4).join(", ");
    notes.push(
      `The bot also has its own logic (${logicTypes.length} block type${logicTypes.length > 1 ? "s" : ""}, e.g. ${sample}). The Auto Trader doesn't run it; it trades on its own signals with these settings.`,
    );
  }

  return { patch, symbol, contractType, notes };
}
