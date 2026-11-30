"use client";

import { Tabs as Base } from "@base-ui/react/tabs";
import { useState, type ReactNode } from "react";
import { tabClass, tabListClass } from "./link-tabs";

/*
  The one tab style (DESIGN.md Tabs): navigation between sections of a page
  or area. ui text in fg-2, the active tab in fg with a 2px fg underline that
  sits flush on the divider below. Under 768px the row scrolls sideways with
  a fade at the edge. For switching a view of the same data, use Segmented.
*/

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

// LinkTabs has no client state, so it lives in its own module: pages that only
// use it don't load the Base UI tabs.
export { LinkTabs, tabListClass, tabClass, tabActiveClass } from "./link-tabs";
