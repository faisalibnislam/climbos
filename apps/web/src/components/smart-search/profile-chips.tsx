"use client";

// "From your profile" under a smart search box: who buys (Settings › Business
// profile) as the page's default chips, and its exclusions as "not" chips
// where the page has a "not" filter (profileSearchChips). One click adds a
// chip (or all of them); once added they are ordinary chips, edited and
// removed like any other. Chips already in force aren't offered again.

import { useEffect, useState } from "react";
import { chipText, FIELD_LABEL, type Chip, type PageId } from "@climbos/leads/search";
import { profileSearchChips, type ProfileChips } from "@climbos/leads/business-profile";
import { createClient } from "@/lib/supabase/client";
import { fetchProfileTargets } from "@/lib/business-profile-targets";
import { Tooltip } from "@/components/ui/tooltip";

const cache = new Map<string, Promise<ProfileChips>>();

/** The page's profile chips, read once per workspace and page in this window. */
export function useProfileChips(ws: string, page: PageId, given?: ProfileChips | null): ProfileChips | null {
  const [chips, setChips] = useState<ProfileChips | null>(given ?? null);
  useEffect(() => {
    if (given !== undefined) return;
    const key = `${ws}:${page}`;
    if (!cache.has(key)) cache.set(key, (async () => profileSearchChips(await fetchProfileTargets(createClient(), ws), page))().catch(() => ({ chips: [], not: [] })));
    let live = true;
    void cache.get(key)!.then((c) => live && setChips(c));
    return () => {
      live = false;
    };
  }, [ws, page, given]);
  return chips;
}

export function ProfileChipsRow({ chips, inForce, onAdd }: { chips: ProfileChips | null; inForce: (c: Chip) => boolean; onAdd: (chips: Chip[]) => void }) {
  if (!chips) return null;
  const offered = [...chips.chips, ...chips.not].filter((c) => !inForce(c));
  if (!offered.length) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label="From your profile" data-testid="profile-search-chips">
      <span className="text-meta text-fg-3">From your profile:</span>
      {offered.map((c) => {
        const not = c.field === "industry_not" || c.field === "company_not";
        return (
          <Tooltip key={c.id} content={`Add ${chipText(c, FIELD_LABEL[c.field])}`} className="inline-flex min-w-0 max-w-64">
            <button
              type="button"
              onClick={() => onAdd([c])}
              className={`max-w-64 truncate rounded-chip border px-2.5 py-0.5 text-meta [@media(hover:hover)]:hover:border-line-3 ${not ? "border-transparent bg-red-soft text-red" : "border-line bg-surface text-fg-2 [@media(hover:hover)]:hover:text-fg"}`}
            >
              + {chipText(c, FIELD_LABEL[c.field])}
            </button>
          </Tooltip>
        );
      })}
      {offered.length > 1 ? (
        <button type="button" onClick={() => onAdd(offered)} className="rounded-chip px-2 py-0.5 text-meta font-medium text-fg-2 underline-offset-2 [@media(hover:hover)]:hover:text-fg [@media(hover:hover)]:hover:underline">
          Use all
        </button>
      ) : null}
    </div>
  );
}
