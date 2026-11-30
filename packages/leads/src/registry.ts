// Company facts from open registries: Wikidata (CC0), UK Companies House
// (free API, key required), SEC EDGAR (US public companies) and GLEIF (legal
// entity identifiers, CC0, no key). Each field keeps where it came from, so
// the page can say "from Companies House".
//
// Which source wins a field: the official registers first (Companies House,
// then EDGAR), GLEIF next, Wikidata after (FACT_PRIORITY). Employees only
// come from Wikidata, parent companies only from GLEIF.

import { companiesHouseLookup, isUkCompany, type Director } from "./companies-house";
import { edgarLookup, mayBeUsCompany, type EdgarTicker } from "./edgar";
import { FACT_PRIORITY, mergeFacts, type CompanyFacts, type FactSource, type SourceResult } from "./facts";
import { gleifCountry, gleifLookup } from "./gleif";
import type { FetchLike } from "./http";
import type { StepLog } from "./waterfall";
import { wikidataLookup } from "./wikidata";

export type RegistryCompany = {
  name: string | null;
  domain: string | null;
  website?: string | null;
  country?: string | null;
  postcode?: string | null;
  city?: string | null;
};

export type RegistryOutcome = {
  facts: CompanyFacts;
  /** Current directors from Companies House (a public register). */
  directors: Director[];
  log: StepLog[];
};

export type RegistryDeps = {
  fetch?: FetchLike;
  /** UK Companies House API key; Companies House is skipped without one. */
  companiesHouseKey?: string | null;
  /** SEC asks for a User-Agent with a contact email; EDGAR is skipped without one. */
  secUserAgent?: string | null;
  /** The SEC's ticker list (cached daily by default). */
  edgarTickers?: () => Promise<EdgarTicker[]>;
  /** Gap between Wikidata requests (default 1 s). */
  wikidataGapMs?: number;
  /** Ask GLEIF (default true; free, no key). */
  gleif?: boolean;
  /** Gap between GLEIF requests (default 1 s). */
  gleifGapMs?: number;
  now?: () => Date;
  clock?: () => number;
};

/** Field names a lookup filled, for the log. */
const filled = (f: CompanyFacts) => Object.keys(f).filter((k) => k !== "registry_ids" && k !== "country");

/**
 * Looks the company up in each registry it could be in and merges what they
 * say. A source without its key (or that doesn't apply) is skipped quietly;
 * each source asked is one log step. Never throws.
 */
export async function lookupCompanyFacts(company: RegistryCompany, deps: RegistryDeps = {}): Promise<RegistryOutcome> {
  const clock = deps.clock ?? Date.now;
  const at = (deps.now?.() ?? new Date()).toISOString();
  const log: StepLog[] = [];
  const results: { source: FactSource; r: SourceResult | null }[] = [];

  const step = async (source: FactSource, fn: () => Promise<SourceResult | null>, what: string) => {
    const t0 = clock();
    try {
      const r = await fn();
      results.push({ source, r });
      log.push({
        source,
        ok: !!r,
        fields: r ? filled(r.facts) : [],
        confidence: r ? Math.round(r.confidence * 100) / 100 : null,
        costCredits: 0,
        ms: clock() - t0,
        note: r ? `Matched ${what}${r.id ? ` ${r.id}` : ""}.` : `No matching ${what}.`,
      });
    } catch (e) {
      log.push({ source, ok: false, fields: [], confidence: null, costCredits: 0, ms: clock() - t0, error: e instanceof Error ? e.message.slice(0, 300) : `${what} lookup failed` });
    }
  };

  if (company.domain) await step("wikidata", () => wikidataLookup(company, { fetch: deps.fetch, at, gapMs: deps.wikidataGapMs }), "Wikidata item");
  if (deps.companiesHouseKey && company.name && isUkCompany(company)) {
    await step("companies_house", () => companiesHouseLookup(company, { apiKey: deps.companiesHouseKey!, fetch: deps.fetch, at, now: deps.now }), "Companies House record");
  }
  if (deps.secUserAgent && company.name && mayBeUsCompany(company)) {
    await step("sec_edgar", () => edgarLookup(company, { userAgent: deps.secUserAgent!, fetch: deps.fetch, at, tickers: deps.edgarTickers }), "SEC EDGAR filer");
  }
  // Without a country of its own, the company is looked up where an earlier register placed it;
  // with no country at all, GLEIF isn't asked (a name alone matches too many entities).
  const countryHint = results.map((x) => x.r?.facts.country?.value).find(Boolean) ?? null;
  if (deps.gleif !== false && company.name && gleifCountry(company, countryHint)) {
    await step("gleif", () => gleifLookup(company, { fetch: deps.fetch, at, gapMs: deps.gleifGapMs, countryHint }), "GLEIF record");
  }

  // Lowest priority first, so mergeFacts lets the registers win.
  const ordered = results.filter((x) => x.r).sort((a, b) => FACT_PRIORITY[a.source] - FACT_PRIORITY[b.source]);
  const facts = mergeFacts(...ordered.map((x) => x.r!.facts));
  const directors = results.find((x) => x.source === "companies_house")?.r?.directors ?? [];
  return { facts, directors, log };
}
