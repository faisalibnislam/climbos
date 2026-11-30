// lead_search: finds local businesses on OpenStreetMap and Overture Maps
// Places, plus web search, the US NPI registry and city licence data when they
// apply (see ../lead-sources.ts), and caches the answer by (category, place)
// for 7 days, so the web app can enqueue a search and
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
  /** The sources that answered, e.g. ["openstreetmap", "overture"]. */
  sources?: string[];
  /** One credit line per source that answered; shown under the results. */
  attributions?: string[];
};

export type LeadSearchResult = Omit<
  FoundBusinesses,
  "sources" | "attributions"
> & {
  sources: string[];
  attributions: string[];
  /** All the credit lines in one string, for older pages. */
  attribution: string;
  fetchedAt: string;
  cached: boolean;
};

export type LeadSearchDeps = {
  db: Database;
  find: (
    input: { category: string; place: string; limit: number; workspaceId?: string | null },
    onProgress?: (update: {
      stage: string;
      detail?: string;
      percent?: number;
    }) => void,
  ) => Promise<FoundBusinesses>;
  /** Used when find says nothing about its sources (OpenStreetMap only). */
  attribution: string;
  now?: () => Date;
  ttlMs?: number;
};

/**
 * One search with the 7-day cache: the cached answer when there is one,
 * otherwise a live search (kept when it found anything). Shared by the
 * lead_search task and playbook runs.
 */
export async function searchCached(
  deps: LeadSearchDeps,
  category: string,
  place: string,
  onProgress?: (update: { stage: string; detail?: string; percent?: number }) => void,
  /** Whose search this is: a web discovery search counts on this workspace's meter. */
  workspaceId?: string | null,
): Promise<LeadSearchResult> {
  const key = leadSearchCacheKey(category, place);
  const hit = await deps.db.asService((q) => getCache<Omit<LeadSearchResult, "cached">>(q, key));
  if (hit) return { ...hit, cached: true };
  const found = await deps.find({ category, place, limit: LEAD_SEARCH_LIMIT, ...(workspaceId ? { workspaceId } : {}) }, onProgress);
  const attributions = found.attributions ?? (deps.attribution ? [deps.attribution] : []);
  const value = {
    companies: found.companies,
    place: found.place,
    ...(found.areas ? { areas: found.areas } : {}),
    ...(found.notice ? { notice: found.notice } : {}),
    sources: found.sources ?? ["openstreetmap"],
    attributions,
    attribution: attributions.join(" "),
    fetchedAt: (deps.now?.() ?? new Date()).toISOString(),
  };
  // An empty answer is often a busy map server or a too-narrow search: don't keep it.
  if (found.companies.length) await deps.db.asService((q) => setCache(q, key, value, deps.ttlMs ?? LEAD_SEARCH_TTL_MS));
  return { ...value, cached: false };
}

export function makeLeadSearch(deps: LeadSearchDeps) {
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "lead_search", payload, ctx, async (request, progress): Promise<LeadSearchResult> => {
      const category = stringField(request.payload, "category", 60);
      const place = stringField(request.payload, "place", 120);
      const result = await searchCached(deps, category, place, progress.report, request.workspaceId);
      if (!result.cached) ctx.log.info("lead search fetched", { companies: result.companies.length, sources: result.sources });
      return result;
    });
}
