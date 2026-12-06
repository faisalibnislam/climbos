"use client";

// Remove from list on a list of people (People ?list=): the bulk bar's button and the row menu's item. No confirm:
// nothing is deleted, and the result toast has Undo (remove_people_from_list / undo_people_list_removal,
// 20261226400000_lists_and_tables.sql). Kept apart from people-bulk-actions.tsx, which Find's person sheet uses too.

import { useTransition } from "react";
import { removeMatchingPeopleFromList, removePeopleFromList, undoPeopleListRemoval, type ListResult } from "@/app/list-actions";
import { Button, toast } from "@/components/ui";
import { clearPicked } from "@/components/manual-run/selection";
import { ProgressBar } from "@/components/progress";
import { useSlow } from "@/lib/use-slow";

/** Shows a list removal's result: an error, or what happened with Undo. */
export function showPeopleListResult(slug: string, r: ListResult) {
  if (r.error) {
    toast(r.error, { tone: "error" });
    return;
  }
  const batch = r.undo;
  toast(r.ok ?? "Done", {
    tone: "success",
    action: batch
      ? {
          label: "Undo",
          onClick: () => {
            void undoPeopleListRemoval(slug, batch).then((u) => toast(u.error ?? u.ok ?? "Undone", { tone: u.error ? "error" : "success" }));
          },
        }
      : undefined,
  });
}

/**
 * Remove from list on a list of people (no confirm: nothing is deleted, and the toast has Undo). `run` takes ticked
 * ids, or `{ query }` (People's "Select all N matching": the page's search params) for everyone on the list matching.
 */
export function useRemoveFromPeopleList(slug: string, listId: string) {
  const [pending, start] = useTransition();
  const run = (ids: string[] | { query: string }, done?: (r: ListResult) => void) =>
    start(async () => {
      const r = Array.isArray(ids) ? await removePeopleFromList(slug, listId, ids) : await removeMatchingPeopleFromList(slug, listId, ids.query);
      showPeopleListResult(slug, r);
      done?.(r);
    });
  return { run, pending };
}

/** The bulk bar's Remove from list (ticked people, or everyone matching with `query`), with a progress bar once it takes longer than 0.5 s. */
export function PeopleRemoveFromList({ slug, listId, contactIds, query = null, count }: { slug: string; listId: string; contactIds: string[]; query?: string | null; count?: number }) {
  const remove = useRemoveFromPeopleList(slug, listId);
  const slow = useSlow(remove.pending);
  const k = query != null ? (count ?? contactIds.length) : contactIds.length;
  return (
    <span className="flex flex-col gap-1">
      <Button
        type="button"
        size="sm"
        variant="secondary"
        data-bulk-action="Remove from list"
        pending={remove.pending}
        disabled={remove.pending || (query == null && !contactIds.length)}
        onClick={() => remove.run(query != null ? { query } : contactIds, (r) => !r.error && clearPicked("people"))}
      >
        Remove from list
      </Button>
      {remove.pending && slow ? <ProgressBar label={`Taking ${k.toLocaleString("en-GB")} ${k === 1 ? "person" : "people"} out of the list`} /> : null}
    </span>
  );
}
