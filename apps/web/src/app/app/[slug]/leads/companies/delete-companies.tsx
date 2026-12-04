"use client";

// Delete for companies (the bulk bar, its right-click menu and the row "⋯" menu): to the Trash for 30 days, with
// Undo. Their people stay, without a company. Ticked companies go without asking; "all matching" asks first,
// since those rows aren't all on screen.

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import type { TrashResult } from "@/app/trash-actions";
import type { ConfirmOptions } from "@/components/ui";
import { showTrashResult } from "@/components/trash/trash-toast";

const n = (x: number) => x.toLocaleString("en-GB");

/** `confirm`: the bulk bar's useConfirm(), for "all matching" (the row menu only deletes its own row). */
export function useDeleteCompanies(slug: string, confirm?: (o: ConfirmOptions) => Promise<boolean>) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const run = async (target: { ids: string[] } | { query: string; total: number }, done?: (r: TrashResult) => void) => {
    if ("query" in target) {
      const ok = !confirm || await confirm({
        title: `Delete all ${n(target.total)} matching ${target.total === 1 ? "company" : "companies"}?`,
        body: "They go to the Trash for 30 days, where they can be restored. Their people stay, without a company.",
        confirmLabel: "Delete",
        destructive: true,
      });
      if (!ok) return;
    }
    start(async () => {
      // Loaded when used, so the menus themselves need nothing from the server.
      const { deleteCompanies } = await import("@/app/trash-actions");
      const r = await deleteCompanies(slug, "query" in target ? { query: target.query } : { ids: target.ids });
      showTrashResult(slug, r, () => router.refresh());
      done?.(r);
    });
  };
  return { run: (t: { ids: string[] } | { query: string; total: number }, done?: (r: TrashResult) => void) => void run(t, done), pending };
}
