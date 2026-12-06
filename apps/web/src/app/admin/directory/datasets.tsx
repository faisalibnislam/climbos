"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import type { AdminDataset, AdminDirectoryJob } from "@/lib/directory";
import { deleteDataset } from "@/app/admin-directory-actions";
import { typedCount } from "@/lib/typed-count";
import { Button, ButtonLink, Checkbox, DropdownMenu, EmptyState, MenuItem, MenuSeparator, Pill, useConfirm } from "@/components/ui";
import { Disclosure } from "@/components/ui/disclosure";
import { IconDatabase, IconEllipsis } from "@/components/icons";
import { day, when } from "../format";
import { DatasetAsOf, asOfLabel } from "./dataset-as-of";
import { DatasetName } from "./dataset-name";
import { bytesLabel, datasetDiskLines, DatasetSize, useDirectoryDisk } from "./disk";
import { EnrichDialog } from "./enrich-dialog";
import { localRpc } from "./local-file";
import { cleanupOf, splitNote } from "./jobs";
import { directoryTabHref } from "./tabs";

// Admin › Directory › Overview: the datasets as rows (status, counts, actions) under one card, with
// "Enrich the whole directory" in its header. Enrich and Delete open climbOS's own dialogs. On the Mac the owner can
// also remove every failed import at once and tick several datasets to delete them together; ones with nothing in the
// directory go at once, the others are deleted in the background (engine: directory/remove-empty.ts).

