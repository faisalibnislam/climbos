// Open tenders and RFPs (docs/intelligence-plan.md step 2): public buyers
// asking for offers, from four official, free sources. Each notice is read
// as published (title, buyer, CPV/NAICS codes, budget when published,
// deadline, place, procedure, link, publication date, status), matched to a
// workspace's offer by its terms (intent keywords and business profile
// offerings), and kept only when it matches some workspace or its buyer is a
// company the workspace already tracks. Contact people named in a notice are
// never kept.
//
// Sources, checked 2026-12-01 (terms and limits in docs/intelligence-plan.md):
//   sam_gov           SAM.gov Get Opportunities v2 (US federal). Needs the
//                     free SAM.gov public API key (Admin › API keys, "SAM.gov").
//                     Off until the key is set.
//   ted               TED Search API v3 (EU and EEA, Tenders Electronic Daily). No key.
//   find_a_tender     UK Find a Tender service, OCDS release packages. No key.
//   contracts_finder  UK Contracts Finder v2 open notices (below-threshold). No key.

import { sameCompanyName } from "../gov-awards";
import { termMatches, type Term } from "../intent/terms";
import { sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./adapter";

export type TenderSource = "sam_gov" | "ted" | "find_a_tender" | "contracts_finder";
export const TENDER_SOURCES: readonly TenderSource[] = ["sam_gov", "ted", "find_a_tender", "contracts_finder"];
export type TenderStatus = "planned" | "open" | "closed" | "awarded" | "cancelled";

export type Tender = {
  source: TenderSource;
  noticeId: string;
  title: string;
  description: string | null;
  buyer: string | null;
  buyerId: string | null;
  /** ISO 3166 alpha-2. */
  country: string | null;
  location: string | null;
  cpv: string[];
  naics: string[];
  /** Category words as published (CPV descriptions, PSC code), for matching and display. */
  categories: string[];
  procedure: string | null;
  noticeType: string | null;
  /** Set-aside, selection criteria or submission terms, as published (short). */
  requirements: string | null;
  budget: { amount: number | null; max: number | null; currency: string | null };
  publishedAt: string | null;
  deadlineAt: string | null;
  status: TenderStatus;
  url: string;
};

const OGL = "Contains public sector information licensed under the Open Government Licence v3.0.";

export const TENDER_ADAPTERS: Record<TenderSource, SourceAdapterInfo> = {
  sam_gov: {
    id: "sam_gov",
    name: "SAM.gov",
    homepage: "https://open.gsa.gov/api/get-opportunities-public-api/",
    auth: { kind: "key", provider: "sam_gov" },
    // GSA's published table: 10 requests a day for a non-federal account without a role, 1,000 with one.
    rateLimit: { requests: 1, perMs: 2_000, published: "10 requests a day (non-federal account, no role) or 1,000 a day (with a role); 429 when over" },
    retry: { attempts: 2, baseMs: 5_000, maxWaitMs: 30_000 },
    cost: "Free (SAM.gov account and public API key)",
    terms: "US federal government data from SAM.gov; no reuse restrictions published on the API page.",
    attribution: "Source: SAM.gov (U.S. General Services Administration)",
    checked: "2026-12-01",
  },
  ted: {
    id: "ted",
    name: "TED",
    homepage: "https://docs.ted.europa.eu/api/latest/search.html",
    auth: { kind: "none" },
    rateLimit: { requests: 1, perMs: 1_000, published: "No key; at most 250 notices a page and limit x fields <= 10,000; no numeric request limit published on the API docs (we send at most one a second)" },
    retry: { attempts: 3, baseMs: 5_000, maxWaitMs: 60_000 },
    cost: "Free",
    terms: "TED procurement notices can be freely reused for commercial or non-commercial purposes (TED legal notice).",
    attribution: "Source: TED (Tenders Electronic Daily), © European Union",
    checked: "2026-12-01",
  },
  find_a_tender: {
    id: "find_a_tender",
    name: "Find a Tender",
    homepage: "https://www.find-tender.service.gov.uk/apidocumentation/1.0/GET-ocdsReleasePackages",
    auth: { kind: "none" },
    rateLimit: { requests: 1, perMs: 1_000, published: "No numeric limit; on 429 or 503 wait for Retry-After" },
    retry: { attempts: 3, baseMs: 5_000, maxWaitMs: 120_000 },
    cost: "Free",
    terms: "Open Government Licence v3.0 (personal data excluded: contact names are never kept).",
    attribution: `Source: Find a Tender service. ${OGL}`,
    checked: "2026-12-01",
  },
  contracts_finder: {
    id: "contracts_finder",
    name: "Contracts Finder",
    homepage: "https://www.contractsfinder.service.gov.uk/apidocumentation/Notices/2/POST-rest-searches-search",
    auth: { kind: "none" },
    rateLimit: { requests: 1, perMs: 2_000, published: "No numeric limit; 403 means too many requests, wait 5 minutes; crawling that impairs the service is prohibited" },
    retry: { attempts: 2, baseMs: 10_000, maxWaitMs: 60_000 },
    cost: "Free",
    terms: "Open Government Licence v3.0 (logos excluded).",
    attribution: `Source: Contracts Finder. ${OGL}`,
    checked: "2026-12-01",
  },
};

export const tenderClient = (source: TenderSource, deps: SourceClientDeps = {}) => sourceClient(TENDER_ADAPTERS[source], deps);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;
const str = (v: unknown, max = 500): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && s !== "null" ? s.slice(0, max) : null;
};
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);
const uniq = (xs: (string | null)[]) => [...new Set(xs.filter((x): x is string => !!x))];

