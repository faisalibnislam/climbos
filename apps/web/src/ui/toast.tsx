"use client";
// Short notes at the bottom of the page, and the one place ⌘Z undoes from.
import { useEffect, useSyncExternalStore } from "react";
import { cx, Icon } from "./kit";

type Toast = { id: number; text: string; tone: "plain" | "red"; action?: { title: string; onClick: () => void }; undo?: () => void; until: number; left: number };
let list: Toast[] = [], next = 1, held = false;
const none: Toast[] = [], listeners = new Set<() => void>(), set = (l: Toast[]) => { list = l; listeners.forEach((f) => f()); };
const close = (id: number) => set(list.filter((t) => t.id !== id));

export function toast(t: { text: string; tone?: "plain" | "red"; action?: { title: string; onClick: () => void }; seconds?: number; undo?: () => void }) {
  const left = t.tone === "red" ? Number.POSITIVE_INFINITY : (t.seconds ?? (t.action ? 8 : 4)) * 1000;
  set([...list, { id: next++, text: t.text, tone: t.tone ?? "plain", action: t.action, undo: t.undo, left, until: Date.now() + left }].slice(-3));
  return next - 1;
}
/** Says what changed and offers to put it back, with a click or ⌘Z. */
export function undoable({ text, undo }: { text: string; undo: () => Promise<void> }) {
  const back = () => { close(id); void undo().then(() => toast({ text: "Put back.", seconds: 2 }), (e: unknown) => toast({ text: `That couldn’t be undone. ${e instanceof Error ? e.message : ""}`.trim(), tone: "red" })); };
  const id: number = toast({ text, action: { title: "Undo", onClick: back }, undo: back });
}

/** Mounted once in the shell. */
export function Toasts() {
  const now = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => list, () => none);
  useEffect(() => {
    const timer = setInterval(() => { if (held) { const n = Date.now(); for (const t of list) t.until = n + t.left; return; } const n = Date.now(); for (const t of list) t.left = t.until - n; if (list.some((t) => t.left <= 0)) set(list.filter((t) => t.left > 0)); }, 250);
    const key = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.target.tagName));
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !typing) { const t = list.findLast((x) => x.undo); if (t) { e.preventDefault(); t.undo!(); } }
      if (e.key === "Escape" && list.length && !e.defaultPrevented && !typing) close(list.at(-1)!.id);
    };
    addEventListener("keydown", key);
    return () => { clearInterval(timer); removeEventListener("keydown", key); };
  }, []);
  return (
    <div onMouseEnter={() => { held = true; }} onMouseLeave={() => { held = false; }} onFocus={() => { held = true; }} onBlur={() => { held = false; }} className="pointer-events-none fixed bottom-[calc(16px+env(safe-area-inset-bottom))] left-4 right-4 z-60 flex flex-col items-start gap-2 md:left-64 print:hidden">
      {now.map((t) => (
        <div key={t.id} role={t.tone === "red" ? "alert" : "status"} className={cx("toast pointer-events-auto flex min-h-10 w-full items-center gap-3 rounded-control px-3 py-2 text-ui shadow-md md:w-auto md:min-w-80 md:max-w-105", t.tone === "red" ? "bg-red-soft text-red" : "bg-lime-ink text-white")}>
          <span className="min-w-0 flex-1 break-words">{t.text}</span>
          {t.action && <button type="button" onClick={() => { const a = t.action!; close(t.id); a.onClick(); }} className="rounded-tiny font-medium underline underline-offset-2">{t.action.title}</button>}
          {(t.tone === "red" || t.action) && <button type="button" aria-label="Close" onClick={() => close(t.id)} className="grid size-6 place-items-center rounded-tiny opacity-70 hover:opacity-100"><Icon name="xmark" size={11} /></button>}
        </div>
      ))}
    </div>
  );
}
