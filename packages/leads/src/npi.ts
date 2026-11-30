/*
 * Copyright (c) 2026 Duke. MIT License (see packages/leads/LICENSE-leadgen).
 * Adapted from Dukotah/leadgen (MIT), https://github.com/Dukotah/leadgen
 * (npi_collect and _npi_map in leadgen/sources.py).
 * Adapted for climbOS: organisations (NPI-2) only, never individual
 * practitioners; one page per taxonomy and city; the kind of business is
 * mapped to NPI taxonomy descriptions; authorised officials are never read.
 */

// The US National Plan and Provider Enumeration System (NPPES) NPI registry,
// run by CMS: every US healthcare provider, free, no key. Find asks it only for
// a healthcare kind of business (dentist, clinic, pharmacy...) in a US place.
// Records carry the practice's name, location address, phone and taxonomy, but
// no website and no coordinates.
// API: https://npiregistry.cms.hhs.gov/api-page

import { safeFetch, type FetchLike } from "./http";
import { usPhone, tidyName, zip5 } from "./public-records";
import type { SearchArea } from "./osm";
import type { Company } from "./types";
import { usLocalities, type UsLocality } from "./us-states";

export const NPI_API = "https://npiregistry.cms.hhs.gov/api/";
export const NPI_ATTRIBUTION =
  "Healthcare organisations from the NPPES NPI Registry, Centers for Medicare & Medicaid Services (CMS); US government data in the public domain.";
/** The registry returns at most 200 records per request. */
export const NPI_PAGE_LIMIT = 200;
/** Requests per search at most (taxonomies times cities), to stay polite. */
export const NPI_MAX_REQUESTS = 4;
export const NPI_TIMEOUT_MS = 15_000;

type NpiKind = {
  /** Matched against the kind of business people type (after lowercasing). */
  words: RegExp;
  /** Sent as taxonomy_description, one request each (the registry matches words in the description). */
  terms: readonly string[];
  /** A record is kept only when its primary taxonomy matches this, so a lab that also has a pharmacy line is not a pharmacy. */
  primary: RegExp;
};

// Every term here was checked against the live registry (a description with a
// comma, like "Clinic/Center, Dental", is refused, so single phrases are used).
const NPI_KINDS: readonly NpiKind[] = [
  { words: /\borthodont/, terms: ["Orthodontics"], primary: /orthodont/i },
  { words: /\b(dentists?|dental|dentistry)\b/, terms: ["Dentist", "Dental"], primary: /dent/i },
  { words: /\burgent care\b/, terms: ["Urgent Care"], primary: /urgent care/i },
  { words: /\b(optometrists?|optometry|eye doctors?|eye care)\b/, terms: ["Optometrist"], primary: /optometr/i },
  { words: /\b(ophthalmolog)/, terms: ["Ophthalmology"], primary: /ophthalmolog/i },
  { words: /\b(podiatr|foot doctor)/, terms: ["Podiatrist"], primary: /podiatr/i },
  { words: /\b(dermatolog|skin clinic)/, terms: ["Dermatology"], primary: /dermatolog/i },
  { words: /\b(primary care|family (doctor|medicine|practice)|doctors?|gps?|physicians?|medical (practice|office|group)|internal medicine)\b/, terms: ["Family Medicine", "Internal Medicine"], primary: /family medicine|internal medicine|primary care/i },
  { words: /\b(clinics?|medical (centre|center)|health (clinic|centre|center))\b/, terms: ["Clinic/Center"], primary: /clinic\/center/i },
  { words: /\b(pharmacy|pharmacies|chemists?|drug ?stores?)\b/, terms: ["Pharmacy"], primary: /pharmacy/i },
  { words: /\bchiropract/, terms: ["Chiropractor"], primary: /chiropract/i },
  { words: /\b(physical therap(y|ist|ists)|physiotherap(y|ist|ists)|physios?)\b/, terms: ["Physical Therapist"], primary: /physical therap/i },
  { words: /\boccupational therap/, terms: ["Occupational Therapist"], primary: /occupational therap/i },
  { words: /\b(speech therap(y|ist)|speech language)/, terms: ["Speech-Language Pathologist"], primary: /speech/i },
  { words: /\b(home health|home care|home healthcare)\b/, terms: ["Home Health"], primary: /home health/i },
  { words: /\bhospices?\b/, terms: ["Hospice"], primary: /hospice/i },
  { words: /\b(nursing homes?|skilled nursing|care homes?)\b/, terms: ["Skilled Nursing Facility"], primary: /nursing facility/i },
  { words: /\bassisted living\b/, terms: ["Assisted Living Facility"], primary: /assisted living/i },
  { words: /\bhospitals?\b/, terms: ["General Acute Care Hospital"], primary: /hospital/i },
  { words: /\bpsychologists?\b/, terms: ["Psychologist"], primary: /psycholog/i },
  { words: /\bmassage/, terms: ["Massage Therapist"], primary: /massage/i },
  { words: /\b(mental health|counsell?ors?|counsell?ing|therapists?|behavio(u)?ral health)\b/, terms: ["Mental Health"], primary: /mental health|counselor/i },
  { words: /\bacupunctur/, terms: ["Acupuncturist"], primary: /acupunctur/i },
  { words: /\b(audiolog|hearing)/, terms: ["Audiologist"], primary: /audiolog|hearing/i },
  { words: /\b(dietitians?|nutritionists?)\b/, terms: ["Dietitian"], primary: /dietitian/i },
  { words: /\b(medical lab|clinical lab|laborator(y|ies))\b/, terms: ["Clinical Medical Laboratory"], primary: /laboratory/i },
];

