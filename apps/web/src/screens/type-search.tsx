"use client";
// The search field above the types of test on New test. What fits takes the place of the tabs until something is chosen or the field is empty again.
import { battleReady, startable, type SubjectType } from "@climbos/engine";
import { useId, useRef, useState, type ReactNode } from "react";
import { typeLook } from "@/lib/test-types";
import { searchTypes } from "@/lib/type-search";
import { Button, cx, Field, Icon, tileStep } from "@/ui/kit";

/** `battle` and `campaign` are those choices as they stand in their tabs, shown when they fit. `children` is what stands here while nothing is looked for. */
export function TypeSearch({ value, onPick, battle, campaign, children }: { value: SubjectType | null; onPick: (t: SubjectType) => void; battle?: ReactNode; campaign?: ReactNode; children: ReactNode }) {
  const [find, setFind] = useState(""), [at, setAt] = useState(0), id = useId(), list = useRef<HTMLDivElement>(null), looks = Boolean(find.trim()), found = searchTypes(find), { types } = found;
  const also = [found.battle && battle && battleReady() ? battle : null, found.campaign && campaign ? campaign : null].filter(Boolean);
  const change = (v: string) => { setFind(v); setAt(0); }, pick = (t: SubjectType) => { change(""); onPick(t); };
  const move = (by: number) => { if (!types.length) return; const to = tileStep(at, by, types.length); setAt(to); list.current?.children[to]?.scrollIntoView?.({ block: "nearest" }); };
  const keys = (e: React.KeyboardEvent) => {
    // Enter in a field would go on to the next step.
    if (e.key === "Enter") { e.preventDefault(); if (types[at]) pick(types[at]); }
    else if (e.key === "Escape" && find) { e.preventDefault(); e.stopPropagation(); change(""); }
    else if (looks && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); move(e.key === "ArrowDown" ? 1 : -1); }
  };
  return (
    <>
      <div className="relative">
        <Icon name="magnifying-glass" size={13} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-fg-3" />
        <Field label="Search the types of test" placeholder="Search, such as landing page or slides" maxLength={80} height="h-10" className="!pl-8.5 !pr-9" value={find} onChange={change} onKeyDown={keys}
          role="combobox" aria-expanded={looks && types.length > 0} aria-controls={`${id}-found`} aria-autocomplete="list" aria-activedescendant={looks && types[at] ? `${id}-${types[at]}` : undefined} />
        {find && <button type="button" aria-label="Clear search" onClick={() => change("")} className="absolute right-2 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-tiny text-fg-2 after:absolute after:-inset-2 hover:bg-hover"><Icon name="xmark" size={11} /></button>}
      </div>
      {!looks ? children : (
        <div className="flex flex-col gap-2">
          <div ref={list} role="listbox" id={`${id}-found`} aria-label="Types that fit" className="flex flex-col gap-1">
            {types.map((t, n) => { const look = typeLook(t), on = n === at; return (
              // The field keeps the keyboard, so these are only pressed.
              <div key={t} id={`${id}-${t}`} role="option" aria-selected={on} onMouseEnter={() => setAt(n)} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(t)} className={cx("flex min-w-0 cursor-pointer items-start gap-2.5 rounded-control px-3 py-2", on && "bg-hover")}>
                <Icon name={look.icon} size={14} className={cx("mt-[3px] shrink-0", on ? "text-sage" : "text-fg-2")} />
                <span className="min-w-0 flex-1"><span className="block font-medium text-fg">{look.title}</span><span className="block text-meta text-fg-2">{look.note}</span></span>
                {t === value && <span className="shrink-0 text-meta text-fg-2">Chosen</span>}
              </div>
            ); })}
          </div>
          {also.map((x, n) => <div key={n} className="flex flex-col">{x}</div>)}
          {!types.length && !also.length && <div role="status" className="flex flex-col items-start gap-2.5 rounded-card border border-line-2 px-4 py-3.5"><p><span className="block font-medium">Nothing is called “{find.trim()}” here.</span><span className="text-fg-2">Try another word, or test it as a page: paste its text, or add a PDF or a picture.</span></p>{startable("page") && <Button size="small" onClick={() => pick("page")}>Test it as a page</Button>}</div>}
        </div>
      )}
    </>
  );
}
