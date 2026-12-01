// @/lib/supabase/admin in the desktop bundle. The service-role key never
// reaches the window, so this answers as a server without
// SUPABASE_SECRET_KEY does (null): callers already handle that ("isn't set
// up" messages, skipped extras). Work that truly needs the service role goes
// through an engine endpoint (engineApi("/__climbos/…"); see
// docs/stage4-conversion.md, "Engine endpoints").
import type { SupabaseClient } from "@supabase/supabase-js";

const warned = new Set<string>();

export function createAdminClient(): SupabaseClient | null {
  const where = new Error().stack?.split("\n")[2]?.trim() ?? "unknown";
  if (!warned.has(where)) {
    warned.add(where);
    console.warn("[climbOS] The service role isn't available in the window; this needs an engine endpoint:", where);
  }
  return null;
}
