import "server-only";
import { cache } from "react";
import { createClient, currentUser } from "@/lib/supabase/server";
import { ALERT_DEFAULTS, NO_TYPES_OFF, alertPrefsOf, alertTypesOffOf, isTheme, type AlertPrefs, type AlertTypesOff, type NotificationPrefs, type Theme } from "@/lib/user-settings";

export type MyProfile = { id: string; email: string; full_name: string | null; avatar_path: string | null; avatar_url: string | null };
export type MySettings = { theme: Theme; time_zone: string | null; language: "en"; notification_prefs: NotificationPrefs; alert_prefs: AlertPrefs; alert_types_off: AlertTypesOff };

const DEFAULTS: MySettings = { theme: "system", time_zone: null, language: "en", notification_prefs: {}, alert_prefs: ALERT_DEFAULTS, alert_types_off: NO_TYPES_OFF };

/** The signed-in person's name and photo (profiles). Cached for the request. */
export const myProfile = cache(async (): Promise<MyProfile | null> => {
  const user = await currentUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data } = await supabase.from("profiles").select("id, email, full_name, avatar_path, avatar_url").eq("id", user.id).maybeSingle();
  if (data) return data as MyProfile;
  // Before the user settings migration (no avatar_path yet).
  const { data: old } = await supabase.from("profiles").select("id, email, full_name, avatar_url").eq("id", user.id).maybeSingle();
  return old ? ({ ...old, avatar_path: null } as MyProfile) : { id: user.id, email: user.email ?? "", full_name: null, avatar_path: null, avatar_url: null };
});

/** Theme, time zone, language and notification choices, or the defaults. Cached for the request. */
export const mySettings = cache(async (): Promise<MySettings> => {
  const user = await currentUser();
  if (!user) return DEFAULTS;
  const supabase = await createClient();
  const { data, error } = await supabase.from("user_settings").select("theme, time_zone, language, notification_prefs, alert_prefs, alert_types_off").eq("user_id", user.id).maybeSingle();
  if (error || !data) return DEFAULTS;
  return {
    theme: isTheme(data.theme) ? data.theme : "system",
    time_zone: (data.time_zone as string | null) ?? null,
    language: "en",
    notification_prefs: (data.notification_prefs ?? {}) as NotificationPrefs,
    alert_prefs: alertPrefsOf(data.alert_prefs),
    alert_types_off: alertTypesOffOf(data.alert_types_off),
  };
});

/**
 * The time zone to show this person's dates and times in: the one they chose,
 * else undefined (the server's, UTC on Vercel; pages that care say so).
 */
export async function myTimeZone(): Promise<string | undefined> {
  return (await mySettings()).time_zone ?? undefined;
}

/** This person's own booking link for AI reply drafts (gap G11), or "" (none, or before the migration). */
export const myBookingLink = cache(async (): Promise<string> => {
  const user = await currentUser();
  if (!user) return "";
  const supabase = await createClient();
  const { data, error } = await supabase.from("user_settings").select("booking_url").eq("user_id", user.id).maybeSingle();
  return error || !data ? "" : ((data.booking_url as string | null) ?? "");
});
