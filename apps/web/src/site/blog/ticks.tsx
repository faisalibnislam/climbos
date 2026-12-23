"use client";
// A checklist people tick off. What's ticked stays in their own browser.
import { useEffect, useState } from "react";
import { Icon } from "@/ui/kit";
import { btn, cx } from "../look";

export type Group = { name: string; items: { check: string; how: string; source?: string }[] };
export function Ticks({ id, groups }: { id: string; groups: Group[] }) {
  const key = `climbos-list-${id}`, all = groups.flatMap((g, a) => g.items.map((_, b) => `${a}.${b}`)), [on, setOn] = useState<string[]>([]), done = on.filter((x) => all.includes(x)).length;
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the browser's own memory can only be read here
  useEffect(() => { try { const kept: unknown = JSON.parse(localStorage.getItem(key) ?? "[]"); if (Array.isArray(kept)) setOn(kept.filter((x): x is string => typeof x === "string")); } catch { /* no memory */ } }, [key]);
  const keep = (next: string[]) => { setOn(next); try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* no memory */ } };
  return (
    <div>
      <div className="noprint sticky top-18 z-10 flex items-center gap-4 rounded-panel border border-line-2 bg-surface p-3 pl-5 shadow-sm">
        <p className="shrink-0 text-[15px] font-medium tabular-nums">{done} of {all.length}</p>
        <div role="progressbar" aria-label="Done" aria-valuemin={0} aria-valuemax={all.length} aria-valuenow={done} className="h-2 flex-1 overflow-hidden rounded-full bg-press"><div className="h-full rounded-full bg-leaf transition-[width] duration-300" style={{ width: `${(done / all.length) * 100}%` }} /></div>
        {done > 0 && <button type="button" onClick={() => keep([])} className="rounded-tiny text-[15px] text-fg-2 underline underline-offset-3 hover:text-fg max-sm:hidden">Clear</button>}
        <button type="button" onClick={() => print()} className={cx(btn, "border border-line-2 bg-surface hover:border-line-3 hover:bg-surface-2")}>Print</button>
      </div>
      {groups.map((g, a) => (
        <section key={g.name} className="mt-10"><h2 className="font-display text-[30px] leading-9 tracking-[-0.02em]">{g.name}</h2>
          <ul className="mt-4 divide-y divide-line-2 rounded-panel border border-line-2 bg-surface">{g.items.map((x, b) => { const k = `${a}.${b}`, yes = on.includes(k); return (
            <li key={k} className="break-inside-avoid"><label className="flex cursor-pointer gap-4 p-5 hover:bg-surface-2 sm:px-6"><input type="checkbox" checked={yes} onChange={() => keep(yes ? on.filter((v) => v !== k) : [...on, k])} className="peer sr-only" /><span aria-hidden="true" className={cx("mt-0.5 grid size-6 shrink-0 place-items-center rounded-chip border peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-sage", yes ? "border-transparent bg-lime text-lime-ink" : "border-line-3 bg-surface")}>{yes && <Icon name="check" size={12} />}</span><span><span className={cx("block text-[17px] font-medium leading-[25px]", yes && "text-fg-2 line-through decoration-1")}>{x.check}</span><span className="mt-1 block max-w-[64ch] text-[15px] leading-[23px] text-fg-2">{x.how}</span></span></label>{x.source && <a href={x.source} rel="noopener" className="noprint -mt-3 mb-4 ml-15 inline-block rounded-tiny text-[14px] text-fg-2 underline underline-offset-3 hover:text-fg sm:ml-16">Source</a>}</li>); })}</ul></section>
      ))}
    </div>
  );
}