const STATUS: Record<AdminDataset["status"], { label: string; tone: "neutral" | "info" | "good" | "bad" }> = {
  uploading: { label: "Waiting for its file", tone: "neutral" },
  importing: { label: "Importing", tone: "info" },
  ready: { label: "Imported", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
};

const fmt = (n: number | null | undefined) => Number(n ?? 0).toLocaleString("en-GB");
export const mb = (bytes: number | null | undefined) => (bytes ? `${(Number(bytes) / 1_000_000).toFixed(1)} MB` : "–");

/** What the row knows about the dataset's jobs. */
export type DatasetJobs = {
  /** Its import, while it runs. */
  importing?: AdminDirectoryJob;
  /** Its last finished import (clean-up counts, rejected rows). */
  imported?: AdminDirectoryJob;
  deleting: boolean;
};

export function DatasetsSection({
  datasets,
  jobs,
  owner,
  local,
  totalBytes,
}: {
  datasets: AdminDataset[];
  jobs: Record<string, DatasetJobs>;
  owner: boolean;
  local: boolean;
  totalBytes: number;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [enrich, setEnrich] = useState<{ id: string; name: string } | "all" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const { disk, reload } = useDirectoryDisk();
  const manage = owner && local;
  // Busy rows (importing, already deleting) can't be picked.
  const selectable = datasets.filter((d) => d.status !== "importing" && !jobs[d.id]?.deleting);
  const picked = selectable.filter((d) => selected.has(d.id));
  const failed = datasets.filter((d) => d.status === "failed" && !jobs[d.id]?.importing);
  const toggle = (id: string, on: boolean) =>
    setSelected((s) => {
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const after = async (message: string) => {
    setNote(message);
    setSelected(new Set());
    await reload(true).catch(() => {});
    router.refresh();
  };

  const removeFailed = async () => {
    const ok = await confirm({
      title: failed.length === 1 ? "Remove the failed import?" : `Remove ${fmt(failed.length)} failed imports?`,
      body: "Failed imports that added nothing to the directory go now, with their temporary files. The files you imported from stay where they are.",
      confirmLabel: "Remove",
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    setBusy(true);
    try {
      const r = await localRpc<{ removed: number }>("climbos_directory_remove_failed_imports");
      const kept = failed.length - r.removed;
      await after(
        `${r.removed === 1 ? "Removed 1 failed import." : `Removed ${fmt(r.removed)} failed imports.`}${kept > 0 ? ` ${fmt(kept)} had people in the directory; delete ${kept === 1 ? "it" : "them"} from ${kept === 1 ? "its" : "their"} menu.` : ""}`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "The failed imports couldn't be removed.");
    } finally {
      setBusy(false);
    }
  };

  const deletePicked = async () => {
    const ok = await confirm({
      title: picked.length === 1 ? `Delete ${picked[0]!.name}?` : `Delete ${fmt(picked.length)} datasets?`,
      body: "Ones with nothing in the directory go now. The others are deleted in the background: people found only in them are removed. This can't be undone.",
      confirmLabel: picked.length === 1 ? "Delete dataset" : "Delete datasets",
      destructive: true,
      // Several at once can't be undone: the count is typed first.
      typeToConfirm: typedCount(picked.length, { allMatching: false, undoable: false }),
    });
    if (!ok) return;
    setError(null);
    setBusy(true);
    try {
      const r = await localRpc<{ removed: number; queued: number; skipped: { id: string; why: string }[] }>("climbos_directory_delete_datasets", { ids: picked.map((d) => d.id) });
      const parts = [
        r.removed ? `${fmt(r.removed)} deleted` : null,
        r.queued ? `${fmt(r.queued)} deleting in the background (progress under Recent jobs)` : null,
        r.skipped.length ? `${fmt(r.skipped.length)} not deleted: ${r.skipped[0]!.why}` : null,
      ].filter(Boolean);
      await after(`${parts.join(" · ")}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The datasets couldn't be deleted.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="flex min-w-0 flex-col rounded-card border border-line bg-surface" aria-labelledby="directory-datasets">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <div className="flex min-w-0 items-start gap-3">
          {manage && selectable.length > 1 ? (
            <Checkbox
              className="mt-1"
              aria-label="Select all datasets"
              checked={picked.length > 0 && picked.length === selectable.length}
              indeterminate={picked.length > 0 && picked.length < selectable.length}
              onCheckedChange={(on) => setSelected(on ? new Set(selectable.map((d) => d.id)) : new Set())}
            />
          ) : null}
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 id="directory-datasets" className="text-section-title">
              Datasets
            </h2>
            <p className="truncate text-meta tnum text-fg-2">
              {datasets.length === 1 ? "1 dataset" : `${fmt(datasets.length)} datasets`} · {disk ? bytesLabel(disk.total) : mb(totalBytes)} on disk
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {manage && failed.length ? (
            <Button size="sm" variant="secondary" onClick={() => void removeFailed()} disabled={busy}>
              Remove failed imports ({fmt(failed.length)})
            </Button>
          ) : null}
          {datasets.some((d) => d.status === "ready") ? (
            <Button size="sm" variant="secondary" onClick={() => setEnrich("all")}>
              Enrich the whole directory
            </Button>
          ) : null}
        </div>
      </div>
      {error ? (
        <p role="alert" className="border-b border-line px-4 py-2 text-meta text-red">
          {error}
        </p>
      ) : null}
      {note ? (
        <p role="status" className="border-b border-line px-4 py-2 text-meta text-sage">
          {note}
        </p>
      ) : null}
      {datasets.length === 0 ? (
        <EmptyState
          icon={<IconDatabase />}
          title="No datasets yet"
          body="Import a file of people. Each import is one dataset."
          action={<ButtonLink href={directoryTabHref("import")}>Import dataset</ButtonLink>}
        />
      ) : (
        <ul>
          {datasets.map((d) => (
            <DatasetRow
              key={d.id}
              d={d}
              jobs={jobs[d.id] ?? { deleting: false }}
              owner={owner}
              local={local}
              onEnrich={() => setEnrich({ id: d.id, name: d.name })}
              selected={manage && selectable.includes(d) ? selected.has(d.id) : undefined}
              onSelect={(on) => toggle(d.id, on)}
            />
          ))}
        </ul>
      )}
      {manage && picked.length ? (
        <div role="region" aria-label="Selected datasets" className="sticky bottom-4 z-10 mx-4 mb-4 flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface px-4 py-2.5 shadow-md">
          <span className="tnum mr-auto text-ui font-medium">{fmt(picked.length)} selected</span>
          <Button size="sm" variant="danger" onClick={() => void deletePicked()} disabled={busy}>
            Delete…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      ) : null}
      <EnrichDialog open={enrich !== null} onOpenChange={(o) => !o && setEnrich(null)} dataset={enrich === "all" ? null : enrich} onStarted={setNote} />
    </section>
  );
}

export function DatasetRow({
  d,
  jobs,
  owner,
  local,
  onEnrich,
  selected,
  onSelect,
}: {
  d: AdminDataset;
  jobs: DatasetJobs;
  owner: boolean;
  local: boolean;
  onEnrich: () => void;
  /** Ticked for a bulk delete (undefined: no checkbox on this row). */
  selected?: boolean;
  onSelect?: (on: boolean) => void;
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const s = STATUS[d.status];
  const job = jobs.importing;
  const pct = job && d.file_bytes ? Math.min(99, Math.round(((Number(job.progress.bytes_read) || 0) / Number(d.file_bytes)) * 100)) : null;
  const cleanup = local ? cleanupOf(jobs.imported) : "";
  const { disk, reload } = useDirectoryDisk();
  const size = disk?.datasets.find((x) => x.id === d.id);
  // The rejected rows file, until it's removed (the measurement knows whether it's still there).
  const noted = local ? splitNote(jobs.imported?.progress.note).rejects : null;
  const rejects = noted && (!size || size.rejects > 0) ? noted : null;
  const canEnrich = d.status === "ready" && !jobs.deleting;
  const canDelete = owner && !jobs.deleting;

  const remove = async () => {
    const ok = await confirm({
      title: `Delete ${d.name}?`,
      body: "People found only in this dataset are removed from the directory. This can't be undone.",
      confirmLabel: "Delete dataset",
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    const fd = new FormData();
    fd.set("id", d.id);
    const r = await deleteDataset(undefined, fd);
    if (r?.error) return setError(r.error);
    setNote(r?.ok ?? "Deleted.");
    router.refresh();
  };

  const removeRejects = async () => {
    const ok = await confirm({
      title: `Remove the rejected rows file of ${d.name}?`,
      body: `It lists the ${rejects ?? ""} rows the import couldn't use and why${size?.rejects ? ` (${bytesLabel(size.rejects)})` : ""}. The dataset's people stay. It can't be brought back without importing again.`,
      confirmLabel: "Remove file",
      destructive: true,
    });
    if (!ok) return;
    setError(null);
    try {
      const r = await localRpc<{ removed: boolean; bytes: number }>("climbos_directory_remove_rejects", { dataset_id: d.id });
      setNote(r.removed ? `Removed the rejected rows file (${bytesLabel(r.bytes)}).` : "The rejected rows file was already gone.");
      await reload(true);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "The file couldn't be removed.");
    }
  };

  const reveal = async () => {
    setError(null);
    try {
      if (jobs.imported) await localRpc("climbos_directory_reveal_rejects", { job_id: jobs.imported.id });
    } catch (e) {
      setError(e instanceof Error ? e.message : "The file couldn't be shown.");
    }
  };

  const details: ({ label: string; value: ReactNode } | null)[] = [
    d.source ? { label: "Source", value: d.source } : null,
    d.licence ? { label: "Licence or terms", value: d.licence } : null,
    cleanup ? { label: "Clean-up", value: cleanup } : null,
    !d.keep_blocked ? { label: "Region-blocked people", value: "Counted, not stored" } : null,
    d.imported_at ? { label: "Imported", value: when(d.imported_at) } : null,
    d.status === "ready" ? { label: "Data as of", value: <DatasetAsOf id={d.id} value={d.data_as_of} editable={local} /> } : null,
    ...datasetDiskLines(size),
  ];
  const shown = details.filter((x): x is { label: string; value: ReactNode } => x !== null);

  return (
    // A right-click on the row opens its ⋯ menu (app-feel's row menus).
    <li className="flex flex-col gap-1 border-b border-line px-4 py-3 last:border-0" data-dataset={d.id} data-context-row="">
      <div className="flex items-start gap-3">
        {selected !== undefined ? <Checkbox className="mt-1" aria-label={`Select ${d.name}`} checked={selected} onCheckedChange={(on) => onSelect?.(on)} /> : null}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="flex min-w-0 items-center gap-2 text-ui">
            <DatasetName id={d.id} name={d.name} editable={local} editing={renaming} onEditingChange={setRenaming} />
            <Pill tone={s.tone}>
              {s.label}
              {pct !== null && d.status === "importing" ? <span className="tnum">, {pct}%</span> : null}
            </Pill>
            {jobs.deleting ? <Pill tone="info">Deleting</Pill> : null}
            {/* A very large file's import may skip keeping its source rows (fix/import-disk-space): a quiet tag. */}
            {d.sourceRowsKept === false || d.source_rows_kept === false ? <Pill>Source rows not kept (very large file)</Pill> : null}
          </p>
          <p className="truncate text-meta tnum text-fg-2">
            {fmt(d.rows_read)} rows · {fmt(d.rows_imported)} new · {fmt(d.rows_merged)} merged · {fmt(d.rows_blocked)} region-blocked · {fmt(d.rows_invalid)} invalid
            {d.rows_suppressed ? ` · ${fmt(d.rows_suppressed)} suppressed` : ""}
          </p>
          <p className="truncate text-meta tnum text-fg-2">
            from {d.filename ?? "CSV"} · {mb(d.file_bytes)} · added {day(d.created_at)}
            {d.data_as_of ? ` · data from ${asOfLabel(d.data_as_of)}` : ""}
            {d.created_by_email ? ` by ${d.created_by_email}` : ""}
            <DatasetSize id={d.id} />
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canEnrich ? (
            <Button size="sm" variant="secondary" onClick={onEnrich} className="max-sm:hidden">
              Enrich
            </Button>
          ) : null}
          <DatasetMenu name={d.name} onRename={local ? () => setRenaming(true) : undefined} onEnrich={canEnrich ? onEnrich : undefined} onShowRejects={rejects ? () => void reveal() : undefined} onRemoveRejects={rejects ? () => void removeRejects() : undefined} rejects={rejects} onDelete={canDelete ? () => void remove() : undefined} />
        </div>
      </div>
      {d.error ? <p className="text-meta text-red">{d.error}</p> : null}
      {error ? (
        <p role="alert" className="text-meta text-red">
          {error}
        </p>
      ) : null}
      {note ? (
        <p role="status" className="text-meta text-sage">
          {note}
        </p>
      ) : null}
      {shown.length ? (
        <Disclosure summary={<span>Details</span>} summaryClassName="w-fit text-meta font-medium text-fg-2 hover:text-fg" panelClassName="mt-1 rounded-chip bg-surface-2 px-3 py-2">
          <dl className="grid gap-x-4 gap-y-1 text-meta sm:grid-cols-[140px_minmax(0,1fr)]">
            {shown.map((x) => (
              <div key={x.label} className="contents">
                <dt className="text-fg-2">{x.label}</dt>
                <dd className="whitespace-pre-line text-fg [overflow-wrap:anywhere]">{x.value}</dd>
              </div>
            ))}
          </dl>
          {size ? <p className="mt-2 text-meta text-fg-2">People in several datasets are counted in each dataset&apos;s share, split evenly between them.</p> : null}
        </Disclosure>
      ) : null}
    </li>
  );
}

/**
 * A dataset's actions: Rename, Enrich, Show rejected rows, Remove rejected rows file, Delete. The items are their own component so a
 * right-click menu on the row can show the same ones.
 */
export function DatasetMenuItems({
  onRename,
  onEnrich,
  onShowRejects,
  onRemoveRejects,
  rejects,
  onDelete,
}: {
  onRename?: () => void;
  onEnrich?: () => void;
  onShowRejects?: () => void;
  onRemoveRejects?: () => void;
  rejects?: string | null;
  onDelete?: () => void;
}) {
  return (
    <>
      {onRename ? <MenuItem onClick={onRename}>Rename</MenuItem> : null}
      <MenuItem onClick={onEnrich} disabled={!onEnrich}>
        Enrich…
      </MenuItem>
      {onShowRejects ? <MenuItem onClick={onShowRejects}>Show {rejects ? `${rejects} ` : ""}rejected rows</MenuItem> : null}
      {onRemoveRejects ? <MenuItem onClick={onRemoveRejects}>Remove rejected rows file…</MenuItem> : null}
      {onDelete ? (
        <>
          <MenuSeparator />
          <MenuItem tone="danger" onClick={onDelete}>
            Delete…
          </MenuItem>
        </>
      ) : null}
    </>
  );
}

export function DatasetMenu({ name, ...items }: { name: string } & Parameters<typeof DatasetMenuItems>[0]) {
  return (
    <DropdownMenu
      align="end"
      contextMenu="row"
      trigger={
        <button type="button" aria-label={`More actions for ${name}`} className="grid size-7 shrink-0 place-items-center rounded-control text-fg-2 hover:bg-hover hover:text-fg">
          <IconEllipsis aria-hidden="true" />
        </button>
      }
    >
      <DatasetMenuItems {...items} />
    </DropdownMenu>
  );
}
