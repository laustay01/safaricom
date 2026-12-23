import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

/**
 * Receives DTrader connection diagnostics from the client and writes them to
 * the server log, so login failures can be reviewed after the fact.
 * Never log full tokens — only a short prefix for correlation.
 */
export const logDTraderEvent = createServerFn({ method: "POST" })
  .validator(
    z.object({
      step: z.string().min(1).max(80),
      ok: z.boolean(),
      reason: z.string().max(500).optional(),
      loginId: z.string().max(64).optional(),
      tokenHint: z.string().max(12).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const line = {
      ts: new Date().toISOString(),
      step: data.step,
      ok: data.ok,
      reason: data.reason || "",
      loginId: data.loginId || "",
      tokenHint: data.tokenHint || "",
    };
    if (data.ok) {
      console.log("[DTraderAuth]", JSON.stringify(line));
    } else {
      console.error("[DTraderAuth]", JSON.stringify(line));
    }
    return { logged: true };
  });
