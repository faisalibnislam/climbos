"use client";

// The Companies toolbar's "Add companies" menu and dialog, "Save as list",
// and the "⋯" menu on each row.

import { Dialog } from "@base-ui/react/dialog";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { addCompany } from "@/app/leads-actions";
import { saveFilterList } from "@/app/leads-enrich-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { CopyMenuItem, DropdownMenu, OpenMenuItem, Field, MenuItem, MenuSeparator, buttonClass, inputClass, toast } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { IconChevronDown, IconIntent, IconPlus, IconSpark } from "@/components/icons";
import type { ManualKind } from "@/lib/manual-run";
import { ManualRunDialog } from "@/components/manual-run/manual-run-dialog";
import { MoreGlyph } from "../toolbar";
import { useRemoveAction, type CompaniesView } from "./remove-actions";
import { useDeleteCompanies } from "./delete-companies";
import { MarkDialog, MarkMenuItems, type MarkMode } from "@/components/leads/lead-marks";
import { PendingProgress } from "@/components/progress";
import { CLIMBOS_LOCAL } from "@/lib/supabase/env";
import { useWebsiteName } from "./website-name";

// Forms are 560px wide (DESIGN.md Dialogs); confirmations stay at 440px.
const formPopupClass = dialogPopupClass.replace("max-w-[440px]", "max-w-[560px]");

