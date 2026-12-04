"use client";

// The Trash page's Restore, Delete forever and Empty Trash. Deleting forever asks first (in the app, never the
// browser's dialog); restoring doesn't.

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { deleteForever, restoreFromTrash } from "@/app/trash-actions";
import { Button, toast, useConfirm } from "@/components/ui";
import { ProgressBar } from "@/components/progress";
import { useSlow } from "@/lib/use-slow";

export function TrashRowActions({ slug, id, label, canRestore, canPurge }: { slug: string; id: string; label: string; canRestore: boolean; canPurge: boolean }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const slow = useSlow(pending);
  const restore = () =>
    start(async () => {
      const r = await restoreFromTrash(slug, id);
      toast(r.error ?? r.ok ?? "Restored", { tone: r.error ? "error" : "success" });
      router.refresh();
    });
  const purge = async () => {
    const ok = await confirm({ title: `Delete "${label}" forever?`, body: "It can't be restored after this.", confirmLabel: "Delete forever", destructive: true });
    if (!ok) return;
    start(async () => {
      const r = await deleteForever(slug, [id]);
      toast(r.error ?? r.ok ?? "Deleted", { tone: r.error ? "error" : "success" });
      router.refresh();
    });
  };
  if (!canRestore && !canPurge) return null;
  return (
    <span className="flex items-center justify-end gap-2">
      {pending && slow ? <span className="w-16"><ProgressBar label="Working" /></span> : null}
      {canRestore ? (
        <Button size="sm" variant="secondary" onClick={restore} disabled={pending}>
          Restore
        </Button>
      ) : null}
      {canPurge ? (
        <Button size="sm" variant="ghost" onClick={purge} disabled={pending}>
          Delete forever
        </Button>
      ) : null}
    </span>
  );
}

export function EmptyTrashButton({ slug, count }: { slug: string; count: number }) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const slow = useSlow(pending);
  const run = async () => {
    const ok = await confirm({
      title: "Empty the Trash?",
      body: `${count === 1 ? "The 1 item" : `All ${count.toLocaleString("en-GB")} items`} in it go for good. They can't be restored after this.`,
      confirmLabel: "Empty Trash",
      destructive: true,
    });
    if (!ok) return;
    start(async () => {
      const r = await deleteForever(slug, null);
      toast(r.error ?? r.ok ?? "Emptied", { tone: r.error ? "error" : "success" });
      router.refresh();
    });
  };
  return (
    <span className="flex items-center gap-2">
      {pending && slow ? <span className="w-24"><ProgressBar label="Emptying the Trash" /></span> : null}
      <Button variant="secondary" onClick={run} pending={pending} disabled={pending}>
        Empty Trash
      </Button>
    </span>
  );
}
