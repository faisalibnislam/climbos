// An in-memory stand-in for the Directory search RPCs and saved searches, for
// component tests and the dev preview (app/dev/directory-search). It applies
// the same filters the contract describes, counts facets the way a search
// engine does (each facet ignores its own filter), and pages with a cursor.

import {
  ADD_BATCH,
  EMPLOYEE_BANDS,
  REVENUE_BANDS,
  describeAddResult,
  normaliseFilters,
  type AddMatchingRequest,
  type Band,
  type DirectoryClient,
  type DirectoryPerson,
  type DirectorySearchFilters,
  type FacetBucket,
  type FacetName,
  type Facets,
  type IncludeExclude,
  type NumberRange,
  type CountsResponse,
  type PageResponse,
  type SavedSearch,
  type SearchRequest,
  type SearchResponse,
} from "./directory-search";
import { haversineKm, jobStartDay, TIME_IN_ROLE_PRESETS, timeInRoleRange, type TimeInRole } from "@climbos/leads/directory-fields";

/** A start i months before November 2026: a day, a month or a year; every fifth person has none. */
function fakeJobStart(i: number): string | null {
  if (i % 5 === 4) return null;
  const months = (i * 7) % 120;
  const d = new Date(Date.UTC(2026, 10 - months, 1 + (i % 27)));
  const y = d.getUTCFullYear(), m = String(d.getUTCMonth() + 1).padStart(2, "0"), day = String(d.getUTCDate()).padStart(2, "0");
  return i % 3 === 0 ? `${y}-${m}-${day}` : i % 3 === 1 ? `${y}-${m}` : String(y);
}

const inRole = (t: TimeInRole, start: string | null | undefined) => {
  const day = jobStartDay(start);
  if (!day) return false;
  const r = timeInRoleRange(t);
  return (!r.from || day >= r.from) && (!r.to || day <= r.to);
};

export type FakeCompanyExtras = { technologies: string[]; founded: number | null };
/** `_geo`: the rounded centre the engine keeps (never sent to the interface). */
export type FakePerson = DirectoryPerson & { _company: FakeCompanyExtras; _geo?: { lat: number; lng: number } | null };

// A small seeded generator, so the same seed gives the same people.
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ["Ana", "Ben", "Chloe", "Dev", "Ema", "Femi", "Grace", "Hiro", "Isla", "Jon", "Kemi", "Liam", "Maya", "Noah", "Omar", "Priya", "Quinn", "Rosa", "Sam", "Tara"];
const LAST = ["Lee", "Okafor", "Patel", "Garcia", "Nguyen", "Smith", "Kim", "Silva", "Cohen", "Brown", "Ito", "Mensah", "Rossi", "Khan", "Diaz"];
/** The fake companies' cities, rounded as the engine keeps them (the real place list loads lazily; the fake doesn't need it). */
const CITY_CENTRE: Record<string, { lat: number; lng: number }> = {
  Austin: { lat: 30.27, lng: -97.74 }, Toronto: { lat: 43.65, lng: -79.38 }, Sydney: { lat: -33.87, lng: 151.21 }, Detroit: { lat: 42.33, lng: -83.05 },
  Denver: { lat: 39.74, lng: -104.98 }, Bengaluru: { lat: 12.97, lng: 77.59 }, "San Francisco": { lat: 37.77, lng: -122.42 }, Singapore: { lat: 1.29, lng: 103.85 },
};

