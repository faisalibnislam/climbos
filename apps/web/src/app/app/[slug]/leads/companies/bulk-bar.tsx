"use client";

import { Popover } from "@base-ui/react/popover";
import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { addSelectedToList, enrichSelected, type BulkState } from "@/app/leads-enrich-actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Checkbox, inputClass } from "@/components/ui";
import { buttonClass, layerClass, popupClass } from "@/components/ui/styles";
import { ChevronDown } from "@/components/ui/glyphs";
import { IconSpark } from "@/components/icons";
import { useJobRequest } from "@/lib/use-job-request";
import { JobProgressPanel } from "@/components/progress";
import { JOB_STAGES } from "@/lib/job-stages";
import { ManualRunButtons } from "@/components/manual-run/manual-run-buttons";
import { publishAssistantSelection } from "@/lib/assistant/page-context";

export const BULK_FORM = "bulk-companies";

/*
  Which rows are ticked. The row checkboxes, the select-all box and the bar
  are rendered in different places on the (server) page, so they share this
  store. `all` is Gmail's "Select all N matching": the action then runs on
  every company the filters match, worked out on the server, not on the
  ticked page.
*/
const rows = new Set<string>();
const picked = new Set<string>();
let all = false;
const listeners = new Set<() => void>();
let version = 0;
function emit() {
  version++;
  for (const l of listeners) l();
  // What the assistant means by "these" and "the selected ones" (lib/assistant/page-context.ts). Cheap: ids only.
  if (typeof window !== "undefined") {
    publishAssistantSelection(window.location.pathname, {
      selection: { type: "company", ids: all ? [...rows] : [...picked] },
      visible: { type: "company", ids: [...rows] },
    });
  }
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
function clear() {
  picked.clear();
  all = false;
  emit();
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
      name={all ? undefined : "ids"}
      value={id}
      form={BULK_FORM}
      aria-label={`Select ${label}`}
      checked={all || picked.has(id)}
      onCheckedChange={(on) => {
        // Unticking one row leaves "all matching" for the ticked page.
        if (all) {
          all = false;
          for (const r of rows) picked.add(r);
        }
        if (on) picked.add(id);
        else picked.delete(id);
        emit();
      }}
    />
  );
}

export function SelectAll() {
  useSelection();
  const every = all || (rows.size > 0 && picked.size === rows.size);
  return (
    <Checkbox
      aria-label="Select every company on this page"
      checked={every}
      indeterminate={picked.size > 0 && !every}
      onCheckedChange={(on) => {
        picked.clear();
        all = false;
        if (on) for (const id of rows) picked.add(id);
        emit();
      }}
    />
  );
}

type Done = { done?: number; failed?: number; skipped?: number; people_added?: number } | null;

/** Follows the enrich jobs one after another (big selections run as a queue), then refreshes the page. */
function JobLine({ requestIds }: { requestIds: string[] }) {
  const [at, setAt] = useState(0);
  const [sum, setSum] = useState({ done: 0, failed: 0, skipped: 0, people: 0 });
  const [counted, setCounted] = useState<string | null>(null);
  const id = requestIds[at] ?? null;
  const job = useJobRequest(id);
  const router = useRouter();
  const last = at >= requestIds.length - 1;
  const ended = job.state === "done" || job.state === "failed";
  // A job ended: add up its result and move on to the next one (during render, not in an effect).
  if (ended && counted !== id) {
    setCounted(id);
    if (job.state === "done") {
      const r = job.result as Done;
      setSum((s) => ({ done: s.done + (r?.done ?? 0), failed: s.failed + (r?.failed ?? 0), skipped: s.skipped + (r?.skipped ?? 0), people: s.people + (r?.people_added ?? 0) }));
    }
    if (!last) setAt(at + 1);
  }
  useEffect(() => {
    if (last && ended) router.refresh();
  }, [last, ended, router]);
  if (job.state === "waiting" || (!last && job.state !== "failed")) {
    return (
      <JobProgressPanel
        job={job}
        title={requestIds.length > 1 ? `Enriching companies: batch ${at + 1} of ${requestIds.length}` : "Enriching the selected companies"}
        stages={JOB_STAGES.bulk_enrich}
        compact
      />
    );
  }
  if (job.state === "failed") return <p className="text-meta text-red">{job.error}</p>;
  if (job.state === "done") {
    return (
      <p role="status" className="text-meta text-sage">
        Done: {sum.done.toLocaleString("en-GB")} enriched, {sum.people.toLocaleString("en-GB")} new people
        {sum.failed ? `, ${sum.failed} failed` : ""}
        {sum.skipped ? `, ${sum.skipped} skipped` : ""}.
      </p>
    );
  }
  return null;
}

type Bulk = { enrich: BulkState; list: BulkState };

/** Runs the button that was pressed (its name/value "bulk" says which), keeping each one's result. */
async function runBulk(prev: Bulk, fd: FormData): Promise<Bulk> {
  if (fd.get("bulk") === "enrich") return { ...prev, enrich: await enrichSelected(prev.enrich, fd) };
  const pick = String(fd.get("pick_list") ?? "");
  if (pick) fd.set("list_name", pick);
  return { ...prev, list: await addSelectedToList(prev.list, fd) };
}

const n = (x: number) => x.toLocaleString("en-GB");

/**
 * The bulk action bar: it slides in at the bottom of the panel once a row is
 * ticked, with what's selected, "Select all N matching" when the whole page
 * is ticked and there are more, the actions, and "Clear".
 */
