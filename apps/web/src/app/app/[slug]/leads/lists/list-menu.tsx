"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState, useTransition } from "react";
import { deleteList } from "@/app/leads-enrich-actions";
import { emailList } from "@/app/list-actions";
import { DropdownMenu, MenuItem, MenuSeparator, buttonClass, toast, useConfirm } from "@/components/ui";
import { WaitBar } from "@/components/leads/wait-bar";
import { showTrashResult } from "@/components/trash/trash-toast";
import { MoreGlyph } from "../toolbar";
import { RENAME_LIST_EVENT } from "./list-name";

/** The "⋯" menu on a list: see who's on it, rename it, email it, or delete it (after asking). */
export function ListRowMenu({ slug, id, name, canEdit, people = false }: { slug: string; id: string; name: string; canEdit: boolean; people?: boolean }) {
  const router = useRouter();
  const ask = useConfirm();
  const [emailing, startEmail] = useTransition();
  const [stage, setStage] = useState("");
  const remove = async () => {
    const ok = await ask({ title: `Delete the list "${name}"?`, body: `It goes to the Trash for 30 days. Its ${people ? "people" : "companies"} stay in your leads.`, confirmLabel: "Delete list", destructive: true });
    if (!ok) return;
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("id", id);
    startTransition(async () => {
      const r = await deleteList(undefined, fd);
      showTrashResult(slug, r ?? {}, () => router.refresh());
    });
  };
  // "Email this list": a new campaign draft with this list already picked on its People step.
  const email = () =>
    startEmail(async () => {
      setStage(`Starting a campaign for "${name}"`);
      const r = await emailList(slug, id);
      if ("error" in r) {
        toast(r.error, { tone: "error" });
        return;
      }
      setStage("Opening the campaign");
      router.push(r.href);
    });
  return (
    <>
      {/* contextMenu: also the row's right-click menu in the Mac app. */}
      <DropdownMenu
        align="end"
        contextMenu="row"
        trigger={
          <button type="button" aria-label={`Actions for ${name}`} className={buttonClass("ghost", "md", "w-8 px-0")}>
            <MoreGlyph />
          </button>
        }
      >
        <MenuItem onClick={() => router.push(people ? `/app/${slug}/leads/contacts?list=${id}` : `/app/${slug}/leads/companies?list=${id}`)}>{people ? "See people" : "See companies"}</MenuItem>
        {canEdit ? (
          <>
            <MenuItem onClick={() => window.dispatchEvent(new CustomEvent(RENAME_LIST_EVENT, { detail: id }))}>Rename</MenuItem>
            <MenuItem onClick={email} disabled={emailing}>
              Email this list
            </MenuItem>
            <MenuSeparator />
            <MenuItem tone="danger" onClick={() => void remove()}>
              Delete list
            </MenuItem>
          </>
        ) : null}
      </DropdownMenu>
      <WaitBar pending={emailing} label={stage || "Starting a campaign"} />
    </>
  );
}