const COMPANIES: { name: string; domain: string; industry: string; employees: number; revenue: number; city: string; country: string; technologies: string[]; founded: number }[] = [
  { name: "Acme Dental", domain: "acmedental.com", industry: "Health care", employees: 24, revenue: 3_200_000, city: "Austin", country: "US", technologies: ["WordPress", "Google Analytics"], founded: 2009 },
  { name: "Brightline Logistics", domain: "brightline.io", industry: "Logistics", employees: 340, revenue: 82_000_000, city: "Toronto", country: "CA", technologies: ["Salesforce", "HubSpot"], founded: 2014 },
  { name: "Copper & Oak", domain: "copperoak.co", industry: "Retail", employees: 8, revenue: 600_000, city: "Sydney", country: "AU", technologies: ["Shopify", "Klaviyo"], founded: 2019 },
  { name: "Delta Robotics", domain: "deltarobotics.com", industry: "Manufacturing", employees: 1800, revenue: 410_000_000, city: "Detroit", country: "US", technologies: ["SAP", "Salesforce"], founded: 1998 },
  { name: "Evergreen Realty", domain: "evergreenrealty.com", industry: "Real estate", employees: 60, revenue: 12_000_000, city: "Denver", country: "US", technologies: ["WordPress", "Mailchimp"], founded: 2011 },
  { name: "Fable Software", domain: "fable.dev", industry: "Software", employees: 140, revenue: 28_000_000, city: "Bengaluru", country: "IN", technologies: ["HubSpot", "Stripe", "Segment"], founded: 2017 },
  { name: "Golden Gate Legal", domain: "gglegal.com", industry: "Legal services", employees: 45, revenue: 9_000_000, city: "San Francisco", country: "US", technologies: ["Microsoft 365"], founded: 2005 },
  { name: "Harbour Health", domain: "harbourhealth.sg", industry: "Health care", employees: 12000, revenue: 2_400_000_000, city: "Singapore", country: "SG", technologies: ["Salesforce", "SAP"], founded: 1990 },
];
const ROLES: { title: string; seniority: string; department: string }[] = [
  { title: "Founder", seniority: "founder", department: "executive" },
  { title: "CEO", seniority: "c_suite", department: "executive" },
  { title: "Head of Marketing", seniority: "head", department: "marketing" },
  { title: "Marketing Manager", seniority: "manager", department: "marketing" },
  { title: "VP Sales", seniority: "vp", department: "sales" },
  { title: "Account Executive", seniority: "senior", department: "sales" },
  { title: "Operations Director", seniority: "director", department: "operations" },
  { title: "Software Engineer", seniority: "entry", department: "engineering" },
  { title: "Finance Manager", seniority: "manager", department: "finance" },
];
const STATES: Record<string, string[]> = { US: ["TX", "CA", "CO", "MI"], CA: ["ON"], AU: ["NSW"], IN: ["KA"], SG: [] };
const STATUSES = ["valid", "valid", "risky", "unverified", "invalid"];

/** `count` made-up people at a handful of companies. */
export function samplePeople(count = 240, seed = 7): FakePerson[] {
  const r = rng(seed);
  const pick = <T>(a: readonly T[]) => a[Math.floor(r() * a.length)];
  return Array.from({ length: count }, (_, i) => {
    const c = COMPANIES[i % COMPANIES.length];
    const role = pick(ROLES);
    const first = pick(FIRST);
    const last = pick(LAST);
    const hasEmail = r() > 0.15;
    let hasPhone = false;
    // A made-up number in the 555 range, written as the engine stores and shows it.
    const local = String(1000 + i).slice(-4);
    const status = hasEmail ? pick(STATUSES) : "unverified";
    const states = STATES[c.country] ?? [];
    return {
      id: i + 1,
      full_name: `${first} ${last}`,
      job_title: role.title,
      seniority: role.seniority,
      department: role.department,
      linkedin_url: r() > 0.3 ? `https://www.linkedin.com/in/${first}-${last}-${i}`.toLowerCase() : null,
      city: c.city,
      state: states.length ? pick(states) : null,
      country: c.country,
      email: hasEmail ? `${first.toLowerCase()}.${last.toLowerCase()}@${c.domain}` : null,
      email_masked: hasEmail ? `${first[0].toLowerCase()}•••@${c.domain}` : null,
      email_status: status,
      email_class: hasEmail ? pick(["work", "work", "work", "personal", "role", "sole_trader"] as const) : null,
      has_email: hasEmail,
      // Drawn here, in the old order, so the seeded people stay the same.
      has_phone: (hasPhone = r() > 0.5),
      phone: hasPhone ? `+1512555${local}` : null,
      phone_display: hasPhone ? `+1 512 555 ${local}` : null,
      company: { id: `co-${(i % COMPANIES.length) + 1}`, name: c.name, domain: c.domain, industry: c.industry, employees: c.employees, revenue: c.revenue, city: c.city, country: c.country, logo_url: null },
      sources: 1 + Math.floor(r() * 3),
      updated_at: new Date(Date.UTC(2026, 10, 1 + (i % 28))).toISOString(),
      in_workspace: i % 17 === 0,
      // Without drawing from the generator (the seeded people stay the same): most have a start, at each precision.
      job_start_date: fakeJobStart(i),
      _company: { technologies: c.technologies, founded: c.founded },
      _geo: CITY_CENTRE[c.city] ?? null,
    };
  });
}

