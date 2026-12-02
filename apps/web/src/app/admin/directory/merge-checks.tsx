"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { useCallback, useEffect, useState } from "react";
import { IconUndo } from "@/components/icons";
import { PendingProgress } from "@/components/progress";
import { Button, Card, Checkbox, ErrorText } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { buttonClass } from "@/components/ui/styles";
import { formatDate } from "@/lib/format";
import { useSlow } from "@/lib/use-slow";
import { localRpc } from "./local-file";
import { LiveDirectoryJob } from "./live-job";
import { sideText } from "./merge-log";

// The Mac app only: Admin › Directory › Duplicates › Merges to check. Automatic merges (95% alike and up) that the
// duplicate rules of 2026-12-03 wouldn't make, found once by the re-check job (engine recheck.rs). Each one is kept or
// undone by staff, one at a time or many at once; Undo goes through the merge undo (a few hundred in the request, more
// as a Directory job with its live bar). Nothing is undone on its own.

type Side = { key: string; name: string | null };
export type MergeCheck = {
  id: string;
  made_at: string;
  pct_then: number;
  pct_now: number;
  reasons: string[];
  why: string;
  a: Side;
  b: Side;
  can_undo: boolean;
  undo_note: string | null;
};
type Checks = { open: number; kept: number; undone: number; entries: MergeCheck[] };
type Decision = "keep" | "undo";
type Answer = { mode: "inline"; summary: string } | { mode: "job"; job_id: string; count: number };
/** Ticked entries, or every open one but some (`all`). */
type Pick = { all: false; ids: Set<string> } | { all: true; except: Set<string> };

const PAGE = 20;
const NONE: Pick = { all: false, ids: new Set() };
const fmt = (n: number) => n.toLocaleString("en-GB");
const merges = (n: number) => `${fmt(n)} ${n === 1 ? "merge" : "merges"}`;
const UNDO_STAGES = ["Recording the undo", "Splitting records"];

const picked = (p: Pick, id: string) => (p.all ? !p.except.has(id) : p.ids.has(id));
const pickCount = (p: Pick, open: number) => (p.all ? open - p.except.size : p.ids.size);
const toggle = (p: Pick, id: string, on: boolean): Pick => {
  const s = new Set(p.all ? p.except : p.ids);
  if (on !== p.all) s.add(id);
  else s.delete(id);
  return p.all ? { all: true, except: s } : { all: false, ids: s };
};
const body = (p: Pick, decision: Decision) => (p.all ? { decision, all: true, except: [...p.except] } : { decision, ids: [...p.ids] });

