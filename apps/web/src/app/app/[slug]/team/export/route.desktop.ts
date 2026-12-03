// /app/[slug]/team/export (route.ts) in the desktop app: the owner's workspace export, built in the
// window with their own session (lib/workspace-export.ts, shared with the web route) and saved as a
// ZIP. Settings › Danger zone's desktop page (settings/danger/page.desktop.tsx) catches the export
// link and calls this with a progress panel.
import { createClient } from "@/lib/supabase/server";
import { buildWorkspaceExport } from "@/lib/workspace-export";
import { workspaceBySlug } from "@/lib/workspaces";

export type ExportProgress = { done: number; total: number; table: string } | { error: string } | null;

/** Same checks as the web route (owners only), then the ZIP is downloaded; progress per table, null when done. */
export async function exportWorkspace(slug: string, onProgress: (p: ExportProgress) => void): Promise<void> {
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role !== "owner") return onProgress({ error: "Only an Owner or Admin can export." });
  const bytes = await buildWorkspaceExport(await createClient(), ws, (done, total, table) => onProgress({ done, total, table }));
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/zip" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `climbos-${slug}-export.zip` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  onProgress(null);
}
