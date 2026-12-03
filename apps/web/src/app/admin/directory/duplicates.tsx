"use client";

import { AlertDialog } from "@base-ui/react/alert-dialog";
import { CopyValue } from "@/components/ui/copy-value";
import { useCallback, useEffect, useId, useState } from "react";
import { Button, Card, Checkbox, ErrorText, NumberInput, Pill, Select } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass, TypedCountField } from "@/components/ui/confirm-dialog";
import { typedCount, typedMatches } from "@/lib/typed-count";
import { buttonClass } from "@/components/ui/styles";
import { PendingProgress } from "@/components/progress";
import { UNDO_NOTE } from "@/lib/merge-log";
import { localRpc } from "./local-file";
import { LiveDirectoryJob } from "./live-job";
import { MergesToCheck } from "./merge-checks";
import { DirectoryMergeLog } from "./merge-log";
import {
  BANDS,
  bandCount,
  countIn,
  EMPTY,
  isSelected,
  NO_FILTER,
  pageState,
  queryFilter,
  requestBody,
  selectAll,
  setPage,
  setRow,
  size,
  thresholdFilter,
  type BandId,
  type Selection,
  type ViewFilter,
} from "./duplicates-selection";

// The Mac app only (NEXT_PUBLIC_CLIMBOS_LOCAL): Admin › Directory › Possible duplicates, the people and companies
// that look like the same one but weren't merged automatically (apps/mac/src/engine/directory/rpc.ts). Each pair
// has its own Merge / Not the same; tick pairs (or select a whole filter across pages) to decide many at once
// (climbos_directory_bulk_decide, engine bulk.ts). A few hundred run in the request; more run as a Directory job
// with its bar here. Every merge goes in the merge log below, with Undo for 30 days (merge-log.tsx). Automatic merges the
// duplicate rules of 2026-12-03 wouldn't make are listed under Merges to check (merge-checks.tsx), to keep or undo.

export const PAGE = 50;

type Side = Record<string, string | number | null> | null;
/** What local AI said about a pair: its verdict (same / different / not sure) with a one-line reason. */
type Assist = { reason: string | null; explanation: string | null; not_sure: boolean; verdict?: "same" | "different" | "not_sure" | null } | null;
export type Candidate = { id: string; record_type: "person" | "company"; score: number; pct: number; reasons: string[]; a: Side; b: Side; assist?: Assist };
type List = { total: number; matching: number; pcts: { pct: number; n: number }[]; reasons: { reason: string; n: number }[]; candidates: Candidate[] };
export type Preview = { count: number; people: number; companies: number; records: number; groups: number; inline: boolean; examples: Candidate[] };
type Decision = "merge" | "separate";
type BulkAnswer = { mode: "inline"; summary: string } | { mode: "job"; job_id: string; count: number };

const fmt = (n: number) => n.toLocaleString("en-GB");
const pairs = (n: number) => `${fmt(n)} ${n === 1 ? "pair" : "pairs"}`;
const pctOf = (c: Candidate) => c.pct ?? Math.round(c.score * 100);
const BULK_STAGES = ["Checking pairs", "Recording decisions", "Merging records"];

export const line = (r: Side, type: Candidate["record_type"]) => {
  if (!r) return "No longer in the directory";
  const parts =
    type === "person"
      ? [r.full_name, r.title, r.company_name ?? r.company_domain, [r.city, r.state, r.country].filter(Boolean).join(", "), r.email, r.phone]
      : [r.name, r.domain, [r.city, r.state, r.country].filter(Boolean).join(", "), r.people !== null && r.people !== undefined ? `${r.people} people` : null];
  return parts.filter((x) => x !== null && x !== undefined && x !== "").join(" · ");
};

const VERDICT = { same: "the same person", different: "different people", not_sure: "not sure" } as const;

/** Local AI's word on a pair, in one line (or nothing): its verdict and reason. */
export const assistLine = (a: Assist | undefined) => {
  if (!a) return null;
  const text = a.explanation ?? a.reason;
  const verdict = a.verdict ? VERDICT[a.verdict] : a.not_sure ? VERDICT.not_sure : null;
  if (verdict) return `Local AI: ${verdict}${text ? ` · ${text}` : ""}`;
  return text ? `Local AI: ${text}` : null;
};

