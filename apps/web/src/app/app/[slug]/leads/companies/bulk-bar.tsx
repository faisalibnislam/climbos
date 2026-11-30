"use client";

import {
  useEffect,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  addSelectedToList,
  enrichSelected,
  type BulkState,
} from "@/app/leads-enrich-actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Checkbox, inputClass } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { useJobRequest } from "@/lib/use-job-request";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

export const BULK_FORM = "bulk-companies";

/**
 * Which rows are ticked. The row checkboxes, the select-all box and the bar are
 * rendered in different places on the (server) page, so they share this store.
 */
const rows = new Set<string>();
const picked = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;
function emit() {
  version++;
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}
/** Re-renders the caller whenever the selection changes. */
function useSelection() {
  useSyncExternalStore(subscribe, () => version, () => 0);
}

/** Checkbox for one row; it belongs to the bulk form by id, so rows can keep their own forms. */
export function RowCheck({ id, label }: { id: string; label: string }) {
  useSelection();
  useEffect(() => {
    rows.add(id);
    emit();
    return () => {
      rows.delete(id);
      picked.delete(id);
      emit();
    };
  }, [id]);
  return (
    <Checkbox
      name="ids"
      value={id}
      form={BULK_FORM}
      aria-label={`Select ${label}`}
      checked={picked.has(id)}
      onCheckedChange={(on) => {
        if (on) picked.add(id);
        else picked.delete(id);
        emit();
      }}
    />
  );
}

export function SelectAll() {
  useSelection();
  const all = rows.size > 0 && picked.size === rows.size;
  return (
    <Checkbox
      aria-label="Select all companies shown"
      checked={all}
      indeterminate={picked.size > 0 && !all}
      onCheckedChange={(on) => {
        picked.clear();
        if (on) for (const id of rows) picked.add(id);
        emit();
      }}
    />
  );
}

function JobLine({ requestId }: { requestId: string }) {
  const job = useJobRequest(requestId);
  const router = useRouter();
  useEffect(() => {
    if (job.state === "done") router.refresh();
  }, [job.state, router]);
  if (job.state === "waiting") {
    return (
      <div className="basis-full">
        <JobProgressPanel
          job={job}
          title="Enriching the selected companies"
          stages={JOB_STAGES.bulk_enrich}
          compact
        />
      </div>
    );
  }
  if (job.state === "failed")
    return <span className="text-xs text-red">{job.error}</span>;
  if (job.state === "done") {
    const r = job.result as {
      done?: number;
      failed?: number;
      skipped?: number;
      people_added?: number;
    } | null;
    return (
      <span className="text-xs text-sage">
        Done: {r?.done ?? 0} enriched, {r?.people_added ?? 0} new people
        {r?.failed ? `, ${r.failed} failed` : ""}
        {r?.skipped ? `, ${r.skipped} skipped` : ""}.
      </span>
    );
  }
  return null;
}

type Bulk = { enrich: BulkState; list: BulkState };

/** Runs the button that was pressed (its name/value "bulk" says which), keeping each one's result. */
async function runBulk(prev: Bulk, fd: FormData): Promise<Bulk> {
  if (fd.get("bulk") === "list") return { ...prev, list: await addSelectedToList(prev.list, fd) };
  return { ...prev, enrich: await enrichSelected(prev.enrich, fd) };
}

export function BulkBar({
  slug,
  workerOn,
  inlineMax,
}: {
  slug: string;
  workerOn: boolean;
  inlineMax: number;
}) {
  // Show the result of whichever button was used last.
  const [last, setLast] = useState<"enrich" | "list">("enrich");
  // Never reset: a reset would untick every company, and "Add to list" straight after "Enrich selected" would add nothing.
  const { state: bulk, pending, form } = useActionForm<Bulk>(runBulk, {
    initial: { enrich: undefined, list: undefined },
    resetOnSuccess: false,
    onSubmit: (e: FormEvent<HTMLFormElement>) => {
      const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
      setLast(submitter?.value === "list" ? "list" : "enrich");
    },
  });
  const enrichState = bulk.enrich;
  const enriching = pending && last === "enrich";
  const adding = pending && last === "list";
  useSelection();
  const count = picked.size;
  const state = last === "list" ? bulk.list : enrichState;
  const tooMany = !workerOn && count > inlineMax;
  return (
    <form
      id={BULK_FORM}
      {...form}
      className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2"
    >
      <input type="hidden" name="slug" value={slug} />
      <span className="tnum text-xs text-fg-2">
        {count ? `${count} selected` : "Tick companies to act on them"}
      </span>
      <SubmitButton
        size="sm"
        name="bulk"
        value="enrich"
        icon={<IconSpark />}
        pendingLabel="Enriching…"
        pending={enriching}
        disabled={!count || tooMany}
      >
        Enrich selected
      </SubmitButton>
      {tooMany ? (
        <span className="text-xs text-amber">Up to {inlineMax} at a time.</span>
      ) : null}
      <span className="mx-1 h-4 w-px bg-line" />
      <input
        name="list_name"
        placeholder="List name"
        aria-label="List to add the selected companies to"
        className={`${inputClass} h-8 max-w-40`}
      />
      <SubmitButton
        size="sm"
        variant="secondary"
        name="bulk"
        value="list"
        pending={adding}
        disabled={!count}
      >
        Add to list
      </SubmitButton>
      <FormMessage state={state ?? null} />
      {last === "enrich" && enrichState?.requestId ? (
        <JobLine requestId={enrichState.requestId} />
      ) : null}
    </form>
  );
}
