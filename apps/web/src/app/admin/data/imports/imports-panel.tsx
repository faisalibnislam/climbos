"use client";

import { useState } from "react";
import { AutoText, useAutosave, AutoFieldFrame } from "@/components/autosave";
import { Banner, Button, DropdownMenu, EmptyState, MenuItem, MenuSeparator, PageBody, Pill, Section, Select, inputClass, toast, useConfirm } from "@/components/ui";
import { PendingProgress } from "@/components/progress";
import { bytes, dataRpc, day, duration, Loading, LoadError, num, RunningJobs, useData, useDataJobs, useStart, when, type DataRole } from "../data-ui";
import { IconDatabase } from "@/components/icons";

// Admin › Data › Imports: one row per dataset with its file, fingerprint,
// counts and versions; re-import (only what changed), re-clean, rejects,
// rename and notes, delete into the 30-day trash with an impact preview,
// restore; and the database connections with test, refresh and schedule.

type Run = {
  version: number;
  kind: string;
  file_name: string | null;
  file_path: string | null;
  file_bytes: number | null;
  file_mtime: string | null;
  fingerprint: string | null;
  rows_total: number;
  counts: Record<string, number>;
  cleanup: Record<string, number>;
  status: string;
  started_at: string | null;
  finished_at: string | null;
  imported_by_email: string | null;
};
type Dataset = {
  id: string;
  name: string;
  source: string | null;
  licence: string | null;
  licence_ends_on: string | null;
  filename: string | null;
  file_bytes: number | null;
  status: string;
  error: string | null;
  rows_read: number;
  rows_imported: number;
  rows_merged: number;
  rows_blocked: number;
  rows_invalid: number;
  rows_suppressed: number;
  created_at: string;
  imported_at: string | null;
  created_by_email: string | null;
  notes: string | null;
  refresh_schedule: string | null;
  refresh_last_at: string | null;
  refresh_last_ok: boolean | null;
  refresh_last_result: string | null;
  runs: Run[];
  busy: boolean;
  type: string;
  path: string | null;
  connection_id: string | null;
  has_source_rows: boolean;
  has_rejects: boolean;
};
type TrashEntry = { id: string; dataset_id: string; name: string; people: number; only_here: number; shared: number; bytes: number; deleted_at: string; purge_after: string; status: string };
type Imports = { role: DataRole; datasets: Dataset[]; trash: TrashEntry[] };
type Connection = {
  id: string;
  label: string;
  datasets: { id: string; name: string; what: string | null; refresh_schedule: string | null; refresh_last_at: string | null; refresh_last_ok: boolean | null; refresh_last_result: string | null }[];
};

const TYPE: Record<string, string> = { csv: "CSV", xlsx: "Excel", json: "JSON", parquet: "Parquet", sql: "SQL dump", pgdump: "pg_dump archive", sqlite: "SQLite", postgres: "Postgres", mysql: "MySQL" };
const KIND: Record<string, string> = { import: "Imported", reimport: "Re-imported", reclean: "Re-cleaned", restore: "Restored", refresh: "Refreshed" };
const SCHEDULES = [
  { value: "none", label: "Not scheduled" },
  { value: "daily", label: "Every day" },
  { value: "weekly", label: "Every week" },
  { value: "monthly", label: "Every month" },
];

