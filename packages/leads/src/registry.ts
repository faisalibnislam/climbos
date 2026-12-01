// Company facts from open registries: Wikidata (CC0), UK Companies House
// (free API, key required), SEC EDGAR (US public companies) and GLEIF (legal
// entity identifiers, CC0, no key). Each field keeps where it came from, so
// the page can say "from Companies House".
//
// Since 1.1.02 also the national registers of Norway (Brønnøysund), France
// (Recherche d'entreprises), Finland (PRH) and Australia (ABN Lookup, with
// its GUID), each asked only for a company in that country and matched
// conservatively (registry-match.ts).
//
// Which source wins a field: the official registers first (Companies House,
// then EDGAR), GLEIF next, Wikidata after (FACT_PRIORITY). Employees only
// come from Wikidata, parent companies only from GLEIF.

import { abrClient, abrLookup } from "./abr";
import { brregClient, brregLookup } from "./brreg";
import { companiesHouseLookup, isUkCompany, type Director } from "./companies-house";
import { edgarLookup, mayBeUsCompany, type EdgarTicker } from "./edgar";
import { FACT_PRIORITY, mergeFacts, type CompanyFacts, type FactSource, type NationalRegister, type SourceResult } from "./facts";
import { gleifCountry, gleifLookup } from "./gleif";
import type { FetchLike } from "./http";
import type { SourceClient } from "./intel-sources/adapter";
import { prhClient, prhLookup } from "./prh";
import { rechercheClient, rechercheLookup } from "./recherche-entreprises";
import { registerCountry } from "./registry-match";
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
  /**
   * The national registers (1.1.02): each on unless switched off (platform settings
   * source_registry_no / _fr / _fi / _au); Australia also needs the ABR GUID.
   */
  nationalRegisters?: { off?: Partial<Record<NationalRegister, boolean>>; abrGuid?: string | null; clients?: Partial<Record<NationalRegister, SourceClient>> };
};

// One client per register for the process, so its request spacing holds across companies.
const registerClients: Partial<Record<NationalRegister, SourceClient>> = {};
const clientOf = (r: NationalRegister, given: SourceClient | undefined, fetch: FetchLike | undefined): SourceClient => {
  if (given) return given;
  if (fetch) return { brreg: brregClient, recherche_entreprises: rechercheClient, prh: prhClient, abr: abrClient }[r]({ fetch });
  return (registerClients[r] ??= { brreg: brregClient, recherche_entreprises: rechercheClient, prh: prhClient, abr: abrClient }[r]());
};

/** The register for a country, when climbOS reads one. */
export const REGISTER_OF_COUNTRY: Readonly<Record<string, NationalRegister>> = { NO: "brreg", FR: "recherche_entreprises", FI: "prh", AU: "abr" };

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
  // The national register of the company's country (by its country, its country-code domain, or what Wikidata said).
  const nr = deps.nationalRegisters ?? {};
  const regCountry = registerCountry(company, results.map((x) => x.r?.facts.country?.value).find(Boolean) ?? null);
  const register = regCountry ? REGISTER_OF_COUNTRY[regCountry] : undefined;
  if (register && company.name && !nr.off?.[register]) {
    const client = clientOf(register, nr.clients?.[register], deps.fetch);
    const match = { name: company.name, domain: company.domain, website: company.website ?? null, postcode: company.postcode ?? null, city: company.city ?? null };
    if (register === "brreg") await step("brreg", () => brregLookup(match, { client, at }), "Brønnøysund record");
    if (register === "recherche_entreprises") await step("recherche_entreprises", () => rechercheLookup(match, { client, at }), "French register record");
    if (register === "prh") await step("prh", () => prhLookup(match, { client, at }), "PRH record");
    if (register === "abr" && nr.abrGuid) await step("abr", () => abrLookup(match, { guid: nr.abrGuid!, client, at }), "ABN Lookup record");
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
