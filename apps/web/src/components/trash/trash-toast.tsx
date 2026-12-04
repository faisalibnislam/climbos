"use client";

// The result of a delete: "Moved … to the Trash." with Undo (restoreFromTrash). showTrashResult is for deletes that
// stay on the page; TrashedToast shows it on the page a delete redirected to (?trashed=<item>, lib/trash.ts).

import { useEffect, useRef } from "react";
import { useParams, usePathname, useRouter, useSearchParams } from "next/navigation";
import type { TrashResult } from "@/app/trash-actions";
import { toast } from "@/components/ui/toast";
import { TRASHED_PARAM } from "@/lib/trash";

/** Undo: puts the item back and says what happened. */
export function undoTrash(slug: string, item: string, after?: () => void): void {
  // Loaded when it's pressed: the toast itself needs nothing from the server.
  void import("@/app/trash-actions").then(({ restoreFromTrash }) => restoreFromTrash(slug, item)).then(
    (u) => {
      toast(u.error ?? u.ok ?? "Restored", { tone: u.error ? "error" : "success" });
      if (!u.error) after?.();
    },
    () => toast("We couldn't restore it. Try again.", { tone: "error" }),
  );
}

/** Shows a delete's result: the error, or what went to the Trash with Undo. */
export function showTrashResult(slug: string, r: TrashResult, after?: () => void): void {
  if (r.error) {
    toast(r.error, { tone: "error" });
    return;
  }
  const item = r.undo;
  toast(r.ok ?? "Moved to the Trash.", {
    tone: "success",
    description: "It stays in the Trash for 30 days.",
    action: item ? { label: "Undo", onClick: () => undoTrash(slug, item, after) } : undefined,
  });
}

/** Mounted once in the app shell: after a delete that moved to another page, the result with Undo. */
export function TrashedToast() {
  const sp = useSearchParams();
  const params = useParams<{ slug?: string }>();
  const path = usePathname();
  const router = useRouter();
  const shown = useRef<string | null>(null);
  const item = sp.get(TRASHED_PARAM);
  const slug = typeof params.slug === "string" ? params.slug : null;
  useEffect(() => {
    if (!item || !slug || shown.current === item) return;
    shown.current = item;
    showTrashResult(slug, { ok: "Moved to the Trash.", undo: item }, () => router.refresh());
    // The address goes back to what it was, so a reload doesn't show it again.
    const rest = new URLSearchParams(sp.toString());
    rest.delete(TRASHED_PARAM);
    router.replace(rest.size ? `${path}?${rest}` : path, { scroll: false });
  }, [item, slug, sp, path, router]);
  return null;
}