export function ImportsPanel() {
  const { data, error, reload } = useData<Imports>("climbos_data_imports");
  const conns = useData<Connection[]>("climbos_data_connections");
  const { jobs, kick } = useDataJobs(() => {
    void reload();
    void conns.reload();
  });
  const { start, busy } = useStart(kick);
  const confirm = useConfirm();
  const [previewing, setPreviewing] = useState<string | null>(null);

  if (error) return <PageBody><LoadError message={error} retry={() => void reload()} /></PageBody>;
  if (!data) return <PageBody><Loading stages={["Reading datasets", "Reading their import history"]} /></PageBody>;

  const remove = async (d: Dataset) => {
    setPreviewing(d.id);
    let impact: { only_here: number; shared: number; trash_days: number };
    try {
      impact = await dataRpc("climbos_data_delete_preview", { dataset_id: d.id });
    } catch (e) {
      toast("Couldn't check what would go", { description: e instanceof Error ? e.message : String(e), tone: "error" });
      return;
    } finally {
      setPreviewing(null);
    }
    const ok = await confirm({
      title: `Delete ${d.name}?`,
      body: `${num(impact.only_here)} people found only in this import will be removed; ${num(impact.shared)} are also in other imports and stay. It stays in the trash for ${impact.trash_days} days, where you can restore it.`,
      confirmLabel: "Move to the trash",
      destructive: true,
    });
    if (ok) await start("climbos_data_trash_dataset", { dataset_id: d.id }, `trash:${d.id}`);
  };

  return (
    <PageBody>
      <RunningJobs jobs={jobs} kick={kick} />

      <Section title="Imports" description="Each dataset with its file, versions and counts. Re-importing applies only the rows that changed.">
        {data.datasets.length === 0 ? (
          <EmptyState icon={<IconDatabase />} title="No imports yet" body="Import a file or a database in Admin › Directory; it shows here with its history." />
        ) : (
          <ul className="flex flex-col gap-3">
            {data.datasets.map((d) => (
              <DatasetCard
                key={d.id}
                d={d}
                busy={d.busy || busy?.endsWith(d.id) === true}
                previewing={previewing === d.id}
                onReimport={(path) => start("climbos_data_reimport", path ? { dataset_id: d.id, path } : { dataset_id: d.id }, `reimport:${d.id}`)}
                onReclean={() => start("climbos_data_reclean", { dataset_id: d.id }, `reclean:${d.id}`)}
                onRefresh={() => start("climbos_data_reimport", { dataset_id: d.id, refresh: true }, `refresh:${d.id}`)}
                onDelete={() => void remove(d)}
              />
            ))}
          </ul>
        )}
      </Section>

      <TrashSection entries={data.trash} role={data.role} busy={busy} start={start} />

      <Section title="Database connections" description="Saved on this Mac; passwords stay in the Keychain. Scheduled refreshes run on the sending Mac.">
        <Connections list={conns.data} error={conns.error} start={start} reload={() => void conns.reload()} busy={busy} />
      </Section>
    </PageBody>
  );
}

function Counts({ c }: { c: Record<string, number> }) {
  const parts: [string, number | undefined][] = [
    ["read", c.read],
    ["added", c.added],
    ["updated", c.updated],
    ["duplicate", c.duplicate],
    ["removed", c.removed],
    ["rejected", c.rejected],
    ["blocked", c.blocked],
    ["suppressed", c.suppressed],
  ];
  return (
    <p className="tnum text-meta text-fg-2">
      {parts
        .filter(([, n]) => typeof n === "number")
        .map(([k, n]) => `${num(n)} ${k}`)
        .join(" · ")}
    </p>
  );
}

