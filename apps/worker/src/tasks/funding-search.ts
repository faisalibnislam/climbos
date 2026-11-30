// funding_search: US companies that recently raised money, from SEC EDGAR
// Form D filings (@climbos/leads form-d.ts). The answer for a (state,
// industry, window) is cached for 12 hours; the minimum amount is applied
// after the cache, so changing it never reads the SEC again.
// Payload (on the job request): { state: "TX" | "all", industry, days: 30 | 90 | 180, min_amount? }.
//
// The SEC asks for a User-Agent with a contact email (SEC_USER_AGENT).
// Without one the request fails at once with a message for the page; it is
// never sent without it. Requests run on one queue for every workspace
// ("sec", see dispatch_job_request), so the whole worker stays under the
// SEC's 10 requests a second.

import {
  FORM_D_ATTRIBUTION,
  FORM_D_INDUSTRIES,
  FORM_D_NOT_SET_UP,
  FORM_D_WINDOWS,
  US_STATES,
  filterFunded,
  findRecentlyFunded,
  validSecUserAgent,
  SecRefusedError,
  type FormDQuery,
  type FormDSearchResult,
  type FundedCompany,
} from "@climbos/leads";
import { fundingSearchCacheKey } from "../cache-keys";
import type { Database } from "../db";
import { getCache, setCache } from "../store";
import { PermanentError, runRequest, type JobContext, type ProgressUpdate } from "./context";

export const FUNDING_SEARCH_TTL_MS = 12 * 60 * 60 * 1000;
/** Results shown (and that can be added at once, see MAX_PICKED_COMPANIES in the web app). */
export const FUNDING_SEARCH_LIMIT = 60;
/** The largest minimum amount a search accepts: $10 billion. */
const MAX_MIN_AMOUNT = 10_000_000_000;

export type FundingSearchDeps = {
  db: Database;
  /** SEC_USER_AGENT; null or without a contact email when not set up. */
  userAgent: string | null;
  find?: (query: FormDQuery, opts: { userAgent: string; onProgress: (u: ProgressUpdate) => void }) => Promise<FormDSearchResult>;
  /** For tests: the SEC requests go through this fetch, and waits through this sleep. */
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  ttlMs?: number;
};

export type FundingSearchResult = {
  companies: FundedCompany[];
  query: FormDQuery & { minAmount: number | null; label: string };
  /** Companies found before the minimum amount and the limit. */
  found: number;
  read: number;
  capped: boolean;
  notice?: string;
  sources: string[];
  attributions: string[];
  attribution: string;
  fetchedAt: string;
  cached: boolean;
};

type Cached = FormDSearchResult & { fetchedAt: string };

export function fundingDepsFromEnv(env: NodeJS.ProcessEnv = process.env): Omit<FundingSearchDeps, "db"> {
  return { userAgent: env.SEC_USER_AGENT?.trim() || null };
}

/** Checks the payload; a bad one fails the request without a retry. */
export function readFundingQuery(p: Record<string, unknown>): FormDQuery & { minAmount: number | null } {
  const state = typeof p.state === "string" ? p.state.trim().toUpperCase() : "";
  if (state !== "ALL" && !US_STATES[state]) throw new PermanentError("Pick a US state, or all states.");
  const industry = typeof p.industry === "string" ? p.industry : "";
  if (industry !== "any" && !(industry in FORM_D_INDUSTRIES)) throw new PermanentError("Pick an industry.");
  const days = Number(p.days);
  if (!(FORM_D_WINDOWS as readonly number[]).includes(days)) throw new PermanentError("Pick 30, 90 or 180 days.");
  const raw = p.min_amount;
  const min = raw === undefined || raw === null || raw === "" ? null : Number(raw);
  if (min !== null && (!Number.isFinite(min) || min < 0 || min > MAX_MIN_AMOUNT)) throw new PermanentError("The minimum amount isn't valid.");
  return { state: state === "ALL" ? "all" : state, industry: industry as FormDQuery["industry"], days: days as FormDQuery["days"], minAmount: min ? Math.round(min) : null };
}

const money = (n: number) => (n >= 1_000_000 ? `$${+(n / 1_000_000).toFixed(1)}m` : n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${n}`);

/** "Technology companies in Texas, last 30 days, at least $1m raised" */
export function fundingLabel(q: FormDQuery & { minAmount: number | null }): string {
  const what = q.industry === "any" ? "Companies" : `${FORM_D_INDUSTRIES[q.industry].label} companies`;
  const where = q.state === "all" ? "the US" : US_STATES[q.state];
  return `${what} in ${where}, last ${q.days} days${q.minAmount ? `, at least ${money(q.minAmount)} raised` : ""}`;
}

export function makeFundingSearch(deps: FundingSearchDeps) {
  const find = deps.find ?? ((query, opts) => findRecentlyFunded(query, { ...opts, fetch: deps.fetch, sleep: deps.sleep, now: deps.now }));
  return (payload: unknown, ctx: JobContext) =>
    runRequest(deps.db, "funding_search", payload, ctx, async (request, progress): Promise<FundingSearchResult> => {
      const query = readFundingQuery(request.payload);
      // Never ask the SEC without a contact address: say who has to set it up.
      if (!validSecUserAgent(deps.userAgent)) throw new PermanentError(FORM_D_NOT_SET_UP);
      const key = fundingSearchCacheKey(query.state, query.industry, query.days);

      let cached = true;
      let value = await deps.db.asService((q) => getCache<Cached>(q, key));
      if (!value) {
        cached = false;
        const ua = deps.userAgent;
        const found = await find({ state: query.state, industry: query.industry, days: query.days }, { userAgent: ua, onProgress: progress.report }).catch((e: unknown) => {
          // A refused User-Agent won't work on a retry either.
          throw e instanceof SecRefusedError ? new PermanentError(e.message) : e;
        });
        value = { ...found, fetchedAt: (deps.now?.() ?? new Date()).toISOString() };
        // An empty answer is kept too: Form D filings don't change within hours.
        await deps.db.asService((q) => setCache(q, key, value, deps.ttlMs ?? FUNDING_SEARCH_TTL_MS));
      }

      const matching = filterFunded(value.companies, query);
      const notice = value.capped
        ? `There were more filings than one search reads, so these are from the ${value.read} most recent. Pick a state or an industry to see more.`
        : matching.length > FUNDING_SEARCH_LIMIT
          ? `Showing the ${FUNDING_SEARCH_LIMIT} most recent of ${matching.length}. Raise the minimum amount or pick a shorter time to narrow them down.`
          : undefined;
      ctx.log.info("funding search done", { cached, found: value.companies.length, matching: matching.length, read: value.read });
      return {
        companies: matching.slice(0, FUNDING_SEARCH_LIMIT),
        query: { ...query, label: fundingLabel(query) },
        found: value.companies.length,
        read: value.read,
        capped: value.capped,
        ...(notice ? { notice } : {}),
        sources: ["sec_form_d"],
        attributions: [FORM_D_ATTRIBUTION],
        attribution: FORM_D_ATTRIBUTION,
        fetchedAt: value.fetchedAt,
        cached,
      };
    });
}
