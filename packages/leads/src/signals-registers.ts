// Buying signals from public registers, one small detector per family (the
// detector contract after Signal Prospector, MIT: each returns typed
// SignalDrafts and never invents a field it doesn't know).
//
// - Funding (US): SEC EDGAR full-text search for the company's own Form D
//   (a private raise) and S-1 (going public) filings. A company we already
//   know the CIK of is searched by CIK; otherwise by name, and a filer is
//   used only when its name is the company's name and its business address is
//   in the company's state (or city), or, with no location to compare, the
//   name is distinctive and only one filer has it. No match beats a wrong
//   one. Investment funds (Form D items 3(c)) are never companies to sell to.
// - Leadership (US): 8-K filings with Item 5.02 (officers or directors
//   changed), from the same search. Only the fact and the filing link are
//   kept.
// - Leadership (UK): Companies House officer appointments and resignations,
//   company-level only: "New director appointed" / "A director resigned" and the date. No names are stored
//   (climbOS keeps no UK or EU personal data).
// - Expansion (US healthcare): new NPI registrations under the company's
//   name in a city it wasn't known in.
//
// SEC: free, public domain; every request names the app and a contact
// (SEC_USER_AGENT) and they start at least 150 ms apart (the SEC allows 10 a
// second). Companies House: free API with a key. NPI: CMS, public domain.

import { companiesHouseUrl, COMPANIES_HOUSE_API } from "./companies-house";
import { domainMatchesName } from "./company-names";
import { formDFilingUrl, formDXmlUrl, parseFormDXml } from "./form-d";
import type { SignalDraft } from "./hiring";
import { safeFetch, type FetchLike } from "./http";
import { NPI_API, npiResultToCompany, type NpiResult } from "./npi";
import { usStateCode } from "./us-states";

export const EDGAR_SEARCH_URL = "https://efts.sec.gov/LATEST/search-index";
/** How far back the register detectors look. */
export const REGISTER_WINDOW_DAYS = 180;

const DAY_MS = 86_400_000;
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

// ---------------------------------------------------------------------------
// Matching a company to a filer
// ---------------------------------------------------------------------------

export type RegisterCompany = {
  name: string;
  domain?: string | null;
  city?: string | null;
  address?: string | null;
  postcode?: string | null;
  country?: string | null;
  /** The SEC CIK, when a register already matched the company. */
  cik?: string | null;
};

const NAME_SUFFIXES = new Set([
  "ltd", "limited", "plc", "llp", "lllp", "lp", "llc", "pllc", "pc", "pbc", "inc", "incorporated", "corp", "corporation", "co", "company", "the",
  "sa", "nv", "ag", "gmbh", "bv", "pty", "dba",
]);

/** "Anthropic, PBC (ANT) (CIK 0002130357)" -> "anthropic"; "APPLE INC /CA/" -> "apple". */
export function filerKey(raw: string): string {
  return raw
    .replace(/\s*\(CIK \d+\)\s*/gi, " ")
    .replace(/\s*\([A-Z0-9.\-, ]{1,20}\)\s*/g, " ")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\/[a-z]{2,3}\/?\s*$/, " ")
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w && !NAME_SUFFIXES.has(w))
    .join(" ");
}

const US_COUNTRY = /^(us|usa|united states|united states of america)$/i;

/** The company's US state: from its address ("Austin, TX 78701"), else none. */
export function usStateOf(c: RegisterCompany): string | null {
  const addr = c.address ?? "";
  const m = addr.match(/\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/) ?? addr.match(/,\s*([A-Z]{2})\s*(?:,|$)/);
  const code = m ? usStateCode(m[1]!) : null;
  if (code) return code;
  const named = addr.split(",").map((p) => usStateCode(p.trim())).find(Boolean);
  return named ?? null;
}

/** A name distinctive enough to match on its own: two or more words, or one long word the domain spells. */
export function distinctiveName(key: string, domain: string | null | undefined, raw: string): boolean {
  const words = key.split(" ").filter(Boolean);
  if (words.length >= 2 && key.replace(/ /g, "").length >= 8) return true;
  return words.length === 1 && key.length >= 6 && domainMatchesName(domain ?? null, raw) === 1;
}

export type SecHit = {
  accession: string;
  cik: string;
  form: string;
  filedOn: string;
  name: string;
  /** The ticker EDGAR showed with the name at filing time ("ANT"), when it was already listed. */
  ticker: string | null;
  cities: string[];
  states: string[];
  items: string[];
};