function AddCompanyDialog({ slug, wsId, open, onOpenChange }: { slug: string; wsId?: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const [website, setWebsite] = useState("");
  const [name, setName] = useState("");
  const read = useWebsiteName(wsId);
  const { state, form } = useActionForm<FormState>(addCompany, {
    onResult: (s) => {
      if (s?.error) return;
      onOpenChange(false);
      setWebsite("");
      setName("");
      read.reset();
      toast(s?.ok ?? "Added", { tone: "success" });
      if (s?.link) router.push(s.link);
    },
  });
  // Paste a company's website: on the Mac, climbOS reads the site for the company's name (no paid lookup).
  const lookUp = async (url: string) => {
    const found = await read.run(url);
    if (found && !name.trim()) setName(found);
  };
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={formPopupClass}>
          <Dialog.Title className="text-title">Add a company</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">
            {read.on ? "Paste their website and climbOS reads the company name from it." : "With their website, climbOS can find people and emails next."}
          </Dialog.Description>
          <form {...form} className="mt-4 grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="slug" value={slug} />
            <Field label="Website (optional)">
              <input
                name="website"
                maxLength={300}
                placeholder="smiledental.co.uk"
                className={inputClass}
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                onBlur={() => void lookUp(website)}
                onPaste={(e) => {
                  const pasted = e.clipboardData.getData("text").trim();
                  if (pasted) void lookUp(pasted);
                }}
              />
            </Field>
            <Field label="Company name">
              <input name="name" required maxLength={200} placeholder="Smile Dental" className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            {read.status ? (
              <div className="sm:col-span-2" aria-live="polite">
                {read.status.busy ? <PendingProgress pending stages={[`Reading ${read.status.domain}`, "Looking for the company name"]} expectedMs={6_000} /> : <p className="text-meta text-fg-2">{read.status.text}</p>}
              </div>
            ) : null}
            <FormMessage state={state?.error ? state : null} className="sm:col-span-2" />
            <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
              <SubmitButton icon={<IconPlus />}>Add company</SubmitButton>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** "Add companies": type one in (a dialog), import a CSV, or find businesses. */
export function AddCompaniesMenu({ slug, wsId, primary = true }: { slug: string; wsId?: string; primary?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenu
        align="end"
        trigger={
          <button type="button" className={buttonClass(primary ? "primary" : "secondary")}>
            <IconPlus /> Add companies <IconChevronDown className="size-4 opacity-70" />
          </button>
        }
      >
        <MenuItem onClick={() => setOpen(true)}>{wsId && CLIMBOS_LOCAL ? "From a website or by name" : "Type one in"}</MenuItem>
        <MenuItem onClick={() => router.push(`/app/${slug}/leads/import`)}>Import a CSV</MenuItem>
        <MenuItem onClick={() => router.push(`/app/${slug}/leads`)}>Find businesses</MenuItem>
      </DropdownMenu>
      <AddCompanyDialog slug={slug} wsId={wsId} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** "Save as list": keeps the filters on screen as a list that updates itself. */
export function SaveListDialog({ slug, query }: { slug: string; query: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const { state, form } = useActionForm<FormState>(saveFilterList, {
    onResult: (s) => {
      if (s?.error) return;
      setOpen(false);
      toast(s?.ok ?? "Saved", { tone: "success" });
      if (s?.link) router.push(s.link);
    },
  });
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger className={buttonClass("ghost", "sm")}>Save as list</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={dialogPopupClass}>
          <Dialog.Title className="text-title">Save these filters as a list</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">The list updates itself: companies that match later join it.</Dialog.Description>
          <form {...form} className="mt-4 flex flex-col gap-4">
            <input type="hidden" name="slug" value={slug} />
            <input type="hidden" name="query" value={query} />
            <Field label="List name">
              <input name="name" required maxLength={80} placeholder="Hot dentists in Leeds" className={inputClass} />
            </Field>
            <FormMessage state={state?.error ? state : null} />
            <div className="flex flex-wrap justify-end gap-2">
              <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
              <SubmitButton>Save list</SubmitButton>
            </div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * The "⋯" menu on a company row: open it, enrich it, check its buying intent (the same dialog as the bulk bar),
 * the view's removal (Remove from list, Remove from Companies, or Restore) and Delete (to the Trash).
 */
export function CompanyRowMenu({
  slug,
  id,
  name,
  enriched,
  canEdit,
  canPay = false,
  email,
  phone,
  website,
  view = { kind: "all" },
  marks,
}: {
  slug: string;
  id: string;
  name: string;
  enriched: boolean;
  canEdit: boolean;
  canPay?: boolean;
  email?: string | null;
  phone?: string | null;
  website?: string | null;
  view?: CompaniesView;
  /** Owner, lead status and tags now (the Owner…, Lead status… and Tags… items; needs a MarksProvider). */
  marks?: { owner: string | null; status: string; tags: string[] };
}) {
  const router = useRouter();
  const [open, setOpen] = useState<ManualKind | null>(null);
  const [mark, setMark] = useState<MarkMode | null>(null);
  const remove = useRemoveAction(slug, view);
  const del = useDeleteCompanies(slug);
  return (
    <>
      {/* Also the row's right-click menu in the Mac app. */}
      <DropdownMenu
        align="end"
        contextMenu="row"
        trigger={
          <button type="button" aria-label={`Actions for ${name}`} className={buttonClass("ghost", "md", "w-8 px-0")}>
            <MoreGlyph />
          </button>
        }
      >
        <MenuItem onClick={() => router.push(`/app/${slug}/leads/companies/${id}`)}>Open</MenuItem>
        {email || phone || website ? <MenuSeparator /> : null}
        <CopyMenuItem label="email" value={email} />
        <CopyMenuItem label="phone" value={phone} />
        <CopyMenuItem label="website" value={website} />
        <OpenMenuItem value={website} />
        {canEdit ? (
          <>
            <MenuSeparator />
            <MenuItem icon={<IconSpark />} onClick={() => setOpen("enrich")}>
              {enriched ? "Re-enrich" : "Enrich"}
            </MenuItem>
            <MenuItem icon={<IconIntent />} onClick={() => setOpen("intent")}>Check buying intent</MenuItem>
            {marks ? (
              <>
                <MenuSeparator />
                <MarkMenuItems kind="company" onPick={setMark} />
              </>
            ) : null}
            <MenuSeparator />
            <MenuItem onClick={() => remove.run({ ids: [id] })} disabled={remove.pending}>
              {remove.label}
            </MenuItem>
            {/* To the Trash with Undo; the company's people stay. */}
            <MenuItem tone="danger" onClick={() => del.run({ ids: [id] })} disabled={del.pending}>
              Delete
            </MenuItem>
          </>
        ) : null}
      </DropdownMenu>
      {open ? <ManualRunDialog open onOpenChange={(o) => !o && setOpen(null)} slug={slug} kind={open} target={{ company_ids: [id] }} what={name} count={1} canPay={canPay} /> : null}
      {mark && marks ? <MarkDialog mode={mark} target={{ kind: "company", ids: [id] }} name={name} current={marks} open onOpenChange={(o) => !o && setMark(null)} /> : null}
    </>
  );
}
