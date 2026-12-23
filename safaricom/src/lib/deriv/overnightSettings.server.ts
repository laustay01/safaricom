/**
 * Overnight AI config lives in a single row keyed `id = 'main'`.
 *
 * A freshly remixed backend gets the table but not the row, which made the
 * admin panel's overnight section fail on read and the enable switch update
 * zero rows. Every reader creates the default row on demand instead.
 */
export const OVERNIGHT_SETTINGS_ID = "main";

export async function ensureOvernightSettingsRow() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin
    .from("overnight_ai_settings")
    .upsert({ id: OVERNIGHT_SETTINGS_ID }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(error.message);
}
