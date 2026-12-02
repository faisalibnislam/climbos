import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, Checkbox, Disclosure, EmptyState, Field, NumberInput, PageHeader, PageSkeleton, Pill, Stat, StatGrid, inputClass } from "@/components/ui";
import { directoryOverview, type AdminDataset, type AdminDirectoryJob } from "@/lib/directory";
import { deleteDataset, eraseDirectoryPerson, saveDirectorySettings, startDirectoryEnrich, stopDirectoryJob } from "@/app/admin-directory-actions";
import { ActionForm } from "../action-form";
import { isOwner } from "../gate";
import { day, num, when } from "../format";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { cleanupSummary } from "@climbos/leads/clean";
import { AutoRefresh } from "./auto-refresh";
import { LiveDirectoryJob } from "./live-job";
import { PossibleDuplicates, TrustRanking } from "./merged";
import { AI_CLEAN_STAGES, AiCleanup } from "./ai-cleanup";
import { UploadDataset } from "./upload-dataset";
import { PdlDataset } from "./pdl-dataset";
import { COMPANY_IMPORT_STAGES } from "./company-stages";
import { IconDatabase } from "@/components/icons";

export const metadata: Metadata = { title: "Directory" };

export default function AdminDirectory() {
  return (
    <>
      <PageHeader title="climbOS Directory" description="Public-source people customers can add. Nobody in the EU, EEA, UK or Switzerland is shown." />
      <Suspense fallback={<PageSkeleton tiles={4} rows={4} />}>
        <DirectoryContent />
      </Suspense>
    </>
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
  // A failure throws to admin/error.tsx.
  const [o, owner] = await Promise.all([directoryOverview(), isOwner()]);
  const active = o.jobs.some((j) => j.status === "queued" || j.status === "running");

  return (
    <>
      <AutoRefresh active={active} />
      <div className="flex flex-col gap-section p-gutter">
        <StatGrid count={4}>
          <Stat label="People" value={num(o.totals.people)} delta={{ label: `${num(o.totals.available)} visible`, tone: "neutral" }} />
          <Stat label="Region-blocked, never shown" value={num(o.totals.blocked)} />
          <Stat label="Added to leads this month" value={num(o.reveals.this_month)} delta={{ label: `${num(o.reveals.workspaces_this_month)} workspaces`, tone: "neutral" }} />
          <Stat label="Database space" value={mb(o.size_bytes.total)} delta={{ label: `of ${mb(o.size_bytes.database)} in all`, tone: "neutral" }} />
        </StatGrid>

        <section className="grid items-start gap-section lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="flex min-w-0 flex-col gap-3">
            <h2 className="text-section-title">Upload a dataset</h2>
            <Card className="p-4">
              <UploadDataset />
            </Card>
            {CLIMBOS_LOCAL ? (
              <>
                <h2 className="text-section-title">People Data Labs company dataset</h2>
                <Card className="p-4">
                  <PdlDataset />
                </Card>
              </>
            ) : null}
          </div>
          <div className="flex flex-col gap-3">
            <h2 className="text-section-title">Settings</h2>
            <Card className="p-4">
              {owner ? (
                <ActionForm action={saveDirectorySettings} submit="Save" pending="Saving…">
                  <label className="flex items-center gap-2 text-ui">
                    <Checkbox name="enabled" defaultChecked={o.settings.enabled} /> Customers see the Directory tab
                  </label>
                  <Field label="People a workspace may add each month" hint="Leave empty for no limit (the default).">
                    <NumberInput name="monthly_cap" min={0} defaultValue={o.settings.monthly_cap} placeholder="No limit" />
                  </Field>
                </ActionForm>
              ) : (
                <p className="text-ui text-fg-2">
                  {o.settings.enabled ? "On for customers" : "Off for customers"},{" "}
                  {o.settings.monthly_cap === null ? "no monthly limit" : `${num(o.settings.monthly_cap)} people a workspace a month`}. Platform owners change these.
                </p>
              )}
            </Card>
            {/* The Mac app keeps one merged record per person (Plan 10.17); owners choose which sources win. */}
            {CLIMBOS_LOCAL ? (
              <>
                <h2 className="text-section-title">Which source wins</h2>
                <TrustRanking owner={owner} />
              </>
            ) : null}
            <h2 className="text-section-title">Erase a person</h2>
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

        {CLIMBOS_LOCAL ? <PossibleDuplicates /> : null}

        {/* After each import, local models improve what the rules couldn't (its own section; Mac app only). */}
        {CLIMBOS_LOCAL ? <AiCleanup /> : null}

        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h2 className="text-section-title">Datasets</h2>
            <EnrichForm label="Enrich the whole directory" />
          </div>
          <Card className="overflow-hidden">
            {o.datasets.length === 0 ? (
              <EmptyState icon={<IconDatabase />} title="No datasets yet" body="Upload a CSV of people above. Each upload is one dataset." />
            ) : (
              <ul>
                {o.datasets.map((d) => (
                  <DatasetRow
                    key={d.id}
                    d={d}
                    owner={owner}
                    job={o.jobs.find((j) => j.dataset_id === d.id && j.kind === "directory_import" && (j.status === "running" || j.status === "queued"))}
                    cleanup={CLIMBOS_LOCAL ? cleanupOf(o.jobs.find((j) => j.dataset_id === d.id && j.kind === "directory_import" && j.status === "done")) : ""}
                    deleting={CLIMBOS_LOCAL && o.jobs.some((j) => j.dataset_id === d.id && j.kind === "directory_delete" && (j.status === "running" || j.status === "queued"))}
                  />
                ))}
              </ul>
            )}
          </Card>
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-section-title">Recent jobs</h2>
          <Card className="overflow-hidden">
            {o.jobs.length === 0 ? (
              <p className="px-4 py-6 text-center text-ui text-fg-2">Imports and enrichment runs show here.</p>
            ) : (
              <ul>
                {o.jobs.map((j) => (
                  <JobRow key={j.id} j={j} />
                ))}
              </ul>
            )}
          </Card>
          <p className="text-meta text-fg-2">
            Jobs run on the background worker one at a time. The worker needs SUPABASE_URL and SUPABASE_SECRET_KEY to read uploads, a web search key (API keys:
            Serper, Brave Search or DataForSEO) for LinkedIn lookups, and the Reacher key (API keys) for mailbox checks.
          </p>
        </section>
      </div>
    </>
  );
}

/** The Mac app's imports count what the clean-up rules changed (packages/leads/src/clean): "fixed 12,431 email typos, …". */
function cleanupOf(j: AdminDirectoryJob | undefined): string {
  const c = (j?.progress as Record<string, unknown> | undefined)?.cleaned;
  return c && typeof c === "object" ? cleanupSummary(c as Record<string, number>) : "";
}

function DatasetRow({ d, owner, job, cleanup, deleting = false }: { d: AdminDataset; owner: boolean; job?: AdminDirectoryJob; cleanup: string; deleting?: boolean }) {
  const s = STATUS[d.status];
  const pct = job && d.file_bytes ? Math.min(99, Math.round(((Number(job.progress.bytes_read) || 0) / Number(d.file_bytes)) * 100)) : null;
  return (
    <li className="flex flex-wrap items-start gap-3 border-b border-line px-4 py-3 last:border-0">
      <div className="min-w-0 flex-1 basis-80">
        <p className="flex flex-wrap items-center gap-2 text-ui font-medium">
          {d.name}
          <Pill tone={s.tone}>{s.label}{pct !== null && d.status === "importing" ? `, ${pct}%` : ""}</Pill>
          {!d.keep_blocked ? <Pill>Blocked people not stored</Pill> : null}
          {deleting ? <Pill tone="info">Deleting</Pill> : null}
        </p>
        <p className="text-meta text-fg-2">
          {d.filename ?? "CSV"}, {mb(d.file_bytes)}, added {day(d.created_at)}
          {d.created_by_email ? ` by ${d.created_by_email}` : ""}
          {d.imported_at ? `, imported ${when(d.imported_at)}` : ""}
        </p>
        <p className="mt-1 text-meta tnum text-fg-2">
          {num(d.rows_read)} rows read, {num(d.rows_imported)} new people, {num(d.rows_merged)} duplicates merged, {num(d.rows_blocked)} region-blocked,{" "}
          {num(d.rows_invalid)} invalid{d.rows_suppressed ? `, ${num(d.rows_suppressed)} suppressed` : ""}
        </p>
        {cleanup ? <p className="mt-1 text-meta text-fg-2">Clean-up: {cleanup}</p> : null}
        {d.source ? <p className="mt-1 whitespace-pre-line text-meta text-fg-2"><span className="text-fg-2">Source:</span> {d.source}</p> : null}
        {d.licence ? <p className="whitespace-pre-line text-meta text-fg-2"><span className="text-fg-2">Licence:</span> {d.licence}</p> : null}
        {d.error ? <p className="mt-1 text-meta text-red">{d.error}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-start gap-2">
        {d.status === "ready" && !deleting ? <EnrichForm dataset={d.id} label="Enrich" /> : null}
        {owner && !deleting ? (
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
    <Disclosure
      className="relative"
      chevron={false}
      summary={label}
      summaryClassName="h-7 rounded-control border border-line-2 bg-surface px-2.5 text-ui font-medium shadow-xs hover:border-line-3"
      panelClassName="absolute right-0 z-10 mt-1 w-80 max-w-[calc(100vw-32px)] rounded-control border border-line bg-surface p-4 shadow-md"
    >
        <ActionForm action={startDirectoryEnrich} submit="Start" pending="Starting…" size="sm">
          {dataset ? <input type="hidden" name="dataset" value={dataset} /> : null}
          <p className="text-meta text-fg-2">Checks each email (and the mailbox, with Reacher) and looks up missing LinkedIn profiles. Region-blocked people are skipped.</p>
          <Field label="People to check">
            <NumberInput name="max_people" min={1} defaultValue={5000} />
          </Field>
          <Field label="LinkedIn searches (budget)" hint="Each search is one paid web search. 0 skips LinkedIn.">
            <NumberInput name="linkedin_budget" min={0} defaultValue={0} />
          </Field>
          <label className="flex items-center gap-2 text-ui text-fg-2">
            <Checkbox name="recheck" /> Check people checked before too
          </label>
        </ActionForm>
    </Disclosure>
  );
}

const JOB_LABEL: Record<AdminDirectoryJob["kind"], string> = { directory_import: "Import", directory_enrich: "Enrich", directory_delete: "Delete", directory_rebuild: "Rebuild", directory_company_import: "Company import", directory_bulk_decide: "Duplicates", directory_ai_clean: "AI clean-up", directory_unmerge: "Undo merge", directory_promote_extras: "Promote kept columns" };
const JOB_TITLE: Record<AdminDirectoryJob["kind"], string> = { directory_import: "Importing", directory_enrich: "Enriching", directory_delete: "Deleting", directory_rebuild: "Rebuilding merged records", directory_company_import: "Importing companies", directory_bulk_decide: "Deciding possible duplicates", directory_ai_clean: "Cleaning up", directory_unmerge: "Undoing a merge", directory_promote_extras: "Promoting job start dates and geo locations kept as extras" };
// The Mac app's live bars (the web app never shows them).
const JOB_STAGES: Partial<Record<AdminDirectoryJob["kind"], string[]>> = {
  directory_enrich: ["Looking up the directory", "Checking emails", "Paid lookups", "Saving findings"],
  directory_delete: ["Counting people", "Writing Parquet", "Finishing"],
  directory_rebuild: ["Merging records", "Writing Parquet", "Building indexes", "Updating linked contacts"],
  directory_company_import: COMPANY_IMPORT_STAGES,
  directory_bulk_decide: ["Checking pairs", "Recording decisions", "Merging records"],
  directory_unmerge: ["Recording the undo", "Splitting records"],
  directory_ai_clean: AI_CLEAN_STAGES,
  directory_promote_extras: ["Looking for kept columns", "Adding values", "Updating people"],
};

function JobRow({ j }: { j: AdminDirectoryJob }) {
  const p = j.progress;
  const n = (k: string) => num(Number(p[k] ?? 0));
  const summary =
    CLIMBOS_LOCAL && j.kind === "directory_delete"
      ? `${n("people_removed")} people removed, ${n("people_kept")} also in other datasets kept`
      : j.kind === "directory_rebuild" || j.kind === "directory_company_import" || j.kind === "directory_bulk_decide" || j.kind === "directory_ai_clean" || j.kind === "directory_unmerge" || j.kind === "directory_promote_extras"
      ? String(p.detail ?? (j.kind === "directory_promote_extras" ? "Promoting kept columns" : j.kind === "directory_rebuild" ? "Rebuilding merged records" : j.kind === "directory_bulk_decide" ? "Merging or separating possible duplicates" : j.kind === "directory_unmerge" ? "Undoing a merge from the merge log" : j.kind === "directory_ai_clean" ? "Cleaning up with local AI" : "Importing companies"))
      : j.kind === "directory_import"
      ? `${n("rows_read")} rows, ${n("inserted")} new, ${n("merged")} merged, ${n("blocked")} blocked, ${n("invalid")} invalid`
      : `${n("processed")} checked, ${n("valid")} valid, ${n("risky")} risky, ${n("invalid")} invalid, ${n("linkedin_found")} LinkedIn found (${n("searches_used")} of ${num(j.payload.linkedin_budget ?? 0)} searches)`;
  const tone = j.status === "done" ? "good" : j.status === "failed" ? "bad" : "info";
  return (
    <li className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
      <div className="min-w-0 flex-1 basis-80">
        <p className="flex flex-wrap items-center gap-2 text-ui">
          <Pill tone={tone}>{j.status === "queued" ? "Waiting" : j.status === "running" ? "Running" : j.status === "done" ? "Done" : "Failed"}</Pill>
          <span className="font-medium">{JOB_LABEL[j.kind] ?? "Enrich"}</span>
          <span className="text-fg-2">{j.dataset_name ?? (CLIMBOS_LOCAL && j.payload.dataset_name ? j.payload.dataset_name : j.kind === "directory_enrich" || j.kind === "directory_rebuild" || j.kind === "directory_bulk_decide" || j.kind === "directory_unmerge" || j.kind === "directory_ai_clean" ? "Whole directory" : "Deleted dataset")}</span>
        </p>
        <p className="text-meta tnum text-fg-2">{summary}</p>
        {CLIMBOS_LOCAL && j.kind === "directory_import" && cleanupOf(j) ? <p className="text-meta text-fg-2">Clean-up: {cleanupOf(j)}</p> : null}
        {/* The Mac app's imports report every half second: a live bar with what's happening and what's slow. */}
        {CLIMBOS_LOCAL && (j.status === "queued" || j.status === "running") ? (
          <LiveDirectoryJob
            id={j.id}
            title={`${JOB_TITLE[j.kind] ?? "Enriching"} ${j.dataset_name ?? j.payload.dataset_name ?? ""}`.trim()}
            initial={j.progress}
            stages={JOB_STAGES[j.kind]}
          />
        ) : null}
        <p className="text-meta text-fg-2">
          {when(j.created_at)}
          {j.requested_by_email ? `, ${j.requested_by_email}` : ""}
          {j.attempts > 1 ? `, attempt ${j.attempts}` : ""}
          {p.stopped_early ? ", stopped at its time limit: start it again to carry on" : ""}
          {p.note ? `, ${String(p.note)}` : ""}
        </p>
        {j.error ? <p className="text-meta text-red">{j.error}</p> : null}
      </div>
      {j.status === "queued" || j.status === "running" ? (
        <ActionForm action={stopDirectoryJob} submit="Stop" pending="Stopping…" size="sm" variant="secondary" inline confirm="Stop this job? What it already did stays.">
          <input type="hidden" name="id" value={j.id} />
        </ActionForm>
      ) : null}
    </li>
  );
}
