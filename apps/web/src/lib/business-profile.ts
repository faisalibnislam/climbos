import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

// The business profile's sender defaults (supabase/migrations/
// 20261129290000_admin_scope.sql): the name and postal address every
// marketing email ends with, and the time zone quiet hours use. Journeys,
// outreach and landing page footers read them. Until that migration is on a
// database, reads fall back to empty values instead of failing the page.

export const PROFILE_COLUMNS = "website_url, business_model, offerings, customers, locations, channels, goal";
export const SENDER_COLUMNS = "sender_name, postal_address, time_zone";
// supabase/migrations/20261129340000_ux.sql
export const BRAND_COLUMNS = "logo_path, brand_colors";
export const BRAND_BUCKET = "brand-assets";
export const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_LOGO_BYTES = 2_000_000;
export const MAX_BRAND_COLORS = 5;

export type SenderDefaults = { sender_name: string | null; postal_address: string | null; time_zone: string | null };
export type Branding = { logo_path: string | null; brand_colors: string[] };
export type ProfileRow = {
  website_url: string | null;
  business_model: string | null;
  offerings: string | null;
  customers: string | null;
  locations: string[] | null;
  channels: string[] | null;
  goal: string | null;
} & SenderDefaults &
  Branding;

const NO_BRAND: Branding = { logo_path: null, brand_colors: [] };
const NO_SENDER: SenderDefaults = { sender_name: null, postal_address: null, time_zone: null };

// Postgres "undefined column", or PostgREST's "column not in the schema cache".
export const isMissingColumn = (e: { code?: string } | null | undefined) => e?.code === "42703" || e?.code === "PGRST204";

/**
 * The sender defaults of a workspace, read once per request: a page and the
 * SenderDetailsPrompt on it share one query (React `cache`, keyed on the id).
 * The server client is imported lazily so client components can keep
 * importing this file's constants.
 */
export const senderDefaults = cache(async (workspaceId: string): Promise<SenderDefaults> => {
  const { createClient } = await import("@/lib/supabase/server");
  const supabase = await createClient();
  const { data, error } = await supabase.from("business_profiles").select(SENDER_COLUMNS).eq("workspace_id", workspaceId).maybeSingle();
  if (error || !data) return NO_SENDER;
  return data as SenderDefaults;
});

export async function loadProfile(supabase: SupabaseClient, workspaceId: string): Promise<ProfileRow | null> {
  // Newest columns first; each older database shape falls back a step.
  const shapes = [`${PROFILE_COLUMNS}, ${SENDER_COLUMNS}, ${BRAND_COLUMNS}`, `${PROFILE_COLUMNS}, ${SENDER_COLUMNS}`, PROFILE_COLUMNS];
  for (const cols of shapes) {
    const res = await supabase.from("business_profiles").select(cols).eq("workspace_id", workspaceId).maybeSingle();
    if (isMissingColumn(res.error)) continue;
    if (!res.data) return null;
    const row = res.data as unknown as Partial<ProfileRow>;
    return { ...NO_SENDER, ...NO_BRAND, ...row, brand_colors: row.brand_colors ?? [] } as ProfileRow;
  }
  return null;
}

/** The public address of an uploaded logo (brand-assets is a public bucket). */
export function logoUrl(path: string | null | undefined): string | null {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!path || !base) return null;
  return `${base.replace(/\/$/, "")}/storage/v1/object/public/${BRAND_BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** "#AABBCC" or "abc" → "#aabbcc"; anything else → null. */
export function normaliseColor(raw: string): string | null {
  const v = raw.trim().toLowerCase().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/.test(v)) return `#${v}`;
  if (/^[0-9a-f]{3}$/.test(v)) return `#${[...v].map((c) => c + c).join("")}`;
  return null;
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

export type TimeZoneOption = { value: string; label: string; region: string; offset: string; minutes: number };

// Shown first: where most customers are.
export const COMMON_TIME_ZONES = [
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Toronto",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Singapore",
  "Australia/Sydney",
  "Pacific/Auckland",
];

function offsetOf(tz: string, at: Date): { offset: string; minutes: number } {
  try {
    const part = new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "shortOffset" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? "GMT";
    const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(part);
    const minutes = m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
    return { offset: part === "GMT" ? "GMT+0" : part, minutes };
  } catch {
    return { offset: "GMT+0", minutes: 0 };
  }
}

/** Friendly options for a time zone picker: "London (GMT+0)", grouped by region, common ones first. */
export function timeZoneOptions(zones: string[] = TIME_ZONES, at = new Date()): TimeZoneOption[] {
  const all = zones.map((value) => {
    const parts = value.split("/");
    const city = (parts.at(-1) ?? value).replace(/_/g, " ");
    const region = parts.length > 1 ? parts[0]!.replace(/_/g, " ") : "Other";
    const { offset, minutes } = offsetOf(value, at);
    return { value, label: `${parts.length > 2 ? `${city}, ${parts[1]!.replace(/_/g, " ")}` : city} (${offset})`, region, offset, minutes };
  });
  const rank = (v: string) => {
    const i = COMMON_TIME_ZONES.indexOf(v);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  return all.sort((a, b) => rank(a.value) - rank(b.value) || a.region.localeCompare(b.region) || a.label.localeCompare(b.label));
}