export function BulkBar({
  slug,
  workerOn,
  inlineMax,
  total,
  query,
  lists,
  canPay = false,
}: {
  slug: string;
  /** Owner or Admin: Enrich and Check buying intent may include paid lookups. */
  canPay?: boolean;
  workerOn: boolean;
  inlineMax: number;
  /** Companies the filters match, on every page. */
  total: number;
  /** The page's search params, sent with "all matching" so the server applies the same filters. */
  query: string;
  /** Hand-picked lists to add to. */
  lists: string[];
}) {
  const [last, setLast] = useState<"enrich" | "list">("enrich");
  const [listOpen, setListOpen] = useState(false);
  // The result last closed with "Close", so the bar can go once you've read it.
  const [dismissed, setDismissed] = useState<unknown>(null);
  // Never reset: a reset would untick every company, and "Add to list" straight after "Enrich" would add nothing.
  const { state: bulk, pending, form } = useActionForm<Bulk>(runBulk, {
    initial: { enrich: undefined, list: undefined },
    resetOnSuccess: false,
    onSubmit: (e: FormEvent<HTMLFormElement>) => {
      const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
      setLast(submitter?.value === "enrich" ? "enrich" : "list");
    },
    onResult: (s) => {
      if (!s.list?.error) setListOpen(false);
    },
  });
  useSelection();
  // New filters or another page: start the selection again.
  useEffect(() => clear(), [query]);

  const count = all ? total : picked.size;
  const pageAll = !all && rows.size > 0 && picked.size === rows.size;
  const tooMany = !workerOn && count > inlineMax;
  const state = last === "list" ? bulk.list : bulk.enrich;
  const jobs = last === "enrich" ? (bulk.enrich?.requestIds ?? (bulk.enrich?.requestId ? [bulk.enrich.requestId] : [])) : [];
  const fresh = !!state && bulk !== dismissed;
  const showing = count > 0 || pending || fresh;
  if (!showing) return <form id={BULK_FORM} {...form} hidden />;

  return (
    <div className="pointer-events-none sticky bottom-3 z-20 flex justify-center">
      <form
        id={BULK_FORM}
        {...form}
        aria-label="Bulk actions"
        className="pointer-events-auto flex w-full max-w-3xl flex-col gap-2 rounded-card border border-line bg-surface p-3 shadow-md"
      >
        <input type="hidden" name="slug" value={slug} />
        {all ? (
          <>
            <input type="hidden" name="all" value="1" />
            <input type="hidden" name="query" value={query} />
          </>
        ) : null}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="tnum text-ui font-medium" aria-live="polite">
            {all ? `All ${n(total)} matching selected` : count ? `${n(count)} selected` : "Nothing selected"}
          </p>
          {pageAll && total > rows.size ? (
            <button
              type="button"
              className="text-ui text-sage underline-offset-2 hover:underline"
              onClick={() => {
                all = true;
                emit();
              }}
            >
              Select all {n(total)} matching
            </button>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {count ? (
              <>
                {/* Enrich / Re-enrich and Check buying intent with the options dialog (ticked rows, or all matching). */}
                <ManualRunButtons
                  slug={slug}
                  target={all ? { query } : { company_ids: [...picked].slice(0, 150) }}
                  what={all ? `all ${n(total)} matching` : `${n(count)} ${count === 1 ? "company" : "companies"}`}
                  count={all ? total : Math.min(count, 150)}
                  canPay={canPay}
                />
                <SubmitButton size="sm" name="bulk" value="enrich" icon={<IconSpark />} pendingLabel="Starting…" pending={pending && last === "enrich"} disabled={tooMany || pending}>
                  Find people and emails
                </SubmitButton>
                <Popover.Root open={listOpen} onOpenChange={setListOpen}>
                  <Popover.Trigger className={buttonClass("secondary", "sm")} disabled={pending}>
                    Add to list <ChevronDown className="size-4 text-fg-3" />
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner className={layerClass} side="top" align="end" sideOffset={6} collisionPadding={12}>
                      <Popover.Popup className={`${popupClass} flex w-[min(300px,calc(100vw-24px))] flex-col gap-2 p-3`}>
                        <Popover.Title className="text-section-title">Add {all ? `all ${n(total)}` : n(count)} to a list</Popover.Title>
                        {lists.length ? (
                          <ul className="-mx-1 flex max-h-48 flex-col overflow-y-auto">
                            {lists.map((l) => (
                              <li key={l}>
                                <button type="submit" form={BULK_FORM} name="pick_list" value={l} className="flex h-8 w-full items-center rounded-chip px-2 text-left text-ui hover:bg-hover">
                                  <span className="truncate">{l}</span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : null}
                        <label className="flex flex-col gap-1.5 text-ui font-medium">
                          {lists.length ? "Or a new list" : "New list"}
                          <span className="flex gap-2">
                            <input name="list_name" form={BULK_FORM} maxLength={80} placeholder="Leeds dentists" className={inputClass} />
                            <SubmitButton size="md" variant="secondary" form={BULK_FORM} pending={pending && last === "list"}>
                              Add
                            </SubmitButton>
                          </span>
                        </label>
                        {bulk.list?.error ? <FormMessage state={bulk.list} /> : null}
                      </Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
                <Button type="button" size="sm" variant="ghost" onClick={clear}>
                  Clear
                </Button>
              </>
            ) : (
              <Button type="button" size="sm" variant="ghost" onClick={() => setDismissed(bulk)}>
                Close
              </Button>
            )}
          </div>
        </div>
        {tooMany ? <p className="text-meta text-amber">Enrich up to {inlineMax} at a time here.</p> : null}
        {state && !(last === "list" && state.error) ? <FormMessage state={state} /> : null}
        {jobs.length && fresh ? <JobLine key={jobs.join()} requestIds={jobs} /> : null}
      </form>
    </div>
  );
}
