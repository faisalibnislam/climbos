"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { AdminDataset, AdminDirectoryJob } from "@/lib/directory";
import { deleteDataset } from "@/app/admin-directory-actions";
import { Button, ButtonLink, DropdownMenu, EmptyState, MenuItem, MenuSeparator, Pill, useConfirm } from "@/components/ui";
import { Disclosure } from "@/components/ui/disclosure";
import { IconDatabase, IconEllipsis } from "@/components/icons";
import { day, when } from "../format";
import { DatasetName } from "./dataset-name";
import { bytesLabel, datasetDiskLines, DatasetSize, useDirectoryDisk } from "./disk";
import { EnrichDialog } from "./enrich-dialog";
import { localRpc } from "./local-file";
import { cleanupOf, splitNote } from "./jobs";
import { directoryTabHref } from "./tabs";

// Admin › Directory › Overview: the datasets as rows (status, counts, actions) under one card, with
// "Enrich the whole directory" in its header. Enrich and Delete open climbOS's own dialogs.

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
  const [enrich, setEnrich] = useState<{ id: string; name: string } | "all" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const { disk } = useDirectoryDisk();
  return (
    <section className="flex min-w-0 flex-col rounded-card border border-line bg-surface" aria-labelledby="directory-datasets">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-line px-4 py-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 id="directory-datasets" className="text-section-title">
            Datasets
          </h2>
          <p className="truncate text-meta tnum text-fg-2">
            {datasets.length === 1 ? "1 dataset" : `${fmt(datasets.length)} datasets`} · {disk ? bytesLabel(disk.total) : mb(totalBytes)} on disk
          </p>
        </div>
        {datasets.some((d) => d.status === "ready") ? (
          <Button size="sm" variant="secondary" onClick={() => setEnrich("all")}>
            Enrich the whole directory
          </Button>
        ) : null}
      </div>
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
            <DatasetRow key={d.id} d={d} jobs={jobs[d.id] ?? { deleting: false }} owner={owner} local={local} onEnrich={() => setEnrich({ id: d.id, name: d.name })} />
          ))}
        </ul>
      )}
      <EnrichDialog open={enrich !== null} onOpenChange={(o) => !o && setEnrich(null)} dataset={enrich === "all" ? null : enrich} onStarted={setNote} />
    </section>
  );
}

export function DatasetRow({ d, jobs, owner, local, onEnrich }: { d: AdminDataset; jobs: DatasetJobs; owner: boolean; local: boolean; onEnrich: () => void }) {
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

  const details = [
    d.source ? { label: "Source", value: d.source } : null,
    d.licence ? { label: "Licence or terms", value: d.licence } : null,
    cleanup ? { label: "Clean-up", value: cleanup } : null,
    !d.keep_blocked ? { label: "Region-blocked people", value: "Counted, not stored" } : null,
    d.imported_at ? { label: "Imported", value: when(d.imported_at) } : null,
    ...datasetDiskLines(size),
  ].filter((x): x is { label: string; value: string } => x !== null);

  return (
    // A right-click on the row opens its ⋯ menu (app-feel's row menus).
    <li className="flex flex-col gap-1 border-b border-line px-4 py-3 last:border-0" data-dataset={d.id} data-context-row="">
      <div className="flex items-start gap-3">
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
      {details.length ? (
        <Disclosure summary={<span>Details</span>} summaryClassName="w-fit text-meta font-medium text-fg-2 hover:text-fg" panelClassName="mt-1 rounded-chip bg-surface-2 px-3 py-2">
          <dl className="grid gap-x-4 gap-y-1 text-meta sm:grid-cols-[140px_minmax(0,1fr)]">
            {details.map((x) => (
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
