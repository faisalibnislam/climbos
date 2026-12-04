"use client";

// Leads › People's bulk actions beside Enrich and Check buying intent (owner decision 2026-12-02,
// UX audit): Add to list (lists hold companies, so the people's companies go on it) and Add to
// campaign (an outreach draft, or a new one). Same popover, sizes and wording as the Companies
// bar's Add to list.

import { Popover } from "@base-ui/react/popover";
import { useEffect, useId, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { addSelectedToList } from "@/app/leads-enrich-actions";
import { addPeople, createCampaignDraft } from "@/app/outreach-campaign-actions";
import { Button, inputClass, toast } from "@/components/ui";
import { buttonClass, layerClass, triggerCollision, popupClass } from "@/components/ui/styles";
import { IconChevronDown } from "@/components/icons";
import { SelectionRunBar } from "@/components/manual-run/selection";
import { ProgressBar } from "@/components/progress";
import { PeopleBulkDelete, PeopleBulkExport } from "./people-export-delete";

const n = (x: number) => x.toLocaleString("en-GB");
const people = (k: number) => `${n(k)} ${k === 1 ? "person" : "people"}`;

export type PickResult = { ok?: string; error?: string } | undefined;
type Result = PickResult;

/** What a picker's action is doing right now, shown with a bar once it takes longer than 0.5 s. */
export type SetStage = (stage: string) => void;

/**
 * A popover with a list of items to pick and a field for a new one. Used by People's bulk bar, the person page and
 * Find's person sheet. While the pick runs, a bar with what is happening shows after 0.5 s.
 */
export function PickerPopover({
  label,
  title,
  hint,
  items,
  newLabel,
  placeholder,
  onPick,
  disabled = false,
}: {
  label: string;
  title: string;
  hint?: string;
  items: { id: string; name: string }[];
  newLabel: string;
  placeholder: string;
  /** A picked item (its id) or a new one (its name). `stage` says what is happening (shown after 0.5 s). */
  onPick: (pick: { id: string } | { name: string }, stage: SetStage) => Promise<Result>;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [stage, setStage] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const fieldId = useId();
  // The owner's rule: any wait over 0.5 s shows a bar and what is happening.
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => setSlow(true), 500);
    return () => {
      clearTimeout(t);
      setSlow(false);
    };
  }, [pending]);
  const run = (pick: { id: string } | { name: string }) =>
    start(async () => {
      setError(null);
      setStage(null);
      const r = await onPick(pick, setStage);
      if (r?.error) return setError(r.error);
      setOpen(false);
      setName("");
      toast(r?.ok ?? "Done", { tone: "success" });
    });
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {/* data-bulk-action: the selection's right-click menu opens this same picker (manual-run/selection.tsx). */}
      <Popover.Trigger data-bulk-action={label} className={buttonClass("secondary", "sm")} disabled={pending || disabled}>
        {label} <IconChevronDown className="size-4 text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} collisionAvoidance={triggerCollision} side="top" align="end" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className={`${popupClass} flex max-h-[var(--available-height)] w-[min(300px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto p-3`}>
            <Popover.Title className="text-section-title">{title}</Popover.Title>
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
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Add to list: the ticked people's companies go on a hand-picked list (new or existing). */
export function PeopleAddToList({ slug, contactIds, lists }: { slug: string; contactIds: string[]; lists: string[] }) {
  const router = useRouter();
  return (
    <PickerPopover
      label="Add to list"
      title={`Add ${people(contactIds.length)} to a list`}
      hint="Lists hold companies, so their companies go on the list."
      items={lists.map((l) => ({ id: l, name: l }))}
      newLabel="New list"
      placeholder="Leeds dentists"
      onPick={async (pick, stage) => {
        stage(`Adding their companies to "${"id" in pick ? pick.id : pick.name}"`);
        const fd = new FormData();
        fd.set("slug", slug);
        fd.set("contact_ids", contactIds.join(","));
        fd.set("list_name", "id" in pick ? pick.id : pick.name);
        const r = await addSelectedToList(undefined, fd);
        if (!r?.error) router.refresh();
        return r;
      }}
    />
  );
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

/** Leads › People's selection bar: Enrich, Check buying intent, Add to list, Add to campaign, Export, Delete and Clear. */
export function PeopleSelectionBar({ slug, canPay, total, lists, campaigns }: { slug: string; canPay: boolean; total: number; lists: string[]; campaigns: { id: string; name: string }[] }) {
  const sp = useSearchParams();
  return (
    <SelectionRunBar
      scope="people"
      menuActions={["Add to list", "Add to campaign", "Export", "Delete"]}
      slug={slug}
      canPay={canPay}
      noun={["person", "people"]}
      of="contact"
      total={total}
      // "Select all N matching" for Export and Delete (they work out the search and filters themselves).
      matching={sp.toString()}
      extra={(ids, sel) => (
        <>
          <PeopleAddToList slug={slug} contactIds={ids} lists={lists} />
          <PeopleAddToCampaign slug={slug} contactIds={ids} campaigns={campaigns} />
          <PeopleBulkExport slug={slug} ids={ids} all={sel.all} />
          <PeopleBulkDelete slug={slug} ids={ids} all={sel.all} total={total} />
        </>
      )}
    />
  );
}
