"use client";

// The Companies toolbar's "Add companies" menu and dialog, "Save as list",
// and the "⋯" menu on each row.

import { Dialog } from "@base-ui/react/dialog";
import { useRouter } from "next/navigation";
import { startTransition, useEffect, useState } from "react";
import { addCompany, enrichCompany } from "@/app/leads-actions";
import { saveFilterList } from "@/app/leads-enrich-actions";
import type { FormState } from "@/app/actions";
import { FormMessage, useActionForm } from "@/components/action-form";
import { SubmitButton } from "@/components/submit-button";
import { DropdownMenu, Field, MenuItem, MenuSeparator, buttonClass, inputClass, toast } from "@/components/ui";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { ChevronDown } from "@/components/ui/glyphs";
import { IconPlus, IconSpark } from "@/components/icons";
import { useJobRequest } from "@/lib/use-job-request";
import type { JobFormState } from "@/lib/use-job-form";
import { MoreGlyph } from "../toolbar";

// Forms are 560px wide (DESIGN.md Dialogs); confirmations stay at 440px.
const formPopupClass = dialogPopupClass.replace("max-w-[440px]", "max-w-[560px]");

function AddCompanyDialog({ slug, open, onOpenChange }: { slug: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const { state, form } = useActionForm<FormState>(addCompany, {
    onResult: (s) => {
      if (s?.error) return;
      onOpenChange(false);
      toast(s?.ok ?? "Added", { tone: "success" });
      if (s?.link) router.push(s.link);
    },
  });
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={formPopupClass}>
          <Dialog.Title className="text-title">Add a company</Dialog.Title>
          <Dialog.Description className="mt-1 text-body text-fg-2">With their website, climbOS can find people and emails next.</Dialog.Description>
          <form {...form} className="mt-4 grid gap-4 sm:grid-cols-2">
            <input type="hidden" name="slug" value={slug} />
            <Field label="Company name">
              <input name="name" required maxLength={200} placeholder="Smile Dental" className={inputClass} />
            </Field>
            <Field label="Website (optional)">
              <input name="website" maxLength={300} placeholder="smiledental.co.uk" className={inputClass} />
            </Field>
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
export function AddCompaniesMenu({ slug, primary = true }: { slug: string; primary?: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <DropdownMenu
        align="end"
        trigger={
          <button type="button" className={buttonClass(primary ? "primary" : "secondary")}>
            <IconPlus /> Add companies <ChevronDown className="size-4 opacity-70" />
          </button>
        }
      >
        <MenuItem onClick={() => setOpen(true)}>Type one in</MenuItem>
        <MenuItem onClick={() => router.push(`/app/${slug}/leads/import`)}>Import a CSV</MenuItem>
        <MenuItem onClick={() => router.push(`/app/${slug}/leads`)}>Find businesses</MenuItem>
      </DropdownMenu>
      <AddCompanyDialog slug={slug} open={open} onOpenChange={setOpen} />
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

/** Refreshes the page and says so when a row's enrich job ends. */
function EnrichWatcher({ requestId, name, onEnd }: { requestId: string; name: string; onEnd: () => void }) {
  const job = useJobRequest(requestId);
  const router = useRouter();
  useEffect(() => {
    if (job.state === "done") {
      const r = job.result as { people_found?: number; emails_found?: number } | null;
      toast(`Enriched ${name}`, { tone: "success", description: r ? `${r.people_found ?? 0} people and ${r.emails_found ?? 0} emails found.` : undefined });
      router.refresh();
      onEnd();
    } else if (job.state === "failed") {
      toast(`Couldn't enrich ${name}`, { tone: "error", description: job.error });
      onEnd();
    }
    // Only when the job's state changes, so the toast shows once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.state]);
  return null;
}

/** The "⋯" menu on a company row: open it, or find its people and emails. */
export function CompanyRowMenu({ slug, id, name, enriched, canEdit }: { slug: string; id: string; name: string; enriched: boolean; canEdit: boolean }) {
  const router = useRouter();
  const [requestId, setRequestId] = useState<string | null>(null);
  const enrich = () => {
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("id", id);
    startTransition(async () => {
      const r: JobFormState = await enrichCompany(undefined, fd);
      if (r?.error) return void toast(r.error, { tone: "error" });
      if (r?.requestId) {
        toast(`Finding people and emails at ${name}`, { description: "This takes about a minute. The list updates when it's done." });
        setRequestId(r.requestId);
      } else {
        toast(r?.ok ?? `Enriched ${name}`, { tone: "success" });
        router.refresh();
      }
    });
  };
  return (
    <>
      <DropdownMenu
        align="end"
        trigger={
          <button type="button" aria-label={`Actions for ${name}`} className={buttonClass("ghost", "md", "w-8 px-0")}>
            <MoreGlyph />
          </button>
        }
      >
        <MenuItem onClick={() => router.push(`/app/${slug}/leads/companies/${id}`)}>Open</MenuItem>
        {canEdit ? (
          <>
            <MenuSeparator />
            <MenuItem icon={<IconSpark />} disabled={!!requestId} onClick={enrich}>
              {requestId ? "Enriching…" : enriched ? "Enrich again" : "Find people and emails"}
            </MenuItem>
          </>
        ) : null}
      </DropdownMenu>
      {requestId ? <EnrichWatcher requestId={requestId} name={name} onEnd={() => setRequestId(null)} /> : null}
    </>
  );
}
