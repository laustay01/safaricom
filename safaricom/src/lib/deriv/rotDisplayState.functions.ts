import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { CONFIGURED_ROT_LOGINID } from "./special-accounts";
import { assertSpecialRotCaller } from "./sharedMasterTokens.server";

/**
 * Shared display state for the special ROT account. The ROT balance shown in
 * the UI is a display-only transform, so it must live server-side to stay
 * identical on every device that is logged into the same ROT/DOT login.
 */
export interface RotDisplayState {
  delta: number;
  ladderIndex: number;
  updatedAt: string | null;
}

const KEY = CONFIGURED_ROT_LOGINID;

/** Read the shared ROT display state (display-only numbers, no secrets). */
export const getRotDisplayState = createServerFn({ method: "POST" }).handler(
  async (): Promise<RotDisplayState> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("rot_display_state")
      .select("delta, ladder_index, updated_at")
      .eq("loginid", KEY)
      .maybeSingle();
    return {
      delta: Number(data?.delta ?? 0),
      ladderIndex: Number(data?.ladder_index ?? 0),
      updatedAt: (data?.updated_at as string | null) ?? null,
    };
  },
);

/**
 * Write the shared ROT display state. The caller must prove it holds a Deriv
 * token for the special ROT/DOT login.
 */
export const setRotDisplayState = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      delta: z.number().finite(),
      ladderIndex: z.number().int().min(0).max(50),
    }),
  )
  .handler(async ({ data }): Promise<RotDisplayState> => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin
      .from("rot_display_state")
      .upsert(
        {
          loginid: KEY,
          delta: data.delta,
          ladder_index: data.ladderIndex,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "loginid" },
      )
      .select("delta, ladder_index, updated_at")
      .single();
    if (error) throw new Error(error.message);
    return {
      delta: Number(row.delta ?? 0),
      ladderIndex: Number(row.ladder_index ?? 0),
      updatedAt: (row.updated_at as string | null) ?? null,
    };
  });
