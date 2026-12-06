"use client";

// Leads › People's bulk actions beside Enrich and Check buying intent (owner decision 2026-12-02,
// UX audit): Add to list (the people themselves go on a list of people, docs/audit-basics-2026-12.md
// item 5), Add to campaign (an outreach draft, or a new one) and, on a list, Remove from list with
// Undo. Same popover, sizes and wording as the Companies bar's Add to list.

import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import { useCallback, useEffect, useId, useState, useTransition, type ElementType } from "react";
import { useRouter } from "next/navigation";
import { addSelectedToList } from "@/app/leads-enrich-actions";
import { addPeople, createCampaignDraft } from "@/app/outreach-campaign-actions";
import { Button, inputClass, toast } from "@/components/ui";
import { buttonClass, layerClass, triggerCollision, popupClass } from "@/components/ui/styles";
import { IconChevronDown } from "@/components/icons";
import { ProgressBar } from "@/components/progress";
import { dialogBackdropClass, dialogPopupClass } from "@/components/ui/confirm-dialog";
import { useSlow } from "@/lib/use-slow";

const n = (x: number) => x.toLocaleString("en-GB");
const people = (k: number) => `${n(k)} ${k === 1 ? "person" : "people"}`;

export type PickResult = { ok?: string; error?: string } | undefined;
type Result = PickResult;

/** What a picker's action is doing right now, shown with a bar once it takes longer than 0.5 s. */
export type SetStage = (stage: string) => void;

type PickerProps = {
  title: string;
  hint?: string;
  items: { id: string; name: string }[];
  newLabel: string;
  placeholder: string;
  /** A picked item (its id) or a new one (its name). `stage` says what is happening (shown after 0.5 s). */
  onPick: (pick: { id: string } | { name: string }, stage: SetStage) => Promise<Result>;
};

