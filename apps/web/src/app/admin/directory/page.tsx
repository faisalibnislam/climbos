import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, EmptyState, Field, Pill, inputClass } from "@/components/ui";
import { directoryOverview, type AdminDataset, type AdminDirectoryJob } from "@/lib/directory";
import { deleteDataset, eraseDirectoryPerson, saveDirectorySettings, startDirectoryEnrich, stopDirectoryJob } from "@/app/admin-directory-actions";
import { ActionForm } from "../action-form";
import { isOwner } from "../gate";
import { day, num, when } from "../format";
import { IconDatabase } from "../icons";
import { LoadError, PageHeader, PageSkeleton, Stat } from "../shell";
import { AutoRefresh } from "./auto-refresh";
import { UploadDataset } from "./upload-dataset";

export const metadata: Metadata = { title: "Directory" };

export default function AdminDirectory() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DirectoryContent />
    </Suspense>
  );
}

const STATUS: Record<AdminDataset["status"], { label: string; tone: "neutral" | "info" | "good" | "bad" }> = {
  uploading: { label: "Waiting for its file", tone: "neutral" },
  importing: { label: "Importing", tone: "info" },
  ready: { label: "Imported", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
};

const mb = (bytes: number | null | undefined) => (bytes ? `${(Number(bytes) / 1_000_000).toFixed(1)} MB` : "–");

async function DirectoryContent() {
  let o;
  try {
    o = await directoryOverview();
  } catch (e) {
    return <LoadError message={(e as Error).message} />;
  }
  const owner = await isOwner();
  const active = o.jobs.some((j) => j.status === "queued" || j.status === "running");

  return (
    <>
      <AutoRefresh active={active} />
      <PageHeader
        title="climbOS Directory"
        subtitle="People from public sources that customers search and add to their leads, free and without limit. People in the EU, EEA, UK or Switzerland are never shown."
      />
      <div className="flex flex-col gap-6 p-6">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Stat label="People" value={num(o.totals.people)} note={`${num(o.totals.available)} customers can see`} />
          <Stat label="Region-blocked" value={num(o.totals.blocked)} note="EU, EEA, UK, Switzerland: never shown" />
          <Stat label="Added to leads this month" value={num(o.reveals.this_month)} note={`${num(o.reveals.workspaces_this_month)} workspaces · ${num(o.reveals.all_time)} in all`} />
          <Stat
            label="Database space"
            value={mb(o.size_bytes.total)}
            note={`of ${mb(o.size_bytes.database)} used by the whole database (Free plan: 500 MB)`}
          />
        </div>

        <section className="grid items-start gap-6 lg:grid-cols-[1fr_340px]">
          <div className="flex min-w-0 flex-col gap-3">
            <h2 className="text-[15px]">Upload a dataset</h2>
            <Card className="p-4">
              <UploadDataset />
            </Card>
          </div>
          <div className="flex flex-col gap-3">
            <h2 className="text-[15px]">Settings</h2>
            <Card className="p-4">
              {owner ? (
                <ActionForm action={saveDirectorySettings} submit="Save" pending="Saving…">
                  <label className="flex items-center gap-2 text-[13px]">
                    <input type="checkbox" name="enabled" defaultChecked={o.settings.enabled} /> Customers see the Directory tab
                  </label>
                  <Field label="People a workspace may add each month" hint="Leave empty for no limit (the default).">
                    <input name="monthly_cap" inputMode="numeric" defaultValue={o.settings.monthly_cap ?? ""} className={inputClass} placeholder="No limit" />
                  </Field>
                </ActionForm>
              ) : (
                <p className="text-[13px] text-fg-2">
                  {o.settings.enabled ? "On for customers" : "Off for customers"} ·{" "}
                  {o.settings.monthly_cap === null ? "no monthly limit" : `${num(o.settings.monthly_cap)} people a workspace a month`}. Platform owners change these.
                </p>
              )}
            </Card>
            <h2 className="text-[15px]">Erase a person</h2>
            <Card className="p-4">
              <ActionForm
                action={eraseDirectoryPerson}
                submit="Erase"
                pending="Erasing…"
                variant="danger"
                confirm="Erase this person from the whole directory? This can't be undone. Their address goes on the platform suppression list."
              >
                <Field label="Email" hint="Removes them from every dataset and keeps them out of later imports and all climbOS outreach.">
                  <input name="email" type="email" required autoComplete="off" className={inputClass} placeholder="name@company.com" />
                </Field>
              </ActionForm>
            </Card>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-[15px]">Datasets</h2>
            <EnrichForm label="Enrich the whole directory" />
          </div>
          <Card className="overflow-hidden">
            {o.datasets.length === 0 ? (
              <EmptyState icon={<IconDatabase />} title="No datasets yet" body="Upload a CSV of people above. Each upload is one dataset." />
            ) : (
              <ul>
                {o.datasets.map((d) => (
                  <DatasetRow key={d.id} d={d} owner={owner} job={o.jobs.find((j) => j.dataset_id === d.id && j.kind === "directory_import" && (j.status === "running" || j.status === "queued"))} />
                ))}
              </ul>
            )}
          </Card>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-[15px]">Recent jobs</h2>
          <Card className="overflow-hidden">
            {o.jobs.length === 0 ? (
              <p className="px-4 py-6 text-center text-[13px] text-fg-3">Imports and enrichment runs show here.</p>
            ) : (
              <ul>
                {o.jobs.map((j) => (
                  <JobRow key={j.id} j={j} />
                ))}
              </ul>
            )}
          </Card>
          <p className="text-xs text-fg-3">
            Jobs run on the background worker one at a time. The worker needs SUPABASE_URL and SUPABASE_SECRET_KEY to read uploads, a Serper or Brave Search
            key (API keys) for LinkedIn lookups, and REACHER_URL for mailbox checks.
          </p>
        </section>
      </div>
    </>
  );
}

function DatasetRow({ d, owner, job }: { d: AdminDataset; owner: boolean; job?: AdminDirectoryJob }) {
  const s = STATUS[d.status];
  const pct = job && d.file_bytes ? Math.min(99, Math.round(((Number(job.progress.bytes_read) || 0) / Number(d.file_bytes)) * 100)) : null;
  return (
    <li className="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3 last:border-0">
      <div className="min-w-0 flex-1 basis-80">
        <p className="flex flex-wrap items-center gap-2 text-[13px] font-medium">
          {d.name}
          <Pill tone={s.tone}>{s.label}{pct !== null && d.status === "importing" ? ` · ${pct}%` : ""}</Pill>
          {!d.keep_blocked ? <Pill>Blocked people not stored</Pill> : null}
        </p>
        <p className="text-xs text-fg-3">
          {d.filename ?? "CSV"} · {mb(d.file_bytes)} · added {day(d.created_at)}
          {d.created_by_email ? ` by ${d.created_by_email}` : ""}
          {d.imported_at ? ` · imported ${when(d.imported_at)}` : ""}
        </p>
        <p className="mt-1 text-xs tabular-nums text-fg-2">
          {num(d.rows_read)} rows read · {num(d.rows_imported)} new people · {num(d.rows_merged)} duplicates merged · {num(d.rows_blocked)} region-blocked ·{" "}
          {num(d.rows_invalid)} invalid{d.rows_suppressed ? ` · ${num(d.rows_suppressed)} suppressed` : ""}
        </p>
        {d.source ? <p className="mt-1 whitespace-pre-line text-xs text-fg-2"><span className="text-fg-3">Source:</span> {d.source}</p> : null}
        {d.licence ? <p className="whitespace-pre-line text-xs text-fg-2"><span className="text-fg-3">Licence:</span> {d.licence}</p> : null}
        {d.error ? <p className="mt-1 text-xs text-red">{d.error}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-2">
        {d.status === "ready" ? <EnrichForm dataset={d.id} label="Enrich" /> : null}
        {owner ? (
          <ActionForm
            action={deleteDataset}
            submit="Delete"
            pending="Deleting…"
            size="sm"
            variant="ghost"
            inline
            confirm={`Delete ${d.name}? People found only in this dataset are removed from the directory. This can't be undone.`}
          >
            <input type="hidden" name="id" value={d.id} />
          </ActionForm>
        ) : null}
      </div>
    </li>
  );
}

function EnrichForm({ dataset, label }: { dataset?: string; label: string }) {
  return (
    <details className="group relative">
      <summary className="flex h-7 cursor-pointer list-none items-center rounded-md border border-line-2 bg-surface px-2.5 text-[13px] font-medium shadow-xs hover:border-line-3 [&::-webkit-details-marker]:hidden">
        {label}
      </summary>
      <div className="absolute right-0 z-10 mt-1 w-80 rounded-lg border border-line bg-surface p-4 shadow-sm">
        <ActionForm action={startDirectoryEnrich} submit="Start" pending="Starting…" size="sm">
          {dataset ? <input type="hidden" name="dataset" value={dataset} /> : null}
          <p className="text-xs text-fg-2">
            Checks each email&apos;s syntax, mail servers and throwaway services (and the mailbox, when Reacher is set up), and looks up LinkedIn profiles for people
            without one. Region-blocked people are skipped.
          </p>
          <Field label="People to check">
            <input name="max_people" inputMode="numeric" defaultValue="5000" className={inputClass} />
          </Field>
          <Field label="LinkedIn searches (budget)" hint="Each search is one paid web search. 0 skips LinkedIn.">
            <input name="linkedin_budget" inputMode="numeric" defaultValue="0" className={inputClass} />
          </Field>
          <label className="flex items-center gap-2 text-[13px] text-fg-2">
            <input type="checkbox" name="recheck" /> Check people checked before too
          </label>
        </ActionForm>
      </div>
    </details>
  );
}

function JobRow({ j }: { j: AdminDirectoryJob }) {
  const p = j.progress;
  const n = (k: string) => num(Number(p[k] ?? 0));
  const summary =
    j.kind === "directory_import"
      ? `${n("rows_read")} rows · ${n("inserted")} new · ${n("merged")} merged · ${n("blocked")} blocked · ${n("invalid")} invalid`
      : `${n("processed")} checked · ${n("valid")} valid · ${n("risky")} risky · ${n("invalid")} invalid · ${n("linkedin_found")} LinkedIn found (${n("searches_used")} of ${num(j.payload.linkedin_budget ?? 0)} searches)`;
  const tone = j.status === "done" ? "good" : j.status === "failed" ? "bad" : "info";
  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
      <div className="min-w-0 flex-1 basis-80">
        <p className="flex flex-wrap items-center gap-2 text-[13px]">
          <Pill tone={tone}>{j.status === "queued" ? "Waiting" : j.status === "running" ? "Running" : j.status === "done" ? "Done" : "Failed"}</Pill>
          <span className="font-medium">{j.kind === "directory_import" ? "Import" : "Enrich"}</span>
          <span className="text-fg-2">{j.dataset_name ?? (j.kind === "directory_enrich" ? "Whole directory" : "Deleted dataset")}</span>
        </p>
        <p className="text-xs tabular-nums text-fg-2">{summary}</p>
        <p className="text-xs text-fg-3">
          {when(j.created_at)}
          {j.requested_by_email ? ` · ${j.requested_by_email}` : ""}
          {j.attempts > 1 ? ` · attempt ${j.attempts}` : ""}
          {p.stopped_early ? " · stopped at its time limit: start it again to carry on" : ""}
          {p.note ? ` · ${String(p.note)}` : ""}
        </p>
        {j.error ? <p className="text-xs text-red">{j.error}</p> : null}
      </div>
      {j.status === "queued" || j.status === "running" ? (
        <ActionForm action={stopDirectoryJob} submit="Stop" pending="Stopping…" size="sm" variant="secondary" inline confirm="Stop this job? What it already did stays.">
          <input type="hidden" name="id" value={j.id} />
        </ActionForm>
      ) : null}
    </li>
  );
}