/** The NPI kind for a kind of business, or null when it isn't a healthcare kind the registry lists. */
export function npiKindFor(category: string): NpiKind | null {
  const c = category.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  // Animal and beauty care aren't in the registry ("vet clinic", "animal hospital", "beauty clinic").
  if (!c || /\b(vets?|veterinar\w*|animals?|pets?|dogs?|cats?|beauty|hair|nails?|tattoos?|cosmetics?)\b/.test(c)) return null;
  return NPI_KINDS.find((k) => k.words.test(c)) ?? null;
}

/** True when Find should ask the NPI registry: a healthcare kind of business in a US place. */
export function npiApplies(category: string, area: SearchArea): boolean {
  return Boolean(npiKindFor(category)) && usLocalities(area).length > 0;
}

/** The registry requests for a search: each city's first term first, then further terms, capped. */
export function buildNpiRequests(category: string, area: SearchArea, maxRequests = NPI_MAX_REQUESTS): { url: string; city: UsLocality; term: string }[] {
  const kind = npiKindFor(category);
  if (!kind) return [];
  const cities = usLocalities(area);
  const out: { url: string; city: UsLocality; term: string }[] = [];
  for (const term of kind.terms) {
    for (const city of cities) {
      if (out.length >= maxRequests) return out;
      const u = new URL(NPI_API);
      u.searchParams.set("version", "2.1");
      u.searchParams.set("enumeration_type", "NPI-2"); // organisations only, never individual practitioners
      u.searchParams.set("address_purpose", "LOCATION"); // the city is where the practice is, not where its mail goes
      u.searchParams.set("city", city.name);
      u.searchParams.set("state", city.state);
      u.searchParams.set("taxonomy_description", term);
      u.searchParams.set("limit", String(NPI_PAGE_LIMIT));
      out.push({ url: u.href, city, term });
    }
  }
  return out;
}

type NpiAddress = {
  address_1?: string;
  address_2?: string;
  address_purpose?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  country_code?: string;
  telephone_number?: string;
};
type NpiTaxonomy = { desc?: string | null; primary?: boolean };
export type NpiResult = {
  number?: string | number;
  enumeration_type?: string;
  basic?: { organization_name?: string; status?: string; enumeration_date?: string };
  addresses?: NpiAddress[];
  taxonomies?: NpiTaxonomy[];
};

