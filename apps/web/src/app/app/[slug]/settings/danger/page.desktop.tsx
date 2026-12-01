// Settings › Danger zone in the desktop app: the Next.js page. Its "Export workspace data" link goes to a
// server route on the web; here the ZIP is built in the window with the owner's own session
// (lib/workspace-export.ts) and saved, with a progress panel while the tables are read.
import { useEffect, useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import { ProgressBar } from "@/components/progress";
import { createClient } from "@/lib/supabase/server";
import { buildWorkspaceExport } from "@/lib/workspace-export";
import { workspaceBySlug } from "@/lib/workspaces";
import type { PageProps } from "@/desktop/routes";
import DangerPage from "./page";

export { metadata } from "./page";

type Progress = { done: number; total: number; table: string } | { error: string } | null;

async function exportWorkspace(slug: string, onProgress: (p: Progress) => void): Promise<void> {
  const ws = await workspaceBySlug(slug);
  if (!ws || ws.role !== "owner") return onProgress({ error: "Only workspace owners can export." });
  const bytes = await buildWorkspaceExport(await createClient(), ws, (done, total, table) => onProgress({ done, total, table }));
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/zip" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `climbos-${slug}-export.zip` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  onProgress(null);
}

function ExportLinks({ children }: { children: ReactNode }) {
  const { slug } = useParams<{ slug: string }>();
  const [progress, setProgress] = useState<Progress>(null);
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!a || a.getAttribute("href") !== `/app/${slug}/team/export` || e.button !== 0) return;
      e.preventDefault();
      setProgress({ done: 0, total: 1, table: "" });
      exportWorkspace(slug, setProgress).catch(() => setProgress({ error: "We couldn't export the workspace. Try again." }));
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [slug]);
  return (
    <>
      {children}
      {progress ? (
        <div role="status" aria-live="polite" className="fixed bottom-4 right-4 z-50 flex w-80 flex-col gap-2 rounded-card border border-line bg-surface p-4 shadow-lg">
          <p className="text-ui font-medium text-fg">{"error" in progress ? "Export didn't finish" : "Exporting workspace data"}</p>
          {"error" in progress ? (
            <>
              <ProgressBar label="Export" tone="failed" />
              <p className="text-meta text-fg-2">{progress.error}</p>
              <button type="button" onClick={() => setProgress(null)} className="h-8 self-end rounded-control px-3 text-ui text-fg-2 hover:bg-hover hover:text-fg">
                Close
              </button>
            </>
          ) : (
            <>
              <ProgressBar label="Export" percent={(progress.done / progress.total) * 100} />
              <p className="text-meta text-fg-2">{progress.table ? `Reading ${progress.table.replace(/_/g, " ")} (${progress.done + 1} of ${progress.total})` : "Starting"}</p>
            </>
          )}
        </div>
      ) : null}
    </>
  );
}

export default function DesktopDangerPage(props: PageProps) {
  return (
    <ExportLinks>
      <DangerPage {...(props as unknown as Parameters<typeof DangerPage>[0])} />
    </ExportLinks>
  );
}
