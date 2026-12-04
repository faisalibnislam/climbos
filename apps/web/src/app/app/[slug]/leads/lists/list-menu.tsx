"use client";

import { useRouter } from "next/navigation";
import { startTransition } from "react";
import { deleteList } from "@/app/leads-enrich-actions";
import { DropdownMenu, MenuItem, MenuSeparator, buttonClass, useConfirm } from "@/components/ui";
import { showTrashResult } from "@/components/trash/trash-toast";
import { MoreGlyph } from "../toolbar";

/** The "⋯" menu on a list: see its companies, email it, or delete it (after asking). */
export function ListRowMenu({ slug, id, name, canEdit }: { slug: string; id: string; name: string; canEdit: boolean }) {
  const router = useRouter();
  const ask = useConfirm();
  const remove = async () => {
    const ok = await ask({ title: `Delete the list "${name}"?`, body: "It goes to the Trash for 30 days. Its companies stay in your leads.", confirmLabel: "Delete list", destructive: true });
    if (!ok) return;
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("id", id);
    startTransition(async () => {
      const r = await deleteList(undefined, fd);
      showTrashResult(slug, r ?? {}, () => router.refresh());
    });
  };
  return (
    // contextMenu: also the row's right-click menu in the Mac app.
    <DropdownMenu
      align="end"
      contextMenu="row"
      trigger={
        <button type="button" aria-label={`Actions for ${name}`} className={buttonClass("ghost", "md", "w-8 px-0")}>
          <MoreGlyph />
        </button>
      }
    >
      <MenuItem onClick={() => router.push(`/app/${slug}/leads/companies?list=${id}`)}>See companies</MenuItem>
      {canEdit ? (
        <>
          <MenuItem onClick={() => router.push(`/app/${slug}/outreach/campaigns`)}>Email this list</MenuItem>
          <MenuSeparator />
          <MenuItem tone="danger" onClick={() => void remove()}>
            Delete list
          </MenuItem>
        </>
      ) : null}
    </DropdownMenu>
  );
}