export function MergesToCheck({ version = 0, onChanged }: { version?: number; onChanged?: () => void }) {
  const [page, setPage] = useState(0);
  const [list, setList] = useState<Checks | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [pick, setPick] = useState<Pick>(NONE);
  const [ask, setAsk] = useState<{ decision: Decision; count: number; one?: MergeCheck } | null>(null);
  const [running, setRunning] = useState<{ decision: Decision; count: number; job?: string } | null>(null);
  const slow = useSlow(!!running && !running.job);

  const load = useCallback(
    () =>
      localRpc<Checks>("climbos_directory_merge_checks", { lim: PAGE, offset: page * PAGE })
        .then((r) => {
          setList(r);
          setError(null);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "Merges to check couldn't be loaded.")),
    [page],
  );
  useEffect(() => void load(), [load, version]);

  const finish = (text: string | null) => {
    setRunning(null);
    setPick(NONE);
    setNote(text);
    void load();
    onChanged?.();
  };

  const decide = async (decision: Decision, req: Record<string, unknown>, count: number) => {
    setAsk(null);
    setNote(null);
    setError(null);
    setRunning({ decision, count });
    try {
      const r = await localRpc<Answer>("climbos_directory_merge_check_decide", req);
      if (r.mode === "job") return setRunning({ decision, count: r.count, job: r.job_id });
      finish(r.summary);
    } catch (e) {
      setRunning(null);
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  };

  const open = list?.open ?? 0;
  if (!list || (open === 0 && !running && !note && !error)) return null;
  const rows = list.entries;
  const n = pickCount(pick, open);
  const pageAll = rows.length > 0 && rows.every((r) => picked(pick, r.id));
  const pageSome = rows.some((r) => picked(pick, r.id));
  const confirmRun = () => {
    if (!ask) return;
    if (ask.one) void decide(ask.decision, { decision: ask.decision, ids: [ask.one.id] }, 1);
    else void decide(ask.decision, body(pick, ask.decision), ask.count);
  };

  return (
    <section className="flex flex-col gap-3" aria-labelledby="directory-merge-checks">
      <div>
        <h2 id="directory-merge-checks" className="text-section-title">
          Merges to check{open ? ` (${fmt(open)})` : ""}
        </h2>
        <p className="truncate text-meta text-fg-2">Automatic merges the new duplicate rules wouldn&apos;t make. Keep each one or undo it.</p>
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
            <PendingProgress
              pending
              title={running.decision === "undo" ? `Undoing ${merges(running.count)}` : `Keeping ${merges(running.count)}`}
              stages={running.decision === "undo" ? UNDO_STAGES : ["Saving"]}
              expectedMs={running.decision === "undo" ? 1500 + running.count * 6 : 800}
            />
          ) : (
            <p className="text-meta text-fg-2">{running.decision === "undo" ? `Undoing ${merges(running.count)}…` : `Keeping ${merges(running.count)}…`}</p>
          )}
        </Card>
      ) : null}
      {open > 0 ? (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2 text-meta text-fg-2">
            <Checkbox
              label="Select all on this page"
              checked={pageAll}
              indeterminate={!pageAll && pageSome}
              onCheckedChange={(on) => setPick((p) => rows.reduce((acc, r) => toggle(acc, r.id, !pageAll && on), p))}
            />
            {open > rows.length ? (
              <Button size="sm" variant="ghost" onClick={() => setPick({ all: true, except: new Set() })}>
                Select all {merges(open)}
              </Button>
            ) : null}
          </div>
          <ul>
            {rows.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
                <Checkbox aria-label={`Select ${sideText(m.b)} into ${sideText(m.a)}`} checked={picked(pick, m.id)} onCheckedChange={(on) => setPick((p) => toggle(p, m.id, on))} />
                <div className="min-w-0 flex-1 basis-72">
                  <p className="truncate text-ui">
                    {sideText(m.b)} into {sideText(m.a)}
                  </p>
                  <p className="truncate text-meta text-fg-2">{m.why}</p>
                  <p className="truncate text-meta text-fg-2">
                    {[`Merged automatically at ${m.pct_then}% on ${formatDate(m.made_at)}`, m.reasons.length ? m.reasons.join(", ") : null, `${m.pct_now}% by the new rules`].filter(Boolean).join(" · ")}
                  </p>
                  {m.undo_note ? <p className="text-meta text-fg-2">{m.undo_note}</p> : null}
                </div>
                <Button size="sm" variant="secondary" disabled={!!running} onClick={() => void decide("keep", { decision: "keep", ids: [m.id] }, 1)}>
                  Keep
                </Button>
                {m.can_undo ? (
                  <Button size="sm" variant="secondary" disabled={!!running || ask !== null} onClick={() => setAsk({ decision: "undo", count: 1, one: m })}>
                    <IconUndo aria-hidden="true" />
                    Undo
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {open > PAGE ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-meta text-fg-2">
              <span className="tnum">
                {fmt(page * PAGE + 1)}–{fmt(page * PAGE + rows.length)} of {fmt(open)}
              </span>
              <span className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <Button size="sm" variant="secondary" disabled={(page + 1) * PAGE >= open} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </span>
            </div>
          ) : null}
        </Card>
      ) : null}
      {n > 0 && !running ? (
        <div role="region" aria-label="Selected merges" className="sticky bottom-4 z-10 flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface px-4 py-2.5 shadow-md">
          <span className="tnum mr-auto text-ui font-medium">{fmt(n)} selected</span>
          <Button size="sm" onClick={() => setAsk({ decision: "undo", count: n })}>
            Undo
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setAsk({ decision: "keep", count: n })}>
            Keep
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setPick(NONE)}>
            Clear
          </Button>
        </div>
      ) : null}
      <CheckConfirm ask={ask} onConfirm={confirmRun} onCancel={() => setAsk(null)} />
    </section>
  );
}

/** climbOS's own confirmation for Undo (one or many) and for keeping many. */
export function CheckConfirm({ ask, onConfirm, onCancel }: { ask: { decision: Decision; count: number; one?: MergeCheck } | null; onConfirm: () => void; onCancel: () => void }) {
  const undo = ask?.decision === "undo";
  const count = ask?.count ?? 0;
  return (
    <AlertDialog.Root open={!!ask} onOpenChange={(o) => (o ? null : onCancel())}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={`${dialogPopupClass} max-w-[520px]`}>
          <AlertDialog.Title className="text-title font-semibold leading-snug">
            {undo ? (count === 1 ? "Undo this automatic merge?" : `Undo ${merges(count)}?`) : `Keep ${merges(count)}?`}
          </AlertDialog.Title>
          <div className="mt-1.5 flex flex-col gap-3 text-ui leading-relaxed text-fg-2">
            {ask?.one ? (
              <AlertDialog.Description>
                {sideText(ask.one.b)} and {sideText(ask.one.a)} come back as two records.
              </AlertDialog.Description>
            ) : (
              <AlertDialog.Description>{undo ? `${fmt(count)} merged records split back into two each.` : "They leave this list and stay merged."}</AlertDialog.Description>
            )}
            {undo ? (
              <ul className="flex list-disc flex-col gap-1 pl-4">
                <li>Each record is rebuilt from its own source rows, with its emails, phones and sources; its company and searches follow.</li>
                <li>Linked workspace contacts go back to the record they were added from.</li>
                <li>The pairs aren&apos;t merged automatically again.</li>
                {count > 300 ? <li>It runs in the background with a progress bar; you can leave this page.</li> : null}
              </ul>
            ) : null}
          </div>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>Cancel</AlertDialog.Close>
            <button type="button" disabled={count === 0} className={buttonClass("primary")} onClick={onConfirm}>
              {undo ? (count === 1 ? "Undo merge" : `Undo ${merges(count)}`) : `Keep ${merges(count)}`}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
