// The Opportunities export (route.ts) in the desktop app: the window reads the
// rows through the signed-in person's client, builds the same CSV (csv.ts)
// and saves it as a file. Only client-safe imports: the toolbar loads this on demand.

import { db } from "@/desktop/data/client";
import { buildOpportunitiesCsv } from "./csv";

/** The workspace slug and filters an Opportunities export link names, or null when `href` isn't one. */
export function opportunitiesExportTarget(href: string): { slug: string; params: URLSearchParams } | null {
  const url = new URL(href, "http://climbos.local");
  const m = /^\/app\/([^/]+)\/leads\/opportunities\/export\/?$/.exec(url.pathname);
  return m ? { slug: decodeURIComponent(m[1]!), params: url.searchParams } : null;
}

/** Builds the export and saves it as `<slug>-opportunities-<date>.csv`, the route's file name. */
export async function downloadOpportunitiesExport(target: { slug: string; params: URLSearchParams }): Promise<void> {
  const supabase = db();
  const { data: ws, error } = await supabase.from("workspaces").select("id").eq("slug", target.slug).maybeSingle();
  if (error) throw new Error(error.message);
  if (!ws) throw new Error("Workspace not found.");
  const csv = await buildOpportunitiesCsv(supabase, { id: ws.id as string, slug: target.slug }, target.params, window.location.origin);
  const date = new Date().toISOString().slice(0, 10);
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${target.slug}-opportunities-${date}.csv`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
