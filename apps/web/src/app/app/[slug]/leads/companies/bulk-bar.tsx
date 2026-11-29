"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useState,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import {
  addSelectedToList,
  enrichSelected,
  type BulkState,
} from "@/app/leads-enrich-actions";
import { Button, inputClass } from "@/components/ui";
import { IconSpark } from "@/components/icons";
import { useJobRequest } from "@/lib/use-job-request";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";

export const BULK_FORM = "bulk-companies";

/** Checkbox for one row; it belongs to the bulk form by id, so rows can keep their own forms. */
export function RowCheck({ id, label }: { id: string; label: string }) {
  return (
    <input
      type="checkbox"
      name="ids"
      value={id}
      form={BULK_FORM}
      aria-label={`Select ${label}`}
      className="size-3.5"
    />
  );
}

export function SelectAll() {
  return (
    <input
      type="checkbox"
      aria-label="Select all companies shown"
      className="size-3.5"
      onChange={(e) => {
        for (const el of document.querySelectorAll<HTMLInputElement>(
          `input[name="ids"][form="${BULK_FORM}"]`,
        ))
          el.checked = e.currentTarget.checked;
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

export function BulkBar({
  slug,
  workerOn,
  inlineMax,
}: {
  slug: string;
  workerOn: boolean;
  inlineMax: number;
}) {
  const [enrichState, enrich, enriching] = useActionState<BulkState, FormData>(
    enrichSelected,
    undefined,
  );
  const [listState, addToList, adding] = useActionState<BulkState, FormData>(
    addSelectedToList,
    undefined,
  );
  const [count, setCount] = useState(0);
  useEffect(() => {
    const update = () =>
      setCount(
        document.querySelectorAll(
          `input[name="ids"][form="${BULK_FORM}"]:checked`,
        ).length,
      );
    document.addEventListener("change", update);
    return () => document.removeEventListener("change", update);
  }, []);
  // Show the result of whichever button was used last.
  const [last, setLast] = useState<"enrich" | "list">("enrich");
  const state = last === "list" ? listState : enrichState;
  const tooMany = !workerOn && count > inlineMax;
  // Submitted by hand (not a form action) so React doesn't reset the form afterwards:
  // a reset would untick every company, and "Add to list" straight after "Enrich selected" would add nothing.
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent)
      .submitter as HTMLButtonElement | null;
    const fd = new FormData(e.currentTarget, submitter);
    const kind = submitter?.dataset.kind === "list" ? "list" : "enrich";
    setLast(kind);
    startTransition(() => (kind === "list" ? addToList(fd) : enrich(fd)));
  };
  return (
    <form
      id={BULK_FORM}
      onSubmit={submit}
      className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2"
    >
      <input type="hidden" name="slug" value={slug} />
      <span className="tnum text-xs text-fg-2">
        {count ? `${count} selected` : "Tick companies to act on them"}
      </span>
      <Button
        size="sm"
        type="submit"
        data-kind="enrich"
        disabled={!count || enriching || tooMany}
      >
        <IconSpark /> {enriching ? "Enriching…" : "Enrich selected"}
      </Button>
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
      <Button
        size="sm"
        variant="secondary"
        type="submit"
        data-kind="list"
        disabled={!count || adding}
      >
        Add to list
      </Button>
      {state?.error ? (
        <span className="text-xs text-red">{state.error}</span>
      ) : state?.ok ? (
        <span className="text-xs text-sage">{state.ok}</span>
      ) : null}
      {last === "enrich" && enrichState?.requestId ? (
        <JobLine requestId={enrichState.requestId} />
      ) : null}
    </form>
  );
}
