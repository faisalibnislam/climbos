import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { EmptyState, PageBody, PageHeader, PageSkeleton, Stat } from "@/components/ui";
import { LinkTabs } from "@/components/ui/link-tabs";
import { IconHistory } from "@/components/icons";
import { directoryOverview, type AdminDirectoryJob, type DirectoryOverview } from "@/lib/directory";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { isOwner } from "../gate";
import { num } from "../format";
import { AutoRefresh } from "./auto-refresh";
import { AiCleanup } from "./ai-cleanup";
import { DatasetsSection, type DatasetJobs } from "./datasets";
import { DiskCard, DiskProvider } from "./disk";
import { PossibleDuplicates } from "./duplicates";
import { ImportDatasetButton } from "./import-dialog";
import { JobRow } from "./job-row";
import { OldAnchorRedirect } from "./old-anchor-redirect";
import { PdlDataset } from "./pdl-dataset";
import { DirectoryExport } from "./export";
import { DirectoryAccess, EraseCard, TrustSettings } from "./settings";
import { directoryTab, directoryTabHref, directoryTabs, type DirectoryTab } from "./tabs";
import { WorkingSpace } from "./working-space";

export const metadata: Metadata = { title: "Directory" };

type Search = Promise<Record<string, string | string[] | undefined>>;

const LOADING: Record<DirectoryTab, { tiles: number; rows: number }> = {
  overview: { tiles: 6, rows: 5 },
  import: { tiles: 0, rows: 4 },
  cleanup: { tiles: 0, rows: 6 },
  duplicates: { tiles: 0, rows: 8 },
  export: { tiles: 0, rows: 6 },
  settings: { tiles: 0, rows: 6 },
};

/**
 * Admin › Directory (platform Owners and Admins), in five tabs (owner's decision 2026-12-02): Overview (counts,
 * datasets, Recent jobs), Import, Clean-up, Duplicates (with the merge log), Export and Settings. The tab is in
 * the address; only the open tab's data loads. Clean-up, Duplicates and Export are the Mac app's.
 */
export default function AdminDirectory({ searchParams }: { searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={6} rows={5} />}>
      <DirectoryPage searchParams={searchParams} />
    </Suspense>
  );
}

async function DirectoryPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const tab = directoryTab(sp.tab, CLIMBOS_LOCAL);
  return (
    <>
      <OldAnchorRedirect local={CLIMBOS_LOCAL} />
      <PageHeader
        title="climbOS Directory"
        description="Public-source people customers can add. Nobody in the EU, EEA, UK or Switzerland is shown."
        tabs={<LinkTabs aria-label="Directory" items={directoryTabs(CLIMBOS_LOCAL).map((t) => ({ href: directoryTabHref(t.key), label: t.label, active: t.key === tab }))} />}
      />
      <Suspense key={tab} fallback={<PageSkeleton tiles={LOADING[tab].tiles} rows={LOADING[tab].rows} />}>
        {tab === "overview" ? <OverviewTab /> : null}
        {tab === "import" ? <ImportTab /> : null}
        {tab === "cleanup" ? (
          <PageBody width="dashboard">
            <AiCleanup />
          </PageBody>
        ) : null}
        {tab === "duplicates" ? (
          <PageBody width="dashboard">
            <PossibleDuplicates />
          </PageBody>
        ) : null}
        {tab === "export" ? (
          <PageBody width="dashboard">
            <DirectoryExport />
          </PageBody>
        ) : null}
        {tab === "settings" ? <SettingsTab /> : null}
      </Suspense>
    </>
  );
}

/** Housekeeping that runs by itself every hour: not news in Recent jobs (Admin › Data lists it). */
const QUIET_KINDS = new Set<string>(["data_housekeeping", "data_retention"]);

const active = (j: AdminDirectoryJob) => j.status === "queued" || j.status === "running";

/** "Just now", "12 min ago", "3 h ago", then the date. */
function ago(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins} min ago`;
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`;
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