/** One registry record as a company, or null (not an active organisation, no name, outside the US, wrong taxonomy). */
export function npiResultToCompany(r: NpiResult, primary?: RegExp): Company | null {
  if (r.enumeration_type !== "NPI-2") return null;
  const number = String(r.number ?? "");
  if (!/^\d{10}$/.test(number)) return null;
  // Only organisation fields are read; the authorised official's name and phone never are.
  const orgName = r.basic?.organization_name?.trim();
  if (!orgName || (r.basic?.status && r.basic.status !== "A")) return null;
  const taxes = r.taxonomies ?? [];
  const main = taxes.find((t) => t.primary) ?? taxes[0];
  const desc = main?.desc?.trim() || null;
  if (primary && !(desc && primary.test(desc))) return null;
  const addrs = r.addresses ?? [];
  const loc = addrs.find((a) => a.address_purpose === "LOCATION") ?? addrs[0];
  if (!loc || (loc.country_code && loc.country_code !== "US")) return null;
  const city = loc.city?.trim() ? tidyName(loc.city) : null;
  const line = [loc.address_1, loc.address_2].map((x) => x?.trim()).filter(Boolean).map((x) => tidyName(x!)).join(", ");
  const postcode = zip5(loc.postal_code);
  return {
    name: tidyName(orgName),
    website: null,
    domain: null,
    phone: usPhone(loc.telephone_number),
    email: null,
    address: [line, city, [loc.state, postcode].filter(Boolean).join(" ")].filter(Boolean).join(", ") || null,
    city,
    postcode,
    country: "US",
    lat: null,
    lon: null,
    category: desc ? desc.slice(0, 80) : null,
    source: { kind: "npi", id: number, url: `https://npiregistry.cms.hhs.gov/provider-view/${number}` },
  };
}

/** Parses one registry answer, newest registrations first. Throws on the registry's own error answer. */
export function parseNpiResponse(body: string, primary?: RegExp): Company[] {
  const json = JSON.parse(body) as { results?: NpiResult[]; Errors?: { description?: string }[] };
  if (json.Errors?.length) throw new Error(`NPI registry: ${json.Errors[0]?.description ?? "error"}`);
  // The registry answers in name order; newly registered practices are the better leads.
  const results = [...(json.results ?? [])].sort((a, b) => (b.basic?.enumeration_date ?? "").localeCompare(a.basic?.enumeration_date ?? ""));
  return results.map((r) => npiResultToCompany(r, primary)).filter((c): c is Company => c !== null);
}

export type NpiOptions = { fetch?: FetchLike; userAgent?: string; timeoutMs?: number; maxRequests?: number };

/**
 * Healthcare organisations for a kind of business in a US place (or the
 * largest cities of a US state or the country). The few requests run together
 * so they fit Find's time budget; a failed one is skipped unless every one
 * fails. Empty when the search doesn't apply.
 */
export async function searchNpi(category: string, area: SearchArea, limit: number, opts: NpiOptions = {}): Promise<Company[]> {
  const kind = npiKindFor(category);
  const requests = buildNpiRequests(category, area, opts.maxRequests);
  if (!kind || !requests.length) return [];
  const answers = await Promise.allSettled(
    requests.map(async (req) => {
      const res = await safeFetch(req.url, {
        fetch: opts.fetch,
        userAgent: opts.userAgent,
        accept: "application/json",
        trustedEndpoint: true,
        timeoutMs: opts.timeoutMs ?? NPI_TIMEOUT_MS,
        maxBytes: 3_000_000,
      });
      if (res.status !== 200) throw new Error(`NPI registry returned ${res.status}`);
      return parseNpiResponse(res.body, kind.primary);
    }),
  );
  if (answers.every((a) => a.status === "rejected")) {
    const reason = (answers[0] as PromiseRejectedResult).reason;
    throw reason instanceof Error ? reason : new Error("NPI registry failed");
  }
  const cities = usLocalities(area);
  const byCity: Company[][] = cities.map(() => []);
  const seen = new Set<string>();
  answers.forEach((a, i) => {
    if (a.status !== "fulfilled") return;
    const list = byCity[Math.max(0, cities.findIndex((c) => c.name === requests[i]!.city.name))]!;
    for (const c of a.value) {
      const id = c.source.kind === "npi" ? c.source.id : c.name;
      if (seen.has(id)) continue;
      seen.add(id);
      list.push(c);
    }
  });
  // Cities take turns, so a state search isn't all one city.
  const out: Company[] = [];
  for (let i = 0; out.length < limit && byCity.some((l) => l.length > i); i++) {
    for (const l of byCity) if (l[i] && out.length < limit) out.push(l[i]!);
  }
  return out;
}
