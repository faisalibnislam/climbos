import type { SupabaseClient } from "@supabase/supabase-js";

// The business profile's sender defaults (supabase/migrations/
// 20261129290000_admin_scope.sql): the name and postal address every
// marketing email ends with, and the time zone quiet hours use. Journeys,
// outreach and landing page footers read them. Until that migration is on a
// database, reads fall back to empty values instead of failing the page.

export const PROFILE_COLUMNS = "website_url, business_model, offerings, customers, locations, channels, goal";
export const SENDER_COLUMNS = "sender_name, postal_address, time_zone";

export type SenderDefaults = { sender_name: string | null; postal_address: string | null; time_zone: string | null };
export type ProfileRow = {
  website_url: string | null;
  business_model: string | null;
  offerings: string | null;
  customers: string | null;
  locations: string[] | null;
  channels: string[] | null;
  goal: string | null;
} & SenderDefaults;

const NO_SENDER: SenderDefaults = { sender_name: null, postal_address: null, time_zone: null };

// Postgres "undefined column", or PostgREST's "column not in the schema cache".
export const isMissingColumn = (e: { code?: string } | null | undefined) => e?.code === "42703" || e?.code === "PGRST204";

export async function senderDefaults(supabase: SupabaseClient, workspaceId: string): Promise<SenderDefaults> {
  const { data, error } = await supabase.from("business_profiles").select(SENDER_COLUMNS).eq("workspace_id", workspaceId).maybeSingle();
  if (error || !data) return NO_SENDER;
  return data as SenderDefaults;
}

export async function loadProfile(supabase: SupabaseClient, workspaceId: string): Promise<ProfileRow | null> {
  const full = await supabase.from("business_profiles").select(`${PROFILE_COLUMNS}, ${SENDER_COLUMNS}`).eq("workspace_id", workspaceId).maybeSingle();
  if (!isMissingColumn(full.error)) return (full.data as ProfileRow | null) ?? null;
  const base = await supabase.from("business_profiles").select(PROFILE_COLUMNS).eq("workspace_id", workspaceId).maybeSingle();
  return base.data ? ({ ...(base.data as Omit<ProfileRow, keyof SenderDefaults>), ...NO_SENDER } as ProfileRow) : null;
}

/** True for an IANA time zone name this runtime knows, such as Europe/London. */
export function validTimeZone(tz: string): boolean {
  if (!tz || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/.test(tz)) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** IANA time zones for pickers. Read on the server and passed down, so the list can't differ at hydration. */
export const TIME_ZONES: string[] = (() => {
  try {
    return Intl.supportedValuesOf("timeZone");
  } catch {
    return ["Europe/London", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Australia/Sydney", "UTC"];
  }
})();
