"use client";

// Opens a Leads export. In the web app the route answers with the file;
// in the desktop app the window builds it (route.desktop.ts), with a progress
// toast (what's happening and how many rows so far) when it takes longer than
// half a second. exportLeads() is for the bulk bars: the ticked rows or all
// matching, without a link (a long selection doesn't fit in one).

import { useEffect, useState, useSyncExternalStore } from "react";
import { FileChip } from "@/components/desktop/share";
import { PendingProgress } from "@/components/progress";
import { toast } from "@/components/ui/toast";
import { desktopBridge } from "@/lib/desktop/bridge";
import { exportHref, type LeadsExportKind, type LeadsExportScope } from "./csv";

export function openDownload(href: string): void {
  if (process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1") {
    void downloadInWindow(href);
    return;
  }
  window.location.assign(href);
}

/** Exports companies or people (ticked, or what the page shows) as a CSV. */
export function exportLeads(slug: string, kind: LeadsExportKind, scope: LeadsExportScope = {}): void {
  if (process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1") {
    void downloadLeads({ slug, kind, scope });
    return;
  }
  window.location.assign(exportHref(slug, kind, scope));
}

/** Rows read so far by the export in progress, for its toast. */
let rowsRead = 0;
const listeners = new Set<() => void>();
function setRowsRead(n: number) {
  rowsRead = n;
  for (const l of listeners) l();
}
function useRowsRead() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => rowsRead,
    () => 0,
  );
}

async function downloadLeads(target: { slug: string; kind: LeadsExportKind; scope?: LeadsExportScope }): Promise<void> {
  const { downloadExport } = await import("./route.desktop");
  const what = target.kind === "people" ? "people" : "companies";
  setRowsRead(0);
  const saving = downloadExport(target, setRowsRead);
  // climbOS for Mac: the saved file can also be dragged out of the window or shared.
  if (desktopBridge().has("dragOut")) {
    void saving.then(({ name, csv }) => toast(`Saved ${name}`, { description: <FileChip name={name} build={async () => csv} />, tone: "success", timeout: 15_000 }), () => {});
  }
  await watch(saving, what);
}

async function downloadInWindow(href: string): Promise<void> {
  const { exportTarget } = await import("./route.desktop");
  const target = exportTarget(href);
  if (target) return downloadLeads(target);
  // Leads › Opportunities has its own export (opportunities/export/route.desktop.ts).
  const opp = await import("../opportunities/export/route.desktop");
  const o = opp.opportunitiesExportTarget(href);
  if (!o) {
    window.location.assign(href);
    return;
  }
  await watch(opp.downloadOpportunitiesExport(o), "opportunities");
}

/** Quick exports just download; a slow one shows what is happening (the progress rule). */
async function watch(work: Promise<unknown>, what: string): Promise<void> {
  const slow = setTimeout(() => toast(`Exporting ${what}`, { description: <ExportProgress work={work} what={what} />, timeout: 120_000 }), 500);
  try {
    await work;
  } catch {
    toast(`We couldn't export the ${what}. Try again.`, { tone: "error" });
  } finally {
    clearTimeout(slow);
  }
}

function ExportProgress({ work, what }: { work: Promise<unknown>; what: string }) {
  const [state, setState] = useState<"running" | "done" | "failed">("running");
  const rows = useRowsRead();
  useEffect(() => {
    let live = true;
    work.then(
      () => live && setState("done"),
      () => live && setState("failed"),
    );
    return () => {
      live = false;
    };
  }, [work]);
  if (state === "done") return <span>Saved the {what} file.</span>;
  if (state === "failed") return null;
  return (
    <span className="flex flex-col gap-1">
      <PendingProgress
        pending
        stages={what === "opportunities" ? ["Reading your opportunities", "Writing the file"] : [`Reading your ${what}`, "Leaving out the do-not-contact list", "Writing the file"]}
        expectedMs={4_000}
      />
      {what !== "opportunities" && rows ? <span className="tnum text-meta text-fg-2">{rows.toLocaleString("en-GB")} read so far</span> : null}
    </span>
  );
}
