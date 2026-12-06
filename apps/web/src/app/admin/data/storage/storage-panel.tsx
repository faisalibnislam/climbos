"use client";

import { Banner, Button, DetailsList, PageBody, Pill, Section } from "@/components/ui";
import { bytes, Loading, LoadError, num, RunningJobs, useData, useDataJobs, useStart, when, type DataRole } from "../data-ui";

// Admin › Data › Storage: disk used per layer on this Mac, which Macs keep a
// full offline copy (this Mac only until the engine learns its teammates'),
// compaction and clearing temporary files. Email files (Unibox attachments, kept in the database and sent through
// team sync) show on their own, with a soft warning above 1 GB; nothing is deleted automatically.

type Storage = {
  role: DataRole;
  layers: { key: string; label: string; bytes: number; path: string; note?: string }[];
  directory: { version: number; people: number; bytes: number; files: number; updated_at: string };
  /** Files on Unibox emails stored in the database, every workspace on this Mac (part of the database line). */
  attachments?: { bytes: number; files: number; warn: boolean };
  devices: { name: string; this_device: boolean; full_copy: boolean; version: number; people: number; bytes: number; updated_at: string }[];
};

export function StoragePanel() {
  const { data, error, reload } = useData<Storage>("climbos_data_storage");
  const { jobs, kick } = useDataJobs(() => void reload());
  const { start, busy } = useStart(kick);
  if (error) return <PageBody width="dashboard"><LoadError message={error} retry={() => void reload()} /></PageBody>;
  if (!data) return <PageBody width="dashboard"><Loading stages={["Measuring each layer on disk"]} /></PageBody>;
  const total = data.layers.reduce((s, l) => s + l.bytes, 0);
  return (
    <PageBody width="dashboard">
      <RunningJobs jobs={jobs} kick={kick} filter={(j) => ["data_compact", "data_clear_temp"].includes(j.kind)} />

      {data.attachments?.warn ? (
        <Banner tone="warn">
          Email files take {bytes(data.attachments.bytes)}, over 1 GB. Team sync and backups get slower. Nothing is deleted automatically.
        </Banner>
      ) : null}

      <Section title="Disk by layer" description={`${bytes(total)} on this Mac in all.`} card flush>
        <ul className="divide-y divide-line">
          {data.layers.map((l) => (
            <li key={l.key} className="flex flex-col gap-1.5 px-4 py-2.5">
              <div className="flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-ui">{l.label}</span>
                  {l.note ? <span className="block text-meta text-fg-2">{l.note}</span> : null}
                </span>
                <span className="tnum shrink-0 text-ui text-fg-2">{bytes(l.bytes)}</span>
              </div>
              <span className="block h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                <span className="block h-full rounded-full bg-leaf" style={{ width: `${total ? Math.max(l.bytes ? 1 : 0, (l.bytes / total) * 100) : 0}%` }} />
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <div className="grid gap-section md:grid-cols-2">
        <Section title="The directory's files" card>
          <DetailsList
            items={[
              { label: "Version", value: num(data.directory.version) },
              { label: "People", value: num(data.directory.people) },
              { label: "Parquet files", value: num(data.directory.files) },
              { label: "Size", value: bytes(data.directory.bytes) },
              { label: "Changed", value: when(data.directory.updated_at) },
            ]}
          />
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" size="sm" pending={busy === "climbos_data_compact"} onClick={() => void start("climbos_data_compact")}>
              Compact files
            </Button>
            <Button variant="ghost" size="sm" pending={busy === "climbos_data_clear_temp"} onClick={() => void start("climbos_data_clear_temp")}>
              Clear temporary files
            </Button>
          </div>
          <p className="text-meta text-fg-2">Compacting rewrites the directory into fresh, sorted files. Clearing removes finished jobs&apos; work folders and leftovers.</p>
        </Section>
        <Section title="Email files" description="Files on Unibox emails, kept in the database and shared through team sync." card>
          <DetailsList
            items={[
              { label: "Files", value: num(data.attachments?.files ?? 0) },
              { label: "Size", value: bytes(data.attachments?.bytes ?? 0) },
            ]}
          />
          <p className={`text-meta ${data.attachments?.warn ? "text-amber" : "text-fg-2"}`}>{data.attachments?.warn ? "Over 1 GB." : "Fine up to 1 GB."} Part of the database line above.</p>
        </Section>
        <Section title="Offline copies" description="Teammates' Macs show here once they report their copy." card flush>
          <ul className="divide-y divide-line">
            {data.devices.map((d) => (
              <li key={d.name} className="flex flex-wrap items-center gap-2 px-4 py-2.5">
                <span className="min-w-0 flex-1 text-ui font-medium">{d.name}</span>
                {d.this_device ? <Pill tone="info">This Mac</Pill> : null}
                <Pill tone={d.full_copy ? "good" : "neutral"}>{d.full_copy ? "Full copy" : "No copy"}</Pill>
                <span className="tnum basis-full text-meta text-fg-2">
                  Version {num(d.version)} · {num(d.people)} people · {bytes(d.bytes)} · {when(d.updated_at)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </PageBody>
  );
}
