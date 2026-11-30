// Recently funded US companies, from SEC EDGAR Form D filings (free, public
// domain). A company files a Form D within 15 days of its first sale of
// securities in a private raise, so a fresh one is a strong buying signal.
//
// 1. EDGAR full-text search (efts.sec.gov/LATEST/search-index) lists the
//    filings: forms=D (this includes D/A amendments), locationCodes (the
//    business address's state, several comma-separated), dateRange=custom
//    with startdt/enddt (the filing date), and q, which matches the filing's
//    text: the industry's own words narrow the list ("Computers" OR ...) and
//    -"Pooled Investment Fund" drops investment funds, which aren't companies
//    to sell to. 100 hits a page (from=0, 100, ...), newest first, and never
//    past from + size = 10,000.
// 2. Each filing's primary_doc.xml gives the issuer, its business address,
//    the industry group, the offering amounts, new filing or amendment, and
//    the related persons. Only their names and roles are read, exactly as
//    filed: never their addresses.
//
// The SEC asks every client to send a User-Agent with a contact address
// (requests without one get 403) and to stay under 10 requests a second;
// requests here start at least 150 ms apart.
//
// Adapted from Jahanzaib211/exora (MIT), https://github.com/Jahanzaib211/exora/blob/main/src/prospector/connectors/sec_formd.py:
// the archive URL built from the search hit, the "N/A" and company-name
// related-person rows that aren't people, and failing loudly on a 403
// instead of reporting a quiet week.

import { safeFetch, type FetchLike } from "./http";
import {
  FORM_D_INDUSTRIES,
  FORM_D_NOT_SET_UP,
  POOLED_FUND,
  US_STATES,
  validSecUserAgent,
  type FormDIndustry,
  type FormDWindow,
} from "./form-d-options";
import type { Company } from "./types";

export * from "./form-d-options";

export const FORM_D_SEARCH_URL = "https://efts.sec.gov/LATEST/search-index";

const ARCHIVES = "https://www.sec.gov/Archives/edgar/data";
const PAGE_SIZE = 100;
const MAX_WINDOW = 10_000;




export type FormDQuery = {
  /** A state code ("TX"), or "all" for every state and DC. */
  state: string;
  /** An industry group, or "any". */
  industry: FormDIndustry | "any";
  days: FormDWindow;
};

