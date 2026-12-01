"use client";

// "Check buying intent" for the company behind a Signals, Intent or Tenders
// row: a small button, or a menu item that opens the same dialog.

import { useState } from "react";
import { Button, MenuItem } from "@/components/ui";
import { ManualRunDialog } from "./manual-run-dialog";

export type RecheckCompany = { id: string; name: string };

/** The row's button (Leads › Intent). */
export function RecheckCompanyButton({ slug, company, canPay }: { slug: string; company: RecheckCompany; canPay: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size="sm" variant="ghost" aria-label={`Check buying intent for ${company.name}`} onClick={() => setOpen(true)}>
        Re-check
      </Button>
      {open ? <ManualRunDialog open onOpenChange={setOpen} slug={slug} kind="intent" target={{ company_ids: [company.id] }} what={company.name} count={1} canPay={canPay} /> : null}
    </>
  );
}

/** For a row's "⋯" menu: the item, and the dialog to render beside the menu. */
export function useRecheck(slug: string, company: RecheckCompany | null | undefined, canPay: boolean) {
  const [open, setOpen] = useState(false);
  return {
    item: company ? <MenuItem onClick={() => setOpen(true)}>Check buying intent for {company.name}</MenuItem> : null,
    dialog: company && open ? <ManualRunDialog open onOpenChange={setOpen} slug={slug} kind="intent" target={{ company_ids: [company.id] }} what={company.name} count={1} canPay={canPay} /> : null,
  };
}
