// The sidebar's layout per person, kept in a cookie so the server draws it
// right the first time (no jump on load): collapsed to icons or not, and
// which nav groups are folded.

export const SIDEBAR_COOKIE = "climbos-sidebar";
export const FOLDABLE_GROUPS = ["Grow", "Engage", "Understand"] as const;
export type SidebarState = { collapsed: boolean; folded: string[] };

export const DEFAULT_SIDEBAR: SidebarState = { collapsed: false, folded: [] };

/** "c" = collapsed, then "-" and folded groups by initial (g, e, u): "c-ge". Unknown input is the default. */
export function parseSidebar(raw: string | undefined | null): SidebarState {
  if (!raw || raw.length > 20) return DEFAULT_SIDEBAR;
  const [mode, groups = ""] = raw.split("-", 2);
  if (mode !== "c" && mode !== "o") return DEFAULT_SIDEBAR;
  const folded = FOLDABLE_GROUPS.filter((g) => groups.includes(g[0]!.toLowerCase()));
  return { collapsed: mode === "c", folded };
}

export function serializeSidebar(s: SidebarState): string {
  const groups = FOLDABLE_GROUPS.filter((g) => s.folded.includes(g))
    .map((g) => g[0]!.toLowerCase())
    .join("");
  return `${s.collapsed ? "c" : "o"}${groups ? `-${groups}` : ""}`;
}

/** Browser only: saves the state for a year. */
export function saveSidebar(s: SidebarState) {
  if (s.collapsed) document.documentElement.dataset.sidebar = "c";
  else delete document.documentElement.dataset.sidebar;
  document.cookie = `${SIDEBAR_COOKIE}=${serializeSidebar(s)}; path=/; max-age=31536000; samesite=lax`;
}