/** A date or date-time as published ("2026-12-09Z", "2026-12-28+01:00", "2026-11-25T11:27:31Z") as ISO, null when unreadable. */
export function tenderDate(raw: unknown): string | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return null;
  // A bare date with a zone ("2026-12-09Z", "2026-12-28+01:00"): the end of that day there isn't known, so the date at noon UTC.
  const bare = /^(\d{4}-\d{2}-\d{2})(?:Z|[+-]\d{2}:\d{2})?$/.exec(s);
  if (bare) return `${bare[1]}T12:00:00.000Z`;
  const t = Date.parse(s);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/** EU/EEA and nearby ISO 3166 alpha-3 codes TED uses, as alpha-2. */
const ISO3: Record<string, string> = {
  AUT: "AT", BEL: "BE", BGR: "BG", HRV: "HR", CYP: "CY", CZE: "CZ", DNK: "DK", EST: "EE", FIN: "FI", FRA: "FR", DEU: "DE", GRC: "GR", HUN: "HU",
  IRL: "IE", ITA: "IT", LVA: "LV", LTU: "LT", LUX: "LU", MLT: "MT", NLD: "NL", POL: "PL", PRT: "PT", ROU: "RO", SVK: "SK", SVN: "SI", ESP: "ES",
  SWE: "SE", NOR: "NO", ISL: "IS", LIE: "LI", CHE: "CH", GBR: "GB", USA: "US", MKD: "MK", MNE: "ME", SRB: "RS", ALB: "AL", UKR: "UA", MDA: "MD",
  GEO: "GE", TUR: "TR", BIH: "BA", XKX: "XK",
};
export const iso2 = (code: unknown): string | null => {
  const c = typeof code === "string" ? code.trim().toUpperCase() : "";
  if (/^[A-Z]{2}$/.test(c)) return c === "UK" ? "GB" : c;
  return ISO3[c] ?? null;
};

/** A multilingual TED value ({ eng: "..." } or { eng: ["..."] }): English first, else the first language. */
function lang(v: unknown, max = 500): string | null {
  if (typeof v === "string") return str(v, max);
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const pick = o.eng ?? o.ENG ?? Object.values(o)[0];
  return str(Array.isArray(pick) ? pick[0] : pick, max);
}

// ---------------------------------------------------------------------------
// SAM.gov
// ---------------------------------------------------------------------------

export const SAM_API = "https://api.sam.gov/opportunities/v2/search";
/** Solicitation, combined synopsis/solicitation, presolicitation, sources sought. */
export const SAM_PTYPES = ["o", "k", "p", "r"] as const;

