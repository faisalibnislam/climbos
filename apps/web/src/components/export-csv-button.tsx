"use client";

// "Export CSV" for a page's own table (form responses, a campaign's people): runs the export action, then saves
// the file. A wait over half a second shows a bar and what is happening.

import { useTransition } from "react";
import { Button, toast } from "@/components/ui";
import { ProgressBar } from "@/components/progress";
import { useSlow } from "@/lib/use-slow";

/** Saves a CSV in the browser or the Mac window (a download, as the Leads exports do). */
export function saveCsv(name: string, csv: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** What to export: a landing page's form responses, or an outreach campaign's people. */
export type CsvExport = { kind: "form_responses"; slug: string; id: string } | { kind: "campaign_people"; slug: string; id: string };

async function build(x: CsvExport) {
  // Loaded when used, so the page needs nothing from the server until then.
  const a = await import("@/app/export-actions");
  return x.kind === "form_responses" ? a.exportFormResponses(x.slug, x.id) : a.exportCampaignPeople(x.slug, x.id);
}

export function ExportCsvButton({ what, label = "Export CSV", ...x }: CsvExport & { what: string; label?: string }) {
  const [pending, start] = useTransition();
  const slow = useSlow(pending);
  return (
    <span className="flex items-center gap-2">
      {pending && slow ? (
        <span className="flex w-40 flex-col gap-1" aria-live="polite">
          <ProgressBar label={`Exporting ${what}`} />
          <span className="text-meta text-fg-2">Reading the {what}…</span>
        </span>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="secondary"
        pending={pending}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await build(x as CsvExport).catch(() => ({ error: `We couldn't export the ${what}. Try again.` }));
            if ("error" in r) return void toast(r.error, { tone: "error" });
            saveCsv(r.name, r.csv);
            toast(`Saved ${r.name}`, { tone: "success" });
          })
        }
      >
        {label}
      </Button>
    </span>
  );
}
