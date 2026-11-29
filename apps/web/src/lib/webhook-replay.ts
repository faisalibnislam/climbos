import type { SupabaseClient } from "@supabase/supabase-js";

// Replay protection for provider webhooks that are signed but carry no signed
// timestamp check of their own (Shopify). A delivery is refused when it was
// triggered too long ago, and handled at most once per delivery id.

/** Shopify retries a failed delivery for up to 4 hours; allow a wide margin. */
export const MAX_WEBHOOK_AGE_MS = 48 * 60 * 60 * 1000;

/** False when the trigger time is missing, unreadable, too old or too far in the future. */
export function webhookFresh(triggeredAt: string | null, now = Date.now(), maxAgeMs = MAX_WEBHOOK_AGE_MS): boolean {
  if (!triggeredAt) return false;
  const t = Date.parse(triggeredAt);
  if (!Number.isFinite(t)) return false;
  return t >= now - maxAgeMs && t <= now + 5 * 60 * 1000;
}

const MISSING_TABLE = new Set(["42P01", "PGRST205"]);

type Admin = Pick<SupabaseClient, "from">;

/** True when this delivery id was already handled. Treats a missing table as "not seen". */
export async function alreadyHandled(admin: Admin, provider: string, id: string): Promise<boolean> {
  const { data, error } = await admin.from("webhook_receipts").select("id").eq("provider", provider).eq("id", id).maybeSingle();
  if (error && !(error.code && MISSING_TABLE.has(error.code))) throw new Error(error.message);
  return Boolean(data);
}

/** Remembers a handled delivery (after it was handled, so a failed one is retried). */
export async function markHandled(admin: Admin, provider: string, id: string): Promise<void> {
  const { error } = await admin.from("webhook_receipts").upsert({ provider, id }, { onConflict: "provider,id", ignoreDuplicates: true });
  if (error && !(error.code && MISSING_TABLE.has(error.code))) console.error("[webhooks] couldn't record delivery", error.code ?? "", error.message);
  // Now and then, forget deliveries older than a week.
  if (!error && Math.random() < 0.02) {
    await admin.from("webhook_receipts").delete().lt("received_at", new Date(Date.now() - 7 * 86_400_000).toISOString());
  }
}