const samDay = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${m}/${d}/${y}`;
};

/** The search URL (the key is a query parameter; this URL is never logged). */
export function samSearchUrl(apiKey: string, fromIso: string, toIso: string, page: number, limit = 1000): string {
  const u = new URL(SAM_API);
  u.searchParams.set("api_key", apiKey);
  u.searchParams.set("postedFrom", samDay(fromIso));
  u.searchParams.set("postedTo", samDay(toIso));
  for (const p of SAM_PTYPES) u.searchParams.append("ptype", p);
  u.searchParams.set("limit", String(limit));
  u.searchParams.set("offset", String(page));
  return u.href;
}

export function parseSamGov(body: unknown): Tender[] {
  const rows = arr((body as Json | null)?.opportunitiesData) as Json[];
  const out: Tender[] = [];
  for (const r of rows) {
    const id = str(r.noticeId, 200);
    const title = str(r.title);
    if (!id || !title) continue;
    const path = str(r.fullParentPathName, 400)?.split(".").map((s) => s.trim()).filter(Boolean) ?? [];
    const dept = str(r.department) ?? path[0] ?? null;
    const office = str(r.office) ?? (path.length > 1 ? path[path.length - 1]! : null);
    const pop = (r.placeOfPerformance ?? {}) as Json;
    const place = [str((pop.city as Json | undefined)?.name), str((pop.state as Json | undefined)?.code) ?? str((pop.state as Json | undefined)?.name)].filter(Boolean).join(", ");
    const type = str(r.type);
    const awarded = /award/i.test(type ?? "");
    const ui = str(r.uiLink, 2000);
    out.push({
      source: "sam_gov",
      noticeId: id,
      title,
      description: null,
      buyer: [dept, office && office !== dept ? office : null].filter(Boolean).join(" › ") || null,
      buyerId: str(r.fullParentPathCode, 200),
      country: iso2((pop.country as Json | undefined)?.code) ?? "US",
      location: place || null,
      cpv: [],
      naics: uniq(arr(r.naicsCode).map((x) => str(x, 10))),
      categories: uniq([str(r.classificationCode, 10) ? `PSC ${str(r.classificationCode, 10)}` : null]),
      procedure: str(r.baseType, 200),
      noticeType: type,
      requirements: str(r.typeOfSetAsideDescription, 1000),
      budget: { amount: null, max: null, currency: null },
      publishedAt: tenderDate(r.postedDate),
      deadlineAt: tenderDate(r.responseDeadLine),
      status: awarded ? "awarded" : str(r.active) === "No" ? "closed" : "open",
      url: ui && /^https?:\/\//.test(ui) ? ui.replace("://beta.sam.gov/", "://sam.gov/") : `https://sam.gov/opp/${encodeURIComponent(id)}/view`,
    });
  }
  return out;
}

/** New SAM.gov notices posted between the dates, at most `maxPages` requests (the daily allowance is small). */
export async function readSamGov(client: SourceClient, opts: { apiKey: string; fromIso: string; toIso: string; maxPages?: number }): Promise<{ tenders: Tender[]; total: number | null; pages: number }> {
  const tenders: Tender[] = [];
  let total: number | null = null;
  let pages = 0;
  for (let page = 0; page < (opts.maxPages ?? 3); page++) {
    const { body } = await client.json<Json>({ url: samSearchUrl(opts.apiKey, opts.fromIso, opts.toIso, page), timeoutMs: 60_000, maxBytes: 30_000_000 });
    pages += 1;
    total = num(body?.totalRecords);
    const got = parseSamGov(body);
    tenders.push(...got);
    if (got.length < 1000 || (total !== null && tenders.length >= total)) break;
  }
  return { tenders, total, pages };
}

// ---------------------------------------------------------------------------
// TED
// ---------------------------------------------------------------------------

export const TED_API = "https://api.ted.europa.eu/v3/notices/search";
export const TED_FIELDS = [
  "publication-number", "notice-title", "buyer-name", "buyer-country", "classification-cpv", "deadline-receipt-tender-date-lot",
  "estimated-value-lot", "estimated-value-cur-lot", "estimated-value-proc", "estimated-value-cur-proc", "procedure-type", "notice-type",
  "place-of-performance-country-lot", "publication-date", "links", "description-lot",
] as const;
/** Contract notices and calls for competition (not results or modifications). */
export const TED_NOTICE_TYPES = ["cn-standard", "cn-social", "cn-desg", "pin-cfc-standard", "pin-cfc-social"] as const;

const tedPhrase = (p: string) => p.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim();

/** The expert query: published since `fromIso`, calls for competition only, and (when given) any of the phrases in the full text. */
export function tedQuery(fromIso: string, phrases: readonly string[] = []): string {
  const pd = fromIso.slice(0, 10).replace(/-/g, "");
  const ft = [...new Set(phrases.map(tedPhrase).filter((p) => p.length >= 2))].slice(0, 40).map((p) => `FT~"${p}"`);
  return `PD>=${pd} AND notice-type IN (${TED_NOTICE_TYPES.join(" ")})${ft.length ? ` AND (${ft.join(" OR ")})` : ""}`;
}

