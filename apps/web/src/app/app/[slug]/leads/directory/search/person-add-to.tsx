"use client";

// Find's person sheet: Add to list and Add to campaign (owner decision 8: People, the person page and Find's person
// sheet all have them). A Directory person isn't a lead yet, so one press adds them to the leads first, or finds the
// lead they already are, and then puts them on the list or campaign. people-search.tsx does the work
// (addDirectoryPersonTo below); these are the same pickers as People's.

import { addSelectedToList } from "@/app/leads-enrich-actions";
import { addPeople, createCampaignDraft } from "@/app/outreach-campaign-actions";
import { PickerPopover, type PickResult, type SetStage } from "@/components/leads/people-bulk-actions";
import type { AddSelectedResult, DirectoryClient } from "@/lib/directory-search";

export type LeadTarget = { kind: "list"; name: string } | { kind: "campaign"; id: string | null; name: string };

export function PersonAddTo({
  name,
  lists,
  campaigns,
  onAdd,
  disabled = false,
}: {
  /** The person's name, for the pickers' titles. */
  name: string;
  /** Hand-picked lists (saved filters fill themselves). */
  lists: { id: string; name: string }[];
  /** Campaigns that can still take people (drafts, and those waiting for approval). */
  campaigns: { id: string; name: string }[];
  onAdd: (target: LeadTarget, stage: SetStage) => Promise<PickResult>;
  disabled?: boolean;
}) {
  return (
    <>
      <PickerPopover
        label="Add to list"
        title={`Add ${name} to a list`}
        hint="They join your leads too. Lists hold companies, so their company goes on the list."
        items={lists.map((l) => ({ id: l.name, name: l.name }))}
        newLabel="New list"
        placeholder="Leeds dentists"
        disabled={disabled}
        onPick={(pick, stage) => onAdd({ kind: "list", name: "id" in pick ? pick.id : pick.name }, stage)}
      />
      <PickerPopover
        label="Add to campaign"
        title={`Add ${name} to a campaign`}
        hint="They join your leads too. Only a usable work email can join, and nothing is sent until the campaign is approved."
        items={campaigns}
        newLabel="New campaign"
        placeholder="Leeds accountants"
        disabled={disabled}
        onPick={(pick, stage) => onAdd("id" in pick ? { kind: "campaign", id: pick.id, name: campaigns.find((c) => c.id === pick.id)?.name ?? "the campaign" } : { kind: "campaign", id: null, name: pick.name }, stage)}
      />
    </>
  );
}

/** The server actions the person sheet's pickers use (People's own; tests pass fakes). */
export type LeadTargetActions = {
  addSelectedToList: typeof addSelectedToList;
  addPeople: typeof addPeople;
  createCampaignDraft: typeof createCampaignDraft;
};

export const LEAD_TARGET_ACTIONS: LeadTargetActions = { addSelectedToList, addPeople, createCampaignDraft };

/**
 * One Directory person to a list or campaign, in one step: into the leads first, then onto the list or campaign.
 *
 * Never twice: directory_add_to_leads finds a person who is already a lead (same email, or same LinkedIn without an
 * email) and answers "already" with that lead, without counting them against the month's Directory limit again. So a
 * second press, or a person added earlier, reuses the existing lead. `onLead` runs as soon as they are a lead, so
 * the row and the sheet say "In your leads" even if the list or campaign step then fails.
 */
export async function addDirectoryPersonTo(
  { client, ws, slug, actions = LEAD_TARGET_ACTIONS }: { client: DirectoryClient; ws: string; slug: string; actions?: LeadTargetActions },
  person: { id: number; inLeads: boolean },
  target: LeadTarget,
  stage: SetStage,
  onLead: (r: AddSelectedResult) => void,
): Promise<PickResult> {
  stage(person.inLeads ? "Finding them in your leads" : "Adding them to your leads");
  let res: AddSelectedResult;
  try {
    res = await client.addToLeads(ws, [person.id]);
  } catch (e) {
    return { error: e instanceof Error && e.message ? e.message : "We couldn't add them to your leads. Try again." };
  }
  const row = res.result.people.find((p) => p.person_id === person.id);
  const contact = row?.contact_id ?? null;
  if (!contact) {
    return { error: res.result.limited ? "Your workspace has reached this month's Directory limit, so they can't join your leads." : "They can't be added to your leads (their email is invalid or on your do-not-contact list)." };
  }
  onLead(res);
  const lead = res.result.added ? "Added to your leads." : "Already in your leads.";

  if (target.kind === "list") {
    stage(`Adding their company to "${target.name}"`);
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("contact_ids", contact);
    fd.set("list_name", target.name);
    const r = await actions.addSelectedToList(undefined, fd);
    if (r?.error) return { error: `${lead} ${r.error}` };
    return { ok: `${lead} ${r?.ok ?? `Their company is on "${target.name}".`}` };
  }

  let id = target.id;
  if (!id) {
    stage(`Starting "${target.name}"`);
    const made = await actions.createCampaignDraft(slug, target.name);
    if ("error" in made) return { error: `${lead} ${made.error}` };
    id = made.id;
  }
  stage(`Adding them to "${target.name}" and checking their email`);
  const fd = new FormData();
  fd.set("slug", slug);
  fd.set("batch_id", id);
  fd.set("contact_ids", contact);
  const r = await actions.addPeople(undefined, fd);
  if (r?.error) return { error: `${lead} ${r.error}` };
  return { ok: `${lead} ${r?.ok ?? "Added them."} Open Outreach › Campaigns to review it.` };
}
