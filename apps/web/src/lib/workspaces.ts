import "server-only";
import { cache } from "react";
import { createClient, currentUser } from "@/lib/supabase/server";

export type Role = "owner" | "editor" | "viewer";
export type Workspace = { id: string; name: string; slug: string; plan: string; logo_path?: string | null };

/**
 * Workspaces the signed-in user belongs to, oldest first. Row-level security
 * limits the rows. Cached for the request: the sidebar, the page and
 * workspaceBySlug() share one query.
 */
export const myWorkspaces = cache(async (): Promise<(Workspace & { role: Role })[]> => {
  const user = await currentUser();
  if (!user) return [];
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspace_members")
    // The logo rides along (business_profiles is one row per workspace) so the switcher needs no extra query.
    .select("role, created_at, workspaces(id, name, slug, plan, business_profiles(logo_path))")
    .eq("user_id", user.id)
    .order("created_at");
  // A failed read must not look like "no workspaces" (that sends people to onboarding): the error view catches it.
  if (error) throw new Error(`Couldn't load your workspaces (${error.code ?? "unknown"}).`);
  return (data ?? []).flatMap((row) => {
    const ws = row.workspaces as unknown as (Omit<Workspace, "logo_path"> & { business_profiles?: { logo_path: string | null } | { logo_path: string | null }[] | null }) | null;
    if (!ws) return [];
    const { business_profiles: bp, ...rest } = ws;
    const logo_path = (Array.isArray(bp) ? bp[0]?.logo_path : bp?.logo_path) ?? null;
    return [{ ...rest, logo_path, role: row.role as Role }];
  });
});

/** The workspace with this slug if the user is a member, with their role; otherwise null. */
export async function workspaceBySlug(slug: string): Promise<(Workspace & { role: Role }) | null> {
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
