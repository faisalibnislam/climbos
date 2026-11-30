import "server-only";
import { cacheLife, cacheTag, updateTag } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";

// Platform-wide data that customer pages read on almost every request: a few
// platform settings (the managed-outreach switch, Polar product ids, the
// default quiet hours) and which AI providers have an active platform key.
// They change only when staff change them in the admin console, so they are
// cached for hours under two tags, and every admin write that touches them
// expires the tag straight away (expireAfterAdminWrite in the admin actions).
//
// Rules (owner, 2026-11-30): only platform-wide data goes in here, never a
// workspace's own data, and secrets' values are never cached: only the names
// of the providers that have an active key. The service-role client is used
// because it needs no cookies; that is safe only for data that is the same
// for every visitor.

export const PLATFORM_SETTINGS_TAG = "platform-settings";
export const PLATFORM_SECRETS_TAG = "platform-secrets";

/** The settings customer pages read. Each one is plain, non-secret JSON. */
export const CACHED_SETTING_KEYS = ["outreach_managed_enabled", "polar_products", "quiet_hours_default", "journey_daily_cap", "outreach_daily_max"] as const;
export type CachedSettingKey = (typeof CACHED_SETTING_KEYS)[number];
export type CachedSettings = Partial<Record<CachedSettingKey, unknown>>;

/**
 * The cached platform settings. A failed read is kept for seconds only, so a
 * blip doesn't pin the defaults (managed sending off, no products) for hours.
 */
export async function platformSettings(): Promise<CachedSettings> {
  "use cache";
  cacheTag(PLATFORM_SETTINGS_TAG);
  const admin = createAdminClient();
  if (!admin) {
    cacheLife("minutes");
    return {};
  }
  const { data, error } = await admin.from("platform_settings").select("key, value").in("key", [...CACHED_SETTING_KEYS]);
  if (error) {
    cacheLife("seconds");
    return {};
  }
  cacheLife("hours");
  const out: CachedSettings = {};
  for (const row of (data ?? []) as { key: string; value: unknown }[]) {
    if ((CACHED_SETTING_KEYS as readonly string[]).includes(row.key)) out[row.key as CachedSettingKey] = row.value;
  }
  return out;
}

/** Providers with at least one active platform key, sorted. Never the keys themselves. */
export async function activePlatformProviders(): Promise<string[]> {
  "use cache";
  cacheTag(PLATFORM_SECRETS_TAG);
  const admin = createAdminClient();
  if (!admin) {
    cacheLife("minutes");
    return [];
  }
  const { data, error } = await admin.from("platform_secrets").select("provider").eq("active", true);
  if (error) {
    cacheLife("seconds");
    return [];
  }
  cacheLife("hours");
  return [...new Set(((data ?? []) as { provider: string }[]).map((r) => r.provider))].sort();
}

// The admin database functions that change what the two caches hold.
const SETTINGS_WRITES = new Set(["admin_set_setting", "admin_set_outreach_limits"]);
const SECRETS_WRITES = new Set(["admin_add_secret", "admin_rotate_secret", "admin_set_secret_active"]);

/** The tags an admin write (by database function name) makes stale. */
export function tagsForAdminWrite(fn: string): string[] {
  const tags: string[] = [];
  if (SETTINGS_WRITES.has(fn)) tags.push(PLATFORM_SETTINGS_TAG);
  if (SECRETS_WRITES.has(fn)) tags.push(PLATFORM_SECRETS_TAG);
  return tags;
}

/** From a server action, after an admin write succeeded: the next request reads fresh values. */
export function expireAfterAdminWrite(fn: string): void {
  for (const tag of tagsForAdminWrite(fn)) updateTag(tag);
}