export function parseTed(body: unknown): Tender[] {
  const rows = arr((body as Json | null)?.notices) as Json[];
  const out: Tender[] = [];
  for (const n of rows) {
    const id = str(n["publication-number"], 100);
    const title = lang(n["notice-title"]);
    if (!id || !title) continue;
    const lots = arr(n["estimated-value-lot"]).map(num).filter((x): x is number => x !== null);
    const proc = num(arr(n["estimated-value-proc"])[0]);
    const deadlines = arr(n["deadline-receipt-tender-date-lot"]).map(tenderDate).filter((x): x is string => !!x).sort();
    const type = str(n["notice-type"], 100);
    const links = (n.links ?? {}) as Json;
    const html = (links.html ?? {}) as Record<string, unknown>;
    const url = str(html.ENG, 2000) ?? `https://ted.europa.eu/en/notice/-/detail/${encodeURIComponent(id)}`;
    out.push({
      source: "ted",
      noticeId: id,
      title,
      description: lang(n["description-lot"], 1500),
      buyer: lang(n["buyer-name"], 300),
      buyerId: null,
      country: iso2(arr(n["buyer-country"])[0]),
      location: uniq(arr(n["place-of-performance-country-lot"]).map((c) => iso2(c))).join(", ") || null,
      cpv: uniq(arr(n["classification-cpv"]).map((c) => str(c, 12))).slice(0, 50),
      naics: [],
      categories: [],
      procedure: str(n["procedure-type"], 200),
      noticeType: type,
      requirements: null,
      // The procedure's estimate when published, else the lots' estimates added up; never a guess.
      budget: {
        amount: proc ?? (lots.length ? lots.reduce((s, x) => s + x, 0) : null),
        max: null,
        currency: str(n["estimated-value-cur-proc"], 3) ?? str(arr(n["estimated-value-cur-lot"])[0], 3),
      },
      publishedAt: tenderDate(n["publication-date"]),
      deadlineAt: deadlines[0] ?? null,
      status: type?.startsWith("pin-") ? "planned" : "open",
      url,
    });
  }
  return out;
}

/** TED calls for competition published since `fromIso` that mention any phrase, at most `maxPages` pages of 100. */
export async function readTed(client: SourceClient, opts: { fromIso: string; phrases: readonly string[]; maxPages?: number }): Promise<{ tenders: Tender[]; total: number | null; pages: number }> {
  const tenders: Tender[] = [];
  let token: string | null = null;
  let total: number | null = null;
  let pages = 0;
  for (let i = 0; i < (opts.maxPages ?? 10); i++) {
    const body: Json = { query: tedQuery(opts.fromIso, opts.phrases), fields: TED_FIELDS, limit: 100, scope: "ACTIVE", paginationMode: "ITERATION", ...(token ? { iterationNextToken: token } : {}) };
    const r = await client.json<Json>({ url: TED_API, method: "POST", body: JSON.stringify(body), contentType: "application/json", timeoutMs: 60_000, maxBytes: 30_000_000 });
    pages += 1;
    total = num(r.body?.totalNoticeCount);
    const got = parseTed(r.body);
    tenders.push(...got);
    token = str(r.body?.iterationNextToken, 2000);
    if (!token || got.length < 100) break;
  }
  return { tenders, total, pages };
}

// ---------------------------------------------------------------------------
// Find a Tender (OCDS)
// ---------------------------------------------------------------------------

export const FIND_A_TENDER_API = "https://www.find-tender.service.gov.uk/api/1.0/ocdsReleasePackages";

const ftsTime = (iso: string) => iso.slice(0, 19);
const OCDS_STATUS: Record<string, TenderStatus> = { planning: "planned", planned: "planned", active: "open", cancelled: "cancelled", unsuccessful: "closed", complete: "closed", withdrawn: "cancelled" };