const lastDone = (jobs: AdminDirectoryJob[], kind: AdminDirectoryJob["kind"]) =>
  jobs.filter((j) => j.kind === kind && j.status === "done").sort((a, b) => Date.parse(b.finished_at ?? b.created_at) - Date.parse(a.finished_at ?? a.created_at))[0];

function datasetJobs(o: DirectoryOverview): Record<string, DatasetJobs> {
  const out: Record<string, DatasetJobs> = {};
  for (const d of o.datasets) {
    const mine = o.jobs.filter((j) => j.dataset_id === d.id);
    out[d.id] = {
      importing: mine.find((j) => j.kind === "directory_import" && active(j)),
      imported: mine.find((j) => j.kind === "directory_import" && j.status === "done"),
      deleting: CLIMBOS_LOCAL && mine.some((j) => j.kind === "directory_delete" && active(j)),
    };
  }
  return out;
}

async function OverviewTab() {
  // A failure throws to admin/error.tsx.
  const [o, owner] = await Promise.all([directoryOverview(), isOwner()]);
  const lastImport = lastDone(o.jobs, "directory_import")?.finished_at ?? o.datasets.map((d) => d.imported_at).filter(Boolean).sort().at(-1) ?? null;
  const lastEnrich = lastDone(o.jobs, "directory_enrich")?.finished_at ?? null;
  return (
    <PageBody width="dashboard">
      <AutoRefresh active={o.jobs.some(active)} />
      <DiskProvider local={CLIMBOS_LOCAL}>
      {/* What the Directory takes on this Mac's disk, first (the Mac app). */}
      {CLIMBOS_LOCAL ? <DiskCard canManage /> : null}
      {/* Six tiles: 3 across from 640px, 2 on a phone (the No Orphan Rule). */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="People" value={num(o.totals.people)} delta={{ label: `${num(o.totals.available)} visible`, tone: "neutral" }} />
        {CLIMBOS_LOCAL ? (
          <Stat label="Companies" value={o.companies === null || o.companies === undefined ? "–" : num(o.companies)} />
        ) : (
          <Stat label="Region-blocked, never shown" value={num(o.totals.blocked)} />
        )}
        <Stat label="Datasets" value={num(o.datasets.length)} delta={CLIMBOS_LOCAL ? { label: `${num(o.totals.blocked)} blocked`, tone: "neutral" } : undefined} />
        <Stat label="Added to leads this month" value={num(o.reveals.this_month)} delta={{ label: `${num(o.reveals.workspaces_this_month)} workspaces`, tone: "neutral" }} />
        <Stat label="Last import" value={ago(lastImport)} />
        <Stat label="Last enrich" value={ago(lastEnrich)} />
      </div>

      <DatasetsSection datasets={o.datasets} jobs={datasetJobs(o)} owner={owner} local={CLIMBOS_LOCAL} totalBytes={o.size_bytes.total} />

      <JobsSection title="Recent jobs" jobs={o.jobs.filter((j) => !QUIET_KINDS.has(j.kind))} empty="Imports, enrichment and clean-up runs show here." />
      </DiskProvider>

      {CLIMBOS_LOCAL ? (
        <p className="text-meta text-fg-2">
          Directory jobs run on this Mac while climbOS is open: long ones one at a time, with quick ones (small deletes, clearing temporary files, the trash, small exports) beside them. LinkedIn lookups need a web search key (Serper, Brave Search or DataForSEO) and mailbox checks need
          the Reacher key: add them in{" "}
          <Link href="/admin/keys" className="font-medium text-fg underline underline-offset-2 hover:no-underline">
            Admin › API keys
          </Link>
          .
        </p>
      ) : (
        <p className="text-meta text-fg-2">
          Jobs run on the background worker one at a time. The worker needs SUPABASE_URL and SUPABASE_SECRET_KEY to read uploads, a web search key (Serper, Brave Search or
          DataForSEO) for LinkedIn lookups, and the Reacher key for mailbox checks, both in{" "}
          <Link href="/admin/keys" className="font-medium text-fg underline underline-offset-2 hover:no-underline">
            Admin › API keys
          </Link>
          .
        </p>
      )}
    </PageBody>
  );
}

/** Recent jobs (or Imports): one row per job, each its own component (job-row.tsx). */
function JobsSection({ title, description, jobs, empty }: { title: string; description?: string; jobs: AdminDirectoryJob[]; empty: string }) {
  return (
    <section className="flex min-w-0 flex-col rounded-card border border-line bg-surface" aria-label={title}>
      <div className="flex flex-col gap-0.5 border-b border-line px-4 py-3">
        <h2 className="text-section-title">{title}</h2>
        {description ? <p className="truncate text-meta text-fg-2">{description}</p> : null}
      </div>
      {jobs.length === 0 ? (
        <EmptyState kind="all-done" icon={<IconHistory />} title="No jobs yet" body={empty} className="py-8" />
      ) : (
        <ul>
          {jobs.map((j) => (
            <JobRow key={j.id} job={j} local={CLIMBOS_LOCAL} />
          ))}
        </ul>
      )}
    </section>
  );
}

async function ImportTab() {
  const o = await directoryOverview();
  const imports = o.jobs.filter((j) => j.kind === "directory_import" || j.kind === "directory_company_import");
  return (
    <PageBody width="dashboard">
      <AutoRefresh active={imports.some(active)} />
      <div className={`grid items-stretch gap-3 ${CLIMBOS_LOCAL ? "lg:grid-cols-2" : ""}`}>
        <section className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-4" aria-labelledby="directory-import-people">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 id="directory-import-people" className="text-section-title">
              People from a file{CLIMBOS_LOCAL ? " or database" : ""}
            </h2>
            <p className="truncate text-meta text-fg-2">
              {CLIMBOS_LOCAL ? "CSV, Excel, JSON, Parquet, SQL dumps, SQLite or a database table" : "A CSV of up to 250 MB; each upload is one dataset"}
            </p>
          </div>
          <ol className="flex flex-col gap-1 text-ui text-fg-2">
            <li>1. Choose the file{CLIMBOS_LOCAL ? " or table" : ""}</li>
            <li>2. Name it, and say where it came from and under what licence or terms</li>
            <li>3. Check how its columns are used</li>
            <li>4. Import, with a live bar</li>
          </ol>
          <div className="mt-auto flex flex-wrap items-center gap-3">
            <ImportDatasetButton local={CLIMBOS_LOCAL} />
            <span className="text-meta text-fg-2">Each import is one dataset.</span>
          </div>
        </section>
        {CLIMBOS_LOCAL ? (
          <section className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-4" aria-labelledby="directory-import-pdl">
            <div className="flex min-w-0 flex-col gap-0.5">
              <h2 id="directory-import-pdl" className="text-section-title">
                People Data Labs company dataset
              </h2>
              <p className="truncate text-meta text-fg-2">Free company records; you see the size before it downloads</p>
            </div>
            <PdlDataset />
          </section>
        ) : null}
      </div>
      <JobsSection title="Imports" description="Imports and company imports, newest first." jobs={imports} empty="Imports you start show here with their progress." />
    </PageBody>
  );
}

async function SettingsTab() {
  const [o, owner] = await Promise.all([directoryOverview(), isOwner()]);
  return (
    <PageBody width="dashboard">
      <DirectoryAccess owner={owner} enabled={o.settings.enabled} cap={o.settings.monthly_cap} />
      {/* The Mac app keeps one merged record per person (Plan 10.17); owners choose which sources win. */}
      {CLIMBOS_LOCAL ? <TrustSettings owner={owner} /> : null}
      {/* "Working space for big imports": the folder on another drive with its free space, Change and Reset (Mac app only). */}
      {CLIMBOS_LOCAL ? <WorkingSpace /> : null}
      <EraseCard />
    </PageBody>
  );
}