/** One page of EDGAR full-text search hits (any form). Throws on EDGAR's error answer. */
export function parseSecSearch(body: unknown): SecHit[] {
  const b = (body ?? {}) as { hits?: { hits?: unknown }; errorType?: unknown };
  if (b.errorType || !b.hits || !Array.isArray(b.hits.hits)) throw new Error("SEC search answered with an error.");
  const out: SecHit[] = [];
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  for (const raw of b.hits.hits as { _id?: unknown; _source?: Record<string, unknown> }[]) {
    const s = raw._source ?? {};
    const accession = typeof s.adsh === "string" ? s.adsh : String(raw._id ?? "").split(":")[0] ?? "";
    const cik = strs(s.ciks)[0] ?? "";
    const form = typeof s.form === "string" ? s.form : "";
    const filedOn = typeof s.file_date === "string" ? s.file_date : "";
    if (!/^\d{10}-\d{2}-\d{6}$/.test(accession) || !/^\d{1,10}$/.test(cik) || !form || !/^\d{4}-\d{2}-\d{2}$/.test(filedOn)) continue;
    const display = (strs(s.display_names)[0] ?? "").replace(/\s*\(CIK \d+\)\s*$/, "").trim();
    out.push({
      accession,
      cik: cik.padStart(10, "0"),
      form,
      filedOn,
      name: display,
      ticker: display.match(/\(([A-Z][A-Z0-9.-]{0,9})(?:,\s*[A-Z][A-Z0-9.-]{0,9})*\)\s*$/)?.[1] ?? null,
      cities: strs(s.biz_locations).map((l) => l.split(",")[0]!.trim().toLowerCase()),
      states: strs(s.biz_states).map((x) => x.toUpperCase()),
      items: strs(s.items),
    });
  }
  return out;
}

/** Form D items 3(c): an investment fund, not a company to sell to. */
const isFund = (h: SecHit) => h.items.some((i) => /^3C/i.test(i));

/**
 * The filer that is this company, or null. By CIK when known; else by name,
 * confirmed by state or city, or (with no location) a distinctive name and a
 * single filer.
 */
export function pickFiler(company: RegisterCompany, hits: readonly SecHit[]): { cik: string; confidence: number } | null {
  if (company.country?.trim() && !US_COUNTRY.test(company.country.trim())) return null;
  if (company.cik) {
    const cik = company.cik.padStart(10, "0");
    return hits.some((h) => h.cik === cik) ? { cik, confidence: 1 } : null;
  }
  const key = filerKey(company.name);
  if (!key) return null;
  const named = hits.filter((h) => !isFund(h) && filerKey(h.name) === key);
  const ciks = [...new Set(named.map((h) => h.cik))];
  if (!ciks.length) return null;
  const state = usStateOf(company);
  const city = company.city?.trim().toLowerCase() || null;
  const located = (cik: string) => {
    const mine = named.filter((h) => h.cik === cik);
    if (state) return mine.some((h) => h.states.includes(state));
    if (city) return mine.some((h) => h.cities.includes(city));
    return null;
  };
  if (state || city) {
    const ok = ciks.filter((c) => located(c));
    return ok.length === 1 ? { cik: ok[0]!, confidence: state && city ? 0.9 : 0.8 } : null;
  }
  return ciks.length === 1 && distinctiveName(key, company.domain, company.name) ? { cik: ciks[0]!, confidence: 0.65 } : null;
}

// ---------------------------------------------------------------------------
// The SEC detectors
// ---------------------------------------------------------------------------

export type SecOptions = {
  /** SEC_USER_AGENT: the app's name and a contact email. */
  userAgent: string;
  fetch?: FetchLike;
  now?: () => Date;
  /** Waits before each SEC request (pacing shared across a run). */
  pace?: () => Promise<void>;
  windowDays?: number;
};

