// lead_search: finds local businesses on OpenStreetMap and caches the answer
// by (category, place) for 7 days, so the web app can enqueue a search and
// poll, instead of waiting 20–45 seconds on public Overpass servers.
// Payload (on the job request): { category, place }.

import type { Company } from "@climbos/leads";
import { leadSearchCacheKey } from "../cache-keys";
import type { Database } from "../db";
import { getCache, setCache } from "../store";
import { runRequest, stringField, type JobContext } from "./context";

export const LEAD_SEARCH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Same as the web app's inline search. Requests can't ask for more. */
export const LEAD_SEARCH_LIMIT = 60;

export type FoundBusinesses = {
  companies: Company[];
  place: { name: string; bbox: [number, number, number, number] };
  /** For a country or state: the largest cities searched instead. */
  areas?: string[];
  /** Why the search couldn't work as asked (an online-only kind of business, a place too big). */
  notice?: string;
};

export type LeadSearchResult = FoundBusinesses & { attribution: string; fetchedAt: string; cached: boolean };

export type LeadSearchDeps = {
  db: Database;
  find: (input: { category: string; place: string; limit: number }) => Promise<FoundBusinesses>;
  attribution: string;
  now?: () => Date;
  ttlMs?: number;
};

export function makeLeadSearch(deps: LeadSearchDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "lead_search", payload, ctx, async (request): Promise<LeadSearchResult> => {
      const category = stringField(request.payload, "category", 60);
      const place = stringField(request.payload, "place", 120);
      const key = leadSearchCacheKey(category, place);

      const hit = await deps.db.asService((q) => getCache<Omit<LeadSearchResult, "cached">>(q, key));
      if (hit) return { ...hit, cached: true };

      const found = await deps.find({ category, place, limit: LEAD_SEARCH_LIMIT });
      const value = {
        companies: found.companies,
        place: found.place,
        ...(found.areas ? { areas: found.areas } : {}),
        ...(found.notice ? { notice: found.notice } : {}),
        attribution: deps.attribution,
        fetchedAt: (deps.now?.() ?? new Date()).toISOString(),
      };
      // An empty answer is often a busy map server or a too-narrow search: don't keep it.
      if (found.companies.length) await deps.db.asService((q) => setCache(q, key, value, deps.ttlMs ?? LEAD_SEARCH_TTL_MS));
      ctx.log.info("lead search fetched", { companies: found.companies.length });
      return { ...value, cached: false };
    });
}
