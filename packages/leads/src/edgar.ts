// US public company facts from SEC EDGAR (free; the SEC asks every client
// to send a User-Agent naming the app and a contact email, and to stay under
// 10 requests a second).
//
// The SEC's ticker list maps names to CIKs (read once a day per process);
// only an exact name match (after dropping "Inc", "Corp" and the like) is
// used. The submissions file then gives the industry (SIC), the state of
// incorporation and the business address. A filer whose listed website is
// another domain is not this company.

import { normaliseCompanyName } from "./company-names";
import type { CompanyFacts, SourceResult } from "./facts";
import { safeFetch, type FetchLike } from "./http";

export const SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json";
export const secSubmissionsUrl = (cik: string | number) => `https://data.sec.gov/submissions/CIK${String(cik).padStart(10, "0")}.json`;
export const secCompanyUrl = (cik: string | number) => `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${String(cik).padStart(10, "0")}`;

export type EdgarTicker = { cik: number; ticker: string; title: string };

const US_COUNTRY = /^(us|usa|united states|united states of america|america)$/i;
// Country-code domains other than .us: such a company isn't looked up on EDGAR.
const CC_TLD = /\.(?!us$)[a-z]{2}$/i;

/** False when the company is clearly outside the US (a non-US country, or a country-code domain). */
export function mayBeUsCompany(c: { country?: string | null; domain?: string | null }): boolean {
  if (c.country?.trim()) return US_COUNTRY.test(c.country.trim());
  return !(c.domain && CC_TLD.test(c.domain.trim()));
}

export function parseTickers(body: unknown): EdgarTicker[] {
  const rows = body && typeof body === "object" ? Object.values(body as Record<string, unknown>) : [];
  const out: EdgarTicker[] = [];
  for (const r of rows) {
    const x = r as { cik_str?: unknown; ticker?: unknown; title?: unknown };
    if (typeof x.cik_str === "number" && typeof x.title === "string") out.push({ cik: x.cik_str, ticker: String(x.ticker ?? ""), title: x.title });
  }
  return out;
}

/** The CIK whose name is this company's, or null (none, or several different filers). */
export function matchTicker(name: string, tickers: EdgarTicker[]): EdgarTicker | null {
  const n = normaliseCompanyName(name);
  if (!n) return null;
  const hits = tickers.filter((t) => normaliseCompanyName(t.title) === n);
  const ciks = new Set(hits.map((h) => h.cik));
  return ciks.size === 1 ? hits[0]! : null;
}

const hostOf = (raw: string) => {
  try {
    return new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

type Submissions = {
  cik?: string;
  name?: string;
  sicDescription?: string;
  website?: string;
  stateOfIncorporation?: string;
  addresses?: { business?: { city?: string; stateOrCountry?: string; stateOrCountryDescription?: string } };
};

/** Facts from a submissions file, or null when its website names another domain. */
export function parseSubmissions(body: unknown, domain: string | null, at: string): SourceResult | null {
  const s = (body ?? {}) as Submissions;
  if (!s.cik) return null;
  const site = s.website?.trim() ? hostOf(s.website) : "";
  const own = domain?.toLowerCase().replace(/^www\./, "") ?? "";
  if (site && own && site !== own && !site.endsWith(`.${own}`)) return null;
  const confidence = site && own ? 0.9 : 0.7;
  const src = { source: "sec_edgar" as const, at, url: secCompanyUrl(s.cik), confidence };
  const facts: CompanyFacts = { registry_ids: { value: { sec_edgar: s.cik.padStart(10, "0") }, at } };
  if (s.sicDescription?.trim()) facts.industry = { ...src, value: s.sicDescription.trim() };
  if (s.name?.trim()) facts.legal_name = { ...src, value: s.name.trim() };
  const b = s.addresses?.business;
  const titled = (v: string) => v.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
  const hq = b ? [b.city ? titled(b.city) : null, b.stateOrCountry].filter(Boolean).join(", ") : "";
  if (hq) facts.hq = { ...src, value: hq };
  return { facts, id: s.cik.padStart(10, "0"), confidence };
}

let tickerCache: { at: number; userAgent: string; rows: Promise<EdgarTicker[]> } | null = null;
const DAY_MS = 86_400_000;

/** The SEC ticker list, fetched at most once a day per process. */
export function cachedEdgarTickers(opts: { userAgent: string; fetch?: FetchLike }): Promise<EdgarTicker[]> {
  if (tickerCache && tickerCache.userAgent === opts.userAgent && Date.now() - tickerCache.at < DAY_MS) return tickerCache.rows;
  const rows = (async () => {
    const res = await safeFetch(SEC_TICKERS_URL, { fetch: opts.fetch, trustedEndpoint: true, userAgent: opts.userAgent, accept: "application/json", timeoutMs: 20_000, maxBytes: 8_000_000 });
    if (res.status !== 200) throw new Error(`SEC answered ${res.status} for the ticker list.`);
    return parseTickers(JSON.parse(res.body));
  })();
  tickerCache = { at: Date.now(), userAgent: opts.userAgent, rows };
  rows.catch(() => {
    if (tickerCache?.rows === rows) tickerCache = null; // try again next time
  });
  return rows;
}

export async function edgarLookup(
  company: { name: string | null; domain: string | null; country?: string | null },
  opts: { userAgent: string; fetch?: FetchLike; at: string; tickers?: () => Promise<EdgarTicker[]> },
): Promise<SourceResult | null> {
  if (!company.name) return null;
  const tickers = await (opts.tickers ?? (() => cachedEdgarTickers({ userAgent: opts.userAgent, fetch: opts.fetch })))();
  const hit = matchTicker(company.name, tickers);
  if (!hit) return null;
  const res = await safeFetch(secSubmissionsUrl(hit.cik), { fetch: opts.fetch, trustedEndpoint: true, userAgent: opts.userAgent, accept: "application/json", timeoutMs: 20_000, maxBytes: 30_000_000 });
  if (res.status === 404) return null;
  if (res.status !== 200) throw new Error(`SEC answered ${res.status}.`);
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    throw new Error("SEC's answer couldn't be read.");
  }
  return parseSubmissions(body, company.domain, opts.at);
}
