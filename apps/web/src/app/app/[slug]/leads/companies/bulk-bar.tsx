"use client";

import { MarksBulkMenu } from "@/components/leads/lead-marks";
import { Popover } from "@base-ui/react/popover";
import { useEffect, useState, useSyncExternalStore } from "react";
import { addSelectedToList, type BulkState } from "@/app/leads-enrich-actions";
import { useActionForm, FormMessage } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { Button, Checkbox, MenuItem, inputClass, useConfirm } from "@/components/ui";
import { buttonClass, layerClass, triggerCollision, popupClass } from "@/components/ui/styles";
import { IconChevronDown } from "@/components/icons";
import { ManualRunButtons } from "@/components/manual-run/manual-run-buttons";
import { publishAssistantSelection } from "@/lib/assistant/page-context";
import { ProgressBar } from "@/components/progress";
import { useSlow } from "@/lib/use-slow";
import { removeStage, useRemoveAction, type CompaniesView } from "./remove-actions";
import { useDeleteCompanies } from "./delete-companies";
import { exportLeads } from "../export/download";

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

/** Adds the selection to the list that was picked, or to a new one by name. */
async function runBulk(prev: BulkState, fd: FormData): Promise<BulkState> {
  const pick = String(fd.get("pick_list") ?? "");
  if (pick) fd.set("list_name", pick);
  return addSelectedToList(prev, fd);
}

const n = (x: number) => x.toLocaleString("en-GB");

/**
 * The bulk action bar: it slides in at the bottom of the panel once a row is
 * ticked, with what's selected, "Select all N matching" when the whole page
 * is ticked and there are more, the actions, and "Clear".
 */
export function BulkBar({
  slug,
  total,
  query,
  lists,
  view = { kind: "all" },
  canPay = false,
}: {
  slug: string;
  /** Owner or Admin: Enrich and Check buying intent may include paid lookups. */
  canPay?: boolean;
  /** Companies the filters match, on every page. */
  total: number;
  /** The page's search params, sent with "all matching" so the server applies the same filters. */
  query: string;
  /** Hand-picked lists to add to. */
  lists: string[];
  /** The view on screen: its removal is "Remove from list", "Remove from Companies" or "Restore". */
  view?: CompaniesView;
}) {
  const [listOpen, setListOpen] = useState(false);
  // The result last closed with "Close", so the bar can go once you've read it.
  const [dismissed, setDismissed] = useState<unknown>(null);
  // Never reset: a reset would untick every company, and "Enrich" straight after "Add to list" would run on nothing.
  const { state, pending, form } = useActionForm<BulkState>(runBulk, {
    initial: undefined,
    resetOnSuccess: false,
    onResult: (s) => {
      if (!s?.error) setListOpen(false);
    },
  });
  const remove = useRemoveAction(slug, view);
  const removeSlow = useSlow(remove.pending);
  const del = useDeleteCompanies(slug, useConfirm());
  const delSlow = useSlow(del.pending);
  useSelection();
  // New filters or another page: start the selection again.
  useEffect(() => clear(), [query]);

  const count = all ? total : picked.size;
  const pageAll = !all && rows.size > 0 && picked.size === rows.size;
  const fresh = !!state && state !== dismissed;
  const showing = count > 0 || pending || fresh || remove.pending || del.pending;
  // Ticked rows, or every company the filters match; the selection clears once they've gone.
  const runRemove = () => remove.run(all ? { query } : { ids: [...picked] }, (r) => !r.error && clear());
  // Delete (to the Trash, with Undo) and Export: the ticked companies, or every company the filters match.
  const runDelete = () => del.run(all ? { query, total } : { ids: [...picked] }, (r) => !r.error && clear());
  const runExport = () => exportLeads(slug, "companies", all ? { filters: query } : { ids: [...picked] });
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
                {/* The same runs, Add to list and Clear are the selection's right-click menu in the Mac app. */}
                <ManualRunButtons
                  slug={slug}
                  target={all ? { query } : { company_ids: [...picked].slice(0, 150) }}
                  what={all ? `all ${n(total)} matching` : `${n(count)} ${count === 1 ? "company" : "companies"}`}
                  count={all ? total : Math.min(count, 150)}
                  canPay={canPay}
                  contextMenu={{
                    kind: "bulk",
                    label: "Actions for the selected companies",
                    after: (
                      <>
                        <MenuItem onClick={() => setTimeout(() => setListOpen(true), 0)}>Add to list…</MenuItem>
                        <MenuItem onClick={runRemove} disabled={remove.pending}>{remove.label}</MenuItem>
                        <MenuItem onClick={runExport}>Export</MenuItem>
                        <MenuItem tone="danger" onClick={runDelete} disabled={del.pending}>Delete</MenuItem>
                        <MenuItem onClick={clear}>Clear selection</MenuItem>
                      </>
                    ),
                  }}
                />
                <Popover.Root open={listOpen} onOpenChange={setListOpen}>
                  <Popover.Trigger className={buttonClass("secondary", "sm")} disabled={pending}>
                    Add to list <IconChevronDown className="size-4 text-fg-3" />
                  </Popover.Trigger>
                  <Popover.Portal>
                    <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="top" align="end" sideOffset={6} collisionPadding={12}>
                      <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-[min(300px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto p-3`}>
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
                            <SubmitButton size="md" variant="secondary" form={BULK_FORM} pending={pending}>
                              Add
                            </SubmitButton>
                          </span>
                        </label>
                        {state?.error ? <FormMessage state={state} /> : null}
                      </Popover.Popup>
                    </Popover.Positioner>
                  </Popover.Portal>
                </Popover.Root>
                {/* Owner, Lead status and Tags (ticked rows, or all matching). */}
                <MarksBulkMenu kind="company" ids={[...picked]} query={all ? query : null} count={count} />
                <Button type="button" size="sm" variant="secondary" onClick={runRemove} pending={remove.pending} disabled={remove.pending}>
                  {remove.label}
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={runExport}>
                  Export
                </Button>
                <Button type="button" size="sm" variant="secondary" onClick={runDelete} pending={del.pending} disabled={del.pending}>
                  Delete
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={clear}>
                  Clear
                </Button>
              </>
            ) : (
              <Button type="button" size="sm" variant="ghost" onClick={() => setDismissed(state)}>
                Close
              </Button>
            )}
          </div>
        </div>
        {del.pending && delSlow ? (
          <div className="flex flex-col gap-1.5" aria-live="polite">
            <ProgressBar label="Moving them to the Trash" />
            <p className="text-meta text-fg-2">Moving them to the Trash, their people stay…</p>
          </div>
        ) : null}
        {remove.pending && removeSlow ? (
          <div className="flex flex-col gap-1.5" aria-live="polite">
            <ProgressBar label={removeStage(remove.kind)} />
            <p className="text-meta text-fg-2">{removeStage(remove.kind)}…</p>
          </div>
        ) : null}
        {state && !state.error ? <FormMessage state={state} /> : null}
      </form>
    </div>
  );
}
