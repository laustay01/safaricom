import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertSpecialRotCaller, assertValidDerivToken } from "./sharedMasterTokens.server";

/** Hard cap on unclaimed submissions so the pool cannot be flooded. */
const MAX_POOL_ROWS = 200;

/**
 * Submit a copy-trading token to the shared master pool. The submitter must
 * prove the token is real (verified against Deriv) and the pool is capped.
 */
export const submitSharedMasterToken = createServerFn({ method: "POST" })
  .validator(
    z.object({
      label: z.string().trim().max(80).optional(),
      token: z.string().trim().min(8).max(4096),
      submitterName: z.string().trim().max(80).optional(),
      submitterHint: z.string().trim().max(120).optional(),
    }),
  )
  .handler(async ({ data }) => {
    // 1) The token must authorize against Deriv, otherwise reject it.
    await assertValidDerivToken(data.token);

    const { supabaseAdmin } = await import(
      "@/integrations/supabase/client.server"
    );

    // 2) Reject duplicates so one submitter cannot spam the same token.
    const { data: existing } = await supabaseAdmin
      .from("shared_master_tokens")
      .select("id")
      .eq("token", data.token)
      .limit(1);
    if (existing && existing.length) {
      return { ok: true as const, id: existing[0].id, createdAt: null };
    }

    // 3) Cap total pool size.
    const { count } = await supabaseAdmin
      .from("shared_master_tokens")
      .select("id", { count: "exact", head: true });
    if ((count ?? 0) >= MAX_POOL_ROWS) {
      throw new Error("The token pool is full. Ask the master account to clear old entries.");
    }

    const { data: row, error } = await supabaseAdmin
      .from("shared_master_tokens")
      .insert({
        label: (data.label || "Master token").slice(0, 80),
        token: data.token,
        submitter_name: data.submitterName ? data.submitterName.slice(0, 80) : null,
        submitter_hint: data.submitterHint ? data.submitterHint.slice(0, 120) : null,
      })
      .select("id, created_at")
      .single();
    if (error) throw new Error(error.message);
    return { ok: true as const, id: row.id, createdAt: row.created_at as string | null };
  });

export interface SharedMasterTokenRow {
  id: string;
  label: string;
  token: string;
  submitter_name: string | null;
  submitter_hint: string | null;
  created_at: string;
}

/**
 * List every token submitted to the master pool. Requires a Deriv access
 * token for one of the special ROT master accounts.
 */
export const listSharedMasterTokens = createServerFn({ method: "POST" })
  .validator(z.object({ accessToken: z.string().min(1).max(4096) }))
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import(
      "@/integrations/supabase/client.server"
    );
    const { data: rows, error } = await supabaseAdmin
      .from("shared_master_tokens")
      .select("id, label, token, submitter_name, submitter_hint, created_at")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return { ok: true as const, tokens: (rows || []) as SharedMasterTokenRow[] };
  });

/** Delete a shared master token. Requires a special ROT access token. */
export const deleteSharedMasterToken = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      id: z.string().uuid(),
    }),
  )
  .handler(async ({ data }) => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import(
      "@/integrations/supabase/client.server"
    );
    const { error } = await supabaseAdmin
      .from("shared_master_tokens")
      .delete()
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });