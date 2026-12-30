"use client";
// The list of sections: beside the page on a wide screen, and a menu that stays under the bar on a small one.
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/ui/kit";
import { cx, wrap } from "../look";

export type Section = { id: string; name: string };
/** The section being read: the last one whose heading has passed the upper third of the window. */
function useHere(list: Section[]) {
  const [here, setHere] = useState(list[0]!.id);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0; const line = innerHeight * 0.34, end = scrollY + innerHeight >= document.getElementById("brand-end")!.getBoundingClientRect().bottom + scrollY;
      const passed = list.filter((s) => document.getElementById(s.id)!.getBoundingClientRect().top <= line); setHere(end ? list.at(-1)!.id : (passed.at(-1) ?? list[0]!).id);
    };
    const soon = () => { frame ||= requestAnimationFrame(look); };
    look(); addEventListener("scroll", soon, { passive: true }); addEventListener("resize", soon);
    return () => { cancelAnimationFrame(frame); removeEventListener("scroll", soon); removeEventListener("resize", soon); };
  }, [list]);
  return here;
}
/** A jump puts the keyboard where the eye goes. The address and the scrolling are the browser's own work. */
const land = (id: string) => requestAnimationFrame(() => document.getElementById(id)?.focus({ preventScroll: true }));

export function Beside({ list }: { list: Section[] }) {
  const here = useHere(list);
  return (
    <nav aria-label="On this page" className="sticky top-24 hidden self-start lg:block">
      <ul className="space-y-0.5">
        {list.map((s) => <li key={s.id}><a href={`#${s.id}`} aria-current={here === s.id ? "location" : undefined} onClick={() => land(s.id)} className={cx("relative flex h-9 items-center rounded-chip pl-4 pr-3 text-[14px]", here === s.id ? "bg-lime-soft font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg")}>{here === s.id && <span aria-hidden="true" className="absolute inset-y-2 left-1.5 w-0.5 rounded-full bg-leaf" />}{s.name}</a></li>)}
      </ul>
      <a href="#top" onClick={() => land("top")} className="mt-5 inline-flex rounded-tiny pl-4 text-[14px] text-fg-2 underline-offset-3 hover:text-fg hover:underline">Back to top</a>
    </nav>
  );
}
export function Above({ list }: { list: Section[] }) {
  const here = useHere(list), [open, setOpen] = useState(false), box = useRef<HTMLElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current!.contains(e.target as Node)) setOpen(false); }, key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    addEventListener("pointerdown", away); addEventListener("keydown", key); return () => { removeEventListener("pointerdown", away); removeEventListener("keydown", key); };
  }, [open]);
  return (
    <nav ref={box} aria-label="On this page" className="pointer-events-none sticky top-17 z-30 h-12 lg:hidden" onBlur={(e) => { if (e.relatedTarget && !box.current!.contains(e.relatedTarget)) setOpen(false); }}>
      <div className={wrap}>
        <div className="pointer-events-auto relative">
          <button ref={button} type="button" aria-expanded={open} aria-controls="brand-jump" onClick={() => setOpen(!open)} className="flex h-12 w-full items-center gap-2 rounded-panel border border-line-2 bg-surface px-4 text-[15px] shadow-sm"><span className="text-fg-2">Jump to section</span><span className="ml-auto font-medium">{list.find((s) => s.id === here)!.name}</span><Icon name="chevron-down" size={10} className={cx("transition-transform duration-150", open && "rotate-180")} /></button>
          <ul id="brand-jump" hidden={!open} className="absolute inset-x-0 top-full mt-2 max-h-[calc(100dvh-160px)] overflow-y-auto rounded-panel border border-line-2 bg-surface p-1.5 shadow-lg">
            {[...list, { id: "top", name: "Back to top" }].map((s) => <li key={s.id}><a href={`#${s.id}`} aria-current={here === s.id ? "location" : undefined} onClick={() => { setOpen(false); land(s.id); }} className={cx("flex h-11 items-center rounded-control px-3 text-[15px]", here === s.id ? "bg-lime-soft font-medium" : "text-fg-2 hover:bg-hover")}>{s.name}{here === s.id && <Icon name="check" size={13} className="ml-auto" />}</a></li>)}
          </ul>
        </div>
      </div>
    </nav>
  );
}
