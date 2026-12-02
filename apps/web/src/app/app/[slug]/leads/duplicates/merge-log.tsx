"use client";

import Link from "next/link";
import { useState } from "react";
import { undoMerge } from "@/app/duplicates-actions";
import { IconHistory, IconUndo } from "@/components/icons";
import { PendingProgress } from "@/components/progress";
import { Button, ContextOnlyMenu, ErrorText, MenuItem, MenuLink, useConfirm } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { useSlow } from "@/lib/use-slow";
import { canUndo, linksSummary, UNDO_DAYS, undoPreview, type WorkspaceMerge } from "@/lib/merge-log";

export type MergeLogEntry = WorkspaceMerge & { merged_by_name: string | null; undone_by_name: string | null };

/**
 * Leads › Duplicates › Merge log: the workspace's merges of this kind, newest first, with Undo for 30 days
 * (public.undo_merge through undoMerge). Members see their workspace's merges; anyone who can merge can undo.
 */
export function MergeLog({ slug, kind, entries, canEdit }: { slug: string; kind: "companies" | "people"; entries: MergeLogEntry[]; canEdit: boolean }) {
  const confirm = useConfirm();
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<{ id: string; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const slow = useSlow(busy !== null);
  const href = (id: string) => `/app/${slug}/leads/${kind === "companies" ? "companies" : "contacts"}/${id}`;

  const undo = async (m: MergeLogEntry) => {
    const what = undoPreview(m);
    if (!(await confirm({ title: what.title, body: what.body, confirmLabel: "Undo merge" }))) return;
    setBusy(m.id);
    setError(null);
    setDone(null);
    try {
      const r = await undoMerge(slug, m.id);
      if (r.error) setError(r.error);
      else setDone({ id: m.id, text: r.ok ?? "Merge undone." });
    } catch {
      setError("We couldn't undo that merge. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col gap-2" aria-labelledby="merge-log-title">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h2 id="merge-log-title" className="flex items-center gap-1.5 text-section-title">
          <IconHistory aria-hidden="true" />
          Merge log
        </h2>
        <p className="truncate text-meta text-fg-2">{kind === "companies" ? "Companies" : "People"} merged in this workspace. Undo puts them back for {UNDO_DAYS} days.</p>
      </div>
      <ErrorText>{error}</ErrorText>
      {done ? (
        <p role="status" className="text-meta text-sage">
          {done.text}
        </p>
      ) : null}
      {busy && slow ? (
        <div className="rounded-card border border-line bg-surface p-3">
          <PendingProgress pending title="Undoing the merge" stages={["Putting the records back", "Moving their links back", "Restoring what the merge removed"]} expectedMs={2500} />
        </div>
      ) : null}
      {!entries.length ? (
        <p className="rounded-card border border-line px-4 py-3 text-meta text-fg-2">No {kind === "companies" ? "companies" : "people"} merged yet.</p>
      ) : (
        <ul className="flex flex-col rounded-card border border-line bg-surface">
          {entries.map((m) => {
            const open = canUndo(m);
            const links = linksSummary(m.moved, 3);
            const names = m.merged_names.map((x) => x || "Unnamed").join(", ");
            return (
              <li key={m.id} data-context-row="" className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 last:border-0">
                {/* The Mac app's right-click on the row: open the record kept, and the row's Undo while it's allowed. */}
                {!m.undone_at || (open && canEdit) ? (
                  <ContextOnlyMenu kind="row" label={`Actions for the merge into ${m.keep_name ?? "a record"}`}>
                    {!m.undone_at ? <MenuLink href={href(m.keep_id)}>Open {m.keep_name ?? "the record kept"}</MenuLink> : null}
                    {open && canEdit ? (
                      <MenuItem icon={<IconUndo />} disabled={busy !== null} onClick={() => void undo(m)}>
                        Undo this merge…
                      </MenuItem>
                    ) : null}
                  </ContextOnlyMenu>
                ) : null}
                <div className="min-w-0 flex-1 basis-72">
                  <p className="truncate text-ui">
                    <span className="[overflow-wrap:anywhere]">{names}</span>
                    <span className="text-fg-2"> into </span>
                    {m.undone_at ? (
                      <span>{m.keep_name ?? "a record"}</span>
                    ) : (
                      <Link href={href(m.keep_id)} className="hover:underline">
                        {m.keep_name ?? "a record"}
                      </Link>
                    )}
                  </p>
                  <p className="truncate text-meta text-fg-2">
                    {[
                      `${m.merged_by_name ?? "Someone"} · ${formatDate(m.merged_at)}`,
                      links ? `${links} moved` : null,
                      m.undone_at
                        ? `Undone by ${m.undone_by_name ?? "someone"} on ${formatDate(m.undone_at)}`
                        : open
                          ? `Undo until ${formatDate(m.undo_until)}`
                          : `Undo ended ${formatDate(m.undo_until)}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                {open && canEdit ? (
                  <Button size="sm" variant="secondary" pending={busy === m.id} disabled={busy !== null} onClick={() => void undo(m)}>
                    <IconUndo aria-hidden="true" />
                    Undo
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
