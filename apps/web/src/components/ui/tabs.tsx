"use client";

import { Tabs as Base } from "@base-ui/react/tabs";
import type { ReactNode } from "react";
import { segmentItemClass, segmentListClass } from "./styles";

/**
 * A segmented control that switches panels ("Add one" / "Import many").
 * Arrow keys move between tabs. For tabs that change the URL, use links
 * styled with segmentListClass / segmentItemClass instead.
 */
export function Tabs({
  tabs,
  defaultValue,
  label,
  className = "",
  listClassName = "",
  actions,
}: {
  tabs: { value: string; label: ReactNode; content: ReactNode }[];
  defaultValue?: string;
  /** Accessible name for the tab list. */
  label: string;
  className?: string;
  listClassName?: string;
  /** Extra content shown at the end of the tab row. */
  actions?: ReactNode;
}) {
  return (
    <Base.Root defaultValue={defaultValue ?? tabs[0]?.value} className={`flex min-w-0 flex-col gap-4 ${className}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Base.List aria-label={label} className={`${segmentListClass} ${listClassName}`}>
          {tabs.map((t) => (
            <Base.Tab key={t.value} value={t.value} className={`${segmentItemClass} data-[active]:bg-surface data-[active]:text-fg data-[active]:shadow-xs data-[active]:ring-1 data-[active]:ring-line-2`}>
              {t.label}
            </Base.Tab>
          ))}
        </Base.List>
        {actions}
      </div>
      {tabs.map((t) => (
        <Base.Panel key={t.value} value={t.value} className="min-w-0 outline-none">
          {t.content}
        </Base.Panel>
      ))}
    </Base.Root>
  );
}
