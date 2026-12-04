// The Leads export (route.ts) in the desktop app: there is no server to answer
// /app/<slug>/leads/export, so the window reads the rows through the signed-in
// person's client, builds the same CSV (csv.ts) and saves it as a file.
// Only client-safe imports: the Companies toolbar loads this on demand.

import { db } from "@/desktop/data/client";
import { buildLeadsCsv, scopeFrom, type ExportProgress, type LeadsExportKind, type LeadsExportScope } from "./csv";

export type ExportTarget = { slug: string; kind: LeadsExportKind; scope?: LeadsExportScope };

/** The workspace slug, kind and scope an export link names, or null when `href` isn't one. */
export function exportTarget(href: string): ExportTarget | null {
  const url = new URL(href, "http://climbos.local");
  const m = /^\/app\/([^/]+)\/leads\/export\/?$/.exec(url.pathname);
  if (!m) return null;
  const scope = scopeFrom(url.searchParams);
  return { slug: decodeURIComponent(m[1]!), kind: url.searchParams.get("kind") === "people" ? "people" : "companies", ...(Object.keys(scope).length ? { scope } : {}) };
}

/** The export's file name (`<slug>-<kind>-<date>.csv`, the route's; `-selected` for ticked rows) and its CSV. */
export async function buildExport(target: ExportTarget, progress?: ExportProgress): Promise<{ name: string; csv: string }> {
  const supabase = db();
  const { data: ws, error } = await supabase.from("workspaces").select("id").eq("slug", target.slug).maybeSingle();
  if (error) throw new Error(error.message);
  if (!ws) throw new Error("Workspace not found.");
  const csv = await buildLeadsCsv(supabase, ws, target.kind, target.scope ?? {}, progress);
  const date = new Date().toISOString().slice(0, 10);
  return { name: `${target.slug}-${target.kind}${target.scope?.ids?.length ? "-selected" : ""}-${date}.csv`, csv };
}

/** Builds the export and saves it as a file; returns what it saved (climbOS for Mac offers it to drag out). */
export async function downloadExport(target: ExportTarget, progress?: ExportProgress): Promise<{ name: string; csv: string }> {
  const file = await buildExport(target, progress);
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