/** The industry group a filed industryGroupType belongs to; null for a pooled fund. Unknown values count as "other". */
export function industryGroupOf(type: string | null): FormDIndustry | null {
  if (!type) return "other";
  if (type.toLowerCase() === POOLED_FUND.toLowerCase()) return null;
  for (const [group, { types }] of Object.entries(FORM_D_INDUSTRIES) as [FormDIndustry, { types: string[] }][]) {
    if (types.some((t) => t.toLowerCase() === type.toLowerCase())) return group;
  }
  return "other";
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The filing-date range for a window ending today (UTC). */
export function windowDates(days: number, now: Date): { start: string; end: string } {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  return { start: iso(new Date(end.getTime() - days * 86_400_000)), end: iso(end) };
}

/** The full-text query: the group's own words (when they can narrow it) and no pooled funds. */
export function formDTextQuery(industry: FormDQuery["industry"]): string {
  const without = `-"${POOLED_FUND}"`;
  // "Other" alone would match every filing ("Other Technology"...): the XML decides for that group.
  if (industry === "any" || industry === "other") return without;
  return `${FORM_D_INDUSTRIES[industry].types.map((t) => `"${t}"`).join(" OR ")} ${without}`;
}

export function formDSearchUrl(query: FormDQuery, now: Date, from = 0): string {
  const { start, end } = windowDates(query.days, now);
  const params = new URLSearchParams({
    q: formDTextQuery(query.industry),
    forms: "D",
    dateRange: "custom",
    startdt: start,
    enddt: end,
    locationCodes: query.state === "all" ? Object.keys(US_STATES).join(",") : query.state,
  });
  if (from > 0) params.set("from", String(from));
  return `${FORM_D_SEARCH_URL}?${params.toString()}`;
}

export type FormDHit = {
  /** "0002159786-26-000004" */
  accession: string;
  /** The issuer's CIK, 10 digits. */
  cik: string;
  form: "D" | "D/A";
  /** YYYY-MM-DD */
  filedOn: string;
  name: string;
};

export type FormDSearchPage = { total: number; hits: FormDHit[] };

type EftsHit = { _id?: unknown; _source?: { ciks?: unknown; form?: unknown; root_forms?: unknown; file_date?: unknown; display_names?: unknown; adsh?: unknown } };

/** One page of full-text search results. Throws on an error answer (EDGAR sends those with status 200). */
export function parseFormDSearch(body: unknown): FormDSearchPage {
  const b = (body ?? {}) as { hits?: { total?: { value?: unknown }; hits?: unknown }; errorType?: unknown; errorMessage?: unknown };
  if (b.errorType || !b.hits || !Array.isArray(b.hits.hits)) {
    throw new Error(`SEC search answered with an error${typeof b.errorMessage === "string" ? `: ${b.errorMessage.slice(0, 120)}` : "."}`);
  }
  const hits: FormDHit[] = [];
  for (const raw of b.hits.hits as EftsHit[]) {
    const s = raw._source ?? {};
    const id = typeof raw._id === "string" ? raw._id : "";
    const accession = typeof s.adsh === "string" ? s.adsh : id.split(":")[0] ?? "";
    const cik = Array.isArray(s.ciks) && typeof s.ciks[0] === "string" ? s.ciks[0] : "";
    const form = s.form === "D/A" ? "D/A" : s.form === "D" ? "D" : null;
    const filedOn = typeof s.file_date === "string" ? s.file_date : "";
    if (!/^\d{10}-\d{2}-\d{6}$/.test(accession) || !/^\d{1,10}$/.test(cik) || !form || !/^\d{4}-\d{2}-\d{2}$/.test(filedOn)) continue;
    const display = Array.isArray(s.display_names) && typeof s.display_names[0] === "string" ? s.display_names[0] : "";
    hits.push({ accession, cik: cik.padStart(10, "0"), form, filedOn, name: display.replace(/\s*\(CIK \d+\)\s*$/, "").trim() });
  }
  const total = typeof b.hits.total?.value === "number" ? b.hits.total.value : hits.length;
  return { total, hits };
}

/** The newest hit per issuer (amendments replace what they amend), in the order given. */
export function latestPerIssuer<T extends { cik: string; filedOn: string; accession: string }>(rows: T[]): (T & { filings: number })[] {
  const by = new Map<string, { row: T; filings: Set<string> }>();
  for (const r of rows) {
    const seen = by.get(r.cik);
    if (!seen) {
      by.set(r.cik, { row: r, filings: new Set([r.accession]) });
      continue;
    }
    seen.filings.add(r.accession);
    if (r.filedOn > seen.row.filedOn || (r.filedOn === seen.row.filedOn && r.accession > seen.row.accession)) seen.row = r;
  }
  return [...by.values()]
    .map(({ row, filings }) => ({ ...row, filings: filings.size }))
    .sort((a, b) => (a.filedOn === b.filedOn ? b.accession.localeCompare(a.accession) : b.filedOn.localeCompare(a.filedOn)));
}

export const formDXmlUrl = (cik: string, accession: string) => `${ARCHIVES}/${Number(cik)}/${accession.replace(/-/g, "")}/primary_doc.xml`;
/** The filing's page on sec.gov (its documents, with the readable form). */
export const formDFilingUrl = (cik: string, accession: string) => `${ARCHIVES}/${Number(cik)}/${accession.replace(/-/g, "")}/${accession}-index.htm`;

// ---------------------------------------------------------------------------
// primary_doc.xml
// ---------------------------------------------------------------------------

export type FormDPerson = {
  /** First, middle and last name as filed. */
  name: string;
  /** The boxes ticked, as filed: "Executive Officer", "Director", "Promoter". */
  roles: string[];
  /** The filing's own words for the role, e.g. "President and CEO". */
  clarification: string | null;
};

export type FormDFiling = {
  name: string;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  phone: string | null;
  entityType: string | null;
  /** As filed, e.g. "Computers". */
  industryType: string | null;
  /** Null for a pooled investment fund. */
  industry: FormDIndustry | null;
  amendment: boolean;
  firstSaleOn: string | null;
  /** Dollars; null when not stated. */
  amountSold: number | null;
  /** Dollars; null when "Indefinite" or not stated. */
  offeringAmount: number | null;
  offeringIndefinite: boolean;
  relatedPersons: FormDPerson[];
};

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decode(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === "#") {
        const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/** The insides of every <tag>...</tag> (any namespace prefix); a self-closed tag gives "". */
function blocks(xml: string, tag: string): string[] {
  const re = new RegExp(`<(?:[\\w-]+:)?${tag}(?:\\s[^>]*)?(?:/>|>([\\s\\S]*?)</(?:[\\w-]+:)?${tag}\\s*>)`, "g");
  return [...xml.matchAll(re)].map((m) => m[1] ?? "");
}

const block = (xml: string | null, tag: string): string | null => (xml === null ? null : (blocks(xml, tag)[0] ?? null));

/** Text at tag1/tag2/..., or null. */
function textAt(xml: string | null, ...path: string[]): string | null {
  let cur = xml;
  for (const t of path) cur = block(cur, t);
  if (cur === null) return null;
  const v = decode(cur.replace(/<[^>]*>/g, " "));
  return v || null;
}

const titled = (v: string) => (v === v.toUpperCase() ? v.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase()) : v);

function money(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Words that end a company's name: such a "related person" is a company, not a person. */
const CORPORATE = new Set(["llc", "inc", "ltd", "limited", "co", "corp", "corporation", "lp", "llp", "plc", "pllc", "pc", "gmbh", "company", "holdings", "trust", "fund", "partners", "l.p", "l.l.c"]);

function isPerson(first: string | null, last: string | null): boolean {
  if (!first || !last || /^n\/?a$/i.test(first) || /^n\/?a$/i.test(last)) return false;
  const words = `${first} ${last}`.toLowerCase().replace(/[,]/g, " ").split(/\s+/).filter(Boolean);
  return !CORPORATE.has(words[words.length - 1]!.replace(/\.$/, "")) && !CORPORATE.has(words[0]!.replace(/\.$/, ""));
}

/** A Form D's primary_doc.xml, or null when it isn't one (or arrived cut short). */
export function parseFormDXml(xml: string): FormDFiling | null {
  const doc = xml.replace(/<!--[\s\S]*?-->/g, "");
  if (!/<\/(?:[\w-]+:)?edgarSubmission\s*>/.test(doc)) return null;
  const issuer = block(doc, "primaryIssuer");
  const name = textAt(issuer, "entityName");
  if (!issuer || !name) return null;
  const address = block(issuer, "issuerAddress");
  const offering = block(doc, "offeringData");
  const industryType = textAt(offering, "industryGroup", "industryGroupType");
  const amounts = block(offering, "offeringSalesAmounts");
  const offered = textAt(amounts, "totalOfferingAmount");
  const people: FormDPerson[] = [];
  for (const info of blocks(block(doc, "relatedPersonsList") ?? "", "relatedPersonInfo")) {
    // Only the name and the roles: relatedPersonAddress is never read.
    const nameBlock = block(info, "relatedPersonName");
    const first = textAt(nameBlock, "firstName");
    const middle = textAt(nameBlock, "middleName");
    const last = textAt(nameBlock, "lastName");
    if (!isPerson(first, last)) continue;
    const roles = blocks(block(info, "relatedPersonRelationshipList") ?? "", "relationship").map(decode).filter(Boolean);
    people.push({ name: [first, middle, last].filter(Boolean).join(" ").slice(0, 120), roles: roles.slice(0, 5), clarification: textAt(info, "relationshipClarification")?.slice(0, 160) ?? null });
    if (people.length >= 20) break;
  }
  const street = [textAt(address, "street1"), textAt(address, "street2")].filter(Boolean).join(", ");
  const city = textAt(address, "city");
  return {
    name: name.slice(0, 200),
    street: street || null,
    city: city ? titled(city) : null,
    state: textAt(address, "stateOrCountry")?.toUpperCase() ?? null,
    zip: textAt(address, "zipCode"),
    phone: textAt(issuer, "issuerPhoneNumber"),
    entityType: textAt(issuer, "entityType"),
    industryType,
    industry: industryGroupOf(industryType),
    amendment: textAt(offering, "typeOfFiling", "newOrAmendment", "isAmendment") === "true",
    firstSaleOn: textAt(offering, "typeOfFiling", "dateOfFirstSale", "value"),
    amountSold: money(textAt(amounts, "totalAmountSold")),
    offeringAmount: money(offered),
    offeringIndefinite: /^indefinite$/i.test(offered ?? ""),
    relatedPersons: people,
  };
}

// ---------------------------------------------------------------------------
// The search
// ---------------------------------------------------------------------------

/** What a result carries besides the company: shown in Find, not saved with the lead. */
export type FormDDetails = {
  accession: string;
  cik: string;
  form: "D" | "D/A";
  amendment: boolean;
  filedOn: string;
  /** Form D filings by this issuer in the window (the original and its amendments). */
  filings: number;
  industry: FormDIndustry;
  industryType: string | null;
  state: string | null;
  amountSold: number | null;
  offeringAmount: number | null;
  offeringIndefinite: boolean;
  firstSaleOn: string | null;
  relatedPersons: FormDPerson[];
  url: string;
};

export type FundedCompany = Company & { formD: FormDDetails };

export type FormDSearchResult = {
  companies: FundedCompany[];
  /** Filings listed by the search (before one per company). */
  total: number;
  /** Filings read. Fewer than the companies listed when the search was capped. */
  read: number;
  /** True when there were more filings than this search reads. */
  capped: boolean;
};

export type FormDProgress = (update: { stage: string; detail?: string; percent?: number }) => void;

export type FormDOptions = {
  /** SEC_USER_AGENT: the app's name and a contact email. */
  userAgent: string;
  fetch?: FetchLike;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** Most filings (one per company) read in one search. */
  maxFilings?: number;
  /** Time between the starts of two SEC requests (default 150 ms: under 7 a second). */
  gapMs?: number;
  concurrency?: number;
  onProgress?: FormDProgress;
};

export class SecRefusedError extends Error {
  override name = "SecRefusedError";
}


/** Request starts at least gapMs apart, shared by every caller. */
function pacer(gapMs: number, sleep: (ms: number) => Promise<void>) {
  let next = 0;
  return async () => {
    const t = Date.now();
    const wait = Math.max(0, next - t);
    next = Math.max(t, next) + gapMs;
    if (wait) await sleep(wait);
  };
}

function toCompany(hit: FormDHit & { filings: number }, f: FormDFiling): FundedCompany | null {
  if (!f.industry) return null;
  const sub = f.industryType?.replace(/^Other\s+/i, "").trim();
  return {
    name: f.name,
    website: null,
    domain: null,
    phone: f.phone?.slice(0, 40) ?? null,
    email: null,
    address: [f.street, f.city, [f.state, f.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ").slice(0, 300) || null,
    city: f.city,
    postcode: f.zip,
    country: "US",
    lat: null,
    lon: null,
    category: sub && sub.toLowerCase() !== "other" ? sub : null,
    source: { kind: "sec_form_d", id: hit.accession, url: formDFilingUrl(hit.cik, hit.accession), cik: hit.cik, filed: hit.filedOn },
    formD: {
      accession: hit.accession,
      cik: hit.cik,
      form: hit.form,
      amendment: f.amendment || hit.form === "D/A",
      filedOn: hit.filedOn,
      filings: hit.filings,
      industry: f.industry,
      industryType: f.industryType,
      state: f.state,
      amountSold: f.amountSold,
      offeringAmount: f.offeringAmount,
      offeringIndefinite: f.offeringIndefinite,
      firstSaleOn: f.firstSaleOn,
      relatedPersons: f.relatedPersons,
      url: formDFilingUrl(hit.cik, hit.accession),
    },
  };
}

/** Keeps the companies that match (industry and state checked again on the filing itself). */
export function filterFunded(companies: FundedCompany[], filter: { state: string; industry: FormDQuery["industry"]; minAmount?: number | null }): FundedCompany[] {
  return companies.filter(
    (c) =>
      (filter.industry === "any" || c.formD.industry === filter.industry) &&
      (filter.state === "all" || c.formD.state === filter.state) &&
      (!filter.minAmount || (c.formD.amountSold ?? 0) >= filter.minAmount),
  );
}

async function secGet(url: string, opts: FormDOptions, accept: string, maxBytes: number) {
  const res = await safeFetch(url, { fetch: opts.fetch, trustedEndpoint: true, userAgent: opts.userAgent, accept, timeoutMs: 20_000, maxBytes, maxRedirects: 2 });
  if (res.status === 403) throw new SecRefusedError("SEC EDGAR refused the request (403). Check that SEC_USER_AGENT names climbOS and gives a contact email.");
  return res;
}

/**
 * Companies that filed a Form D in the window, newest first, one per company
 * (its latest filing). Reads at most maxFilings filings (default 250).
 */
export async function findRecentlyFunded(query: FormDQuery, opts: FormDOptions): Promise<FormDSearchResult> {
  if (!validSecUserAgent(opts.userAgent)) throw new Error(FORM_D_NOT_SET_UP);
  if (query.state !== "all" && !US_STATES[query.state]) throw new Error("Pick a US state.");
  const now = opts.now?.() ?? new Date();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pace = pacer(opts.gapMs ?? 150, sleep);
  const max = opts.maxFilings ?? 250;
  const report = opts.onProgress ?? (() => undefined);

  // 1. The list, page by page, until there are enough companies or no more filings.
  const hits: FormDHit[] = [];
  let total = 0;
  let pages = 1;
  let listed = 0;
  for (let page = 0; page < pages; page++) {
    report({ stage: "Reading recent Form D filings", detail: pages > 1 ? `page ${page + 1} of ${pages}` : undefined, percent: 5 + (page / pages) * 15 });
    await pace();
    const res = await secGet(formDSearchUrl(query, now, page * PAGE_SIZE), opts, "application/json", 3_000_000);
    if (res.status !== 200) throw new Error(`SEC search answered ${res.status}.`);
    let body: unknown;
    try {
      body = JSON.parse(res.body);
    } catch {
      throw new Error("SEC search's answer couldn't be read.");
    }
    const parsed = parseFormDSearch(body);
    total = parsed.total;
    hits.push(...parsed.hits);
    // Enough pages for `max` companies (amendments share a company), within EDGAR's 10,000 limit.
    pages = Math.min(Math.ceil(Math.min(total, MAX_WINDOW) / PAGE_SIZE), Math.ceil((max * 1.5) / PAGE_SIZE));
    listed = (page + 1) * PAGE_SIZE;
    if (!parsed.hits.length || latestPerIssuer(hits).length >= max) break;
  }

  // 2. Each company's latest filing.
  const latest = latestPerIssuer(hits);
  const todo = latest.slice(0, max);
  const out: FundedCompany[] = [];
  let read = 0;
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const hit = todo[next++]!;
      await pace();
      let filing: FormDFiling | null = null;
      try {
        const res = await secGet(formDXmlUrl(hit.cik, hit.accession), opts, "application/xml,text/xml;q=0.9,*/*;q=0.5", 1_000_000);
        if (res.status === 200) filing = parseFormDXml(res.body);
      } catch (e) {
        if (e instanceof SecRefusedError) throw e;
        // One unreadable filing doesn't end the search.
      }
      read++;
      report({ stage: "Reading each filing", detail: `${read} of ${todo.length}`, percent: 20 + (read / todo.length) * 75 });
      const company = filing ? toCompany(hit, filing) : null;
      if (company) out.push(company);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency ?? 3, todo.length)) }, worker));
  report({ stage: "Tidying the results", percent: 97 });
  const order = new Map(todo.map((h, i) => [h.accession, i]));
  out.sort((a, b) => order.get(a.formD.accession)! - order.get(b.formD.accession)!);
  return { companies: filterFunded(out, { state: query.state, industry: query.industry }), total, read, capped: latest.length > max || listed < total };
}
