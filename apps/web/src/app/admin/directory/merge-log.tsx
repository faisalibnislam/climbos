"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useCallback, useEffect, useState } from "react";
import { IconHistory, IconUndo } from "@/components/icons";
import { PendingProgress } from "@/components/progress";
import { Button, Card, ErrorText } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { buttonClass } from "@/components/ui/styles";
import { formatDate } from "@/lib/format";
import { UNDO_DAYS } from "@/lib/merge-log";
import { useSlow } from "@/lib/use-slow";
import { localRpc } from "./local-file";
import { LiveDirectoryJob } from "./live-job";

// The Mac app only: Admin › Directory › Possible duplicates › Merge log. Every merge staff made, single or a bulk
// batch, newest first (climbos_directory_merge_log, engine unmerge.ts), with Undo for 30 days
// (climbos_directory_unmerge): a dry run first, then climbOS's own dialog saying what comes back; a few hundred
// merges are undone in the request, more as a Directory job with its live bar. Platform owners and admins.

type Side = { key: string; name: string | null };
export type DirectoryLogEntry = {
  id: string;
  kind: "single" | "bulk";
  record_type: "person" | "company" | "mixed";
  made_at: string;
  made_by: { id: string | null; name: string | null };
  pairs: number;
  records: number;
  undone_pairs: number;
  undone_at: string | null;
  undone_by: { id: string | null; name: string | null } | null;
  undo_until: string;
  can_undo: boolean;
  /** Why some or all of it can't be undone (people from a very large import whose source rows weren't kept). */
  undo_note?: string;
  examples: { record_type: string; a: Side; b: Side }[];
};
type Log = { total: number; days: number; entries: DirectoryLogEntry[] };
export type UndoPreview = {
  entry: string;
  count: number;
  people: number;
  companies: number;
  records: number;
  groups: number;
  inline: boolean;
  examples: { record_type: string; a: Side; b: Side }[];
  /** Merges that stay as they are (people from a very large import whose source rows weren't kept), with why. */
  not_kept?: number;
  not_kept_note?: string | null;
};
type UndoAnswer = { mode: "inline"; summary: string } | { mode: "job"; job_id: string; count: number };

const PAGE = 10;
const fmt = (n: number) => n.toLocaleString("en-GB");
const merges = (n: number) => `${fmt(n)} ${n === 1 ? "merge" : "merges"}`;
const UNDO_STAGES = ["Recording the undo", "Splitting records"];

/** "Jo Ray (jray@chain.com)": the record's name with its key, or the key alone. */
export const sideText = (s: Side) => {
  const key = s.key.replace(/^[eldn]:/, "");
  return s.name ? `${s.name} (${key})` : key;
};

