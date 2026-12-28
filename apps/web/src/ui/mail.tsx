"use client";
// A list and a reading pane, laid out like a mail app: a line between them, each scrolling by itself. Where both don't fit, the list comes first and what is chosen opens over it, with a way back.
// The address says which one is open (after the #), so a link, a comment and Back all lead to it.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Button, cx, IconButton, PADDED_FRAME } from "./kit";

export type Letter = { id: string; name: string };
/** The part of the address that says what is open. */
export const letterAsked = () => { if (typeof location === "undefined") return ""; try { return decodeURIComponent(location.hash.slice(1)); } catch { return ""; } };
const BESIDE = 740;
type Row = (e: Letter, inside: ReactNode, /** An id on the page, for links that scroll to it. */ mark?: string) => ReactNode;

export function Mail<T extends Letter>({ label, entries, head, list, foot, where, tools, notice, children }: {
  /** What the list holds, and what the way back is called. */ label: string; entries: T[]; /** Over the list: its order and filters. */ head: ReactNode; list: (row: Row, heading: (text: string, count?: number) => ReactNode) => ReactNode; foot?: ReactNode;
  /** Beside the arrows, such as “2 of 14”. */ where: (e: T, at: number) => string; tools?: (e: T) => ReactNode; notice?: ReactNode; children: (e: T) => ReactNode;
}) {
  const [picked, setPicked] = useState(letterAsked), [beside, setBeside] = useState(true), box = useRef<HTMLDivElement>(null), rows = useRef<HTMLDivElement>(null), read = useRef<HTMLDivElement>(null), last = useRef(0);
  const found = entries.findIndex((e) => e.id === picked);
  // Beside the list there is always one open. When the open one leaves the list, the next one takes its place, as in a mail app.
  const at = found >= 0 ? found : beside && entries.length ? (picked ? Math.min(last.current, entries.length - 1) : 0) : -1, chosen = at >= 0 ? entries[at]! : undefined;
  useEffect(() => { if (found >= 0) last.current = found; }, [found]);
  useLayoutEffect(() => { const el = box.current; if (!el || typeof ResizeObserver === "undefined") return; const fit = () => { if (el.clientWidth) setBeside(el.clientWidth >= BESIDE); }, seen = new ResizeObserver(fit); fit(); seen.observe(el); return () => seen.disconnect(); }, []);
  // A link from another page writes the address only after this has drawn once.
  useEffect(() => { const hear = () => setPicked(letterAsked()); if (letterAsked()) hear(); addEventListener("hashchange", hear); return () => removeEventListener("hashchange", hear); }, []);
  const open = (to: string) => {
    history[beside ? "replaceState" : "pushState"](null, "", `${location.pathname}${location.search}#${encodeURIComponent(to)}`); setPicked(to);
    if (!beside) requestAnimationFrame(() => read.current?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true }));
  };
  const back = () => { const was = chosen?.id ?? ""; history.replaceState(null, "", `${location.pathname}${location.search}`); setPicked(""); requestAnimationFrame(() => [...(rows.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])].find((e) => e.dataset.entry === was)?.focus()); };
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key], all = [...(rows.current?.querySelectorAll<HTMLElement>("[data-entry]") ?? [])], here = all.indexOf(document.activeElement as HTMLElement);
    if (here < 0 || e.metaKey || e.ctrlKey || e.altKey || (!step && e.key !== "Home" && e.key !== "End")) return;
    e.preventDefault();
    const next = all[step ? Math.min(all.length - 1, Math.max(0, here + step)) : e.key === "Home" ? 0 : all.length - 1]!;
    next.focus(); next.scrollIntoView?.({ block: "nearest" });
    if (beside) open(next.dataset.entry!);
  };
  const row: Row = (e, inside, mark) => { const on = chosen?.id === e.id; return (
    <li key={e.id} id={mark} className="relative after:absolute after:inset-x-2.5 after:bottom-0 after:h-px after:bg-line last:after:hidden">
      <button type="button" data-entry={e.id} aria-current={on ? "true" : undefined} tabIndex={on || (!chosen && e.id === entries[0]?.id) ? 0 : -1} onClick={() => open(e.id)} className={cx("relative z-[1] block w-full rounded-control px-2.5 py-2.5 text-left outline-offset-[-2px]", on ? "bg-lime-soft" : "hover:bg-hover")}>{inside}</button>
    </li>
  ); };
  const heading = (text: string, count?: number) => <h3 className="flex items-baseline justify-between gap-3 px-2.5 pb-1.5 pt-5 text-meta font-semibold text-fg-2"><span className="min-w-0 truncate">{text}</span>{count !== undefined && <span className="font-normal tabular-nums">{count}</span>}</h3>;
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      {notice && <div className={cx("mx-auto w-full shrink-0 has-[>div>div]:pt-3", PADDED_FRAME)}>{notice}</div>}
      <div className={cx("mx-auto flex min-h-0 w-full flex-1", PADDED_FRAME)}>
        {(beside || !chosen) && <nav aria-label={label} className={cx("-ml-2.5 flex min-h-0 flex-col", beside ? "w-[350px] shrink-0 border-r border-line-2" : "-mr-2.5 min-w-0 flex-1")}>
          <div className="flex h-12 shrink-0 items-center justify-between gap-2 pr-2">{head}</div>
          <div ref={rows} onKeyDown={keys} className="min-h-0 flex-1 overflow-y-auto pb-24 pr-2.5">{list(row, heading)}{foot && <div className="px-2.5 pt-5 text-meta text-fg-2">{foot}</div>}</div>
        </nav>}
        {chosen && <div className="-mr-[var(--page-gutter)] flex min-h-0 min-w-0 flex-1 flex-col">
          <div className={cx("flex h-12 shrink-0 items-center gap-1 border-b border-line-2 pr-gutter", beside && "pl-5")}>
            {!beside && <Button kind="ghost" size="small" icon="chevron-left" className="-ml-2.5" onClick={back}>{label}</Button>}
            <span className={cx("truncate text-meta tabular-nums text-fg-2", !beside && "ml-auto")}>{where(chosen, at)}</span>
            <IconButton name="chevron-left" title="Previous" kind="ghost" disabled={at <= 0} onClick={() => open(entries[at - 1]!.id)} className="rotate-90" /><IconButton name="chevron-right" title="Next" kind="ghost" disabled={at >= entries.length - 1} onClick={() => open(entries[at + 1]!.id)} className="rotate-90" />
            {tools && <span className={cx("flex min-w-0 items-center gap-1", beside && "ml-auto")}>{tools(chosen)}</span>}
          </div>
          <div ref={read} key={chosen.id} data-report data-selectable role="region" aria-label={chosen.name} tabIndex={0} className={cx("@container/read min-h-0 flex-1 overflow-y-auto pb-28 pr-gutter pt-5 outline-offset-[-2px]", beside && "pl-7")}>{children(chosen)}</div>
        </div>}
      </div>
    </div>
  );
}
/** The title of what is open. */
export const LetterTitle = ({ children }: { children: ReactNode }) => <h2 tabIndex={-1} className="text-pretty break-words text-[22px] font-semibold leading-7 tracking-[-0.015em] outline-none">{children}</h2>;
/** One row of the list: a line of facts, the title, and the start of what it says. */
export const LetterRow = ({ fact, side, title, text }: { fact: ReactNode; side?: ReactNode; title: string; text?: string }) => <>
  <span className="flex items-center justify-between gap-3 text-meta"><span className="flex min-w-0 items-center gap-1.5 font-medium">{fact}</span>{side && <span className="min-w-0 truncate tabular-nums text-fg-2">{side}</span>}</span>
  <span className="mt-0.5 line-clamp-2 break-words font-semibold">{title}</span>
  {text && <span className="mt-0.5 line-clamp-2 break-words text-meta text-fg-2">{text}</span>}
</>;