export function parseFindATender(body: unknown): Tender[] {
  const out: Tender[] = [];
  for (const r of arr((body as Json | null)?.releases) as Json[]) {
    const tender = (r.tender ?? {}) as Json;
    const id = str(r.id, 100);
    const title = str(tender.title);
    if (!id || !title || !arr(r.tag).includes("tender")) continue;
    const buyer = (r.buyer ?? {}) as Json;
    const parties = arr(r.parties) as Json[];
    const buyerParty = parties.find((p) => arr(p.roles).includes("buyer"));
    const country = str(((buyerParty?.address ?? {}) as Json).countryName) === "United Kingdom" ? "GB" : iso2(((buyerParty?.address ?? {}) as Json).country);
    const classifications = [tender.classification, ...(arr(tender.items) as Json[]).flatMap((it) => [it.classification, ...arr(it.additionalClassifications)])] as (Json | undefined)[];
    const cpv = classifications.filter((c) => c && str(c.scheme) === "CPV");
    const regions = (arr(tender.items) as Json[]).flatMap((it) => (arr(it.deliveryAddresses) as Json[]).map((a) => str(a.region, 20)));
    const value = (tender.value ?? {}) as Json;
    const minValue = (tender.minValue ?? {}) as Json;
    out.push({
      source: "find_a_tender",
      noticeId: id,
      title,
      description: str(tender.description, 1500),
      buyer: str(buyer.name, 300),
      buyerId: str(buyer.id, 200),
      country: country ?? "GB",
      location: uniq(regions).join(", ") || null,
      cpv: uniq(cpv.map((c) => str(c!.id, 12))).slice(0, 50),
      naics: [],
      categories: uniq(cpv.map((c) => str(c!.description, 120))).slice(0, 20),
      procedure: str(tender.procurementMethodDetails, 200) ?? str(tender.procurementMethod, 200),
      noticeType: "tender",
      requirements: str(tender.submissionMethodDetails, 1000),
      budget: { amount: num(minValue.amount) ?? num(value.amount), max: num(minValue.amount) !== null ? num(value.amount) : null, currency: str(value.currency, 3) ?? str(minValue.currency, 3) },
      publishedAt: tenderDate(r.date),
      deadlineAt: tenderDate(((tender.tenderPeriod ?? {}) as Json).endDate),
      status: OCDS_STATUS[str(tender.status) ?? ""] ?? "open",
      url: `https://www.find-tender.service.gov.uk/Notice/${encodeURIComponent(id)}`,
    });
  }
  return out;
}

/** Tender-stage releases updated since `fromIso`, following the cursor at most `maxPages` pages of 100. */
export async function readFindATender(client: SourceClient, opts: { fromIso: string; maxPages?: number }): Promise<{ tenders: Tender[]; pages: number }> {
  const tenders: Tender[] = [];
  let url: string | null = `${FIND_A_TENDER_API}?stages=tender&limit=100&updatedFrom=${encodeURIComponent(ftsTime(opts.fromIso))}`;
  let pages = 0;
  while (url && pages < (opts.maxPages ?? 20)) {
    const r: { body: Json | null } = await client.json<Json>({ url, timeoutMs: 60_000, maxBytes: 30_000_000 });
    pages += 1;
    tenders.push(...parseFindATender(r.body));
    const next = str(((r.body?.links ?? {}) as Json).next, 4000);
    url = next && next.startsWith(`${FIND_A_TENDER_API}?`) ? next : null;
  }
  return { tenders, pages };
}

// ---------------------------------------------------------------------------
// Contracts Finder (open notices)
// ---------------------------------------------------------------------------

export const CONTRACTS_FINDER_SEARCH = "https://www.contractsfinder.service.gov.uk/api/rest/2/search_notices/json";
const decode = (s: string | null) => s?.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"') ?? null;

export function parseContractsFinderOpen(body: unknown): Tender[] {
  const out: Tender[] = [];
  for (const n of arr((body as Json | null)?.noticeList) as Json[]) {
    const i = (n.item ?? {}) as Json;
    const id = str(i.id, 100);
    const title = decode(str(i.title));
    if (!id || !title) continue;
    const status = str(i.noticeStatus);
    const type = str(i.noticeType, 100);
    const low = num(i.valueLow);
    const high = num(i.valueHigh);
    out.push({
      source: "contracts_finder",
      noticeId: id,
      title,
      description: decode(str(i.description, 1500)),
      buyer: decode(str(i.organisationName, 300)),
      buyerId: null,
      country: "GB",
      location: str(i.regionText, 300),
      cpv: uniq((str(i.cpvCodes, 600) ?? "").split(/[\s,]+/)).filter((c) => /^\d{8}$/.test(c)).slice(0, 50),
      naics: [],
      categories: uniq([decode(str(i.cpvDescription, 200))]),
      procedure: null,
      noticeType: type,
      requirements: i.isSuitableForSme === true ? "Suitable for SMEs" : null,
      // Contracts Finder publishes a value range; 0 means not given.
      budget: { amount: low && low > 0 ? low : high && high > 0 ? high : null, max: high && high > 0 && low && low > 0 && high !== low ? high : null, currency: (low || high) ? "GBP" : null },
      publishedAt: tenderDate(i.publishedDate),
      deadlineAt: tenderDate(i.deadlineDate),
      status: type === "Pipeline" ? "planned" : status === "Open" ? "open" : status === "Awarded" ? "awarded" : status === "Withdrawn" ? "cancelled" : "closed",
      url: `https://www.contractsfinder.service.gov.uk/Notice/${encodeURIComponent(id)}`,
    });
  }
  return out;
}

