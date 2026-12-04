"use client";

// Leads › People: Export and Delete for the ticked people or everyone matching (the selection bar and its
// right-click menu), and the toolbar's "⋯" with Export. Delete goes to the Trash with Undo (no confirm for ticked
// rows; all matching asks first, since those rows aren't all on screen). Exports follow the page's search and
// filters (leads/export/csv.ts).

import { useRouter, useSearchParams } from "next/navigation";
import { useTransition } from "react";
import { exportLeads } from "@/app/app/[slug]/leads/export/download";
import { MoreGlyph } from "@/app/app/[slug]/leads/toolbar";
import { Button, DropdownMenu, MenuItem, buttonClass, useConfirm } from "@/components/ui";
import { ProgressBar } from "@/components/progress";
import { clearPicked } from "@/components/manual-run/selection";
import { showTrashResult } from "@/components/trash/trash-toast";
import { useSlow } from "@/lib/use-slow";

const n = (x: number) => x.toLocaleString("en-GB");
const people = (k: number) => `${n(k)} ${k === 1 ? "person" : "people"}`;

/** The page's search params without paging (what "as shown" means for an export or "all matching"). */
function useQuery(): string {
  const sp = useSearchParams();
  const q = new URLSearchParams(sp.toString());
  for (const k of ["after", "erased", "trashed"]) q.delete(k);
  return q.toString();
}

/** Export: the ticked people, or everyone matching. */
export function PeopleBulkExport({ slug, ids, all }: { slug: string; ids: string[]; all: boolean }) {
  const query = useQuery();
  return (
    <Button type="button" size="sm" variant="secondary" data-bulk-action="Export" onClick={() => exportLeads(slug, "people", all ? { filters: query } : { ids })}>
      Export
    </Button>
  );
}

/** Delete: the ticked people, or everyone matching, to the Trash. */
export function PeopleBulkDelete({ slug, ids, all, total }: { slug: string; ids: string[]; all: boolean; total: number }) {
  const router = useRouter();
  const confirm = useConfirm();
  const query = useQuery();
  const [pending, start] = useTransition();
  const slow = useSlow(pending);
  const run = async () => {
    if (all && !(await confirm({ title: `Delete all ${people(total)} matching?`, body: "They go to the Trash for 30 days, where they can be restored.", confirmLabel: "Delete", destructive: true }))) return;
    start(async () => {
      // Loaded when used, so the bar itself needs nothing from the server.
      const { deletePeople } = await import("@/app/trash-actions");
      const r = await deletePeople(slug, all ? { query } : { ids });
      showTrashResult(slug, r, () => router.refresh());
      if (!r.error) clearPicked("people");
    });
  };
  return (
    <>
      <Button type="button" size="sm" variant="secondary" data-bulk-action="Delete" onClick={() => void run()} pending={pending} disabled={pending}>
        Delete
      </Button>
      {pending && slow ? (
        <span className="flex basis-full flex-col gap-1.5" aria-live="polite">
          <ProgressBar label="Moving them to the Trash" />
          <span className="text-meta text-fg-2">Moving {all ? people(total) : people(ids.length)} to the Trash…</span>
        </span>
      ) : null}
    </>
  );
}

/** The People toolbar's "⋯": Export the people as shown (search and filters), or everyone. */
export function PeopleMoreMenu({ slug }: { slug: string }) {
  const query = useQuery();
  const filtered = [...new URLSearchParams(query).keys()].some((k) => k !== "sort");
  return (
    <DropdownMenu
      align="end"
      trigger={
        <button type="button" aria-label="More people actions" className={buttonClass("secondary", "md", "w-9 px-0")}>
          <MoreGlyph />
        </button>
      }
    >
      <MenuItem onClick={() => exportLeads(slug, "people", { filters: query })}>{filtered ? "Export these people" : "Export people"}</MenuItem>
      {filtered ? <MenuItem onClick={() => exportLeads(slug, "people")}>Export everyone</MenuItem> : null}
    </DropdownMenu>
  );
}
