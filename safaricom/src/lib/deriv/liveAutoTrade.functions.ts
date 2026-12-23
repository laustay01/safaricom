import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertSpecialRotCaller } from "./sharedMasterTokens.server";

/**
 * Global "trade now" switch for every account logged into elitetraderpro.
 * The master ROT turns it on, and each signed-in browser session keeps firing
 * Over 1 batches on its own account until the switch is turned off again.
 */
export interface LiveAutoTradeState {
  enabled: boolean;
  symbol: string;
  contractType: string;
  barrier: string;
  stake: number;
  batchCount: number;
  updatedAt: string | null;
}

const ROW_ID = "global";

const shape = (row: {
  enabled?: boolean | null;
  symbol?: string | null;
  contract_type?: string | null;
  barrier?: string | null;
  stake?: number | string | null;
  batch_count?: number | null;
  updated_at?: string | null;
} | null): LiveAutoTradeState => ({
  enabled: !!row?.enabled,
  symbol: row?.symbol || "R_100",
  contractType: row?.contract_type || "DIGITOVER",
  barrier: "1",
  stake: 0.35,
  batchCount: 10,
  updatedAt: row?.updated_at ?? null,
});

/** Public read: a signed-in client needs to know whether to start trading. */
export const getLiveAutoTrade = createServerFn({ method: "POST" }).handler(
  async (): Promise<LiveAutoTradeState> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("live_auto_trade")
      .select("enabled, symbol, contract_type, barrier, stake, batch_count, updated_at")
      .eq("id", ROW_ID)
      .maybeSingle();
    return shape(data);
  },
);

/** Master ROT only: flip the switch and set the trade parameters. */
export const setLiveAutoTrade = createServerFn({ method: "POST" })
  .validator(
    z.object({
      accessToken: z.string().min(1).max(4096),
      enabled: z.boolean(),
      symbol: z.string().min(2).max(20).optional(),
      contractType: z.string().min(3).max(20).optional(),
      barrier: z.string().max(3).optional(),
      stake: z.number().min(0.35).max(100).optional(),
      batchCount: z.number().int().min(1).max(100).optional(),
    }),
  )
  .handler(async ({ data }): Promise<LiveAutoTradeState> => {
    await assertSpecialRotCaller(data.accessToken);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin
      .from("live_auto_trade")
      .upsert(
        {
          id: ROW_ID,
          enabled: data.enabled,
          ...(data.symbol ? { symbol: data.symbol } : {}),
          contract_type: "DIGITOVER",
          barrier: "1",
          stake: 0.35,
          batch_count: 10,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "id" },
      )
      .select("enabled, symbol, contract_type, barrier, stake, batch_count, updated_at")
      .single();
    if (error) throw new Error(error.message);
    return shape(row);
  });
