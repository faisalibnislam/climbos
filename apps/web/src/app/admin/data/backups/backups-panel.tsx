"use client";

import { useState } from "react";
import { AutoFieldFrame, useAutosave } from "@/components/autosave";
import { Button, EmptyState, Field, NumberInput, PageBody, Pill, Section, Segmented, Select, Switch, inputClass, toast, useConfirm } from "@/components/ui";
import { PendingProgress } from "@/components/progress";
import { bytes, dataRpc, Loading, LoadError, num, RunningJobs, useData, useDataJobs, useStart, when, type DataRole } from "../data-ui";
import { IconDatabase } from "@/components/icons";
import { Tooltip } from "@/components/ui/tooltip";
import { useRollback, type SafetyBackup } from "./rollback";
import { CloudCopies } from "./cloud-copies";

// Admin › Data › Backups: backups of the whole Directory and its tables (nightly on the sending Mac and on demand,
// keeping the last N) on the working space drive or this Mac, the weekly test restore's result, restoring the whole
// directory (every dataset, very large ones included) or one dataset with a confirmation that names what changes,
// and filtered exports of people to CSV or Parquet. The Owner can also put the whole database back to a backup
// (rollback.tsx), with the safety backups each rollback takes listed to undo it.

type Backup = {
  id: string;
  created_at: string;
  kind: "nightly" | "manual";
  /** 1: source rows only (older backups); 2: the whole Directory's files. */
  format?: 1 | 2;
  directory: { totals: { people: number } };
  datasets: { id: string; name: string; people: number; source_rows_kept?: boolean }[];
  tables: Record<string, number>;
  bytes: number;
  own_bytes: number;
  r2: { uploaded: boolean; note: string };
  location?: { kind: "drive" | "mac"; root: string; label: string; note?: string | null };
  stats?: { files: number; new_files: number; reused_files: number; written_bytes: number };
};
type TestResult = { at: string; ok: boolean; message: string; backup_id: string };
type Backups = {
  role: DataRole;
  backups: Backup[];
  /** Where the next backup goes and what backups take now. */
  location?: { root: string; kind: "drive" | "mac"; note: string | null; bytes: number; snapshots: number };
  test?: TestResult | null;
  settings: { keep: number; nightly: boolean };
  exports: { file: string; bytes: number; created_at: string }[];
  datasets: { id: string; name: string }[];
  countries: { country: string; n: number }[];
  /** The Owner's safety backups, taken before each database rollback. */
  safety?: SafetyBackup[];
};
type Preview = {
  backup: { created_at: string; people: number };
  people_now: number;
  people_then: number;
  datasets_back: string[];
  datasets_removed: string[];
  datasets_changed: string[];
  not_kept?: string[];
  dataset?: { name: string; people_now: number; people_then: number };
};

const err = (e: unknown) => (e instanceof Error ? e.message : String(e));
const list = (names: string[]) => (names.length > 4 ? `${names.slice(0, 4).join(", ")} and ${names.length - 4} more` : names.join(", "));
/** "2 Dec" */
const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const veryLarge = (d: Backup["datasets"][number]) => d.source_rows_kept === false;

