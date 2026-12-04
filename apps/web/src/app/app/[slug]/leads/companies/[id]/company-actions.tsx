"use client";

// The company page's header actions: Create deal, and a "⋯" menu with Edit
// details, Add person, Erase a person and Delete company, each in a dialog.
// Also the company's hand-picked lists, as chips that change at once.

import { Dialog } from "@base-ui/react/dialog";
import { startTransition, useOptimistic, useState, type ReactNode } from "react";
import { setCompanyInList } from "@/app/leads-enrich-actions";
import { CopyMenuItem, DropdownMenu, OpenMenuItem, MenuItem, MenuSeparator, buttonClass, toast } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { ErasePersonForm } from "../../contacts/erase-person-form";
import { MoreGlyph } from "../../toolbar";
import { AddPersonForm, CompanyDealForm, DeleteCompanyForm, EditCompanyForm, type CompanyValues } from "./company-forms";
import { IconChevronDown, IconPlus, IconX } from "@/components/icons";
import { Tooltip } from "@/components/ui/tooltip";
import { useRemoveAction } from "../remove-actions";

const formPopupClass = dialogPopupClass.replace("max-w-[440px]", "max-w-[560px]");

function FormDialog({ open, onOpenChange, title, description, wide = true, children }: { open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; wide?: boolean; children: ReactNode }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={`${wide ? formPopupClass : dialogPopupClass} max-h-[calc(100dvh-2rem)] overflow-y-auto`}>
          <Dialog.Title className="text-title">{title}</Dialog.Title>
          {description ? <Dialog.Description className="mt-1 text-body text-fg-2">{description}</Dialog.Description> : null}
          <div className="mt-4">{children}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Open = null | "edit" | "person" | "deal" | "erase" | "delete";

export function CompanyActions({
  slug,
  company,
  people,
  symbol,
  removed = false,
}: {
  slug: string;
  company: CompanyValues;
  people: { id: string; name: string }[];
  symbol: string;
  /** Removed from Companies: the menu offers Restore instead of Remove. */
  removed?: boolean;
}) {
  const [open, setOpen] = useState<Open>(null);
  const removal = useRemoveAction(slug, removed ? { kind: "removed" } : { kind: "all" });
  const close = (o: boolean) => {
    if (!o) setOpen(null);
  };
  return (
    <>
      <button type="button" className={buttonClass("secondary")} onClick={() => setOpen("deal")}>
        Create deal
      </button>
      {/* Also the header's right-click menu in the Mac app (PageHeader `record`). */}
      <DropdownMenu
        align="end"
        contextMenu="record"
        trigger={
          <button type="button" aria-label={`More actions for ${company.name}`} className={buttonClass("secondary", "md", "w-8 px-0")}>
            <MoreGlyph />
          </button>
        }
      >
        <MenuItem onClick={() => setOpen("edit")}>Edit details</MenuItem>
        <MenuItem onClick={() => setOpen("person")}>Add a person</MenuItem>
        {company.email || company.phone || company.website ? <MenuSeparator /> : null}
        <CopyMenuItem label="email" value={company.email} />
        <CopyMenuItem label="phone" value={company.phone} />
        <CopyMenuItem label="website" value={company.website} />
        <OpenMenuItem value={company.website} />
        <MenuSeparator />
        <MenuItem onClick={() => removal.run({ ids: [company.id] })} disabled={removal.pending}>
          {removed ? "Restore to Companies" : "Remove from Companies"}
        </MenuItem>
        {people.length ? (
          <MenuItem tone="danger" onClick={() => setOpen("erase")}>
            Erase a person
          </MenuItem>
        ) : null}
        <MenuItem tone="danger" onClick={() => setOpen("delete")}>
          Delete company
        </MenuItem>
      </DropdownMenu>

      <FormDialog open={open === "deal"} onOpenChange={close} title="Create a deal" description={`A deal with ${company.name}, starting in Lead.`}>
        <CompanyDealForm slug={slug} companyId={company.id} companyName={company.name} people={people} symbol={symbol} onDone={() => setOpen(null)} />
      </FormDialog>
      <FormDialog open={open === "edit"} onOpenChange={close} title="Edit details">
        <EditCompanyForm slug={slug} c={company} onDone={() => setOpen(null)} />
      </FormDialog>
      <FormDialog open={open === "person"} onOpenChange={close} title="Add a person" description={`Someone you know at ${company.name}.`}>
        <AddPersonForm slug={slug} companyId={company.id} onDone={() => setOpen(null)} />
      </FormDialog>
      <FormDialog open={open === "erase"} onOpenChange={close} title="Erase a person" description="For when someone asks you to delete their data." wide={false}>
        <ErasePersonForm slug={slug} people={people} pick />
      </FormDialog>
      <FormDialog open={open === "delete"} onOpenChange={close} title={`Delete ${company.name}?`} wide={false}>
        <DeleteCompanyForm slug={slug} c={company} people={people.length} />
      </FormDialog>
    </>
  );
}

/** "Add a person" as a ghost action in the People section's header. */
export function AddPersonButton({ slug, companyId, companyName }: { slug: string; companyId: string; companyName: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={buttonClass("ghost", "sm")} onClick={() => setOpen(true)}>
        <IconPlus className="size-4" /> Add a person
      </button>
      <FormDialog open={open} onOpenChange={setOpen} title="Add a person" description={`Someone you know at ${companyName}.`}>
        <AddPersonForm slug={slug} companyId={companyId} onDone={() => setOpen(false)} />
      </FormDialog>
    </>
  );
}

type ListChip = { id: string; name: string; member: boolean };

/**
 * The hand-picked lists this company is in, as removable chips, and "Add to
 * list" for the others. A change shows at once and saves behind it; if it
 * can't save, it goes back and says why.
 */
export function CompanyLists({ slug, companyId, lists, canEdit }: { slug: string; companyId: string; lists: ListChip[]; canEdit: boolean }) {
  const [shown, set] = useOptimistic(lists, (all, m: { id: string; member: boolean }) => all.map((l) => (l.id === m.id ? { ...l, member: m.member } : l)));
  const change = (l: ListChip, member: boolean) =>
    startTransition(async () => {
      set({ id: l.id, member });
      const r = await setCompanyInList(slug, companyId, l.id, member);
      if (r.error) toast(r.error, { tone: "error" });
    });
  const inLists = shown.filter((l) => l.member);
  const others = shown.filter((l) => !l.member);
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {inLists.map((l) =>
        canEdit ? (
          <span key={l.id} className="inline-flex h-6 items-center gap-1 rounded-chip border border-line-2 bg-surface pl-2 pr-1 text-meta">
            {l.name}
            <Tooltip content={`Take out of ${l.name}`}>
              <button type="button" aria-label={`Take out of ${l.name}`} onClick={() => change(l, false)} className="grid size-4 place-items-center rounded-tiny text-fg-3 hover:bg-hover hover:text-fg">
                <IconX className="size-3" />
              </button>
            </Tooltip>
          </span>
        ) : (
          <span key={l.id} className="inline-flex h-6 items-center rounded-chip bg-hover px-2 text-meta text-fg-2">
            {l.name}
          </span>
        ),
      )}
      {!inLists.length ? <span className="text-meta text-fg-2">Not in a list yet.</span> : null}
      {canEdit && others.length ? (
        <DropdownMenu
          trigger={
            <button type="button" className={buttonClass("ghost", "sm")}>
              Add to list <IconChevronDown className="size-4 text-fg-3" />
            </button>
          }
        >
          {others.map((l) => (
            <MenuItem key={l.id} onClick={() => change(l, true)}>
              {l.name}
            </MenuItem>
          ))}
        </DropdownMenu>
      ) : null}
    </div>
  );
}
