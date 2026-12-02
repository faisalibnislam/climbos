"use client";

// "Check buying intent" for the company behind a Signals, Intent or Tenders
// row: a small button, or a menu item that opens the same dialog.

import { useState } from "react";
import { Button, ContextOnlyMenu, MenuItem, MenuLink } from "@/components/ui";
import { ManualRunDialog } from "./manual-run-dialog";
import { IconIntent } from "@/components/icons";

export type RecheckCompany = { id: string; name: string };

/** The row's button (Leads › Intent). In the Mac app the row's right-click menu offers Open and the same check. */
export function RecheckCompanyButton({ slug, company, canPay }: { slug: string; company: RecheckCompany; canPay: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ContextOnlyMenu kind="row" label={`Actions for ${company.name}`}>
        <MenuLink href={`/app/${slug}/leads/companies/${company.id}`}>Open {company.name}</MenuLink>
        <MenuItem icon={<IconIntent />} onClick={() => setOpen(true)}>Check buying intent</MenuItem>
      </ContextOnlyMenu>
      <Button type="button" size="sm" variant="ghost" aria-label={`Check buying intent for ${company.name}`} onClick={() => setOpen(true)}>
        <IconIntent /> Re-check
      </Button>
      {open ? <ManualRunDialog open onOpenChange={setOpen} slug={slug} kind="intent" target={{ company_ids: [company.id] }} what={company.name} count={1} canPay={canPay} /> : null}
    </>
  );
}

/** For a row's "⋯" menu: the item, and the dialog to render beside the menu. */
export function useRecheck(slug: string, company: RecheckCompany | null | undefined, canPay: boolean) {
  const [open, setOpen] = useState(false);
  return {
    item: company ? <MenuItem icon={<IconIntent />} onClick={() => setOpen(true)}>Check buying intent for {company.name}</MenuItem> : null,
    dialog: company && open ? <ManualRunDialog open onOpenChange={setOpen} slug={slug} kind="intent" target={{ company_ids: [company.id] }} what={company.name} count={1} canPay={canPay} /> : null,
  };
}