export function BackupsPanel() {
  const { data, error, reload } = useData<Backups>("climbos_data_backups");
  const { jobs, kick } = useDataJobs(() => void reload());
  const { start, busy } = useStart(kick);
  const confirm = useConfirm();
  const [previewing, setPreviewing] = useState<string | null>(null);
  const rollback = useRollback(reload);
  if (error) return <PageBody width="dashboard"><LoadError message={error} retry={() => void reload()} /></PageBody>;
  if (!data) return <PageBody width="dashboard"><Loading stages={["Reading snapshots", "Reading exports"]} /></PageBody>;

  const restore = async (b: Backup, datasetId: string | null) => {
    setPreviewing(`${b.id}:${datasetId ?? "all"}`);
    let p: Preview;
    try {
      p = await dataRpc<Preview>("climbos_data_backup_preview", { backup_id: b.id, dataset_id: datasetId });
    } catch (e) {
      toast("Couldn't check what would change", { description: err(e), tone: "error" });
      return;
    } finally {
      setPreviewing(null);
    }
    const body = p.dataset
      ? `${p.dataset.name} goes back to how it was on ${when(b.created_at)}: ${num(p.dataset.people_now)} people now, ${num(p.dataset.people_then)} then. Other datasets don't change. Anyone erased or suppressed since stays out.`
      : [
          `The directory goes back to ${when(b.created_at)}: ${num(p.people_now)} people now, ${num(p.people_then)} then.`,
          b.format === 2
            ? `Every dataset comes back${p.not_kept?.length ? `, very large ones included (${list(p.not_kept)})` : ""}.`
            : p.not_kept?.length
              ? `This older backup holds source rows only: ${list(p.not_kept)} can't come back from it.`
              : "",
          p.datasets_removed.length ? `Imported since, so removed: ${list(p.datasets_removed)}.` : "",
          p.datasets_back.length ? `Deleted since, so back: ${list(p.datasets_back)}.` : "",
          p.datasets_changed.length ? `Changed since: ${list(p.datasets_changed)}.` : "",
          "Anyone erased or suppressed since stays out.",
        ]
          .filter(Boolean)
          .join(" ");
    if (await confirm({ title: p.dataset ? `Restore ${p.dataset.name}?` : "Restore the whole directory?", body, confirmLabel: "Restore", destructive: !p.dataset }))
      await start("climbos_data_backup_restore", { backup_id: b.id, dataset_id: datasetId }, `restore:${b.id}`);
  };

  return (
    <PageBody width="dashboard">
      <RunningJobs jobs={jobs} kick={kick} filter={(j) => ["data_backup", "data_backup_restore", "data_backup_test", "data_export", "data_cloud_backup"].includes(j.kind)} />

      <Section
        title="Snapshots"
        description={
          data.location?.kind === "drive"
            ? `On the working space drive (${data.location.root}); the database also goes to Cloud copies below.`
            : "In this Mac's data folder; the database also goes to Cloud copies below. A working space drive can hold them."
        }
        actions={
          <Button variant="primary" size="sm" pending={busy === "climbos_data_backup_now"} onClick={() => void start("climbos_data_backup_now")}>
            Back up now
          </Button>
        }
      >
        {data.location?.note ? (
          <p role="status" className="text-meta text-amber">
            {data.location.note}
          </p>
        ) : null}
        <TestStatus test={data.test ?? null} hasBackup={data.backups.some((b) => b.format === 2)} busy={busy === "climbos_data_backup_test"} onTest={() => void start("climbos_data_backup_test")} />
        <BackupSettings initial={data.settings} />
        {data.backups.length === 0 ? (
          <EmptyState icon={<IconDatabase />} title="No snapshots yet" body="The first nightly snapshot runs after 2:00 on the sending Mac, or take one now." />
        ) : (
          <ul className="divide-y divide-line rounded-card border border-line">
            {data.backups.map((b) => (
              <SnapshotRow
                key={b.id}
                b={b}
                owner={data.role === "owner"}
                busy={busy === `restore:${b.id}` || previewing?.startsWith(b.id) === true}
                onRestore={(ds) => void restore(b, ds)}
                rollingBack={rollback.busy}
                onRollback={() => void rollback.ask({ backup_id: b.id })}
              />
            ))}
          </ul>
        )}
        {previewing ? <PendingProgress pending stages={["Reading the snapshot", "Comparing it with the directory now"]} expectedMs={3000} /> : null}
        {rollback.ui}
        {data.role === "owner" && data.safety?.length ? (
          <div className="flex flex-col gap-2">
            <p className="text-ui font-medium">Safety backups</p>
            <p className="truncate text-meta text-fg-2">Taken before each rollback, to undo it. The last three are kept.</p>
            <ul className="divide-y divide-line rounded-card border border-line">
              {data.safety.map((sb) => (
                <li key={sb.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1 basis-72">
                    <p className="text-ui font-medium">{when(sb.created_at)}</p>
                    <p className="tnum truncate text-meta text-fg-2">
                      The database before going back{sb.before ? ` to ${when(sb.before.created_at)}` : ""} · {bytes(sb.bytes)}
                    </p>
                  </div>
                  <Button variant="danger" size="sm" disabled={rollback.busy} onClick={() => void rollback.ask({ safety_id: sb.id })}>
                    Put everything back…
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Section>

      <CloudCopies role={data.role} start={start} busy={busy} rollback={rollback} />

      <ExportForm data={data} start={start} busy={busy} />
    </PageBody>
  );
}

/** "Last test restore: OK · 2 Dec", what it checked, and Test restore now. */
function TestStatus({ test, hasBackup, busy, onTest }: { test: TestResult | null; hasBackup: boolean; busy: boolean; onTest: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-card border border-line px-4 py-3">
      <div className="min-w-0 flex-1 basis-72">
        {test ? (
          <p className="text-ui font-medium">
            <span className={test.ok ? "text-sage" : "text-red"}>Last test restore: {test.ok ? "OK" : "Failed"}</span>
            <span className="tnum text-fg-2"> · {shortDay(test.at)}</span>
          </p>
        ) : (
          <p className="text-ui font-medium">Not tested yet</p>
        )}
        <Tooltip content={test?.message ?? "Once a week, when the sending Mac is idle and plugged in"} className="flex min-w-0">
          <p className="truncate text-meta text-fg-2">{test ? test.message : "Once a week the newest backup is restored into a scratch folder on its drive and compared, when the sending Mac is idle and plugged in."}</p>
        </Tooltip>
      </div>
      <Button variant="secondary" size="sm" disabled={!hasBackup} pending={busy} onClick={onTest}>
        Test restore now
      </Button>
    </div>
  );
}

function BackupSettings({ initial }: { initial: { keep: number; nightly: boolean } }) {
  const [keep, setKeep] = useState<number | null>(initial.keep);
  const [nightly, setNightly] = useState(initial.nightly);
  const save = (field: "keep" | "nightly") => async (v: number | boolean | null) => {
    try {
      await dataRpc("climbos_data_backup_settings", { [field]: v });
      return { ok: true as const };
    } catch (e) {
      return { error: err(e) };
    }
  };
  const keepAuto = useAutosave<number | null>({ initial: initial.keep, save: save("keep"), validate: (n) => (n === null || n < 1 || n > 100 ? "Keep between 1 and 100." : null) });
  const nightlyAuto = useAutosave<boolean>({ initial: initial.nightly, delay: 0, save: save("nightly") });
  return (
    <div className="grid gap-4 rounded-card border border-line p-4 md:grid-cols-2">
      <AutoFieldFrame label="Nightly snapshot" state={nightlyAuto.state} onRetry={() => void nightlyAuto.retry()}>
        <Switch
          checked={nightly}
          onCheckedChange={(c) => {
            setNightly(c);
            nightlyAuto.change(c);
            void nightlyAuto.flush();
          }}
          label="Every night after 2:00 on the sending Mac"
        />
      </AutoFieldFrame>
      <AutoFieldFrame label="Snapshots to keep" hint="Older ones are removed after each new snapshot." state={keepAuto.state} onRetry={() => void keepAuto.retry()}>
        <NumberInput
          value={keep}
          min={1}
          max={100}
          onValueChange={(n) => {
            setKeep(n);
            keepAuto.change(n);
          }}
          aria-label="Snapshots to keep"
        />
      </AutoFieldFrame>
    </div>
  );
}

function SnapshotRow({
  b,
  owner,
  busy,
  onRestore,
  rollingBack,
  onRollback,
}: {
  b: Backup;
  owner: boolean;
  busy: boolean;
  onRestore: (datasetId: string | null) => void;
  rollingBack: boolean;
  onRollback: () => void;
}) {
  const [ds, setDs] = useState("");
  const whole = b.format === 2;
  return (
    <li className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1 basis-72">
        <p className="flex items-center gap-2 text-ui font-medium">
          {when(b.created_at)}
          <Pill>{b.kind === "nightly" ? "Nightly" : "On demand"}</Pill>
          <Tooltip content={b.location?.root ?? "This Mac"} className="inline-flex">
            <span className="text-meta font-normal text-fg-2">{b.location?.kind === "drive" ? "Working space drive" : "This Mac"}</span>
          </Tooltip>
        </p>
        <p className="tnum text-meta text-fg-2">
          {num(b.directory.totals.people)} people · {b.datasets.length} dataset{b.datasets.length === 1 ? "" : "s"} ·{" "}
          {whole ? `${bytes(b.bytes)} · ${bytes(b.own_bytes)} new` : `${bytes(b.own_bytes)} of its own · older backup, source rows only`}
        </p>
        {b.datasets.length ? (
          <p className="truncate text-meta text-fg-2">{b.datasets.map((d) => (veryLarge(d) ? `${d.name} (very large)` : d.name)).join(", ")}</p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {b.datasets.length ? (
          <>
            <Select
              aria-label="Dataset to restore"
              className="w-52"
              placeholder="One dataset…"
              options={b.datasets.map((d) =>
                veryLarge(d)
                  ? { value: d.id, label: d.name, description: whole ? "Very large: comes back with Restore all" : "Very large: not in this older backup", disabled: true }
                  : { value: d.id, label: d.name, description: `${num(d.people)} people` },
              )}
              value={ds}
              onValueChange={setDs}
            />
            <Button variant="secondary" size="sm" disabled={!ds} pending={busy && !!ds} onClick={() => onRestore(ds)}>
              Restore dataset
            </Button>
          </>
        ) : null}
        {/* Replacing the whole directory is for the Owner. */}
        {owner ? (
          <Button variant="danger" size="sm" pending={busy && !ds} onClick={() => onRestore(null)}>
            Restore all…
          </Button>
        ) : null}
        {/* The whole database back to this backup: the Owner only (checked again in Rust). Backups from before 1.5
            hold no copy of the database. */}
        {owner && (b.format ?? 1) === 2 ? (
          <Tooltip content="The whole database back to this backup: leads, outreach, settings and jobs" className="inline-flex">
            <Button variant="danger" size="sm" disabled={rollingBack} onClick={onRollback}>
              Put everything back to this backup…
            </Button>
          </Tooltip>
        ) : null}
      </div>
    </li>
  );
}

function ExportForm({ data, start, busy }: { data: Backups; start: (name: string, args?: Record<string, unknown>, tag?: string) => Promise<unknown>; busy: string | null }) {
  const [dataset, setDataset] = useState("all");
  const [country, setCountry] = useState("all");
  const [hasEmail, setHasEmail] = useState(true);
  const [verified, setVerified] = useState(false);
  const [format, setFormat] = useState("csv");
  const [name, setName] = useState("People");
  const [saving, setSaving] = useState<string | null>(null);
  return (
    <Section title="Exports" description="Filtered people as CSV or Parquet, logged. Blocked, erased and suppressed people are left out.">
      <div className="grid gap-4 rounded-card border border-line p-4 md:grid-cols-2">
        <Field label="Dataset">
          <Select aria-label="Dataset" options={[{ value: "all", label: "All datasets" }, ...data.datasets.map((d) => ({ value: d.id, label: d.name }))]} value={dataset} onValueChange={setDataset} />
        </Field>
        <Field label="Country">
          <Select aria-label="Country" options={[{ value: "all", label: "Any country" }, ...data.countries.map((c) => ({ value: c.country, label: c.country, description: `${num(c.n)} people` }))]} value={country} onValueChange={setCountry} />
        </Field>
        <div className="flex flex-col gap-2">
          <Switch checked={hasEmail} onCheckedChange={setHasEmail} label="Only people with an email" />
          <Switch checked={verified} onCheckedChange={setVerified} label="Only verified emails" />
        </div>
        <div className="flex flex-col gap-3">
          <Field label="File name">
            <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          </Field>
          <Segmented aria-label="Format" options={[{ value: "csv", label: "CSV" }, { value: "parquet", label: "Parquet" }]} value={format} onValueChange={setFormat} />
        </div>
        <div className="md:col-span-2">
          <Button
            variant="secondary"
            pending={busy === "climbos_data_export"}
            onClick={() =>
              void start("climbos_data_export", {
                name,
                format,
                filters: {
                  dataset_id: dataset === "all" ? null : dataset,
                  countries: country === "all" ? [] : [country],
                  has_email: hasEmail ? true : undefined,
                  email_status: verified ? ["valid"] : undefined,
                },
              })
            }
          >
            Export
          </Button>
        </div>
      </div>
      {data.exports.length ? (
        <ul className="divide-y divide-line rounded-card border border-line">
          {data.exports.map((x) => (
            <li key={x.file} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-ui">{x.file}</p>
                <p className="tnum text-meta text-fg-2">
                  {when(x.created_at)} · {bytes(x.bytes)}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                pending={saving === x.file}
                onClick={async () => {
                  setSaving(x.file);
                  try {
                    const r = await dataRpc<{ path: string }>("climbos_data_save_file", { kind: "export", file: x.file });
                    toast("Saved to Downloads", { description: r.path, tone: "success" });
                  } catch (e) {
                    toast("Couldn't save it", { description: err(e), tone: "error" });
                  } finally {
                    setSaving(null);
                  }
                }}
              >
                Save to Downloads
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </Section>
  );
}
