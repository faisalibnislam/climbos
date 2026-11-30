import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { supabaseUrl } from "./env";

/**
 * A service-role Supabase client for server jobs (the journey send runner,
 * provider webhooks). It bypasses row-level security, so it must never reach
 * the browser and is only used after the caller is verified some other way.
 * Returns null when SUPABASE_SECRET_KEY isn't set.
 */
export function createAdminClient(): SupabaseClient | null {
  const url = supabaseUrl();
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