const lc = (s: string | null | undefined) => (s ?? "").toLowerCase();
const has = (list: string[] | undefined, v: string | null | undefined) => !list?.length || list.some((x) => lc(x) === lc(v));
const contains = (list: string[] | undefined, v: string | null | undefined) => !list?.length || list.some((x) => lc(v).includes(lc(x)));
function incEx(v: IncludeExclude | undefined, value: string | null | undefined, match: (list: string[] | undefined, v: string | null | undefined) => boolean) {
  if (v?.include?.length && !match(v.include, value)) return false;
  if (v?.exclude?.length && v.exclude.some((x) => match([x], value))) return false;
  return true;
}
function inRange(r: NumberRange | undefined, v: number | null | undefined) {
  if (!r) return true;
  if (v === null || v === undefined) return false;
  return (r.min === undefined || v >= r.min) && (r.max === undefined || v <= r.max);
}
const bandOf = (bands: Band[], v: number | null | undefined) =>
  v === null || v === undefined ? null : (bands.find((b) => (b.min ?? 0) <= v && (b.max === undefined || v <= b.max))?.value ?? null);

/** The facet a filter belongs to, so counting that facet can ignore it. */
type Skip = FacetName | null;

export function matches(p: FakePerson, f: DirectorySearchFilters, skip: Skip = null): boolean {
  const pf = f.person ?? {};
  const cf = f.company ?? {};
  if (f.keywords) {
    const hay = lc([p.full_name, p.job_title, p.company?.name, p.company?.domain].join(" "));
    if (!f.keywords.toLowerCase().split(" ").every((w) => hay.includes(w))) return false;
  }
  if (!incEx(pf.titles, p.job_title, contains)) return false;
  if (skip !== "seniority" && !has(pf.seniority, p.seniority)) return false;
  if (skip !== "department" && !has(pf.department, p.department)) return false;
  if (skip !== "country" && !has(pf.countries, p.country)) return false;
  if (skip !== "state" && !has(pf.states, p.state)) return false;
  if (!has(pf.cities, p.city)) return false;
  if (pf.hasEmail !== undefined && p.has_email !== pf.hasEmail) return false;
  if (pf.hasPhone !== undefined && p.has_phone !== pf.hasPhone) return false;
  if (pf.hasLinkedin !== undefined && !!p.linkedin_url !== pf.hasLinkedin) return false;
  if (skip !== "email_class" && pf.hasWorkEmail !== undefined && (p.email_class === "work") !== pf.hasWorkEmail) return false;
  if (skip !== "email_class" && pf.personalEmailOnly !== undefined && (p.email_class === "personal") !== pf.personalEmailOnly) return false;
  if (skip !== "email_status" && !has(pf.emailStatus, p.email_status)) return false;
  if (!incEx(cf.names, p.company?.name, contains)) return false;
  if (!incEx(cf.domains, p.company?.domain, has)) return false;
  if (skip !== "industry" && !incEx(cf.industries, p.company?.industry, has)) return false;
  if (skip !== "employees_band" && !inRange(cf.employees, p.company?.employees)) return false;
  if (skip !== "revenue_band" && !inRange(cf.revenue, p.company?.revenue)) return false;
  if (skip !== "technologies" && cf.technologies?.length && !cf.technologies.some((t) => p._company.technologies.some((x) => lc(x) === lc(t)))) return false;
  if (!inRange(cf.founded, p._company.founded)) return false;
  if (skip !== "time_in_role" && pf.timeInRole && !inRole(pf.timeInRole, p.job_start_date)) return false;
  if (pf.near && (!p._geo || haversineKm(p._geo.lat, p._geo.lng, pf.near.lat, pf.near.lng) > pf.near.km)) return false;
  return true;
}

function facetValues(p: FakePerson, name: FacetName): (string | null)[] {
  switch (name) {
    case "seniority": return [p.seniority];
    case "department": return [p.department];
    case "industry": return [p.company?.industry ?? null];
    case "country": return [p.country];
    case "state": return [p.state];
    case "employees_band": return [bandOf(EMPLOYEE_BANDS, p.company?.employees)];
    case "revenue_band": return [bandOf(REVENUE_BANDS, p.company?.revenue)];
    case "email_status": return [p.email_status];
    case "email_class": return [p.email_class];
    case "technologies": return p._company.technologies;
    // Presets overlap (the last 3 months are in the last 12): a person counts in each that holds them.
    case "time_in_role": return TIME_IN_ROLE_PRESETS.filter((preset) => inRole({ preset }, p.job_start_date));
  }
}

