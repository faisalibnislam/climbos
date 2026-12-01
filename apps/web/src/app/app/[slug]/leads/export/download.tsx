"use client";

// Opens a Leads export link. In the web app the route answers with the file;
// in the desktop app the window builds it (route.desktop.ts), with a progress
// toast when it takes longer than half a second.

import { useEffect, useState } from "react";
import { PendingProgress } from "@/components/progress";
import { toast } from "@/components/ui/toast";

export function openDownload(href: string): void {
  if (process.env.NEXT_PUBLIC_CLIMBOS_DESKTOP === "1") {
    void downloadInWindow(href);
    return;
  }
  window.location.assign(href);
}

async function downloadInWindow(href: string): Promise<void> {
  const { downloadExport, exportTarget } = await import("./route.desktop");
  const target = exportTarget(href);
  let work: Promise<void>;
  let what: string;
  if (target) {
    what = target.kind === "people" ? "people" : "companies";
    work = downloadExport(target);
  } else {
    // Leads › Opportunities has its own export (opportunities/export/route.desktop.ts).
    const opp = await import("../opportunities/export/route.desktop");
    const o = opp.opportunitiesExportTarget(href);
    if (!o) {
      window.location.assign(href);
      return;
    }
    what = "opportunities";
    work = opp.downloadOpportunitiesExport(o);
  }
  // Quick exports just download; a slow one shows what is happening (the progress rule).
  const slow = setTimeout(() => toast(`Exporting ${what}`, { description: <ExportProgress work={work} what={what} />, timeout: 120_000 }), 500);
  try {
    await work;
  } catch {
    toast(`We couldn't export the ${what}. Try again.`, { tone: "error" });
  } finally {
    clearTimeout(slow);
  }
}

function ExportProgress({ work, what }: { work: Promise<void>; what: string }) {
  const [state, setState] = useState<"running" | "done" | "failed">("running");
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
    <PendingProgress
      pending
      stages={what === "opportunities" ? ["Reading your opportunities", "Writing the file"] : [`Reading your ${what}`, "Leaving out the do-not-contact list", "Writing the file"]}
      expectedMs={4_000}
    />
  );
}