/** The picker's inside: the items, a field for a new one, the progress bar after 0.5 s, and the error. */
function PickerPanel({ title, hint, items, newLabel, placeholder, onPick, onDone, onPending, Title }: PickerProps & { onDone: () => void; onPending: (p: boolean) => void; Title: ElementType }) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [stage, setStage] = useState<string | null>(null);
  const slow = useSlow(pending);
  const fieldId = useId();
  useEffect(() => onPending(pending), [pending, onPending]);
  // Closing the picker as a pick finishes unmounts this before `pending` turns false.
  useEffect(() => () => onPending(false), [onPending]);
  const run = (pick: { id: string } | { name: string }) =>
    start(async () => {
      setError(null);
      setStage(null);
      const r = await onPick(pick, setStage);
      if (r?.error) return setError(r.error);
      setName("");
      onDone();
      toast(r?.ok ?? "Done", { tone: "success" });
    });
  return (
    <>
      <Title className="text-section-title">{title}</Title>
      {hint ? <p className="text-meta text-fg-2">{hint}</p> : null}
      {items.length ? (
        <ul className="-mx-1 flex max-h-48 flex-col overflow-y-auto">
          {items.map((it) => (
            <li key={it.id}>
              <button type="button" disabled={pending} onClick={() => run({ id: it.id })} className="flex h-8 w-full items-center rounded-chip px-2 text-left text-ui hover:bg-hover disabled:opacity-60">
                <span className="truncate">{it.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex flex-col gap-1.5 text-ui font-medium"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) run({ name: name.trim() });
        }}
      >
        <label htmlFor={fieldId}>{items.length ? `Or ${newLabel.toLowerCase()}` : newLabel}</label>
        <span className="flex gap-2">
          <input id={fieldId} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={placeholder} className={inputClass} />
          <Button type="submit" variant="secondary" pending={pending} disabled={!name.trim() || pending}>
            Add
          </Button>
        </span>
      </form>
      {pending && slow ? (
        <div className="flex flex-col gap-1.5" aria-live="polite">
          <ProgressBar label={stage ?? "Working"} />
          <p className="text-meta text-fg-2">{stage ?? "Working…"}</p>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-meta font-normal text-red">
          {error}
        </p>
      ) : null}
    </>
  );
}

/**
 * A popover with a list of items to pick and a field for a new one. Used by People's bulk bar, the person page and
 * Find's person sheet. While the pick runs, a bar with what is happening shows after 0.5 s.
 */
export function PickerPopover({ label, disabled = false, ...props }: PickerProps & { label: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {/* data-bulk-action: the selection's right-click menu opens this same picker (manual-run/selection.tsx). */}
      <Popover.Trigger data-bulk-action={label} className={buttonClass("secondary", "sm")} disabled={busy || disabled}>
        {label} <IconChevronDown className="size-4 text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="top" align="end" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-[min(300px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto p-3`}>
            <PickerPanel {...props} Title={Popover.Title} onDone={() => setOpen(false)} onPending={setBusy} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** The same picker in a dialog, for a menu item (a People row's right-click "Add to list…"). */
export function PickerDialog({ open, onOpenChange, ...props }: PickerProps & { open: boolean; onOpenChange: (o: boolean) => void }) {
  const noop = useCallback(() => {}, []);
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={dialogBackdropClass} />
        <Dialog.Popup className={`${dialogPopupClass} flex flex-col gap-2`}>
          <PickerPanel {...props} Title={Dialog.Title} onDone={() => onOpenChange(false)} onPending={noop} />
          <div className="flex justify-end pt-1">
            <Dialog.Close className={buttonClass("secondary")}>Cancel</Dialog.Close>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Add to list's picker for people: their lists of people (new or existing); the people themselves go on it. With
 * `query` (People's "Select all N matching": the page's search params) everyone matching goes on, worked out on the
 * server; `count` is how many that is.
 */
function addToListProps(slug: string, contactIds: string[], lists: string[], refresh: () => void, query?: string | null, count?: number): PickerProps {
  const k = query != null ? (count ?? contactIds.length) : contactIds.length;
  return {
    title: `Add ${people(k)} to a list`,
    hint: "People go on the list themselves, with or without a company.",
    items: lists.map((l) => ({ id: l, name: l })),
    newLabel: "New list",
    placeholder: "Founders to call",
    onPick: async (pick, stage) => {
      stage(`Adding ${people(k)} to "${"id" in pick ? pick.id : pick.name}"`);
      const fd = new FormData();
      fd.set("slug", slug);
      if (query != null) fd.set("people_query", query);
      else fd.set("contact_ids", contactIds.join(","));
      fd.set("list_name", "id" in pick ? pick.id : pick.name);
      const r = await addSelectedToList(undefined, fd);
      if (!r?.error) refresh();
      return r;
    },
  };
}

/** Add to list: the ticked people (or, with `query`, everyone matching) go on a hand-picked list of people. */
export function PeopleAddToList({ slug, contactIds, lists, query = null, count }: { slug: string; contactIds: string[]; lists: string[]; query?: string | null; count?: number }) {
  const router = useRouter();
  return <PickerPopover label="Add to list" {...addToListProps(slug, contactIds, lists, () => router.refresh(), query, count)} />;
}

/** "Add to list…" from a menu: the same picker in a dialog. */
export function PeopleAddToListDialog({ slug, contactIds, lists, open, onOpenChange }: { slug: string; contactIds: string[]; lists: string[]; open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  return <PickerDialog open={open} onOpenChange={onOpenChange} {...addToListProps(slug, contactIds, lists, () => router.refresh())} />;
}

/** Add to campaign: the ticked people join an outreach draft (new or existing); the campaign still needs approval. */
export function PeopleAddToCampaign({ slug, contactIds, campaigns }: { slug: string; contactIds: string[]; campaigns: { id: string; name: string }[] }) {
  const router = useRouter();
  return (
    <PickerPopover
      label="Add to campaign"
      title={`Add ${people(contactIds.length)} to a campaign`}
      hint="Only people with a usable work email join. Nothing is sent until the campaign is approved."
      items={campaigns}
      newLabel="New campaign"
      placeholder="Leeds accountants"
      onPick={async (pick, stage) => {
        let id = "id" in pick ? pick.id : null;
        if (!id) {
          stage("Starting the campaign");
          const made = await createCampaignDraft(slug, "name" in pick ? pick.name : "");
          if ("error" in made) return { error: made.error };
          id = made.id;
        }
        stage(`Adding ${people(contactIds.length)} to the campaign and checking their emails`);
        const fd = new FormData();
        fd.set("slug", slug);
        fd.set("batch_id", id);
        fd.set("contact_ids", contactIds.join(","));
        const r = (await addPeople(undefined, fd)) as Result & { link?: string };
        if (!r?.error) router.refresh();
        return r?.error ? r : { ok: `${r?.ok ?? "Added them."} Open Outreach › Campaigns to review it.` };
      }}
    />
  );
}