function DatasetCard({
  d,
  busy,
  previewing,
  onReimport,
  onReclean,
  onRefresh,
  onDelete,
}: {
  d: Dataset;
  busy: boolean;
  previewing: boolean;
  onReimport: (path?: string) => void;
  onReclean: () => void;
  onRefresh: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [newer, setNewer] = useState("");
  const [saving, setSaving] = useState(false);
  const last = d.runs[0];
  const fromDb = d.type === "postgres" || d.type === "mysql";
  const counts = last?.counts ?? { read: d.rows_read, added: d.rows_imported, duplicate: d.rows_merged, rejected: d.rows_invalid, blocked: d.rows_blocked, suppressed: d.rows_suppressed };
  const cleanup = last?.cleanup && Object.keys(last.cleanup).length ? last.cleanup : null;
  const saveRejects = async () => {
    setSaving(true);
    try {
      const r = await dataRpc<{ path: string }>("climbos_data_save_file", { kind: "rejects", dataset_id: d.id });
      toast("Rejects saved", { description: r.path, tone: "success" });
    } catch (e) {
      toast("Couldn't save the rejects", { description: e instanceof Error ? e.message : String(e), tone: "error" });
    } finally {
      setSaving(false);
    }
  };
  return (
    <li className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 basis-80">
          <p className="flex flex-wrap items-center gap-2 text-ui font-medium">
            {d.name}
            <Pill>{TYPE[d.type] ?? d.type}</Pill>
            {last ? <Pill tone="neutral">Version {last.version}</Pill> : null}
            {d.status === "failed" ? <Pill tone="bad">Failed</Pill> : d.status === "importing" ? <Pill tone="info">Importing</Pill> : null}
            {d.refresh_schedule ? <Pill tone="info">Refreshes {d.refresh_schedule}</Pill> : null}
          </p>
          <p className="truncate text-meta text-fg-2">
            {d.filename ?? last?.file_name ?? "-"} · {bytes(last?.file_bytes ?? d.file_bytes)}
            {d.path ? ` · ${d.path}` : ""}
          </p>
          <p className="text-meta text-fg-2">
            {KIND[last?.kind ?? "import"] ?? "Imported"} by {last?.imported_by_email ?? d.created_by_email ?? "-"} · started {when(last?.started_at ?? d.created_at)} · finished {when(last?.finished_at ?? d.imported_at)} · took{" "}
            {duration(last?.started_at ?? null, last?.finished_at ?? null)}
          </p>
          <Counts c={counts} />
          {cleanup ? <p className="tnum text-meta text-fg-2">Clean-up: {Object.entries(cleanup).map(([k, n]) => `${num(n)} ${k.replace(/_/g, " ")}`).join(" · ")}</p> : null}
          {d.error ? <p className="text-meta text-red">{d.error}</p> : null}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? "Hide details" : "Details"}
          </Button>
          <DropdownMenu
            align="end"
            trigger={
              <Button variant="ghost" size="sm" pending={busy || previewing} aria-label={`Actions for ${d.name}`}>
                Actions
              </Button>
            }
          >
            <MenuItem onClick={() => (fromDb ? onRefresh() : onReimport())} disabled={busy}>
              {fromDb ? "Refresh from the database" : "Re-import the same file"}
            </MenuItem>
            <MenuItem onClick={() => setOpen(true)} disabled={busy || fromDb}>
              Re-import a newer file…
            </MenuItem>
            <MenuItem onClick={onReclean} disabled={busy || !d.has_source_rows}>
              Clean again with current rules
            </MenuItem>
            <MenuItem onClick={() => void saveRejects()} disabled={!d.has_rejects || saving}>
              Save rejects to Downloads
            </MenuItem>
            <MenuSeparator />
            <MenuItem tone="danger" onClick={onDelete} disabled={busy}>
              Delete…
            </MenuItem>
          </DropdownMenu>
        </div>
      </div>
      {previewing ? <PendingProgress pending stages={["Counting the people only in this import", "Counting people also in other imports"]} expectedMs={4000} /> : null}
      {open ? (
        <div className="grid gap-4 border-t border-line pt-3 md:grid-cols-2">
          <div className="flex flex-col gap-3">
            <AutoText
              label="Name"
              initial={d.name}
              maxLength={120}
              validate={(v) => (v.trim() ? null : "Give the dataset a name.")}
              save={async (v) => {
                try {
                  await dataRpc("climbos_data_dataset_update", { dataset_id: d.id, name: v });
                  return { ok: true };
                } catch (e) {
                  return { error: e instanceof Error ? e.message : String(e) };
                }
              }}
            />
            <AutoText
              label="Notes (optional)"
              initial={d.notes ?? ""}
              multiline
              maxLength={4000}
              placeholder="Where it came from, what's in it, anything the team should know"
              save={async (v) => {
                try {
                  await dataRpc("climbos_data_dataset_update", { dataset_id: d.id, notes: v });
                  return { ok: true };
                } catch (e) {
                  return { error: e instanceof Error ? e.message : String(e) };
                }
              }}
            />
            {d.source ? <p className="text-meta text-fg-2">Source: {d.source}</p> : null}
            {d.licence ? <p className="text-meta text-fg-2">Licence: {d.licence}{d.licence_ends_on ? `, ends ${day(d.licence_ends_on)}` : ""}</p> : null}
            {!fromDb ? (
              <div className="flex flex-col gap-1.5">
                <label className="text-ui font-medium" htmlFor={`newer-${d.id}`}>
                  Re-import a newer file
                </label>
                <div className="flex flex-wrap gap-2">
                  <input id={`newer-${d.id}`} className={`${inputClass} min-w-0 flex-1`} value={newer} placeholder={d.path ?? "/Users/…/people.csv"} onChange={(e) => setNewer(e.target.value)} />
                  <Button
                    variant="secondary"
                    onClick={async () => {
                      try {
                        const r = await dataRpc<{ path: string | null }>("climbos_directory_pick_file");
                        if (r.path) setNewer(r.path);
                      } catch (e) {
                        toast("Type or paste the file's path instead", { description: e instanceof Error ? e.message : String(e), tone: "error" });
                      }
                    }}
                  >
                    Choose…
                  </Button>
                  <Button variant="secondary" disabled={!newer.trim() || busy} onClick={() => onReimport(newer.trim())}>
                    Re-import
                  </Button>
                </div>
                <span className="text-meta text-fg-2">Same columns as before. Only rows that were added, changed or removed are applied.</span>
              </div>
            ) : null}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <p className="text-ui font-medium">Versions</p>
            {d.runs.length === 0 ? (
              <p className="text-meta text-fg-2">Imported before climbOS kept import history. Re-import it to start one.</p>
            ) : (
              <ul className="divide-y divide-line rounded-card border border-line">
                {d.runs.map((r) => (
                  <li key={r.version} className="flex flex-col gap-0.5 px-3 py-2">
                    <span className="text-ui">
                      Version {r.version} · {KIND[r.kind] ?? r.kind} {when(r.finished_at)}
                      {r.imported_by_email ? ` by ${r.imported_by_email}` : ""}
                    </span>
                    <Counts c={r.counts} />
                    {r.fingerprint ? <span className="truncate font-mono text-meta text-fg-2">Fingerprint {r.fingerprint.slice(0, 23)}…</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </li>
  );
}

function TrashSection({ entries, role, busy, start }: { entries: TrashEntry[]; role: DataRole; busy: string | null; start: (name: string, args?: Record<string, unknown>, tag?: string) => Promise<unknown> }) {
  const confirm = useConfirm();
  return (
    <Section
      title="Trash"
      description="Deleted imports stay here for 30 days, then go for good."
      actions={
        role === "owner" && entries.length ? (
          <Button
            variant="ghost"
            size="sm"
            pending={busy === "empty"}
            onClick={async () => {
              if (await confirm({ title: "Empty the trash now?", body: `${entries.length} deleted import${entries.length === 1 ? "" : "s"} will be removed for good. This can't be undone.`, confirmLabel: "Empty the trash", destructive: true }))
                await start("climbos_data_empty_trash", {}, "empty");
            }}
          >
            Empty trash now
          </Button>
        ) : null
      }
    >
      {entries.length === 0 ? (
        <p className="text-ui text-fg-2">The trash is empty.</p>
      ) : (
        <ul className="divide-y divide-line rounded-card border border-line">
          {entries.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="text-ui font-medium">{e.name}</p>
                <p className="tnum text-meta text-fg-2">
                  Deleted {when(e.deleted_at)} · goes for good {day(e.purge_after)} · {num(e.people)} people ({num(e.only_here)} only here) · {bytes(e.bytes)}
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                disabled={e.status !== "trashed"}
                pending={busy === `restore:${e.id}`}
                onClick={async () => {
                  if (await confirm({ title: `Restore ${e.name}?`, body: `Its ${num(e.people)} people come back, except anyone erased or suppressed since.`, confirmLabel: "Restore" }))
                    await start("climbos_data_restore", { trash_id: e.id }, `restore:${e.id}`);
                }}
              >
                Restore
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function Schedule({ datasetId, initial }: { datasetId: string; initial: string | null }) {
  const [value, setValue] = useState(initial ?? "none");
  const auto = useAutosave<string>({
    initial: initial ?? "none",
    delay: 0,
    save: async (v) => {
      try {
        await dataRpc("climbos_data_dataset_update", { dataset_id: datasetId, refresh_schedule: v === "none" ? null : v });
        return { ok: true };
      } catch (e) {
        return { error: e instanceof Error ? e.message : String(e) };
      }
    },
  });
  return (
    <AutoFieldFrame label="Refresh" state={auto.state} onRetry={() => void auto.retry()}>
      <Select
        aria-label="Refresh schedule"
        className="w-44"
        options={SCHEDULES}
        value={value}
        onValueChange={(v) => {
          setValue(v);
          auto.change(v);
          void auto.flush();
        }}
      />
    </AutoFieldFrame>
  );
}

function Connections({
  list,
  error,
  start,
  reload,
  busy,
}: {
  list: Connection[] | null;
  error: string | null;
  start: (name: string, args?: Record<string, unknown>, tag?: string) => Promise<unknown>;
  reload: () => void;
  busy: string | null;
}) {
  const [tests, setTests] = useState<Record<string, { ok: boolean; ms: number; tables?: number; error?: string } | "testing">>({});
  if (error) return <LoadError message={error} retry={reload} />;
  if (!list) return <Loading stages={["Reading saved connections"]} />;
  if (!list.length) return <p className="text-ui text-fg-2">No saved connections. Connect one when importing in Admin › Directory.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {list.map((c) => {
        const t = tests[c.id];
        return (
          <li key={c.id} className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4">
            <div className="flex flex-wrap items-center gap-3">
              <p className="min-w-0 flex-1 truncate text-ui font-medium">{c.label}</p>
              <Button
                variant="secondary"
                size="sm"
                pending={t === "testing"}
                onClick={async () => {
                  setTests((s) => ({ ...s, [c.id]: "testing" }));
                  try {
                    const r = await dataRpc<{ ok: boolean; ms: number; tables?: number; error?: string }>("climbos_data_connection_test", { connection_id: c.id });
                    setTests((s) => ({ ...s, [c.id]: r }));
                  } catch (e) {
                    setTests((s) => ({ ...s, [c.id]: { ok: false, ms: 0, error: e instanceof Error ? e.message : String(e) } }));
                  }
                }}
              >
                Test
              </Button>
            </div>
            {t === "testing" ? <PendingProgress pending stages={["Connecting", "Listing tables"]} expectedMs={3000} /> : null}
            {t && t !== "testing" ? (
              <Banner tone={t.ok ? "good" : "bad"}>{t.ok ? `Connected in ${num(t.ms)} ms · ${num(t.tables ?? 0)} tables` : (t.error ?? "Couldn't connect.")}</Banner>
            ) : null}
            {c.datasets.length === 0 ? (
              <p className="text-meta text-fg-2">No imports use this connection.</p>
            ) : (
              <ul className="divide-y divide-line border-t border-line">
                {c.datasets.map((d) => (
                  <li key={d.id} className="flex flex-wrap items-end gap-3 pt-3">
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="text-ui">{d.name}{d.what ? <span className="text-fg-2"> · {d.what}</span> : null}</p>
                      <p className={`text-meta ${d.refresh_last_ok === false ? "text-red" : "text-fg-2"}`}>
                        Last refresh {when(d.refresh_last_at)}
                        {d.refresh_last_result ? ` · ${d.refresh_last_result}` : ""}
                      </p>
                    </div>
                    <Schedule datasetId={d.id} initial={d.refresh_schedule} />
                    <Button variant="secondary" size="sm" pending={busy === `refresh:${d.id}`} onClick={() => void start("climbos_data_reimport", { dataset_id: d.id, refresh: true }, `refresh:${d.id}`)}>
                      Refresh now
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        );
      })}
    </ul>
  );
}
