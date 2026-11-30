// UK company facts from Companies House (free public API; an API key from
// developer.company-information.service.gov.uk, sent as the Basic auth user).
//
// Search by name, pick the record using the postcode, the domain and how
// close the name is, then read its profile (SIC codes, incorporation date,
// status, registered office) and officers. Current directors are on a public
// register; we keep only their name, the role and when they were appointed.

import { domainMatchesName, nameSimilarity } from "./company-names";
import type { CompanyFacts, SourceResult } from "./facts";
import { safeFetch, type FetchLike } from "./http";
import { splitName } from "./names";

export const COMPANIES_HOUSE_API = "https://api.company-information.service.gov.uk";
export const companiesHouseUrl = (number: string) => `https://find-and-update.company-information.service.gov.uk/company/${encodeURIComponent(number)}`;

export type Director = { name: string; firstName: string; lastName: string | null; role: "Director"; appointedOn: string | null; url: string };

const UK_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}$/i;
const UK_COUNTRY = /^(gb|uk|gbr|united kingdom|great britain|britain|england|scotland|wales|northern ireland)$/i;

/** True when the company looks British: a UK country, a UK postcode or a .uk domain. */
export function isUkCompany(c: { country?: string | null; postcode?: string | null; domain?: string | null }): boolean {
  if (c.country && UK_COUNTRY.test(c.country.trim())) return true;
  if (c.postcode && UK_POSTCODE.test(c.postcode.trim())) return true;
  return !!c.domain && /\.uk$/i.test(c.domain.trim());
}

const postcodeKey = (p: string | null | undefined) => (p ?? "").toUpperCase().replace(/\s+/g, "");
const outward = (p: string) => p.slice(0, Math.max(0, p.length - 3));

export type ChSearchItem = {
  company_number?: string;
  title?: string;
  company_status?: string;
  date_of_creation?: string;
  address?: { postal_code?: string; locality?: string };
};

export type ChMatch = { item: ChSearchItem & { company_number: string; title: string }; confidence: number };

/**
 * The search result that is this company, or null when none is close enough
 * or two are equally likely. The name must be close (0.8+); the postcode and
 * the domain raise confidence; dissolved companies count against.
 */
export function pickCompaniesHouseMatch(company: { name: string; domain?: string | null; postcode?: string | null }, items: ChSearchItem[]): ChMatch | null {
  const pc = postcodeKey(company.postcode);
  const scored = items
    .filter((i): i is ChMatch["item"] => !!i.company_number && !!i.title)
    .map((item) => {
      const sim = nameSimilarity(company.name, item.title);
      const ipc = postcodeKey(item.address?.postal_code);
      const postcode = pc && ipc ? (pc === ipc ? 1 : outward(pc) && outward(pc) === outward(ipc) ? 0.5 : 0) : 0;
      const domain = domainMatchesName(company.domain, item.title);
      const status = item.company_status === "active" ? 0.05 : item.company_status === "dissolved" ? -0.15 : 0;
      const confidence = Math.min(1, 0.6 * sim + 0.25 * postcode + 0.15 * domain + status);
      return { item, sim, postcode, confidence };
    })
    .filter((s) => s.sim >= 0.8 && s.confidence >= 0.65)
    .sort((a, b) => b.confidence - a.confidence);
  const [best, next] = scored;
  if (!best) return null;
  // Two near-equal candidates and nothing (a postcode) to tell them apart: don't guess.
  if (next && best.confidence - next.confidence < 0.05 && best.postcode < 1) return null;
  return { item: best.item, confidence: Math.round(best.confidence * 100) / 100 };
}

// SIC 2007: a few common codes by name, everything else by its section.
const SIC_CODES: Record<string, string> = {
  "47910": "Retail sale via mail order houses or via Internet",
  "56101": "Licensed restaurants",
  "56102": "Unlicensed restaurants and cafes",
  "62011": "Ready-made interactive leisure and entertainment software development",
  "62012": "Business and domestic software development",
  "62020": "Information technology consultancy activities",
  "62090": "Other information technology service activities",
  "63110": "Data processing, hosting and related activities",
  "68100": "Buying and selling of own real estate",
  "68209": "Other letting and operating of own or leased real estate",
  "69102": "Solicitors",
  "69201": "Accounting and auditing activities",
  "70100": "Activities of head offices",
  "70229": "Management consultancy activities other than financial management",
  "73110": "Advertising agencies",
  "74100": "Specialised design activities",
  "74909": "Other professional, scientific and technical activities n.e.c.",
  "74990": "Non-trading company",
  "82990": "Other business support service activities n.e.c.",
  "85590": "Other education n.e.c.",
  "86210": "General medical practice activities",
  "86230": "Dental practice activities",
  "86900": "Other human health activities",
  "93130": "Fitness facilities",
  "96020": "Hairdressing and other beauty treatment",
  "96090": "Other service activities n.e.c.",
  "99999": "Dormant Company",
};
const SIC_SECTIONS: [number, number, string][] = [
  [1, 3, "Agriculture, forestry and fishing"],
  [5, 9, "Mining and quarrying"],
  [10, 33, "Manufacturing"],
  [35, 35, "Electricity, gas, steam and air conditioning supply"],
  [36, 39, "Water supply, sewerage and waste management"],
  [41, 43, "Construction"],
  [45, 47, "Wholesale and retail trade"],
  [49, 53, "Transportation and storage"],
  [55, 56, "Accommodation and food services"],
  [58, 63, "Information and communication"],
  [64, 66, "Financial and insurance activities"],
  [68, 68, "Real estate activities"],
  [69, 75, "Professional, scientific and technical activities"],
  [77, 82, "Administrative and support services"],
  [84, 84, "Public administration and defence"],
  [85, 85, "Education"],
  [86, 88, "Human health and social work"],
  [90, 93, "Arts, entertainment and recreation"],
  [94, 96, "Other service activities"],
  [97, 98, "Households as employers"],
  [99, 99, "Extraterritorial organisations"],
];