/** "$5M", "$1.2M", "$750K", "$2.5B". */
export function money(n: number): string {
  const f = (x: number) => (x >= 10 ? Math.round(x).toString() : (Math.round(x * 10) / 10).toString());
  if (n >= 1e9) return `$${f(n / 1e9)}B`;
  if (n >= 1e6) return `$${f(n / 1e6)}M`;
  if (n >= 1e3) return `$${f(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

export function secSearchUrl(q: { name?: string; cik?: string; forms: string[] }, now: Date, days: number): string {
  const p = new URLSearchParams({ forms: q.forms.join(","), dateRange: "custom", startdt: isoDay(new Date(now.getTime() - days * DAY_MS)), enddt: isoDay(now) });
  if (q.cik) p.set("ciks", q.cik.padStart(10, "0"));
  else if (q.name) p.set("q", `"${q.name.replace(/"/g, "").slice(0, 120)}"`);
  return `${EDGAR_SEARCH_URL}?${p.toString()}`;
}

const filingIndexUrl = (cik: string, accession: string) => formDFilingUrl(cik, accession);

async function secGet(url: string, opts: SecOptions, accept: string): Promise<{ status: number; body: string }> {
  await opts.pace?.();
  const res = await safeFetch(url, { fetch: opts.fetch, trustedEndpoint: true, userAgent: opts.userAgent, accept, timeoutMs: 20_000, maxBytes: 5_000_000 });
  if (res.status === 403) throw new Error("SEC refused the request (check SEC_USER_AGENT).");
  return { status: res.status, body: res.status === 200 ? res.body : "" };
}

/** Funding, going-public and leadership signals from SEC filings for one company. */
export async function detectSecSignals(company: RegisterCompany, opts: SecOptions): Promise<{ signals: SignalDraft[]; cik: string | null }> {
  const now = opts.now?.() ?? new Date();
  const days = opts.windowDays ?? REGISTER_WINDOW_DAYS;
  const forms = ["D", "S-1", "8-K"];
  const url = secSearchUrl(company.cik ? { cik: company.cik, forms } : { name: company.name, forms }, now, days);
  const res = await secGet(url, opts, "application/json");
  if (res.status !== 200) throw new Error(`SEC search answered ${res.status}.`);
  let hits: SecHit[];
  try {
    hits = parseSecSearch(JSON.parse(res.body));
  } catch (e) {
    throw new Error(e instanceof Error ? e.message : "SEC search couldn't be read.");
  }
  const filer = pickFiler(company, hits);
  if (!filer) return { signals: [], cik: null };
  const mine = hits.filter((h) => h.cik === filer.cik).sort((a, b) => b.filedOn.localeCompare(a.filedOn));
  const signals: SignalDraft[] = [];
  const confidence = filer.confidence;

  // Form D: the newest two raises (an amendment only when its original isn't in the window).
  const formDs = mine.filter((h) => h.form === "D").slice(0, 2);
  if (!formDs.length) formDs.push(...mine.filter((h) => h.form === "D/A").slice(0, 1));
  for (const h of formDs) {
    let amount: number | null = null;
    let offering: number | null = null;
    try {
      const x = await secGet(formDXmlUrl(h.cik, h.accession), opts, "application/xml,text/xml");
      const f = x.status === 200 ? parseFormDXml(x.body) : null;
      if (f && !f.industry) continue; // a pooled investment fund after all
      amount = f?.amountSold && f.amountSold > 0 ? f.amountSold : null;
      offering = f?.offeringAmount && f.offeringAmount > 0 ? f.offeringAmount : null;
    } catch {
      // The filing itself couldn't be read: the search hit is still a raise.
    }
    const reason = amount ? `Raised ${money(amount)}` : offering ? `Raising ${money(offering)}` : "Raised money (private round)";
    signals.push({
      kind: "funding",
      title: `${reason} (SEC Form D${h.form === "D/A" ? " amendment" : ""}, filed ${h.filedOn})`,
      reason,
      detail: { form: h.form, accession: h.accession, cik: h.cik, filed_on: h.filedOn, amount_sold: amount, offering_amount: offering, match_confidence: confidence },
      strength: h.form === "D/A" ? 0.8 : 0.95,
      eventAt: `${h.filedOn}T00:00:00Z`,
      source: "sec_form_d",
      sourceUrl: filingIndexUrl(h.cik, h.accession),
      dedupeKey: `form_d:${h.accession}`,
    });
  }

  // S-1: going public, once per company; for a company already listed, an offering of new shares.
  const s1 = mine.filter((h) => h.form === "S-1").at(-1);
  if (s1) {
    const listed = !!s1.ticker;
    signals.push({
      kind: "funding",
      title: listed ? `Registered new shares to raise money (SEC S-1, ${s1.filedOn})` : `Filed to go public (SEC S-1, ${s1.filedOn})`,
      reason: listed ? "Raising money (S-1 offering)" : "Filed to go public (S-1)",
      detail: { form: "S-1", accession: s1.accession, cik: s1.cik, filed_on: s1.filedOn, match_confidence: confidence },
      strength: 0.9,
      eventAt: `${s1.filedOn}T00:00:00Z`,
      source: "sec_edgar",
      sourceUrl: filingIndexUrl(s1.cik, s1.accession),
      dedupeKey: `s1:${s1.cik}`,
    });
  }

  // 8-K Item 5.02: officers or directors changed. The newest two.
  for (const h of mine.filter((x) => x.form === "8-K" && x.items.includes("5.02")).slice(0, 2)) {
    signals.push({
      kind: "leadership",
      title: `Leadership change: officers or directors (SEC 8-K Item 5.02, ${h.filedOn})`,
      reason: "Leadership change (SEC 8-K)",
      detail: { form: "8-K", items: h.items, accession: h.accession, cik: h.cik, filed_on: h.filedOn, match_confidence: confidence },
      strength: 0.85,
      eventAt: `${h.filedOn}T00:00:00Z`,
      source: "sec_edgar",
      sourceUrl: filingIndexUrl(h.cik, h.accession),
      dedupeKey: `8k_502:${h.accession}`,
    });
  }
  return { signals, cik: filer.cik };
}

