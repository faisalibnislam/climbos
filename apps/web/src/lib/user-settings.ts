import { publicStorageBase } from "@/lib/supabase/env";
// Personal settings shared by server and browser code
// (supabase/migrations/20261130190000_user_settings.sql).

export type Theme = "light" | "dark" | "system";
export const THEMES: { value: Theme; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];
export const isTheme = (v: unknown): v is Theme => v === "light" || v === "dark" || v === "system";

/** Mirrors the saved theme so the page is painted in it before any script loads (see app/layout.tsx). */
export const THEME_COOKIE = "climbos-theme";

export type NotificationChannel = "email" | "push";
export type NotificationCategory = "approvals" | "jobs" | "outreach" | "responses" | "publishing" | "ads" | "weekly" | "intent";
export type NotificationPrefs = Partial<Record<NotificationCategory, Partial<Record<NotificationChannel, boolean>>>>;

/** Same keys and defaults as public.notification_defaults(). */
export const NOTIFICATION_CATEGORIES: { id: NotificationCategory; label: string; hint: string; defaults: Record<NotificationChannel, boolean>; soon?: boolean }[] = [
  { id: "approvals", label: "Approvals waiting", hint: "Emails, posts, ads or pages that need a yes, and what was decided.", defaults: { email: true, push: true } },
  { id: "jobs", label: "Background work finished", hint: "Lead searches, enrichment, imports and site audits.", defaults: { email: false, push: true } },
  { id: "outreach", label: "Outreach replies", hint: "Someone answered an outreach email.", defaults: { email: true, push: true } },
  { id: "responses", label: "Form responses and feedback", hint: "New landing page responses and customer feedback.", defaults: { email: false, push: true } },
  { id: "publishing", label: "Posts published", hint: "A post went out, or couldn't.", defaults: { email: false, push: true } },
  { id: "ads", label: "Ads", hint: "Campaigns going live, pausing or needing a look.", defaults: { email: true, push: true } },
  { id: "weekly", label: "Weekly summary", hint: "What happened this week, on Monday mornings.", defaults: { email: true, push: false }, soon: true },
  { id: "intent", label: "Buying signals", hint: "A company you're working on raised money, is hiring or started advertising, and the week's hot companies.", defaults: { email: true, push: true } },
];

export function prefFor(prefs: NotificationPrefs, category: NotificationCategory, channel: NotificationChannel): boolean {
  const own = prefs[category]?.[channel];
  if (typeof own === "boolean") return own;
  return NOTIFICATION_CATEGORIES.find((c) => c.id === category)?.defaults[channel] ?? false;
}

export const AVATAR_BUCKET = "avatars";
export const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const MAX_AVATAR_BYTES = 1_000_000;
const EXT: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/** "<user id>/<random>.<ext>", the only shape the bucket policies and profiles_avatar_path_check accept. */
export function avatarPath(userId: string, type: string, id: string): string | null {
  const ext = EXT[type];
  if (!ext || !/^[0-9a-f-]{36}$/.test(userId)) return null;
  return `${userId}/${id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64) || "photo"}.${ext}`;
}

export function isOwnAvatarPath(userId: string, path: string): boolean {
  return new RegExp(`^${userId}/[A-Za-z0-9_-]{1,64}\\.(png|jpg|webp)$`).test(path);
}

export type Person = { full_name?: string | null; email?: string | null; avatar_path?: string | null; avatar_url?: string | null };

/** A photo to show: an uploaded one (public bucket), else the Google one, else none. */
export function avatarSrc(p: Person | null | undefined): string | null {
  if (!p) return null;
  const base = publicStorageBase();
  if (p.avatar_path && base !== undefined) {
    return `${base}/storage/v1/object/public/${AVATAR_BUCKET}/${p.avatar_path.split("/").map(encodeURIComponent).join("/")}`;
  }
  return p.avatar_url && /^https:\/\//.test(p.avatar_url) ? p.avatar_url : null;
}

export function personName(p: Person | null | undefined): string {
  return p?.full_name?.trim() || p?.email || "Someone";
}

/** True when the time zone is one Intl knows. */
export function validTimeZoneName(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
