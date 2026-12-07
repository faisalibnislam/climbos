"use server";

// Personal settings (Settings › Your profile, Notifications, Sign-in &
// security). Each action saves one field, so two tabs changing different
// settings never overwrite each other. Row-level security limits every write
// to the signed-in person's own profile and settings row.

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import type { SaveResult } from "@/lib/autosave";
import { createClient, currentUser } from "@/lib/supabase/server";
import {
  AVATAR_BUCKET,
  cleanAlertPatch,
  ALERT_CHANNELS,
  type AlertChannel,
  isOwnAvatarPath,
  isTheme,
  NOTIFICATION_CATEGORIES,
  THEME_COOKIE,
  validTimeZoneName,
  type AlertPrefs,
  type NotificationChannel,
  type Theme,
} from "@/lib/user-settings";

const FAILED = { error: "Couldn't save" } as const;
const YEAR = 60 * 60 * 24 * 365;

async function signedIn() {
  const user = await currentUser();
  if (!user) return null;
  return { user, supabase: await createClient() };
}

/** The display name teammates see. Empty goes back to the Google account's name. */
export async function saveMyName(raw: string): Promise<SaveResult & { name?: string }> {
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  let name = String(raw ?? "").trim().replace(/\s+/g, " ");
  if (name.length > 80) return { error: "Keep your name under 80 characters." };
  if (!name) name = (await googleProfile(s.supabase)).name ?? "";
  const { error } = await s.supabase.from("profiles").update({ full_name: name || null }).eq("id", s.user.id);
  if (error) return FAILED;
  refresh();
  return { ok: true, name };
}

async function googleProfile(supabase: Awaited<ReturnType<typeof createClient>>): Promise<{ name: string | null; photo: string | null }> {
  const { data } = await supabase.auth.getUser();
  const meta = (data.user?.user_metadata ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const photo = str(meta.avatar_url) ?? str(meta.picture);
  return { name: (str(meta.full_name) ?? str(meta.name))?.slice(0, 80) ?? null, photo: photo && /^https:\/\//.test(photo) ? photo.slice(0, 500) : null };
}

/** Uses the photo just uploaded to the caller's own folder, and deletes the one it replaces. */
export async function setMyAvatar(path: string): Promise<SaveResult> {
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  if (!isOwnAvatarPath(s.user.id, path)) return { error: "That photo didn't upload properly. Try again." };
  const { data: before } = await s.supabase.from("profiles").select("avatar_path").eq("id", s.user.id).maybeSingle();
  const { error } = await s.supabase.from("profiles").update({ avatar_path: path }).eq("id", s.user.id);
  if (error) return FAILED;
  const old = before?.avatar_path as string | null | undefined;
  if (old && old !== path) await s.supabase.storage.from(AVATAR_BUCKET).remove([old]);
  refresh();
  return { ok: true };
}

/** No photo at all: the initial shows instead (the Google photo too is cleared). */
export async function removeMyAvatar(): Promise<SaveResult> {
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  const { data: before } = await s.supabase.from("profiles").select("avatar_path").eq("id", s.user.id).maybeSingle();
  const { error } = await s.supabase.from("profiles").update({ avatar_path: null, avatar_url: null }).eq("id", s.user.id);
  if (error) return FAILED;
  if (before?.avatar_path) await s.supabase.storage.from(AVATAR_BUCKET).remove([before.avatar_path as string]);
  refresh();
  return { ok: true };
}

/** Back to the Google account's photo. */
export async function restoreGooglePhoto(): Promise<SaveResult> {
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  const { photo } = await googleProfile(s.supabase);
  if (!photo) return { error: "Your Google account has no photo." };
  const { data: before } = await s.supabase.from("profiles").select("avatar_path").eq("id", s.user.id).maybeSingle();
  const { error } = await s.supabase.from("profiles").update({ avatar_path: null, avatar_url: photo }).eq("id", s.user.id);
  if (error) return FAILED;
  if (before?.avatar_path) await s.supabase.storage.from(AVATAR_BUCKET).remove([before.avatar_path as string]);
  refresh();
  return { ok: true };
}

async function saveSetting(row: { theme?: Theme; time_zone?: string | null; booking_url?: string | null }): Promise<SaveResult> {
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  // Only the given column is written, so other settings stay as they are.
  const { error } = await s.supabase.from("user_settings").upsert({ user_id: s.user.id, ...row }, { onConflict: "user_id" });
  return error ? FAILED : { ok: true };
}

export async function saveMyTheme(theme: string): Promise<SaveResult> {
  if (!isTheme(theme)) return { error: "Choose light, dark or system." };
  const result = await saveSetting({ theme });
  if ("error" in result) return result;
  const jar = await cookies();
  if (theme === "system") jar.delete(THEME_COOKIE);
  else jar.set(THEME_COOKIE, theme, { path: "/", maxAge: YEAR, sameSite: "lax" });
  return result;
}

/** Empty: follow the browser's time zone. */
export async function saveMyTimeZone(tz: string): Promise<SaveResult> {
  const value = String(tz ?? "").trim();
  if (value && (value.length > 64 || !validTimeZoneName(value))) return { error: "Choose a time zone from the list." };
  const result = await saveSetting({ time_zone: value || null });
  if (!("error" in result)) refresh();
  return result;
}

/** This person's own booking link for AI reply drafts to interested leads (an https address; empty: the team's). */
export async function saveMyBookingLink(link: string): Promise<SaveResult> {
  const value = String(link ?? "").trim();
  if (value) {
    let ok = false;
    try {
      const u = new URL(value);
      ok = u.protocol === "https:" && u.hostname.includes(".") && value.length <= 500;
    } catch {
      ok = false;
    }
    if (!ok) return { error: "Use the full https:// address of your booking page." };
  }
  return saveSetting({ booking_url: value || null });
}

export async function setNotificationPref(category: string, channel: string, enabled: boolean): Promise<SaveResult> {
  if (!NOTIFICATION_CATEGORIES.some((c) => c.id === category) || (channel !== "email" && channel !== "push") || typeof enabled !== "boolean") {
    return { error: "Unknown setting." };
  }
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  const { error } = await s.supabase.rpc("set_my_notification_pref", { category, channel: channel as NotificationChannel, enabled });
  return error ? FAILED : { ok: true };
}

/** Changes where alerts reach this person: in-app, macOS, the daily digest and its hour, or a mute. */
export async function setMyAlertPrefs(patch: Partial<AlertPrefs>): Promise<SaveResult> {
  const clean = cleanAlertPatch(patch);
  if (!clean) return { error: "Unknown setting." };
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  const { error } = await s.supabase.rpc("set_my_alert_prefs", { patch: clean });
  return error ? FAILED : { ok: true };
}

/** Turns one alert type on or off on one channel (in-app, Mac or digest) for this person. */
export async function setMyAlertType(channel: AlertChannel, type: string, on: boolean): Promise<SaveResult> {
  if (!(ALERT_CHANNELS as readonly string[]).includes(channel) || !/^[a-z_]{1,40}$/.test(type) || typeof on !== "boolean") return { error: "Unknown setting." };
  const s = await signedIn();
  if (!s) return { error: "Sign in first." };
  const { error } = await s.supabase.rpc("set_my_alert_type", { channel, alert_type: type, on_in: on });
  return error ? FAILED : { ok: true };
}

/** Signs this person out on every browser and device, this one included. */
export async function signOutEverywhere(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut({ scope: "global" });
  redirect("/sign-in");
}
