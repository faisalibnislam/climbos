"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import type { ReactNode } from "react";
import { IconChevronRight } from "@/components/icons";

/**
 * Show/hide a section (replaces <details>). The panel stays in the page while
 * closed, so fields inside it still post with the form and find-in-page works.
 */
export function Disclosure({
  summary,
  children,
  defaultOpen = false,
  open,
  onOpenChange,
  className = "",
  summaryClassName = "",
  panelClassName = "",
  chevron = true,
  "aria-label": ariaLabel,
}: {
  summary: ReactNode;
  children: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Classes for the outer wrapper (borders, padding, cards). */
  className?: string;
  /** Classes for the clickable summary row. */
  summaryClassName?: string;
  panelClassName?: string;
  /** Show the rotating chevron before the summary. */
  chevron?: boolean;
  /** A fuller name for the summary row when several rows say the same thing ("Add the key" for each source). */
  "aria-label"?: string;
}) {
  return (
    <Collapsible.Root defaultOpen={defaultOpen} open={open} onOpenChange={(o) => onOpenChange?.(o)} className={`group/disclosure ${className}`}>
      <Collapsible.Trigger
        aria-label={ariaLabel}
        className={`flex w-full cursor-pointer select-none items-center gap-1.5 rounded-chip text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-solid focus-visible:outline-sage ${summaryClassName}`}
      >
        {chevron ? (
          <IconChevronRight className="size-3.5 shrink-0 text-fg-3 transition-transform duration-150 ease-[var(--ease)] group-data-[open]/disclosure:rotate-90" />
        ) : null}
        {summary}
      </Collapsible.Trigger>
      {/*
        Closed, the panel is hidden="until-found", which browsers draw as content-visibility: hidden, not
        display: none: the panel's own box (padding, border, background, shadow) still shows. So the panel
        itself carries no styling and panelClassName goes on the box inside it, which isn't drawn while
        closed. (Admin › Directory's Enrich popovers showed as two empty white boxes this way.)
      */}
      <Collapsible.Panel keepMounted hiddenUntilFound>
        <div className={panelClassName}>{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