/** One side's line with Copy, and ↗ to open its website when it has a domain (Admin › Directory). */
function SideLine({ side, type }: { side: Side; type: Candidate["record_type"] }) {
  const text = line(side, type);
  const raw = side ? (type === "person" ? side.company_domain : side.domain) : null;
  const domain = typeof raw === "string" ? raw : null;
  return (
    <CopyValue value={side ? text : null} label="record" open={domain}>
      <span className="min-w-0 truncate">{text}</span>
    </CopyValue>
  );
}

export function PossibleDuplicates() {
  const [view, setView] = useState<ViewFilter>(NO_FILTER);
  const [page, setPageNo] = useState(0);
  const [list, setList] = useState<List | null>(null);
  // The page and filters the list shown was loaded for: while they differ from the current ones, it's loading.
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>(EMPTY);
  const [threshold, setThreshold] = useState<number | null>(90);
  const [confirm, setConfirm] = useState<{ decision: Decision; preview: Preview | null } | null>(null);
  const [running, setRunning] = useState<{ decision: Decision; count: number; job?: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  // Bumped after every merge, so the merge log below shows it.
  const [logVersion, setLogVersion] = useState(0);
  const key = JSON.stringify([page, view]);
  const loading = loadedFor !== key;

  const load = useCallback(
    () =>
      localRpc<List>("climbos_directory_candidates", { lim: PAGE, offset: page * PAGE, ...queryFilter(view) })
        .then((r) => {
          setList(r);
          setError(null);
        })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "The list couldn't be loaded."))
        .finally(() => setLoadedFor(JSON.stringify([page, view]))),
    [page, view],
  );
  useEffect(() => void load(), [load]);

  const changeView = (v: Partial<ViewFilter>) => {
    setView((x) => ({ ...x, ...v }));
    setPageNo(0);
    // A filter selection is that filter: a different view starts again. Ticked pairs stay ticked.
    setSel((s) => (s.kind === "filter" ? EMPTY : s));
  };

  const decideOne = async (id: string, decision: Decision) => {
    setBusy(id);
    setError(null);
    try {
      await localRpc("climbos_directory_decide", { id, decision });
      setSel((s) => (s.kind === "ids" && s.ids.has(id) ? { kind: "ids", ids: new Set([...s.ids].filter((x) => x !== id)) } : s));
      if (decision === "merge") {
        setNote(`Merged. ${UNDO_NOTE}`);
        setLogVersion((v) => v + 1);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  };

  const ask = async (decision: Decision) => {
    setError(null);
    setConfirm({ decision, preview: null });
    try {
      const preview = await localRpc<Preview>("climbos_directory_bulk_decide", requestBody(sel, decision, true));
      setConfirm((c) => (c && c.decision === decision ? { decision, preview } : c));
    } catch (e) {
      setConfirm(null);
      setError(e instanceof Error ? e.message : "The selection couldn't be checked.");
    }
  };

  const run = async () => {
    if (!confirm?.preview) return;
    const { decision, preview } = confirm;
    setConfirm(null);
    setNote(null);
    setRunning({ decision, count: preview.count });
    try {
      const r = await localRpc<BulkAnswer>("climbos_directory_bulk_decide", requestBody(sel, decision));
      if (r.mode === "job") {
        setRunning({ decision, count: r.count, job: r.job_id });
        return;
      }
      setNote(decision === "merge" ? `${r.summary}. ${UNDO_NOTE}` : r.summary);
      setRunning(null);
      setSel(EMPTY);
      setLogVersion((v) => v + 1);
      await load();
    } catch (e) {
      setRunning(null);
      setError(e instanceof Error ? e.message : "That didn't work.");
    }
  };

  const rows = list?.candidates ?? [];
  const band = BANDS.find((b) => b.id === view.band)!;
  const thresholdCount = list && threshold !== null ? countIn(list.pcts, Math.max(band.min ?? 0, threshold), band.max) : 0;
  const filtered = view.type !== "all" || view.band !== "all" || view.reason !== null;
  const state = pageState(sel, rows);
  const n = size(sel);
  const from = page * PAGE;

  return (
    <section className="flex flex-col gap-3">
      <div>
        <h2 className="text-section-title">Possible duplicates{list?.total ? ` (${fmt(list.total)})` : ""}</h2>
        <p className="truncate text-meta text-fg-2">Pairs that look like the same record. Tick them to merge or keep them apart many at a time.</p>
      </div>
      <ErrorText>{error}</ErrorText>
      {note ? <p className="text-meta text-fg-2" role="status">{note}</p> : null}

      {list && list.total > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <Select
            size="sm"
            className="w-48"
            aria-label="Record type"
            value={view.type}
            onValueChange={(v) => changeView({ type: v as ViewFilter["type"] })}
            options={[
              { value: "all", label: "People and companies" },
              { value: "person", label: "People" },
              { value: "company", label: "Companies" },
            ]}
          />
          <Select
            size="sm"
            className="w-44"
            aria-label="Similarity"
            value={view.band}
            onValueChange={(v) => changeView({ band: v as BandId })}
            options={BANDS.map((b) => ({ value: b.id, label: b.id === "all" ? b.label : `${b.label} (${fmt(bandCount(list.pcts, b.id))})`, textValue: b.label }))}
          />
          <Select
            size="sm"
            className="w-72 max-w-full"
            aria-label="Reason"
            value={view.reason ?? ""}
            onValueChange={(v) => changeView({ reason: v || null })}
            options={[{ value: "", label: "Any reason" }, ...list.reasons.map((r) => ({ value: r.reason, label: `${r.reason} (${fmt(r.n)})`, textValue: r.reason }))]}
          />
          {filtered ? (
            <Button size="sm" variant="ghost" onClick={() => changeView(NO_FILTER)}>
              Clear filters
            </Button>
          ) : null}
        </div>
      ) : null}

      {list && list.matching > 0 ? (
        <div className="flex flex-wrap items-center gap-2 text-ui">
          <span className="text-fg-2">Quick select:</span>
          <span className="flex items-center gap-1.5">
            <NumberInput size="sm" className="w-20" min={70} max={100} value={threshold} onValueChange={setThreshold} aria-label="Least similarity, in percent" />
            <Button size="sm" variant="secondary" disabled={!thresholdCount || threshold === null} onClick={() => setSel(selectAll(thresholdFilter(view, threshold ?? 90), thresholdCount))}>
              Select all {threshold ?? 90}% alike or more ({fmt(thresholdCount)})
            </Button>
          </span>
          <Button size="sm" variant="secondary" onClick={() => setSel(selectAll(queryFilter(view), list.matching))}>
            {filtered ? `Select every pair matching the filter (${fmt(list.matching)})` : `Select all ${pairs(list.matching)}`}
          </Button>
        </div>
      ) : null}

      <Card className="overflow-hidden">
        {list === null ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">{error ? "The list couldn't be loaded." : "Loading…"}</p>
        ) : rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-ui text-fg-2">
            {list.total === 0 ? "Nothing to review. Sure matches are merged automatically." : "No pairs match these filters."}
          </p>
        ) : (
          <>
            <div className="flex items-center gap-3 border-b border-line px-4 py-2 text-meta text-fg-2">
              <Checkbox
                label="Select all on this page"
                checked={state === "all"}
                indeterminate={state === "some"}
                onCheckedChange={(on) => setSel((s) => setPage(s, rows, state === "some" ? true : on))}
              />
            </div>
            <ul aria-busy={loading || undefined}>
              {rows.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
                  <Checkbox aria-label={`Select ${line(c.a, c.record_type)} and ${line(c.b, c.record_type)}`} checked={isSelected(sel, c)} onCheckedChange={(on) => setSel((s) => setRow(s, c, on))} />
                  <div className="min-w-0 flex-1 basis-72">
                    <p className="flex flex-wrap items-center gap-2 text-ui">
                      <Pill tone="info">{pctOf(c)}% alike</Pill>
                      <span className="text-fg-2">
                        {c.record_type === "person" ? "People" : "Companies"}: {c.reasons.join(", ")}
                      </span>
                    </p>
                    {assistLine(c.assist) ? <p className="truncate text-meta text-fg-2">{assistLine(c.assist)}</p> : null}
                    <p className="flex min-w-0 text-meta">
                      <SideLine side={c.a} type={c.record_type} />
                    </p>
                    <p className="flex min-w-0 text-meta">
                      <SideLine side={c.b} type={c.record_type} />
                    </p>
                  </div>
                  <Button size="sm" pending={busy === c.id} disabled={!!running} onClick={() => void decideOne(c.id, "merge")}>
                    Merge
                  </Button>
                  <Button size="sm" variant="secondary" disabled={busy === c.id || !!running} onClick={() => void decideOne(c.id, "separate")}>
                    Not the same
                  </Button>
                </li>
              ))}
            </ul>
            {list.matching > PAGE ? (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2 text-meta text-fg-2">
                <span className="tnum">
                  {fmt(from + 1)}–{fmt(from + rows.length)} of {fmt(list.matching)}
                </span>
                <span className="flex gap-2">
                  <Button size="sm" variant="secondary" disabled={page === 0 || loading} onClick={() => setPageNo((p) => p - 1)}>
                    Previous
                  </Button>
                  <Button size="sm" variant="secondary" disabled={from + PAGE >= list.matching || loading} onClick={() => setPageNo((p) => p + 1)}>
                    Next
                  </Button>
                </span>
              </div>
            ) : null}
          </>
        )}
      </Card>

      {running ? (
        <Card className="p-4">
          {running.job ? (
            <LiveDirectoryJob
              id={running.job}
              title={running.decision === "merge" ? `Merging ${pairs(running.count)}` : `Marking ${pairs(running.count)} not the same`}
              initial={{ stage: "Waiting to start" }}
              stages={running.decision === "merge" ? BULK_STAGES : BULK_STAGES.slice(0, 2)}
              onEnd={(row) => {
                setRunning(null);
                setSel(EMPTY);
                setNote(row?.status === "failed" ? null : typeof row?.progress?.detail === "string" ? row.progress.detail : "Done.");
                if (row?.status === "failed") setError(row.error ?? "The job failed.");
                setLogVersion((v) => v + 1);
                void load();
              }}
            />
          ) : (
            <PendingProgress
              pending
              title={running.decision === "merge" ? `Merging ${pairs(running.count)}` : `Marking ${pairs(running.count)} not the same`}
              stages={running.decision === "merge" ? BULK_STAGES : BULK_STAGES.slice(0, 2)}
              expectedMs={1500 + running.count * 4}
            />
          )}
        </Card>
      ) : null}

      {n > 0 && !running ? (
        <BulkBar count={n} onMerge={() => void ask("merge")} onSeparate={() => void ask("separate")} onClear={() => setSel(EMPTY)} />
      ) : null}

      <BulkConfirm open={!!confirm} decision={confirm?.decision ?? "merge"} preview={confirm?.preview ?? null} allMatching={sel.kind === "filter"} onConfirm={() => void run()} onCancel={() => setConfirm(null)} />

      <MergesToCheck
        version={logVersion}
        onChanged={() => {
          setLogVersion((v) => v + 1);
          void load();
        }}
      />

      <DirectoryMergeLog version={logVersion} onUndone={() => void load()} />
    </section>
  );
}

