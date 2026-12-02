"use client";

// Leads › People's bulk actions beside Enrich and Check buying intent (owner decision 2026-12-02,
// UX audit): Add to list (lists hold companies, so the people's companies go on it) and Add to
// campaign (an outreach draft, or a new one). Same popover, sizes and wording as the Companies
// bar's Add to list.

import { Popover } from "@base-ui/react/popover";
import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addSelectedToList } from "@/app/leads-enrich-actions";
import { addPeople, createCampaignDraft } from "@/app/outreach-campaign-actions";
import { Button, inputClass, toast } from "@/components/ui";
import { buttonClass, layerClass, popupClass } from "@/components/ui/styles";
import { IconChevronDown } from "@/components/icons";
import { SelectionRunBar } from "@/components/manual-run/selection";

const n = (x: number) => x.toLocaleString("en-GB");
const people = (k: number) => `${n(k)} ${k === 1 ? "person" : "people"}`;

type Result = { ok?: string; error?: string } | undefined;

function PickerPopover({
  label,
  title,
  hint,
  items,
  newLabel,
  placeholder,
  onPick,
}: {
  label: string;
  title: string;
  hint?: string;
  items: { id: string; name: string }[];
  newLabel: string;
  placeholder: string;
  /** A picked item (its id) or a new one (its name). */
  onPick: (pick: { id: string } | { name: string }) => Promise<Result>;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fieldId = useId();
  const run = (pick: { id: string } | { name: string }) =>
    start(async () => {
      setError(null);
      const r = await onPick(pick);
      if (r?.error) return setError(r.error);
      setOpen(false);
      setName("");
      toast(r?.ok ?? "Done", { tone: "success" });
    });
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      {/* data-bulk-action: the selection's right-click menu opens this same picker (manual-run/selection.tsx). */}
      <Popover.Trigger data-bulk-action={label} className={buttonClass("secondary", "sm")} disabled={pending}>
        {label} <IconChevronDown className="size-4 text-fg-3" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className={layerClass} side="top" align="end" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className={`${popupClass} flex w-[min(300px,calc(100vw-24px))] flex-col gap-2 p-3`}>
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
      onPick={async (pick) => {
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
      onPick={async (pick) => {
        let id = "id" in pick ? pick.id : null;
        if (!id) {
          const made = await createCampaignDraft(slug, "name" in pick ? pick.name : "");
          if ("error" in made) return { error: made.error };
          id = made.id;
        }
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

/** Leads › People's selection bar: Enrich, Check buying intent, Add to list, Add to campaign and Clear. */
export function PeopleSelectionBar({ slug, canPay, total, lists, campaigns }: { slug: string; canPay: boolean; total: number; lists: string[]; campaigns: { id: string; name: string }[] }) {
  return (
    <SelectionRunBar
      scope="people"
      menuActions={["Add to list", "Add to campaign"]}
      slug={slug}
      canPay={canPay}
      noun={["person", "people"]}
      of="contact"
      total={total}
      extra={(ids) => (
        <>
          <PeopleAddToList slug={slug} contactIds={ids} lists={lists} />
          <PeopleAddToCampaign slug={slug} contactIds={ids} campaigns={campaigns} />
        </>
      )}
    />
  );
}
