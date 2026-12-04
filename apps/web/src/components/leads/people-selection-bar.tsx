"use client";

// Leads › People's selection bar: Enrich and Check buying intent (SelectionRunBar), then Add to list, Add to
// campaign and, on a list of people, Remove from list with Undo.

import { SelectionRunBar } from "@/components/manual-run/selection";
import { PeopleAddToCampaign, PeopleAddToList } from "./people-bulk-actions";
import { PeopleRemoveFromList } from "./people-list-remove";

/** Leads › People's selection bar: Enrich, Check buying intent, Add to list, Add to campaign, Remove from list (on a list) and Clear. */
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
  return (
    <SelectionRunBar
      scope="people"
      menuActions={list ? ["Add to list", "Add to campaign", "Remove from list"] : ["Add to list", "Add to campaign"]}
      slug={slug}
      canPay={canPay}
      noun={["person", "people"]}
      of="contact"
      total={total}
      extra={(ids) => (
        <>
          <PeopleAddToList slug={slug} contactIds={ids} lists={lists} />
          <PeopleAddToCampaign slug={slug} contactIds={ids} campaigns={campaigns} />
          {list ? <PeopleRemoveFromList slug={slug} listId={list.id} contactIds={ids} /> : null}
        </>
      )}
    />
  );
}
