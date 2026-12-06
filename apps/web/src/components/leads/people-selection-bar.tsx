"use client";

// Leads › People's selection bar: Enrich and Check buying intent (SelectionRunBar), then Add to list, Add to
// campaign, on a list of people Remove from list with Undo, then Export and Delete (to the Trash with Undo).
// "Select all N matching" sends the page's search params, so the server applies the same search, filters and list.

import { MarksBulkMenu } from "./lead-marks";
import { useSearchParams } from "next/navigation";
import { SelectionRunBar } from "@/components/manual-run/selection";
import { PeopleBulkDelete, PeopleBulkExport } from "./people-export-delete";
import { PeopleAddToCampaign, PeopleAddToList } from "./people-bulk-actions";
import { PeopleRemoveFromList } from "./people-list-remove";

/** Leads › People's selection bar: Enrich, Check buying intent, Add to list, Add to campaign, Remove from list (on a list), Export, Delete and Clear. */
export function PeopleSelectionBar({
  slug,
  canPay,
  total,
  lists,
  campaigns,
  list,
}: {
  slug: string;
  canPay: boolean;
  total: number;
  lists: string[];
  campaigns: { id: string; name: string }[];
  /** The list of people on screen (People ?list=): adds Remove from list. */
  list?: { id: string; name: string } | null;
}) {
  const sp = useSearchParams();
  return (
    <SelectionRunBar
      scope="people"
      menuActions={list ? ["Add to list", "Add to campaign", "Set", "Remove from list", "Export", "Delete"] : ["Add to list", "Add to campaign", "Set", "Export", "Delete"]}
      slug={slug}
      canPay={canPay}
      noun={["person", "people"]}
      of="contact"
      total={total}
      // "Select all N matching": Enrich and Check buying intent, Add to list, Remove from list, Set, Export and
      // Delete all work out the search, filters and list on the server.
      allTarget={{ people_query: sp.toString() }}
      matching={sp.toString()}
      extra={(ids, sel) => (
        <>
          <PeopleAddToList slug={slug} contactIds={ids} lists={lists} query={sel.all ? sp.toString() : null} count={sel.all ? total : ids.length} />
          <PeopleAddToCampaign slug={slug} contactIds={ids} campaigns={campaigns} />
          {/* Owner, Lead status and Tags: the ticked people, or everyone the search, filters and list match. */}
          <MarksBulkMenu kind="person" ids={ids} query={sel.all ? sp.toString() : null} count={sel.all ? total : ids.length} />
          {list ? <PeopleRemoveFromList slug={slug} listId={list.id} contactIds={ids} query={sel.all ? sp.toString() : null} count={sel.all ? total : ids.length} /> : null}
          <PeopleBulkExport slug={slug} ids={ids} all={sel.all} />
          <PeopleBulkDelete slug={slug} ids={ids} all={sel.all} total={total} />
        </>
      )}
    />
  );
}