/** The sticky bar while anything is selected: "N selected · Merge · Not the same · Clear". */
export function BulkBar({ count, onMerge, onSeparate, onClear }: { count: number; onMerge: () => void; onSeparate: () => void; onClear: () => void }) {
  return (
    <div role="region" aria-label="Selected pairs" className="sticky bottom-4 z-10 flex flex-wrap items-center gap-2 rounded-panel border border-line bg-surface px-4 py-2.5 shadow-md">
      <span className="tnum mr-auto text-ui font-medium">{fmt(count)} selected</span>
      <Button size="sm" onClick={onMerge}>
        Merge
      </Button>
      <Button size="sm" variant="secondary" onClick={onSeparate}>
        Not the same
      </Button>
      <Button size="sm" variant="ghost" onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}

/** climbOS's own confirmation: the count, a few examples, what the decision does, and how to take it back. */
export function BulkConfirm({
  open,
  decision,
  preview,
  allMatching = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  decision: Decision;
  preview: Preview | null;
  /** "All matching" rather than ticked pairs: a large one asks for the count to be typed (lib/typed-count.ts). */
  allMatching?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const merge = decision === "merge";
  const count = preview?.count ?? 0;
  // Merges can be undone for 30 days and "Not the same" keeps both records, so only a large "all matching" asks.
  const mustType = typedCount(count, { allMatching, undoable: true });
  const [typed, setTyped] = useState("");
  const typedId = useId();
  const blocked = !!mustType && !typedMatches(typed, mustType);
  return (
    <AlertDialog.Root
      open={open}
      onOpenChange={(o) => {
        if (o) return;
        setTyped("");
        onCancel();
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className={dialogBackdropClass} />
        <AlertDialog.Popup className={`${dialogPopupClass} max-w-[520px]`}>
          <AlertDialog.Title className="text-title font-semibold leading-snug">
            {preview ? (merge ? `Merge ${pairs(count)}?` : `Mark ${pairs(count)} as not the same?`) : merge ? "Merge the selected pairs?" : "Mark the selected pairs as not the same?"}
          </AlertDialog.Title>
          {!preview ? (
            <div className="mt-3">
              <PendingProgress pending stages={["Counting the pairs"]} expectedMs={1500} />
            </div>
          ) : count === 0 ? (
            <AlertDialog.Description className="mt-1.5 text-ui leading-relaxed text-fg-2">None of the selected pairs is still waiting for a decision.</AlertDialog.Description>
          ) : (
            <div className="mt-1.5 flex flex-col gap-3 text-ui leading-relaxed text-fg-2">
              <AlertDialog.Description>
                {merge
                  ? `${fmt(preview.records)} records become ${fmt(preview.groups)}${preview.companies ? ` (${fmt(preview.people)} people pairs, ${fmt(preview.companies)} company pairs)` : ""}.`
                  : `These pairs leave the list and are never merged automatically.`}
              </AlertDialog.Description>
              <ul className="flex flex-col gap-2" aria-label="Examples">
                {preview.examples.map((c) => (
                  <li key={c.id} className="rounded-control border border-line px-3 py-2">
                    <p className="text-meta text-fg-2">
                      {pctOf(c)}% alike · {c.reasons.join(", ")}
                    </p>
                    <p className="truncate text-meta text-fg">{line(c.a, c.record_type)}</p>
                    <p className="truncate text-meta text-fg">{line(c.b, c.record_type)}</p>
                  </li>
                ))}
                {count > preview.examples.length ? <li className="text-meta">and {pairs(count - preview.examples.length)} more</li> : null}
              </ul>
              {merge ? (
                <ul className="flex list-disc flex-col gap-1 pl-4">
                  <li>The record with the smaller id (the one in the directory longer) is kept; pairs that share a record all become one.</li>
                  <li>Fields combine by the Directory&apos;s rules: a verified value wins, then the more trusted source, then the newer one. Every email, phone and source stays on the kept record.</li>
                  <li>Linked workspace contacts follow the kept record. Pairs already decided, or already one record, are skipped.</li>
                  <li>Every merge goes in the merge log below.</li>
                </ul>
              ) : null}
              <p className="font-medium text-fg">{merge ? UNDO_NOTE : "This can't be undone here."}</p>
              {!preview.inline ? <p>It runs in the background with a progress bar; you can leave this page.</p> : null}
              {mustType ? <TypedCountField id={typedId} expected={mustType} value={typed} onChange={setTyped} /> : null}
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <AlertDialog.Close className={buttonClass("secondary")}>Cancel</AlertDialog.Close>
            <button
              type="button"
              disabled={!preview || count === 0 || blocked}
              className={buttonClass(merge ? "primary" : "secondary")}
              onClick={() => {
                setTyped("");
                onConfirm();
              }}
            >
              {merge ? `Merge ${preview ? pairs(count) : ""}`.trim() : `Not the same${preview ? ` (${fmt(count)})` : ""}`}
            </button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
