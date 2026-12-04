"use client";

// Remove from list, Remove from Companies and Restore, shared by the bulk bar, its right-click menu and the
// row "⋯" menu. No confirm: nothing is deleted, and the result toast has Undo.

import { useState, useTransition } from "react";
import { removeFromCompanies, removeFromList, restoreToCompanies, undoRemoval, type RemoveResult, type RemoveTarget } from "@/app/company-remove-actions";
import { toast } from "@/components/ui/toast";

/** Which Companies view the actions are for: All companies, a hand-picked list, a saved filter, or Removed. */
export type CompaniesView = { kind: "all" } | { kind: "list"; id: string; name: string } | { kind: "filter"; id: string; name: string } | { kind: "removed" };

export type RemoveKind = "list" | "companies" | "restore";

/** The removal a view offers: out of its hand-picked list, back from Removed, or out of Companies. */
export function removeKindFor(view: CompaniesView): RemoveKind {
  return view.kind === "list" ? "list" : view.kind === "removed" ? "restore" : "companies";
}

/** The words on the button or menu item. */
export function removeLabel(view: CompaniesView): string {
  const kind = removeKindFor(view);
  return kind === "list" ? "Remove from list" : kind === "restore" ? "Restore" : "Remove from Companies";
}

/** What the progress bar says while it runs. */
export function removeStage(kind: RemoveKind): string {
  return kind === "list" ? "Taking them out of the list" : kind === "restore" ? "Restoring them to Companies" : "Removing them from Companies";
}

/** Shows the result: an error, or what happened with Undo when it can be undone. */
export function showRemoveResult(slug: string, r: RemoveResult) {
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
            void undoRemoval(slug, batch).then((u) => toast(u.error ?? u.ok ?? "Undone", { tone: u.error ? "error" : "success" }));
          },
        }
      : undefined,
  });
}

/** Runs the view's removal on a target; `pending` and `kind` drive the progress bar. */
export function useRemoveAction(slug: string, view: CompaniesView) {
  const [pending, start] = useTransition();
  const [kind, setKind] = useState<RemoveKind>(removeKindFor(view));
  const run = (target: RemoveTarget, done?: (r: RemoveResult) => void) => {
    const k = removeKindFor(view);
    setKind(k);
    start(async () => {
      const r =
        k === "list" && view.kind === "list"
          ? await removeFromList(slug, view.id, target)
          : k === "restore"
            ? await restoreToCompanies(slug, target)
            : await removeFromCompanies(slug, target);
      showRemoveResult(slug, r);
      done?.(r);
    });
  };
  return { run, pending, kind, label: removeLabel(view) };
}
