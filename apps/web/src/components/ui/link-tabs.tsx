import Link from "next/link";
import type { ReactNode } from "react";

/*
  The one tab look (DESIGN.md Tabs), for tabs where each tab is a page. No
  client state, so server pages and small client components can use it
  without loading the Base UI tabs that ui/tabs.tsx needs.
*/

export const tabListClass =
  "scroll-fade-x relative flex min-w-0 items-stretch gap-4 overflow-x-auto border-b border-line [--fade-right:24px] [scrollbar-width:none] md:[--fade-right:0px] [&::-webkit-scrollbar]:hidden";
export const tabClass =
  "relative -mb-px inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent text-ui text-fg-2 hover:text-fg focus-visible:outline-offset-[-2px] focus-visible:rounded-tiny";
// border-b-fg, not border-fg: it must win over border-transparent in tabClass.
export const tabActiveClass = "border-b-fg text-fg";

/**
 * Tabs where each tab is a page (Leads › Companies). The active one is
 * marked aria-current. Put it flush under the page header.
 */
export function LinkTabs({
  items,
  className = "",
  "aria-label": ariaLabel,
}: {
  items: { href: string; label: ReactNode; active: boolean; count?: number }[];
  className?: string;
  "aria-label": string;
}) {
  return (
    <nav aria-label={ariaLabel} className={`${tabListClass} px-gutter ${className}`}>
      {items.map((it) => (
        <Link key={it.href} href={it.href} aria-current={it.active ? "page" : undefined} className={`${tabClass} ${it.active ? tabActiveClass : ""}`}>
          {it.label}
          {it.count ? <span className="tnum grid h-4 min-w-4 place-items-center rounded-full bg-hover px-1 text-caption text-fg-2">{it.count}</span> : null}
        </Link>
      ))}
    </nav>
  );
}
