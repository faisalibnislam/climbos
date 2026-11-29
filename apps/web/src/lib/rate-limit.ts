import type { SupabaseClient } from "@supabase/supabase-js";

// Per-workspace limits for actions that call outside services from the web app.
// The count lives in the database (workspace_rate_hit, migration
// 20261129325000); until that migration is applied, each server instance keeps
// its own count in memory so the limit still applies per instance.

const memory = new Map<string, number[]>();

/** Counts one hit for `key`; false once there were `max` hits in the last `windowMs`. */
export function memoryRateHit(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const recent = (memory.get(key) ?? []).filter((t) => t > now - windowMs);
  const allowed = recent.length < max;
  if (allowed) recent.push(now);
  memory.set(key, recent);
  if (memory.size > 5_000) {
    for (const [k, v] of memory) if (!v.some((t) => t > now - windowMs)) memory.delete(k);
  }
  return allowed;
}

const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);

/** True when the workspace may go ahead. Fails closed on database errors. */
export async function workspaceRateHit(
  supabase: Pick<SupabaseClient, "rpc">,
  ws: string,
  bucket: string,
  max: number,
  windowSeconds = 3600,
): Promise<boolean> {
  const { data, error } = await supabase.rpc("workspace_rate_hit", { ws, bucket_in: bucket, max_hits: max, window_seconds: windowSeconds });
  if (!error) return data === true;
  if (error.code && MISSING_FUNCTION.has(error.code)) return memoryRateHit(`${ws}:${bucket}`, max, windowSeconds * 1000);
  console.error("[rate-limit] check failed", error.code ?? "", error.message);
  return false;
}