export function DirectoryMergeLog({ version = 0, onUndone }: { version?: number; onUndone?: () => void }) {
  const [page, setPage] = useState(0);
  const [log, setLog] = useState<Log | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [ask, setAsk] = useState<{ entry: DirectoryLogEntry; preview: UndoPreview | null } | null>(null);
  const [running, setRunning] = useState<{ count: number; job?: string } | null>(null);
  const slow = useSlow(!!running && !running.job);

  const load = useCallback(
    () =>
      localRpc<Log>("climbos_directory_merge_log", { lim: PAGE, offset: page * PAGE })
        .then((r) => {
          setLog(r);
          setError(null);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "The merge log couldn't be loaded.")),
    [page],
  );
  useEffect(() => void load(), [load, version]);

  const open = async (entry: DirectoryLogEntry) => {
    setError(null);
    setAsk({ entry, preview: null });
    try {
      const preview = await localRpc<UndoPreview>("climbos_directory_unmerge", { entry: entry.id, dry_run: true });
      setAsk((a) => (a && a.entry.id === entry.id ? { entry, preview } : a));
    } catch (e) {
      setAsk(null);
      setError(e instanceof Error ? e.message : "That merge can't be undone.");
    }
  };

  const finish = (text: string | null) => {
    setRunning(null);
    setNote(text);
    void load();
    onUndone?.();
  };

  const run = async () => {
    if (!ask?.preview) return;
    const { entry, preview } = ask;
    setAsk(null);
    setNote(null);
    setRunning({ count: preview.count });
    try {
      const r = await localRpc<UndoAnswer>("climbos_directory_unmerge", { entry: entry.id });
      if (r.mode === "job") return setRunning({ count: r.count, job: r.job_id });
      finish(r.summary);
    } catch (e) {
      setRunning(null);
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  };

  const entries = log?.entries ?? [];
  return (
    <section className="flex flex-col gap-3" aria-labelledby="directory-merge-log">
      <div>
        <h2 id="directory-merge-log" className="flex items-center gap-1.5 text-section-title">
          <IconHistory aria-hidden="true" />
          Merge log{log?.total ? ` (${fmt(log.total)})` : ""}
        </h2>
        <p className="truncate text-meta text-fg-2">Merges made here, one at a time or in bulk. Undo splits them again for {UNDO_DAYS} days.</p>
      </div>
      <ErrorText>{error}</ErrorText>
      {note ? (
        <p className="text-meta text-fg-2" role="status">
          {note}
        </p>
      ) : null}
      {running ? (
        <Card className="p-4">
          {running.job ? (
            <LiveDirectoryJob
              id={running.job}
              title={`Undoing ${merges(running.count)}`}
              initial={{ stage: "Waiting to start" }}
              stages={UNDO_STAGES}
              onEnd={(row) => {
                if (row?.status === "failed") setError(row.error ?? "The job failed.");
                finish(row?.status === "failed" ? null : typeof row?.progress?.detail === "string" ? row.progress.detail : "Done.");
              }}
            />
          ) : slow ? (
            <PendingProgress pending title={`Undoing ${merges(running.count)}`} stages={UNDO_STAGES} expectedMs={1500 + running.count * 6} />
          ) : (
            <p className="text-meta text-fg-2">Undoing {merges(running.count)}…</p>
          )}
        </Card>
      ) : null}
      <Card className="overflow-hidden">
        {log === null ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">{error ? "The merge log couldn't be loaded." : "Loading…"}</p>
        ) : !entries.length ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">No merges yet. Merges you make above show here.</p>
        ) : (
          <ul>
            {entries.map((e) => (
              <li key={e.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
                <div className="min-w-0 flex-1 basis-72">
                  <p className="truncate text-ui">
                    {e.kind === "bulk"
                      ? `${fmt(e.pairs)} ${e.pairs === 1 ? "pair" : "pairs"} merged in bulk: ${fmt(e.records)} records`
                      : e.examples[0]
                        ? `${sideText(e.examples[0].b)} into ${sideText(e.examples[0].a)}`
                        : "One merge"}
                  </p>
                  {e.kind === "bulk" && e.examples[0] ? (
                    <p className="truncate text-meta text-fg-2">
                      For example {sideText(e.examples[0].b)} into {sideText(e.examples[0].a)}
                    </p>
                  ) : null}
                  <p className="truncate text-meta text-fg-2">
                    {[
                      `${e.made_by.name ?? "Staff"} · ${formatDate(e.made_at)}`,
                      e.undone_pairs
                        ? `${e.undone_pairs < e.pairs ? `${fmt(e.undone_pairs)} undone` : "Undone"} by ${e.undone_by?.name ?? "staff"}${e.undone_at ? ` on ${formatDate(e.undone_at)}` : ""}`
                        : e.can_undo
                          ? `Undo until ${formatDate(e.undo_until)}`
                          : `Undo ended ${formatDate(e.undo_until)}`,
                    ].join(" · ")}
                  </p>
                  {e.undo_note ? <p className="text-meta text-fg-2">{e.undo_note}</p> : null}
                </div>
                {e.can_undo ? (
                  <Button size="sm" variant="secondary" disabled={!!running || ask !== null} onClick={() => void open(e)}>
                    <IconUndo aria-hidden="true" />
                    Undo
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {log && log.total > PAGE ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-meta text-fg-2">
            <span className="tnum">
              {fmt(page * PAGE + 1)}–{fmt(page * PAGE + entries.length)} of {fmt(log.total)}
            </span>
            <span className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                Previous
              </Button>
              <Button size="sm" variant="secondary" disabled={(page + 1) * PAGE >= log.total} onClick={() => setPage((p) => p + 1)}>
                Next
              </Button>
            </span>
          </div>
        ) : null}
      </Card>
      <UndoConfirm open={!!ask} entry={ask?.entry ?? null} preview={ask?.preview ?? null} onConfirm={() => void run()} onCancel={() => setAsk(null)} />
    </section>
  );
}

/** climbOS's own confirmation: what comes back, a few examples, and what stays as it is. */
export function UndoConfirm({ open, entry, preview, onConfirm, onCancel }: { open: boolean; entry: DirectoryLogEntry | null; preview: UndoPreview | null; onConfirm: () => void; onCancel: () => void }) {
  const count = preview?.count ?? 0;
  return (
    <AlertDialog.Root open={open} onOpenChange={(o) => (o ? null : onCancel())}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={`${dialogPopupClass} max-w-[520px]`}>
          <AlertDialog.Title className="text-title font-semibold leading-snug">
            {preview ? `Undo ${count === 1 ? "this merge" : merges(count)}?` : entry?.kind === "bulk" ? "Undo this bulk merge?" : "Undo this merge?"}
          </AlertDialog.Title>
          {!preview ? (
            <div className="mt-3">
              <PendingProgress pending stages={["Checking what comes back"]} expectedMs={1200} />
            </div>
          ) : (
            <div className="mt-1.5 flex flex-col gap-3 text-ui leading-relaxed text-fg-2">
              <AlertDialog.Description>
                {count === 1
                  ? "The two records come back apart, each as it would be without the merge."
                  : `${fmt(preview.groups)} merged ${preview.groups === 1 ? "record splits" : "records split"} back into ${fmt(preview.records)}${preview.companies ? ` (${fmt(preview.people)} people merges, ${fmt(preview.companies)} company merges)` : ""}.`}
              </AlertDialog.Description>
              {preview.not_kept_note ? <p className="text-ui text-red">{preview.not_kept_note}</p> : null}
              <ul className="flex flex-col gap-2" aria-label="Examples">
                {preview.examples.map((x) => (
                  <li key={`${x.a.key}|${x.b.key}`} className="rounded-control border border-line px-3 py-2">
                    <p className="truncate text-meta text-fg">{sideText(x.a)}</p>
                    <p className="truncate text-meta text-fg">{sideText(x.b)}</p>
                  </li>
                ))}
                {count > preview.examples.length ? <li className="text-meta">and {merges(count - preview.examples.length)} more</li> : null}
              </ul>
              <ul className="flex list-disc flex-col gap-1 pl-4">
                <li>Each record is rebuilt from its own source rows, with its emails, phones and sources; its company and searches follow.</li>
                <li>Linked workspace contacts go back to the record they were added from.</li>
                <li>The pairs go back to Possible duplicates, and aren&apos;t merged automatically again.</li>
                <li>Edits made since the merge stay, on the record they belong to. Rows imported since that matched the merged record stay with the kept one.</li>
              </ul>
              {!preview.inline ? <p>It runs in the background with a progress bar; you can leave this page.</p> : null}
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>Cancel</AlertDialog.Close>
            <button type="button" disabled={!preview || count === 0} className={buttonClass("primary")} onClick={onConfirm}>
              {preview && count > 1 ? `Undo ${merges(count)}` : "Undo merge"}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
