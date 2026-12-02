// The Leads export (route.ts) in the desktop app: there is no server to answer
// /app/<slug>/leads/export, so the window reads the rows through the signed-in
// person's client, builds the same CSV (csv.ts) and saves it as a file.
// Only client-safe imports: the Companies toolbar loads this on demand.

import { db } from "@/desktop/data/client";
import { buildLeadsCsv, type LeadsExportKind } from "./csv";

/** The workspace slug and kind an export link names, or null when `href` isn't one. */
export function exportTarget(href: string): { slug: string; kind: LeadsExportKind } | null {
  const url = new URL(href, "http://climbos.local");
  const m = /^\/app\/([^/]+)\/leads\/export\/?$/.exec(url.pathname);
  if (!m) return null;
  return { slug: decodeURIComponent(m[1]!), kind: url.searchParams.get("kind") === "people" ? "people" : "companies" };
}

/** The export `href` names: its file name (`<slug>-<kind>-<date>.csv`, the route's) and its CSV. */
export async function buildExport(target: { slug: string; kind: LeadsExportKind }): Promise<{ name: string; csv: string }> {
  const supabase = db();
  const { data: ws, error } = await supabase.from("workspaces").select("id").eq("slug", target.slug).maybeSingle();
  if (error) throw new Error(error.message);
  if (!ws) throw new Error("Workspace not found.");
  const csv = await buildLeadsCsv(supabase, ws, target.kind);
  const date = new Date().toISOString().slice(0, 10);
  return { name: `${target.slug}-${target.kind}-${date}.csv`, csv };
}

/** Builds the export `href` names and saves it as a file; returns what it saved (climbOS for Mac offers it to drag out). */
export async function downloadExport(target: { slug: string; kind: LeadsExportKind }): Promise<{ name: string; csv: string }> {
  const file = await buildExport(target);
  const url = URL.createObjectURL(new Blob([file.csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return file;
}
