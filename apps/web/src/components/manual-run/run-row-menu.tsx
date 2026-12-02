"use client";

// A row's right-click menu in the Mac app for lists whose rows have no "⋯" (Leads › Opportunities): the row's own
// links, then Enrich and Check buying intent for the row alone (the same dialog as the selection bar).

import { useState, type ReactNode } from "react";
import { ContextOnlyMenu, MenuItem, MenuLink, MenuSeparator } from "@/components/ui";
import { IconIntent, IconSpark } from "@/components/icons";
import type { ManualKind, ManualTarget } from "@/lib/manual-run";
import { ManualRunDialog } from "./manual-run-dialog";

export function RunRowMenu({
  slug,
  label,
  links,
  target,
  what,
  canPay,
  kinds = ["enrich", "intent"],
  children,
}: {
  slug: string;
  /** For screen readers: "Actions for …". */
  label: string;
  links: { href: string; label: string }[];
  /** Null: no runs (a viewer). */
  target: ManualTarget | null;
  what: string;
  canPay: boolean;
  kinds?: readonly ManualKind[];
  /** More items (copy items), after the links. */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState<ManualKind | null>(null);
  return (
    <>
      <ContextOnlyMenu kind="row" label={label}>
        {links.map((l) => (
          <MenuLink key={l.href} href={l.href}>
            {l.label}
          </MenuLink>
        ))}
        {children}
        {target ? (
          <>
            <MenuSeparator />
            {kinds.includes("enrich") ? (
              <MenuItem icon={<IconSpark />} onClick={() => setOpen("enrich")}>
                Enrich
              </MenuItem>
            ) : null}
            {kinds.includes("intent") ? <MenuItem icon={<IconIntent />} onClick={() => setOpen("intent")}>Check buying intent</MenuItem> : null}
          </>
        ) : null}
      </ContextOnlyMenu>
      {open && target ? <ManualRunDialog open onOpenChange={(o) => !o && setOpen(null)} slug={slug} kind={open} target={target} what={what} count={1} canPay={canPay} /> : null}
    </>
  );
}