function countFacet(people: FakePerson[], f: DirectorySearchFilters, name: FacetName): FacetBucket[] {
  const counts = new Map<string, number>();
  for (const p of people) {
    if (!matches(p, f, name)) continue;
    for (const v of facetValues(p, name)) if (v) counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

function sortPeople(people: FakePerson[], f: DirectorySearchFilters) {
  const s = f.sort ?? { field: "relevance", dir: "desc" };
  if (s.field === "relevance") return people;
  const key = (p: FakePerson): string | number =>
    s.field === "name" ? lc(p.full_name) : s.field === "company" ? lc(p.company?.name) : s.field === "employees" ? (p.company?.employees ?? -1) : s.field === "revenue" ? (p.company?.revenue ?? -1) : (p.updated_at ?? "");
  const dir = s.dir === "asc" ? 1 : -1;
  return [...people].sort((a, b) => (key(a) < key(b) ? -dir : key(a) > key(b) ? dir : a.id - b.id));
}

export type FakeCall = { method: keyof DirectoryClient; args: unknown[] };

export type FakeDirectory = DirectoryClient & {
  people: FakePerson[];
  saved: SavedSearch[];
  calls: FakeCall[];
  /** Makes the next search wait this long (ms), or fail with this message. */
  delayMs: number;
  /** Extra wait for the counts part only (ms), to see the page arrive first. */
  countsDelayMs: number;
  failNext: string | null;
  /** What each domain's website names (findCompanyName); a domain not listed has no name on its site. */
  companyNames: Record<string, string>;
};

/**
 * A fake DirectoryClient. `delayMs` delays every call (to see loading states),
 * `estimateAbove` reports totals above it as estimates.
 */
export function createFakeDirectoryClient(
  opts: { people?: FakePerson[]; delayMs?: number; countsDelayMs?: number; estimateAbove?: number; sampledAbove?: number; saved?: SavedSearch[] } = {},
): FakeDirectory {
  let jobs = 0;
  let savedIds = 0;
  const wait = (ms: number, signal?: AbortSignal) =>
    ms > 0
      ? new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, ms);
          signal?.addEventListener("abort", () => {
            clearTimeout(t);
            reject(new DOMException("Aborted", "AbortError"));
          });
        })
      : Promise.resolve();

  const answer = async (req: SearchRequest, signal?: AbortSignal): Promise<SearchResponse> => {
    await wait(fake.delayMs, signal);
    if (fake.failNext) {
      const m = fake.failNext;
      fake.failNext = null;
      throw new Error(m);
    }
    const f = normaliseFilters(req);
    const all = sortPeople(fake.people.filter((p) => (!req.ids || req.ids.includes(p.id)) && matches(p, f)), f);
    const offset = Number(req.cursor ?? 0) || 0;
    const limit = req.limit ?? 25;
    const page = all.slice(offset, offset + limit);
    const facets: Facets = {};
    for (const name of req.facets ?? []) facets[name] = countFacet(fake.people, f, name);
    // Above sampledAbove the total is "estimated" (rounded to hundreds), unless asked to count exactly.
    const sampled = opts.sampledAbove !== undefined && all.length > opts.sampledAbove && !req.exact;
    return {
      total: sampled ? Math.round(all.length / 100) * 100 : all.length,
      totalIsEstimate: (opts.estimateAbove !== undefined && all.length > opts.estimateAbove) || sampled,
      totalSampled: sampled,
      held: offset === 0 ? all.filter((p) => p.in_workspace).length : null,
      people: page.map(({ _company: _c, ...p }) => (void _c, p)),
      facets,
      nextCursor: offset + limit < all.length ? String(offset + limit) : null,
      tookMs: 12,
    };
  };

  const fake: FakeDirectory = {
    people: opts.people ?? samplePeople(),
    saved: opts.saved ?? [],
    calls: [],
    delayMs: opts.delayMs ?? 0,
    countsDelayMs: opts.countsDelayMs ?? 0,
    failNext: null,
    companyNames: {},
    async search(req: SearchRequest, signal?: AbortSignal): Promise<SearchResponse> {
      fake.calls.push({ method: "search", args: [req] });
      return answer(req, signal);
    },
    async searchPage(req: SearchRequest, signal?: AbortSignal): Promise<PageResponse> {
      fake.calls.push({ method: "searchPage", args: [req] });
      const r = await answer(req, signal);
      return { people: r.people, nextCursor: r.nextCursor, tookMs: r.tookMs };
    },
    async searchCounts(req: SearchRequest, signal?: AbortSignal): Promise<CountsResponse> {
      fake.calls.push({ method: "searchCounts", args: [req] });
      await wait(fake.countsDelayMs, signal);
      const { people: _p, nextCursor: _n, ...counts } = await answer(req, signal);
      void _p;
      void _n;
      return counts;
    },
    async addToLeads(ws, ids) {
      fake.calls.push({ method: "addToLeads", args: [ws, ids] });
      await wait(fake.delayMs);
      const picked = fake.people.filter((p) => ids.slice(0, ADD_BATCH).includes(p.id));
      const was = new Set(picked.filter((p) => p.in_workspace).map((p) => p.id));
      const already = was.size;
      for (const p of picked) p.in_workspace = true;
      // As directory_add_to_leads: someone already a lead comes back with that lead, not added (and not counted) again.
      const result = { added: picked.length - already, already, skipped: 0, limited: 0, people: picked.map((p) => ({ person_id: p.id, contact_id: `contact-${p.id}`, added: !was.has(p.id) })) };
      return { message: describeAddResult(result), added: picked.map((p) => p.id), result };
    },
    async addToList(ws, ids, list) {
      fake.calls.push({ method: "addToList", args: [ws, ids, list] });
      const res = await fake.addToLeads(ws, ids);
      fake.calls.pop();
      return { ...res, listAdded: new Set(fake.people.filter((p) => ids.includes(p.id)).map((p) => p.company?.id)).size };
    },
    async addMatching(req: AddMatchingRequest) {
      fake.calls.push({ method: "addMatching", args: [req] });
      await wait(fake.delayMs);
      jobs += 1;
      return { job_request_id: `fake-job-${jobs}` };
    },
    async listSaved(ws) {
      fake.calls.push({ method: "listSaved", args: [ws] });
      await wait(fake.delayMs);
      return [...fake.saved].sort((a, b) => a.name.localeCompare(b.name));
    },
    async createSaved(ws, name, filters) {
      fake.calls.push({ method: "createSaved", args: [ws, name, filters] });
      await wait(fake.delayMs);
      if (fake.saved.some((s) => s.name.toLowerCase() === name.trim().toLowerCase())) throw new Error("A saved search with that name already exists.");
      savedIds += 1;
      const now = new Date().toISOString();
      const row: SavedSearch = { id: `saved-${savedIds}`, workspace_id: ws, name: name.trim(), filters: normaliseFilters(filters), created_by: "me", created_at: now, updated_at: now };
      fake.saved.push(row);
      return row;
    },
    async renameSaved(id, name) {
      fake.calls.push({ method: "renameSaved", args: [id, name] });
      await wait(fake.delayMs);
      const row = fake.saved.find((s) => s.id === id);
      if (!row) throw new Error("That saved search is gone.");
      row.name = name.trim();
      row.updated_at = new Date().toISOString();
      return { ...row };
    },
    async deleteSaved(id) {
      fake.calls.push({ method: "deleteSaved", args: [id] });
      await wait(fake.delayMs);
      fake.saved = fake.saved.filter((s) => s.id !== id);
    },
    async decideLinkedIn(ws, id, url, decision) {
      fake.calls.push({ method: "decideLinkedIn", args: [ws, id, url, decision] });
      await wait(fake.delayMs);
      const p = fake.people.find((x) => x.id === id);
      if (!p?.linkedin_candidate || p.linkedin_candidate.url !== url) throw new Error("That possible LinkedIn profile was already decided. Reopen the person to see it.");
      p.linkedin_candidate = null;
      if (decision === "accept") p.linkedin_url = url;
      return { linkedin_url: decision === "accept" ? url : null };
    },
    async findCompanyName(ws, domain, quiet = false) {
      fake.calls.push({ method: "findCompanyName", args: [ws, domain, quiet] });
      await wait(fake.delayMs);
      const name = fake.companyNames[domain] ?? null;
      for (const p of fake.people) {
        if (p.company?.domain !== domain) continue;
        p.company = { ...p.company, ...(name ? { name, name_source: "site" } : {}), name_checked: { outcome: name ? "found" : "nothing", at: new Date().toISOString() } };
      }
      return {
        domain,
        outcome: name ? "found" : "nothing",
        name,
        confidence: name ? 0.9 : null,
        guess: false,
        workspace: 0,
        message: name ? `Company name found: ${name}` : `${domain}'s website doesn't give a company name`,
      };
    },
  };
  return fake;
}
