"use client";

import { Tabs as Base } from "@base-ui/react/tabs";
import Link from "next/link";
import { useState, type ReactNode } from "react";

/*
  The one tab style (DESIGN.md Tabs): navigation between sections of a page
  or area. ui text in fg-2, the active tab in fg with a 2px fg underline that
  sits flush on the divider below. Under 768px the row scrolls sideways with
  a fade at the edge. For switching a view of the same data, use Segmented.
*/

export const tabListClass =
  "scroll-fade-x relative flex min-w-0 items-stretch gap-4 overflow-x-auto border-b border-line [--fade-right:24px] [scrollbar-width:none] md:[--fade-right:0px] [&::-webkit-scrollbar]:hidden";
export const tabClass =
  "relative -mb-px inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent text-ui text-fg-2 hover:text-fg focus-visible:outline-offset-[-2px] focus-visible:rounded-tiny";
// border-b-fg, not border-fg: it must win over border-transparent in tabClass.
export const tabActiveClass = "border-b-fg text-fg";

/**
 * Tabs that switch panels on the page. Arrow keys move between tabs; the
 * underline slides between tabs with a pointer and jumps with the keyboard.
 */
export function Tabs({
  tabs,
  defaultValue,
  value,
  onValueChange,
  label,
  className = "",
  listClassName = "",
  actions,
}: {
  tabs: { value: string; label: ReactNode; content: ReactNode }[];
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  /** Accessible name for the tab list. */
  label: string;
  className?: string;
  listClassName?: string;
  /** Extra content shown at the end of the tab row. */
  actions?: ReactNode;
}) {
  const [keyboard, setKeyboard] = useState(false);
  return (
    <Base.Root
      defaultValue={value === undefined ? (defaultValue ?? tabs[0]?.value) : undefined}
      value={value}
      onValueChange={(v) => onValueChange?.(v as string)}
      className={`flex min-w-0 flex-col gap-4 ${className}`}
    >
      <div className="flex min-w-0 items-end justify-between gap-2 border-b border-line">
        <Base.List
          aria-label={label}
          onKeyDownCapture={() => setKeyboard(true)}
          onPointerDownCapture={() => setKeyboard(false)}
          className={`${tabListClass} border-b-0 ${listClassName}`}
        >
          {tabs.map((t) => (
            <Base.Tab key={t.value} value={t.value} className={`${tabClass} data-[active]:text-fg`}>
              {t.label}
            </Base.Tab>
          ))}
          <Base.Indicator
            data-instant={keyboard || undefined}
            className="absolute bottom-0 left-0 h-0.5 w-(--active-tab-width) translate-x-(--active-tab-left) bg-fg transition-[translate,width] duration-(--dur-move) ease-in-out data-[instant]:transition-none"
          />
        </Base.List>
        {actions ? <div className="flex shrink-0 items-center gap-2 pb-1">{actions}</div> : null}
      </div>
      {tabs.map((t) => (
        <Base.Panel key={t.value} value={t.value} className="min-w-0 outline-none">
          {t.content}
        </Base.Panel>
      ))}
    </Base.Root>
  );
}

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
