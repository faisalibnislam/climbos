"use client";
// The frame for the email editor and the automation canvas. It covers the window, so the work has room.
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Button, cx, Icon, IconButton, useNarrow } from "./kit";

export function Workspace({ title, back, state, actions, left, right, children, names = ["Parts", "Settings"] }: { title: ReactNode; back: string; state?: string; actions: ReactNode; left?: ReactNode; right?: ReactNode; children: ReactNode; /** What the side panels are called on a narrow window. */ names?: [string, string] }) {
  const router = useRouter(), narrow = useNarrow(900), [open, setOpen] = useState<"left" | "right" | null>(null);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("[role=dialog],[role=alertdialog],[role=listbox],[role=menu]") || (e.target instanceof HTMLElement && e.target.matches("input,textarea,[contenteditable=true]"))) return; router.push(back); };
    addEventListener("keydown", key); return () => removeEventListener("keydown", key);
  }, [router, back]);
  const side = (w: "left" | "right", inside: ReactNode) => !inside ? null : narrow
    ? open === w && <div className="absolute inset-x-0 bottom-0 z-10 max-h-[70%] overflow-y-auto rounded-t-panel border-t border-line-2 bg-surface shadow-lg"><div className="sticky top-0 flex justify-end bg-surface p-1"><IconButton name="xmark" title="Close" kind="ghost" onClick={() => setOpen(null)} /></div>{inside}</div>
    : <aside className={cx("shrink-0 overflow-y-auto bg-surface", w === "left" ? "w-60 border-r border-line-2" : "w-80 border-l border-line-2")}>{inside}</aside>;
  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-shell">
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-line-2 bg-surface px-3 py-2 in-data-mac:pl-21">
        <IconButton name="chevron-left" title="Back" kind="ghost" onClick={() => router.push(back)} />
        <div className="flex min-w-0 flex-1 items-center gap-2"><div className="min-w-0 truncate font-medium">{title}</div>{state && <span role="status" className="flex shrink-0 items-center gap-1 text-meta text-fg-2">{state === "Saved" && <Icon name="check" size={10} />}{state}</span>}</div>
        {narrow && left && <Button size="small" onClick={() => setOpen(open === "left" ? null : "left")}>{names[0]}</Button>}{narrow && right && <Button size="small" onClick={() => setOpen(open === "right" ? null : "right")}>{names[1]}</Button>}
        {actions}
      </header>
      <div className="relative flex min-h-0 flex-1">{side("left", left)}<main className="relative min-w-0 flex-1 overflow-auto">{children}</main>{side("right", right)}</div>
    </div>
  );
}
