import "server-only";
import { cache } from "react";
import { createClient, currentUser } from "@/lib/supabase/server";

/**
 * The workspace role the pages check, derived from the person's one team
 * role (migration 20261201060000): "owner" for the team's Owner and Admins
 * (approve, manage people, workspaces, connections and keys), "editor" for
 * Members (work everywhere, ask for approval). "viewer" no longer exists;
 * it stays in the type only so older checks (`role === "viewer"`) still
 * compile, and is never returned.
 */
export type Role = "owner" | "editor" | "viewer";
export type TeamRole = "owner" | "admin" | "member";
export type Workspace = { id: string; name: string; slug: string; plan: string; logo_path?: string | null };

/** The signed-in person's team role, or null when they aren't on the team. Cached for the request. */
export const myTeamRole = cache(async (): Promise<TeamRole | null> => {
  const user = await currentUser();
  if (!user) return null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("team_role");
  if (error) throw new Error(`Couldn't load your role (${error.code ?? "unknown"}).`);
  return data === "owner" || data === "admin" || data === "member" ? data : null;
});

/**
 * Every workspace, oldest first, for everyone on the team (row-level
 * security returns none to anyone else), with the role the pages check and
 * the team role. Cached for the request: the sidebar, the page and
 * workspaceBySlug() share one query.
 */
export const myWorkspaces = cache(async (): Promise<(Workspace & { role: Role; teamRole: TeamRole })[]> => {
  const user = await currentUser();
  if (!user) return [];
  const supabase = await createClient();
  const [teamRole, { data, error }] = await Promise.all([
    myTeamRole(),
    supabase
      .from("workspaces")
      // The logo rides along (business_profiles is one row per workspace) so the switcher needs no extra query.
      .select("id, name, slug, plan, business_profiles(logo_path)")
      .order("created_at"),
  ]);
  // A failed read must not look like "no workspaces" (that sends people to onboarding): the error view catches it.
  if (error) throw new Error(`Couldn't load your workspaces (${error.code ?? "unknown"}).`);
  if (!teamRole) return [];
  const role: Role = teamRole === "member" ? "editor" : "owner";
  return (data ?? []).map((row) => {
    const { business_profiles: bp, ...rest } = row as unknown as Workspace & {
      business_profiles?: { logo_path: string | null } | { logo_path: string | null }[] | null;
    };
    const logo_path = (Array.isArray(bp) ? bp[0]?.logo_path : bp?.logo_path) ?? null;
    return { ...rest, logo_path, role, teamRole };
  });
});

/** The workspace with this slug when the user is on the team, with their roles; otherwise null. */
export async function workspaceBySlug(slug: string): Promise<(Workspace & { role: Role; teamRole: TeamRole }) | null> {
  const all = await myWorkspaces();
  return all.find((w) => w.slug === slug) ?? null;
}

export function slugify(name: string): string {
  const s = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return s || "workspace";
}

export const BUSINESS_MODELS = [
  { value: "ecommerce", label: "Online store" },
  { value: "local_services", label: "Local or service business" },
  { value: "agency", label: "Agency" },
  { value: "saas", label: "Software or subscription" },
  { value: "b2b", label: "B2B with a sales team" },
  { value: "other", label: "Something else" },
] as const;
