"use client";
// A page with a list of its parts on the left and the chosen part beside it, like the settings of a computer. Each side scrolls by itself. Without room for both, `small` stands above the page instead.
import Link from "next/link";
import type { ReactNode } from "react";
import { cx, Icon, type IconName, PADDED_FRAME } from "./kit";

export type SideItem = { id: string; title: string; icon?: IconName; /** How many it holds, or another short fact. */ side?: ReactNode; /** A page of its own, so it can be opened in a new tab. */ href?: string };
export type SideGroup = { title?: string; items: SideItem[] };
const LOOK = "flex min-h-9 w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left outline-offset-[-2px]";

export function Side({ label, groups, value, onChange, head, small, narrow, children }: { label: string; groups: SideGroup[]; value: string; onChange?: (id: string) => void; /** Over the list. */ head?: ReactNode; /** Chooses the part where the list has no room. */ small: ReactNode; /** For forms: lines short enough to read. */ narrow?: boolean; children: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 border-b border-line-2 px-gutter @min-[860px]/page:hidden">{small}</div>
      <div className={cx("mx-auto flex min-h-0 w-full flex-1", PADDED_FRAME)}>
        <nav aria-label={label} className="-ml-2.5 hidden w-[260px] shrink-0 flex-col border-r border-line-2 @min-[860px]/page:flex">
          {head && <div className="flex h-12 shrink-0 items-center justify-between gap-2 pl-2.5 pr-2">{head}</div>}
          <div className={cx("flex min-h-0 flex-1 flex-col overflow-y-auto pb-10 pr-2.5", !head && "pt-4")}>
            {groups.filter((g) => g.items.length).map((g, n) => (
              <section key={g.title ?? n} className={cx(n > 0 && "pt-4")}>
                {g.title && <h3 className="px-2.5 pb-1 text-meta font-semibold text-fg-2">{g.title}</h3>}
                <ul className="flex flex-col gap-0.5">{g.items.map((i) => { const on = i.id === value, look = cx(LOOK, on ? "bg-lime-soft font-medium text-fg" : "text-fg-2 hover:bg-hover hover:text-fg"), inside = <>{i.icon && <Icon name={i.icon} size={14} className="shrink-0" />}<span className="min-w-0 flex-1 truncate">{i.title}</span>{i.side !== undefined && <span className="shrink-0 text-meta font-normal tabular-nums text-fg-2">{i.side}</span>}</>; return (
                  <li key={i.id}>{i.href ? <Link href={i.href} aria-current={on ? "page" : undefined} className={look}>{inside}</Link> : <button type="button" aria-current={on ? "true" : undefined} onClick={() => onChange?.(i.id)} className={look}>{inside}</button>}</li>
                ); })}</ul>
              </section>
            ))}
          </div>
        </nav>
        <div key={value} className="relative -mx-gutter min-h-0 min-w-0 flex-1 scroll-pb-20 overflow-y-auto px-gutter pb-28 pt-5 outline-offset-[-2px] @min-[860px]/page:ml-0 @min-[860px]/page:pl-7"><div className={cx("w-full", narrow && "max-w-[768px]")}>{children}</div></div>
      </div>
    </div>
  );
}