/** Open notices published since `fromIso` (newest first; the API has no paging, so one request of up to `size`). */
export async function readContractsFinder(client: SourceClient, opts: { fromIso: string; size?: number }): Promise<{ tenders: Tender[]; total: number | null; pages: number }> {
  const body = { searchCriteria: { statuses: ["Open"], publishedFrom: ftsTime(opts.fromIso) }, size: opts.size ?? 500 };
  const r = await client.json<Json>({ url: CONTRACTS_FINDER_SEARCH, method: "POST", body: JSON.stringify(body), contentType: "application/json", timeoutMs: 60_000, maxBytes: 30_000_000 });
  return { tenders: parseContractsFinderOpen(r.body), total: num(r.body?.hitCount), pages: 1 };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export type TenderMatch = { score: number; terms: string[]; reason: string };

/**
 * How well a tender fits a workspace's offer: each term (keyword or
 * offering) found in the title counts most, in the description or the
 * published categories less. Null when no term matches. A closed, awarded or
 * cancelled tender never matches.
 */
export function matchTender(t: Tender, terms: readonly Term[]): TenderMatch | null {
  if (!terms.length || t.status === "closed" || t.status === "awarded" || t.status === "cancelled") return null;
  const other = [t.description ?? "", ...t.categories].join(" \n ");
  const inTitle: string[] = [];
  const inOther: string[] = [];
  for (const term of terms) {
    if (termMatches(term, t.title)) inTitle.push(term.phrase);
    else if (termMatches(term, other)) inOther.push(term.phrase);
  }
  if (!inTitle.length && !inOther.length) return null;
  const score = Math.min(1, 0.45 * inTitle.length + 0.2 * inOther.length);
  const all = [...inTitle, ...inOther].slice(0, 20);
  const where = inTitle.length ? "in the title" : "in the description";
  return { score: Math.round(score * 100) / 100, terms: all, reason: `Mentions ${all.slice(0, 3).map((x) => `"${x}"`).join(", ")} ${where}`.slice(0, 300) };
}

/** The workspace companies a tender's buyer is (same name once legal forms are set aside). */
export function buyerMatches(t: Tender, companies: readonly { id: string; names: readonly string[] }[]): string[] {
  if (!t.buyer) return [];
  // "Department › Office" (SAM.gov) is checked part by part.
  const parts = t.buyer.split(" › ");
  return companies.filter((c) => parts.some((p) => sameCompanyName(c.names, p))).map((c) => c.id);
}

/** "€240,000", "£6M", null when no budget was published. */
export function formatBudget(b: Tender["budget"]): string | null {
  if (b.amount === null || !b.currency) return null;
  const sym: Record<string, string> = { GBP: "£", EUR: "€", USD: "$" };
  const f = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1).replace(/\.0$/, "")}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : Math.round(n).toLocaleString("en-US"));
  const pre = sym[b.currency] ?? `${b.currency} `;
  return b.max ? `${pre}${f(b.amount)}–${pre}${f(b.max)}` : `${pre}${f(b.amount)}`;
}

/** A tender signal for a tracked company that is the buyer: it is asking for offers. */
export function tenderSignal(t: Tender, match: TenderMatch | null) {
  const budget = formatBudget(t.budget);
  const deadline = t.deadlineAt ? ` (deadline ${t.deadlineAt.slice(0, 10)})` : "";
  return {
    kind: "tender" as const,
    title: `Published a tender: ${t.title}${budget ? `, ${budget}` : ""}${deadline}`.slice(0, 300),
    reason: (match ? `Tender that fits your offer: ${match.terms.slice(0, 2).join(", ")}` : `Asking for offers (${TENDER_ADAPTERS[t.source].name})`).slice(0, 200),
    detail: { notice_id: t.noticeId, tender_source: t.source, status: t.status, deadline: t.deadlineAt, budget: t.budget, cpv: t.cpv.slice(0, 10), naics: t.naics, procedure: t.procedure, matched_terms: match?.terms ?? [] },
    strength: match ? 0.9 : 0.75,
    eventAt: t.publishedAt,
    source: t.source,
    sourceUrl: t.url,
    dedupeKey: `tender:${t.source}:${t.noticeId}`,
  };
}
