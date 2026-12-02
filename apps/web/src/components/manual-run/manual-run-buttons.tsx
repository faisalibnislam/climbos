"use client";

// "Enrich / Re-enrich" and "Check buying intent" for one record or a
// selection; each opens the manual run dialog.

import { useState, type ReactNode } from "react";
import { Button, ContextOnlyMenu, MenuItem, MenuSeparator, type ContextMenuKind } from "@/components/ui";
import { IconIntent, IconSpark } from "@/components/icons";
import { lastRunLine, type ManualKind, type ManualTarget } from "@/lib/manual-run";
import { ManualRunDialog } from "./manual-run-dialog";

export function ManualRunButtons({
  slug,
  target,
  what,
  count,
  canPay,
  kinds = ["enrich", "intent"],
  enrichedAt,
  size = "sm",
  variant = "secondary",
  contextMenu,
}: {
  slug: string;
  target: ManualTarget;
  what: string;
  count?: number | null;
  canPay: boolean;
  kinds?: readonly ManualKind[];
  /** When set, the button says Re-enrich. */
  enrichedAt?: string | null;
  size?: "sm" | "md";
  variant?: "primary" | "secondary" | "ghost";
  /**
   * The Mac app's right-click menu with the same runs (a selection's "bulk" menu, a record's): `before` and `after`
   * are the menu's other items.
   */
  contextMenu?: { kind: ContextMenuKind; label: string; before?: ReactNode; after?: ReactNode };
}) {
  const [open, setOpen] = useState<ManualKind | null>(null);
  return (
    <>
      {kinds.includes("enrich") ? (
        <Button type="button" size={size} variant={variant} onClick={() => setOpen("enrich")}>
          <IconSpark /> {enrichedAt ? "Re-enrich" : "Enrich"}
        </Button>
      ) : null}
      {kinds.includes("intent") ? (
        <Button type="button" size={size} variant={variant} onClick={() => setOpen("intent")}>
          <IconIntent /> Check buying intent
        </Button>
      ) : null}
      {contextMenu ? (
        <ContextOnlyMenu kind={contextMenu.kind} label={contextMenu.label}>
          {contextMenu.before ? (
            <>
              {contextMenu.before}
              <MenuSeparator />
            </>
          ) : null}
          {kinds.includes("enrich") ? (
            <MenuItem icon={<IconSpark />} onClick={() => setOpen("enrich")}>
              {enrichedAt ? "Re-enrich" : "Enrich"} {what}
            </MenuItem>
          ) : null}
          {kinds.includes("intent") ? <MenuItem icon={<IconIntent />} onClick={() => setOpen("intent")}>Check buying intent</MenuItem> : null}
          {contextMenu.after ? (
            <>
              <MenuSeparator />
              {contextMenu.after}
            </>
          ) : null}
        </ContextOnlyMenu>
      ) : null}
      {open ? <ManualRunDialog open onOpenChange={(o) => !o && setOpen(null)} slug={slug} kind={open} target={target} what={what} count={count} canPay={canPay} /> : null}
    </>
  );
}

/** "Enriched 3 Dec 2026 · Intent checked 1 Dec 2026" under a record's name. */
export function LastRunLine({ enrichedAt, intentCheckedAt, className = "" }: { enrichedAt?: string | null; intentCheckedAt?: string | null; className?: string }) {
  return <p className={`text-meta text-fg-2 ${className}`}>{lastRunLine(enrichedAt, intentCheckedAt)}</p>;
}