// ---------------------------------------------------------------------------
// Companies House: new directors, company-level only
// ---------------------------------------------------------------------------

type ChOfficer = { officer_role?: string; appointed_on?: string; resigned_on?: string };

/**
 * Directors appointed in the window, as one signal per appointment date.
 * Only the date and how many: no names, no other personal data.
 */
export function directorAppointments(body: unknown, number: string, now: Date, days = REGISTER_WINDOW_DAYS): SignalDraft[] {
  const since = isoDay(new Date(now.getTime() - days * DAY_MS));
  const today = isoDay(now);
  const counts = new Map<string, number>();
  for (const o of ((body as { items?: ChOfficer[] })?.items ?? [])) {
    if (o.officer_role !== "director" || o.resigned_on || !o.appointed_on || !/^\d{4}-\d{2}-\d{2}$/.test(o.appointed_on)) continue;
    if (o.appointed_on < since || o.appointed_on > today) continue;
    counts.set(o.appointed_on, (counts.get(o.appointed_on) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 3)
    .map(([day, n]) => ({
      kind: "leadership" as const,
      title: `${n === 1 ? "New director appointed" : `${n} new directors appointed`} (Companies House, ${day})`,
      reason: n === 1 ? "New director appointed" : `${n} new directors appointed`,
      detail: { appointed_on: day, count: n, role: "director", company_number: number },
      strength: 0.8,
      eventAt: `${day}T00:00:00Z`,
      source: "companies_house",
      sourceUrl: `${companiesHouseUrl(number)}/officers`,
      dedupeKey: `ch_director:${day}`,
    }));
}

/**
 * Directors who resigned in the window, as one signal per resignation date
 * (Companies House officers). Only the date and how many: no names.
 */
export function directorResignations(body: unknown, number: string, now: Date, days = REGISTER_WINDOW_DAYS): SignalDraft[] {
  const since = isoDay(new Date(now.getTime() - days * DAY_MS));
  const today = isoDay(now);
  const counts = new Map<string, number>();
  for (const o of ((body as { items?: ChOfficer[] })?.items ?? [])) {
    if (o.officer_role !== "director" || !o.resigned_on || !/^\d{4}-\d{2}-\d{2}$/.test(o.resigned_on)) continue;
    if (o.resigned_on < since || o.resigned_on > today) continue;
    counts.set(o.resigned_on, (counts.get(o.resigned_on) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 3)
    .map(([day, n]) => ({
      kind: "leadership" as const,
      title: `${n === 1 ? "A director resigned" : `${n} directors resigned`} (Companies House, ${day})`,
      reason: n === 1 ? "A director resigned" : `${n} directors resigned`,
      detail: { resigned_on: day, count: n, role: "director", change: "left", company_number: number },
      strength: 0.7,
      eventAt: `${day}T00:00:00Z`,
      source: "companies_house",
      sourceUrl: `${companiesHouseUrl(number)}/officers`,
      dedupeKey: `ch_director_left:${day}`,
    }));
}

export async function detectDirectorChanges(number: string, opts: { apiKey: string; fetch?: FetchLike; now?: () => Date }): Promise<SignalDraft[]> {
  if (!/^[A-Z0-9]{8}$/i.test(number)) return [];
  const auth = { authorization: `Basic ${Buffer.from(`${opts.apiKey}:`).toString("base64")}` };
  const res = await safeFetch(`${COMPANIES_HOUSE_API}/company/${encodeURIComponent(number)}/officers?items_per_page=50&order_by=appointed_on`, {
    fetch: opts.fetch,
    trustedEndpoint: true,
    headers: auth,
    accept: "application/json",
    timeoutMs: 15_000,
    maxBytes: 2_000_000,
  });
  if (res.status === 401 || res.status === 403) throw new Error("Companies House refused the API key.");
  if (res.status === 429) throw new Error("Companies House asked us to slow down.");
  if (res.status === 404) return [];
  if (res.status !== 200) throw new Error(`Companies House answered ${res.status}.`);
  const body = JSON.parse(res.body);
  const now = opts.now?.() ?? new Date();
  return [...directorAppointments(body, number.toUpperCase(), now), ...directorResignations(body, number.toUpperCase(), now)];
}

// ---------------------------------------------------------------------------
// NPI: new locations of a US healthcare organisation
// ---------------------------------------------------------------------------

export const npiNameUrl = (name: string, state?: string | null) => {
  const u = new URL(NPI_API);
  u.searchParams.set("version", "2.1");
  u.searchParams.set("enumeration_type", "NPI-2");
  u.searchParams.set("organization_name", name.replace(/[^A-Za-z0-9 &'-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100));
  if (state) u.searchParams.set("state", state);
  u.searchParams.set("limit", "50");
  return u.href;
};

/**
 * Registrations under exactly the company's name, made in the window, in a
 * city other than the ones the company is known in: one expansion signal per
 * new city (at most 3).
 */
export function npiExpansion(body: string, company: RegisterCompany, knownCities: readonly string[], now: Date, days = REGISTER_WINDOW_DAYS): SignalDraft[] {
  const json = JSON.parse(body) as { results?: NpiResult[]; Errors?: unknown[] };
  if (json.Errors?.length) return [];
  const key = filerKey(company.name);
  if (!key) return [];
  const since = isoDay(new Date(now.getTime() - days * DAY_MS));
  const known = new Set([...knownCities, company.city ?? ""].map((c) => c.trim().toLowerCase()).filter(Boolean));
  const out = new Map<string, SignalDraft>();
  for (const r of json.results ?? []) {
    const enumerated = r.basic?.enumeration_date ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(enumerated) || enumerated < since) continue;
    const c = npiResultToCompany(r);
    if (!c?.city || filerKey(c.name) !== key) continue;
    const city = c.city.toLowerCase();
    if (known.has(city) || out.has(city)) continue;
    const state = c.address?.match(/\b([A-Z]{2})\s+\d{5}\b/)?.[1] ?? "";
    const npi = String(r.number ?? "");
    out.set(city, {
      kind: "expansion",
      title: `New location registered in ${c.city}${state ? `, ${state}` : ""} (NPI registry, ${enumerated})`,
      reason: `New location in ${c.city}`,
      detail: { city: c.city, state: state || null, npi, enumerated_on: enumerated },
      strength: 0.8,
      eventAt: `${enumerated}T00:00:00Z`,
      source: "npi",
      sourceUrl: `https://npiregistry.cms.hhs.gov/provider-view/${npi}`,
      dedupeKey: `npi_city:${state.toLowerCase()}:${city.slice(0, 80)}`,
    });
  }
  return [...out.values()].slice(0, 3);
}

export async function detectNpiExpansion(company: RegisterCompany, knownCities: readonly string[], opts: { fetch?: FetchLike; userAgent?: string; now?: () => Date }): Promise<SignalDraft[]> {
  if (company.country?.trim() && !US_COUNTRY.test(company.country.trim())) return [];
  const res = await safeFetch(npiNameUrl(company.name), { fetch: opts.fetch, trustedEndpoint: true, accept: "application/json", timeoutMs: 15_000, maxBytes: 3_000_000, ...(opts.userAgent ? { userAgent: opts.userAgent } : {}) });
  if (res.status !== 200) throw new Error(`NPI registry answered ${res.status}.`);
  return npiExpansion(res.body, company, knownCities, opts.now?.() ?? new Date());
}
