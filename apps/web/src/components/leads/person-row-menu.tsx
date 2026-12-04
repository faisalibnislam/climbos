"use client";

// Leads › People: a person row's right-click menu in the Mac app (the row has no "⋯"; its actions are its links,
// copy buttons and the selection bar's runs): Open, Open company, Copy email / phone / LinkedIn, and when the person
// may edit, Edit (the same dialog as the person page), Enrich and Check buying intent for this one person.

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ContextOnlyMenu, CopyMenuItem, MenuItem, MenuSeparator, OpenMenuItem } from "@/components/ui";
import { IconIntent, IconSpark } from "@/components/icons";
import { ManualRunDialog } from "@/components/manual-run/manual-run-dialog";
import { PersonEditLoader } from "./person-edit-dialog";
import type { ManualKind } from "@/lib/manual-run";

export function PersonRowMenu({
  slug,
  person,
  canEdit,
  canPay,
}: {
  slug: string;
  person: { id: string; full_name: string | null; email: string | null; phone?: string | null; linkedin_url?: string | null; company_id: string | null; company_name: string | null };
  canEdit: boolean;
  canPay: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState<ManualKind | null>(null);
  const [editing, setEditing] = useState(false);
  const name = person.full_name || person.email || "this person";
  const contact = person.email || person.phone || person.linkedin_url;
  return (
    <>
      <ContextOnlyMenu kind="row" label={`Actions for ${name}`}>
        <MenuItem onClick={() => router.push(`/app/${slug}/leads/contacts/${person.id}`)}>Open</MenuItem>
        {person.company_id ? <MenuItem onClick={() => router.push(`/app/${slug}/leads/companies/${person.company_id}`)}>Open {person.company_name || "company"}</MenuItem> : null}
        {contact ? <MenuSeparator /> : null}
        <CopyMenuItem label="email" value={person.email} />
        <CopyMenuItem label="phone" value={person.phone} />
        <CopyMenuItem label="LinkedIn" value={person.linkedin_url} />
        <OpenMenuItem value={person.linkedin_url} />
        {canEdit ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => setEditing(true)}>Edit…</MenuItem>
            <MenuItem icon={<IconSpark />} onClick={() => setOpen("enrich")}>
              Enrich
            </MenuItem>
            <MenuItem icon={<IconIntent />} onClick={() => setOpen("intent")}>Check buying intent</MenuItem>
          </>
        ) : null}
      </ContextOnlyMenu>
      {editing ? <PersonEditLoader slug={slug} id={person.id} open onOpenChange={(o) => !o && setEditing(false)} /> : null}
      {open ? <ManualRunDialog open onOpenChange={(o) => !o && setOpen(null)} slug={slug} kind={open} target={{ contact_ids: [person.id] }} what={name} count={1} canPay={canPay} /> : null}
    </>
  );
}
