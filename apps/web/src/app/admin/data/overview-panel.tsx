"use client";

import { DetailsList, EmptyState, PageBody, Section, Stat, StatGrid } from "@/components/ui";
import { bytes, Loading, LoadError, num, pct, RunningJobs, useData, useDataJobs, when, type DataJob, type DataRole } from "./data-ui";
import { IconDatabase } from "@/components/icons";

// Admin › Data › Overview: totals, when the directory last changed, data
// health, disk per layer and the data jobs running now.

type Overview = {
  role: DataRole;
  totals: { people: number; companies: number; imports: number; disk: number };
  disk: { key: string; label: string; bytes: number }[];
  last: { import: string | null; sync: string | null; backup: string | null };
  health: Record<string, number | null>;
  jobs: DataJob[];
  trash: number;
};

export function OverviewPanel() {
  const { data, error, reload } = useData<Overview>("climbos_data_overview");
  const { jobs, kick } = useDataJobs(() => void reload());
  if (error) return <PageBody width="dashboard"><LoadError message={error} retry={() => void reload()} /></PageBody>;
  if (!data) return <PageBody width="dashboard"><Loading stages={["Reading the directory", "Counting people and companies", "Checking data health"]} /></PageBody>;
  const h = data.health;
  const people = Number(h.people ?? 0);
  const health: [string, number | null, string][] = [
    ["With an email", h.with_email, "Any address"],
    ["With a work email", h.with_work_email, "Not a free-mail address"],
    ["Verified", h.verified, "Mailbox checked"],
    ["Region-blocked", h.region_blocked, "Never shown or contacted"],
    ["Suppressed", h.suppressed, "On the suppression list"],
    ["Invalid email", h.invalid, "Hidden from searches"],
    ["Stale", h.stale, "Not updated in 24 months or more"],
  ];
  return (
    <PageBody width="dashboard">
      <StatGrid count={4}>
        <Stat label="People" value={num(data.totals.people)} />
        <Stat label="Companies" value={num(data.totals.companies)} />
        <Stat label="Imports" value={num(data.totals.imports)} href="/admin/data/imports" delta={data.trash ? { label: `${data.trash} in the trash`, tone: "neutral" } : undefined} />
        <Stat label="Disk used" value={bytes(data.totals.disk)} href="/admin/data/storage" />
      </StatGrid>

      <Section title="Running now" description="Imports, deletions, backups and other data jobs on this Mac.">
        <RunningJobs jobs={jobs} kick={kick} empty={<p className="text-ui text-fg-2">Nothing is running.</p>} />
      </Section>

      <div className="grid gap-section lg:grid-cols-2">
        <Section title="Data health" description={`Share of ${num(people)} merged people.`} card flush>
          {people === 0 ? (
            <EmptyState icon={<IconDatabase />} title="No people yet" body="Import a file or a database in Admin › Directory." />
          ) : (
            <ul className="divide-y divide-line">
              {health.map(([label, n, hint]) => (
                <li key={label} className="flex items-center justify-between gap-3 px-4 py-2.5">
                  <span className="min-w-0">
                    <span className="block text-ui font-medium">{label}</span>
                    <span className="block text-meta text-fg-2">{hint}</span>
                  </span>
                  <span className="tnum shrink-0 text-right text-ui">
                    {pct(Number(n ?? 0), people)}
                    <span className="block text-meta text-fg-2">{num(Number(n ?? 0))}</span>
                  </span>
                </li>
              ))}
              <li className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="min-w-0">
                  <span className="block text-ui font-medium">Rejected rows</span>
                  <span className="block text-meta text-fg-2">Unusable rows across all imports</span>
                </span>
                <span className="tnum shrink-0 text-ui">{num(Number(h.rejected ?? 0))}</span>
              </li>
              <li className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="min-w-0">
                  <span className="block text-ui font-medium">Possible duplicates</span>
                  <span className="block text-meta text-fg-2">Matches below the merge threshold, waiting for review</span>
                </span>
                <span className="tnum shrink-0 text-ui">{num(Number(h.duplicates ?? 0))}</span>
              </li>
            </ul>
          )}
        </Section>
        <div className="flex flex-col gap-section">
          <Section title="Last changes" card>
            <DetailsList
              items={[
                { label: "Last import", value: when(data.last.import) },
                { label: "Last sync", value: when(data.last.sync) },
                { label: "Last backup", value: when(data.last.backup) },
              ]}
            />
          </Section>
          <Section title="Disk by layer" card flush>
            <ul className="divide-y divide-line">
              {data.disk.map((l) => (
                <li key={l.key} className="flex items-center justify-between gap-3 px-4 py-2">
                  <span className="text-ui">{l.label}</span>
                  <span className="tnum text-ui text-fg-2">{bytes(l.bytes)}</span>
                </li>
              ))}
            </ul>
          </Section>
        </div>
      </div>
    </PageBody>
  );
}