/** "86230" -> "Dental practice activities"; an unlisted code -> its SIC section. */
export function sicDescription(code: string): string | null {
  const c = code.trim();
  if (SIC_CODES[c]) return SIC_CODES[c]!;
  const division = Number(c.slice(0, 2));
  return SIC_SECTIONS.find(([lo, hi]) => division >= lo && division <= hi)?.[2] ?? null;
}

const titleCase = (s: string) => s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());

/** "SMITH, John Andrew" -> "John Andrew Smith". */
export function officerDisplayName(raw: string): string {
  const [surname, forenames] = raw.split(",", 2).map((s) => s.trim());
  if (!forenames) return titleCase(raw.trim());
  return `${forenames} ${titleCase(surname!)}`.replace(/\s+/g, " ").trim();
}

type ChOfficer = { name?: string; officer_role?: string; appointed_on?: string; resigned_on?: string };

/** Current (not resigned) individual directors, most recently appointed first, at most `max`. */
export function parseDirectors(body: unknown, number: string, max = 5): Director[] {
  const items = ((body as { items?: ChOfficer[] })?.items ?? []).filter((o) => o.officer_role === "director" && !o.resigned_on && o.name);
  const out: Director[] = [];
  const seen = new Set<string>();
  for (const o of items.sort((a, b) => (b.appointed_on ?? "").localeCompare(a.appointed_on ?? ""))) {
    const display = officerDisplayName(o.name!);
    const n = splitName(display);
    if (!n || seen.has(n.display.toLowerCase())) continue;
    seen.add(n.display.toLowerCase());
    out.push({ name: n.display, firstName: n.first, lastName: n.last, role: "Director", appointedOn: o.appointed_on ?? null, url: `${companiesHouseUrl(number)}/officers` });
    if (out.length >= max) break;
  }
  return out;
}

type ChProfile = {
  company_name?: string;
  company_number?: string;
  company_status?: string;
  date_of_creation?: string;
  sic_codes?: string[];
  registered_office_address?: { address_line_1?: string; locality?: string; region?: string; postal_code?: string; country?: string };
};

export function parseCompaniesHouseProfile(body: unknown, at: string, confidence: number): CompanyFacts {
  const p = (body ?? {}) as ChProfile;
  const number = p.company_number ?? "";
  const src = { source: "companies_house" as const, at, url: companiesHouseUrl(number), confidence };
  const facts: CompanyFacts = { registry_ids: { value: { companies_house: number }, at } };
  if (p.date_of_creation && /^\d{4}-\d{2}-\d{2}$/.test(p.date_of_creation)) facts.founded = { ...src, value: p.date_of_creation, year: Number(p.date_of_creation.slice(0, 4)) };
  const sic = (p.sic_codes ?? []).map(sicDescription).filter((s): s is string => !!s);
  if (sic.length) facts.industry = { ...src, value: [...new Set(sic)].slice(0, 2).join("; ") };
  if (p.company_status) facts.status = { ...src, value: p.company_status };
  if (p.company_name?.trim()) facts.legal_name = { ...src, value: p.company_name.trim() };
  const a = p.registered_office_address;
  const office = a ? [a.locality, a.postal_code, a.country].filter((x): x is string => !!x?.trim()).join(", ") : "";
  if (office) facts.registered_office = { ...src, value: office };
  if (a?.country) facts.country = { ...src, value: a.country };
  return facts;
}

export async function companiesHouseLookup(
  company: { name: string | null; domain: string | null; postcode?: string | null },
  opts: { apiKey: string; fetch?: FetchLike; at: string; now?: () => Date },
): Promise<SourceResult | null> {
  if (!company.name) return null;
  const auth = { authorization: `Basic ${Buffer.from(`${opts.apiKey}:`).toString("base64")}` };
  const get = async (path: string) => {
    const res = await safeFetch(`${COMPANIES_HOUSE_API}${path}`, { fetch: opts.fetch, trustedEndpoint: true, headers: auth, accept: "application/json", timeoutMs: 15_000, maxBytes: 2_000_000 });
    if (res.status === 401 || res.status === 403) throw new Error("Companies House refused the API key.");
    if (res.status === 429) throw new Error("Companies House asked us to slow down.");
    if (res.status === 404) return null;
    if (res.status !== 200) throw new Error(`Companies House answered ${res.status}.`);
    try {
      return JSON.parse(res.body) as unknown;
    } catch {
      throw new Error("Companies House's answer couldn't be read.");
    }
  };
  const search = (await get(`/search/companies?q=${encodeURIComponent(company.name.slice(0, 160))}&items_per_page=20`)) as { items?: ChSearchItem[] } | null;
  const match = pickCompaniesHouseMatch({ name: company.name, domain: company.domain, postcode: company.postcode }, search?.items ?? []);
  if (!match) return null;
  const number = match.item.company_number;
  const profile = await get(`/company/${encodeURIComponent(number)}`);
  if (!profile) return null;
  const officers = await get(`/company/${encodeURIComponent(number)}/officers?items_per_page=50`).catch(() => null);
  return {
    facts: parseCompaniesHouseProfile(profile, opts.at, match.confidence),
    id: number,
    directors: officers ? parseDirectors(officers, number) : [],
    confidence: match.confidence,
  };
}
