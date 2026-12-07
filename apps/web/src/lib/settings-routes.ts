// The Settings page's tabs (/app/[slug]/settings/<tab>) and the old addresses
// that now redirect into them. next.config.ts turns LEGACY_SETTINGS into
// redirects, so links in old emails, bookmarks and OAuth returns keep working.

// Relative, not "@/": next.config.ts imports this file, and its compiled config resolves "@/" from the wrong folder.
import { BILLING_HIDDEN } from "./billing-hidden";

export type SettingsTab = "profile" | "notifications" | "security" | "business" | "team" | "billing" | "connections" | "danger" | "mac" | "claude";

// Settings that belong to this Mac only (stored in its data folder, never synced): the desktop bundle only.
const IN_MAC_APP = process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1";

// The Mac app has no billing (no plans, checkout, invoices or prices): its tab is left out there. Its "This Mac"
// group (Background work) is the Mac app's only.
export const SETTINGS_GROUPS: { label: string; tabs: { id: SettingsTab; label: string; keywords: string }[] }[] = [
  {
    label: "Account",
    tabs: [
      { id: "profile", label: "Your profile", keywords: "name photo avatar theme dark light time zone language me" },
      { id: "notifications", label: "Notifications", keywords: "email push alerts preferences browser" },
      { id: "security", label: "Sign-in & security", keywords: "google sign out devices delete account" },
    ],
  },
  {
    label: "Workspace",
    tabs: [
      { id: "business", label: "Business profile", keywords: "settings brand logo colours sender address website" },
      { id: "team", label: "Team", keywords: "members invite people roles" },
      ...(BILLING_HIDDEN ? [] : [{ id: "billing" as const, label: "Billing & credits", keywords: "plan credits invoices usage" }]),
      { id: "connections", label: "Connected accounts", keywords: "connections integrations accounts social store ads google" },
      { id: "danger", label: "Danger zone", keywords: "delete workspace export data" },
    ],
  },
  ...(IN_MAC_APP
    ? [
        {
          label: "This Mac",
          tabs: [
            { id: "mac" as const, label: "Background work", keywords: "background work pause speed performance priority ai clean-up cpu battery" },
            { id: "claude" as const, label: "Connect Claude", keywords: "claude mcp ai assistant desktop code connection token integration" },
          ],
        },
      ]
    : []),
];

export const SETTINGS_TABS = SETTINGS_GROUPS.flatMap((g) => g.tabs);

export function settingsHref(slug: string, tab: SettingsTab): string {
  return `/app/${slug}/settings/${tab}`;
}

/** Old workspace page → the tab it moved to. "settings" was the business profile. */
export const LEGACY_SETTINGS: Record<string, SettingsTab> = {
  billing: "billing",
  team: "team",
  settings: "business",
  connections: "connections",
};

/** For next.config.ts. Only the exact old pages: /team/export and /settings/<tab> are untouched. Query strings carry over. */
export function legacySettingsRedirects() {
  return Object.entries(LEGACY_SETTINGS).map(([from, tab]) => ({
    source: `/app/:slug/${from}`,
    destination: `/app/:slug/settings/${tab}`,
    permanent: false,
  }));
}

/** Where an old address goes now (with its query), or null if it isn't one. Mirrors legacySettingsRedirects(). */
export function legacySettingsTarget(pathWithQuery: string): string | null {
  const q = pathWithQuery.indexOf("?");
  const path = q < 0 ? pathWithQuery : pathWithQuery.slice(0, q);
  const query = q < 0 ? "" : pathWithQuery.slice(q + 1);
  const m = /^\/app\/([^/]+)\/([^/]+)\/?$/.exec(path);
  if (!m) return null;
  const tab = LEGACY_SETTINGS[m[2]!];
  if (!tab) return null;
  return settingsHref(m[1]!, tab) + (query ? `?${query}` : "");
}
