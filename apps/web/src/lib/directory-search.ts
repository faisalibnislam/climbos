// climbOS Directory people search (Mac app only, behind CLIMBOS_LOCAL): the
// contract with the local RPCs, a typed client over the app's Supabase
// client, and the URL <-> filters serialisation the search screen uses.
//
// RPCs (served by the Mac app's local Supabase stand-in):
// - climbos_directory_search(body) -> SearchResponse
// - climbos_directory_add_matching(body) -> { job_request_id }
// - directory_add_to_leads(ws, people) (the existing one, up to 100 people)
// Saved searches: table public.directory_saved_searches over REST (members
// read, editors write).
//
// No "server-only": the search screen calls these from the browser.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { SmartRecord, StoredChip } from "@climbos/leads/search";
import { FIELDS } from "@climbos/leads/search";
import { cleanNear, cleanTimeInRole, nearFromParam, nearToParam, timeInRoleFromParam, timeInRoleToParam, type Near, type TimeInRole } from "@climbos/leads/directory-fields";

// ---------------------------------------------------------------------------
// Contract types
// ---------------------------------------------------------------------------

export type IncludeExclude = { include?: string[]; exclude?: string[] };
export type NumberRange = { min?: number; max?: number };

export type PersonFilters = {
  titles?: IncludeExclude;
  /** Exact job titles: smart search's "Title like" chip (the nearest titles by meaning), up to 100. */
  titleValues?: string[];
  seniority?: string[];
  department?: string[];
  countries?: string[];
  states?: string[];
  cities?: string[];
  hasEmail?: boolean;
  hasPhone?: boolean;
  emailStatus?: string[];
  hasLinkedin?: boolean;
  /** Only people with a work address (not personal, team inbox or sole trader). */
  hasWorkEmail?: boolean;
  /** Only people whose email is a personal address. */
  personalEmailOnly?: boolean;
  /** Also rows the AI clean-up flagged as junk or team inboxes (Mac app; left out by default). */
  showFlagged?: boolean;
  /** Time in role: a preset ("3m", "6m", "12m", "1-3y", "3y+") or a custom range of start days. */
  timeInRole?: TimeInRole;
  /** Within a distance of a place (km; `unit` is how it was asked for). */
  near?: Near;
  /** Only people seen in a dataset whose data is from this day ("YYYY-MM-DD") or later (its "Data as of", else its import day). */
  dataNewerThan?: string;
};

export type CompanyFilters = {
  names?: IncludeExclude;
  domains?: IncludeExclude;
  industries?: IncludeExclude;
  employees?: NumberRange;
  /** People the Directory has at the company: a lower bound on its size, for companies nothing sized. */
  peopleSeen?: NumberRange;
  revenue?: NumberRange;
  technologies?: string[];
  founded?: NumberRange;
};

export const SORT_FIELDS = ["relevance", "name", "company", "employees", "revenue", "updated"] as const;
export type SortField = (typeof SORT_FIELDS)[number];
export type SortDir = "asc" | "desc";
export type Sort = { field: SortField; dir: SortDir };

export const FACETS = ["seniority", "department", "industry", "country", "state", "employees_band", "revenue_band", "email_status", "email_class", "technologies", "time_in_role"] as const;
export type FacetName = (typeof FACETS)[number];

/** Everything a search is about: what the URL and a saved search hold. */
export type DirectorySearchFilters = {
  keywords?: string;
  person?: PersonFilters;
  company?: CompanyFilters;
  sort?: Sort;
  /** The plain-language search and the chips it applied (packages/leads/src/search), saved with the filters. */
  smart?: SmartRecord;
  /** Only the people new since a saved search's alert last ran on this Mac: ids [from, to). Never saved. */
  newIds?: [number, number];
};

export type SearchRequest = DirectorySearchFilters & {
  ws: string;
  /** Just the page of people, or just the counts (total, held, facets); both when absent. */
  parts?: "page" | "counts";
  /** Count the total exactly even where it would be estimated from the 1% sample. */
  exact?: boolean;
  /** The search screen's id: a newer request of the same part stops an older one still running. */
  session?: string;
  /** Just these people (reloading records an action changed), up to 100. */
  ids?: number[];
  facets?: FacetName[];
  cursor?: string | null;
  /** At most 100. */
  limit?: number;
};

/** How old a person's data is: the newest dataset they're in, by its "Data as of" date (`set`) or else its import day. */
export type DataAge = { day: string; dataset: string; set: boolean };

/** "Data from Mar 2018 (Apollo US)", or "Imported 4 Dec 2026 (Apollo US), date of the data not set". */
export function dataAgeText(a: DataAge | null | undefined): string | null {
  if (!a) return null;
  const d = new Date(`${a.day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  const from = a.dataset ? ` (${a.dataset})` : "";
  return a.set
    ? `Data from ${d.toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" })}${from}`
    : `Imported ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}${from}, date of the data not set`;
}

export type DirectoryCompany = {
  id: string | number;
  name: string | null;
  domain: string | null;
  industry: string | null;
  employees: number | null;
  /** People the Directory has at the company (a lower bound on its size; never shown as employees). */
  people_seen?: number | null;
  /** Where the industry and the size came from: "site" (the company's website), else a dataset or an edit. */
  industry_source?: string | null;
  employees_source?: string | null;
  revenue: number | null;
  city: string | null;
  country: string | null;
  logo_url?: string | null;
  /** Where the name came from: "site" (the company's website), "domain_guess" (a low-confidence guess), or another source. */
  name_source?: string | null;
  /** For a company known only by its domain: when its website was last read for a name on this Mac (null: never). */
  name_checked?: { outcome: string; at: string | null } | null;
};

/** What "Find company name" came to (climbos_directory_company_name). */
export type CompanyNameResult = {
  domain: string;
  /** "found", "guess", "nothing", "unreachable", "robots", "blocked", "fresh", "has_name" or "mail_host". */
  outcome: string;
  name: string | null;
  confidence: number | null;
  guess: boolean;
  /** Workspace companies whose name changed. */
  workspace: number;
  message: string;
};

export type DirectoryPerson = {
  id: number;
  full_name: string | null;
  job_title: string | null;
  seniority: string | null;
  department: string | null;
  linkedin_url: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  /** The full email (the Mac engine). The hosted web app's search may send only email_masked. */
  email?: string | null;
  email_masked: string | null;
  email_status: string | null;
  /** What kind of address the email is. Personal ones carry outreach limits in the UK, EU and Canada. */
  email_class: EmailClass | null;
  has_email: boolean;
  has_phone: boolean;
  /** The full number as stored (E.164 when it parsed), and formatted to read. */
  phone?: string | null;
  phone_display?: string | null;
  /** Every other address and number the person was seen with (the Mac engine); email and phone are the best ones. */
  other_emails?: string[];
  /** Each other address's mailbox check (valid, risky, invalid or unverified; the Mac engine). Every email is checked. */
  other_email_statuses?: Record<string, string>;
  other_phones?: { phone: string; display: string | null }[];
  company: DirectoryCompany | null;
  sources: number;
  updated_at: string | null;
  /** How old the data is (the Mac app). */
  data_age?: DataAge | null;
  /** When they started in this role, with its precision ("2017-06-01", "2017-06", "2017"); null when unknown. */
  job_start_date?: string | null;
  in_workspace: boolean;
  /** When the email was last checked (the Mac's Directory), so "unverified" after a check reads "Can't verify · checked 2 Dec". */
  email_checked_at?: string | null;
  /** A possible LinkedIn profile from an enrich, waiting for Accept or Reject. */
  linkedin_candidate?: { url: string; title: string | null; found_at: string } | null;
};

export type EmailClass = "work" | "personal" | "role" | "sole_trader";

export type FacetBucket = { value: string; count: number };
export type Facets = Partial<Record<FacetName, FacetBucket[]>>;

export type SearchResponse = {
  total: number;
  totalIsEstimate: boolean;
  /** The total is estimated from the 1% sample (small Macs, slow counts): "Exact count" counts it exactly. */
  totalSampled?: boolean;
  /** Facet counts from the 1% sample (rounded estimates). */
  facetsAreEstimates?: boolean;
  /** Of the total, how many are already leads in this workspace (the rest are new). Null on later pages or when unknown. */
  held?: number | null;
  people: DirectoryPerson[];
  facets: Facets;
  nextCursor: string | null;
  tookMs: number;
};

/** The page part of a search: the people, shown as soon as they're ready. */
export type PageResponse = Pick<SearchResponse, "people" | "nextCursor" | "tookMs">;
/** The counts part: filled in after the page. */
export type CountsResponse = Omit<SearchResponse, "people" | "nextCursor">;

/** The counts each filter section shows (sections without counts ask for none). */
export const SECTION_FACETS: Partial<Record<SectionId, FacetName[]>> = {
  seniority: ["seniority"],
  department: ["department"],
  role_time: ["time_in_role"],
  location: ["country", "state"],
  industry: ["industry"],
  employees: ["employees_band"],
  revenue: ["revenue_band"],
  technologies: ["technologies"],
  contact: ["email_class", "email_status"],
};

/** The sections open when the search screen opens (more open when they have filters). */
export const DEFAULT_OPEN_SECTIONS: readonly SectionId[] = ["titles", "seniority"];

/** The facets the open sections show, in FACETS order. */
export function facetsForSections(open: Iterable<SectionId>): FacetName[] {
  const want = new Set<FacetName>();
  for (const s of open) for (const f of SECTION_FACETS[s] ?? []) want.add(f);
  return FACETS.filter((f) => want.has(f));
}

export type AddMatchingRequest = Omit<DirectorySearchFilters, "sort"> & { ws: string; max: number; list_id?: string };

export type SavedSearch = {
  id: string;
  workspace_id: string;
  name: string;
  filters: DirectorySearchFilters;
  /** Run again after each Directory import or rebuild; whoever turned it on is told about new matching people. */
  alert?: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
};

export type LeadList = { id: string; name: string };

/** A saved search's last alert on this Mac: how many new people matched, and their id range for Open. */
export type SavedAlert = { new_count: number; new_from: number | null; new_to: number | null; last_run_at: string | null };

/** The existing directory_add_to_leads result. */
export type AddToLeadsResult = {
  added: number;
  already: number;
  skipped: number;
  limited: number;
  people: { person_id: number; contact_id: string | null; added: boolean }[];
};

// ---------------------------------------------------------------------------
// Options and labels
// ---------------------------------------------------------------------------

export type Option = { value: string; label: string };

export const SENIORITIES: Option[] = [
  { value: "owner", label: "Owner" },
  { value: "founder", label: "Founder" },
  { value: "c_suite", label: "C-suite" },
  { value: "partner", label: "Partner" },
  { value: "vp", label: "Vice president" },
  { value: "head", label: "Head" },
  { value: "director", label: "Director" },
  { value: "manager", label: "Manager" },
  { value: "senior", label: "Senior" },
  { value: "staff", label: "Individual contributor" },
  { value: "entry", label: "Entry level" },
  { value: "intern", label: "Intern" },
];

export const DEPARTMENTS: Option[] = [
  { value: "executive", label: "Executive" },
  { value: "sales", label: "Sales" },
  { value: "marketing", label: "Marketing" },
  { value: "engineering", label: "Engineering" },
  { value: "product", label: "Product" },
  { value: "design", label: "Design" },
  { value: "operations", label: "Operations" },
  { value: "finance", label: "Finance" },
  { value: "human_resources", label: "People and HR" },
  { value: "information_technology", label: "IT" },
  { value: "customer_success", label: "Customer success" },
  { value: "legal", label: "Legal" },
  { value: "education", label: "Education" },
  { value: "medical", label: "Medical and health" },
  { value: "other", label: "Other" },
];

export const EMAIL_STATUSES: Option[] = [
  { value: "valid", label: "Checked" },
  { value: "risky", label: "Risky" },
  { value: "catch_all", label: "Catch-all" },
  { value: "unverified", label: "Not checked" },
  { value: "invalid", label: "Won't deliver" },
];

export type Band = { value: string; label: string; min?: number; max?: number };

/** employees_band facet values. */
export const EMPLOYEE_BANDS: Band[] = [
  { value: "1-10", label: "1 to 10", min: 1, max: 10 },
  { value: "11-50", label: "11 to 50", min: 11, max: 50 },
  { value: "51-200", label: "51 to 200", min: 51, max: 200 },
  { value: "201-500", label: "201 to 500", min: 201, max: 500 },
  { value: "501-1000", label: "501 to 1,000", min: 501, max: 1000 },
  { value: "1001-5000", label: "1,001 to 5,000", min: 1001, max: 5000 },
  { value: "5001-10000", label: "5,001 to 10,000", min: 5001, max: 10000 },
  { value: "10001+", label: "More than 10,000", min: 10001 },
];

/** revenue_band facet values (US dollars a year). */
export const REVENUE_BANDS: Band[] = [
  { value: "0-1M", label: "Under $1M", min: 0, max: 1_000_000 },
  { value: "1M-10M", label: "$1M to $10M", min: 1_000_000, max: 10_000_000 },
  { value: "10M-50M", label: "$10M to $50M", min: 10_000_000, max: 50_000_000 },
  { value: "50M-100M", label: "$50M to $100M", min: 50_000_000, max: 100_000_000 },
  { value: "100M-500M", label: "$100M to $500M", min: 100_000_000, max: 500_000_000 },
  { value: "500M-1B", label: "$500M to $1B", min: 500_000_000, max: 1_000_000_000 },
  { value: "1B+", label: "Over $1B", min: 1_000_000_000 },
];

/** Typeahead suggestions for job titles (anything typed is accepted too). */
export const COMMON_TITLES = [
  "Owner", "Founder", "Co-founder", "CEO", "Chief Executive Officer", "COO", "CFO", "CTO", "CMO", "President", "Managing Director",
  "General Manager", "Head of Marketing", "Marketing Manager", "Marketing Director", "VP Marketing", "Head of Sales", "Sales Manager",
  "Sales Director", "VP Sales", "Account Executive", "Business Development Manager", "Head of Growth", "Growth Manager",
  "Head of Operations", "Operations Manager", "Office Manager", "HR Manager", "Head of People", "Recruiter", "Product Manager",
  "Head of Product", "Engineering Manager", "Software Engineer", "IT Manager", "Finance Director", "Controller", "Accountant",
  "Customer Success Manager", "Practice Manager", "Store Manager", "Partner", "Principal",
];

export const EMAIL_CLASS_LABEL: Record<EmailClass, string> = { work: "Work", personal: "Personal", role: "Team inbox", sole_trader: "Sole trader" };
export const emailClassLabel = (v: string) => EMAIL_CLASS_LABEL[v as EmailClass] ?? humanise(v);

const SENIORITY_LABEL = new Map(SENIORITIES.map((o) => [o.value, o.label]));
const DEPARTMENT_LABEL = new Map(DEPARTMENTS.map((o) => [o.value, o.label]));
const EMAIL_STATUS_LABEL = new Map(EMAIL_STATUSES.map((o) => [o.value, o.label]));

/** "human_resources" -> "Human resources", for values the lists don't know. */
export function humanise(value: string): string {
  const s = value.replace(/[_-]+/g, " ").trim();
  return s ? s[0].toUpperCase() + s.slice(1) : value;
}

export const seniorityLabel = (v: string) => SENIORITY_LABEL.get(v) ?? humanise(v);
export const departmentLabel = (v: string) => DEPARTMENT_LABEL.get(v) ?? humanise(v);
export const emailStatusLabel = (v: string) => EMAIL_STATUS_LABEL.get(v) ?? humanise(v);

/**
 * The email status as a person reads it. "unverified" after a check means the check couldn't say (a catch-all
 * server, or one that won't answer): "Can't verify · checked 2 Dec", never "Not checked".
 */
export function emailStatusText(status: string, checkedAt?: string | null): string {
  if (status === "unverified" && checkedAt) return `Can't verify · checked ${new Date(checkedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`;
  return emailStatusLabel(status);
}

let regionNames: Intl.DisplayNames | null | undefined;
/** "US" -> "United States"; anything that isn't a two-letter code stays as it is. */
export function countryLabel(code: string): string {
  if (!/^[A-Za-z]{2}$/.test(code)) return code;
  if (regionNames === undefined) {
    try {
      regionNames = new Intl.DisplayNames(["en-GB"], { type: "region" });
    } catch {
      regionNames = null;
    }
  }
  try {
    return regionNames?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

// ---------------------------------------------------------------------------
// Normalising
// ---------------------------------------------------------------------------

export const MAX_VALUES = 50;
export const MAX_VALUE_LENGTH = 120;
export const MAX_KEYWORDS_LENGTH = 200;
export const DEFAULT_SORT: Sort = { field: "relevance", dir: "desc" };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** One value, cleaned the same way wherever it's stored (filters and saved chips), so a chip always finds its filter. */
const cleanValue = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, MAX_VALUE_LENGTH).trim();

/** Trimmed, de-duplicated (ignoring case), capped strings. */
function cleanList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of v) {
    if (typeof raw !== "string") continue;
    const s = cleanValue(raw);
    const key = s.toLowerCase();
    if (!s || seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= MAX_VALUES) break;
  }
  return out.length ? out : undefined;
}

function cleanIncEx(v: unknown): IncludeExclude | undefined {
  if (!isObj(v)) return undefined;
  const include = cleanList(v.include);
  const exclude = cleanList(v.exclude);
  if (!include && !exclude) return undefined;
  return { ...(include ? { include } : {}), ...(exclude ? { exclude } : {}) };
}

const cleanInt = (v: unknown): number | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : undefined);

function cleanRange(v: unknown): NumberRange | undefined {
  if (!isObj(v)) return undefined;
  let min = cleanInt(v.min);
  let max = cleanInt(v.max);
  if (min === undefined && max === undefined) return undefined;
  if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];
  return { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) };
}

const cleanBool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);
/** A real "YYYY-MM-DD" day, else undefined. */
const cleanDay = (v: unknown): string | undefined =>
  typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v) ? v : undefined;

/** Up to 100 exact titles (a "Title like" chip), trimmed, without repeats. */
function cleanTitleValues(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = [...new Set(v.filter((x): x is string => typeof x === "string").map((x) => x.trim().replace(/\s+/g, " ").slice(0, MAX_VALUE_LENGTH)).filter(Boolean))].slice(0, 100);
  return out.length ? out : undefined;
}

const isField = (v: unknown): v is StoredChip["f"] => typeof v === "string" && (FIELDS as readonly string[]).includes(v);

/** The smart-search record: the text and its chips, each a known field with short labels. */
function cleanSmart(v: unknown): SmartRecord | undefined {
  if (!isObj(v) || typeof v.text !== "string") return undefined;
  const chips: StoredChip[] = [];
  for (const c of Array.isArray(v.chips) ? v.chips.slice(0, 20) : []) {
    if (!isObj(c) || !isField(c.f)) continue;
    const strs = (x: unknown, n: number) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === "string").map(cleanValue).filter(Boolean).slice(0, n) : []);
    const r = cleanRange(c.r);
    chips.push({ f: c.f, v: strs(c.v, MAX_VALUES), l: strs(c.l, 8), ...(r ? { r } : {}), ...(typeof c.s === "string" && c.s ? { s: c.s.slice(0, 80) } : {}), ...(c.src === "meaning" || c.src === "model" ? { src: c.src } : {}) });
  }
  // Chips added without words (the business profile's, "From your profile") are kept with an empty text.
  if (!v.text.trim() && !chips.length) return undefined;
  return { text: v.text.trim().replace(/\s+/g, " ").slice(0, 300), chips };
}

function prune<T extends Record<string, unknown>>(o: T): T | undefined {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return Object.keys(out).length ? (out as T) : undefined;
}

/**
 * Any value (a saved search's jsonb, a URL's parsed object) as clean filters:
 * unknown keys and wrong types are dropped, empty groups disappear, and the
 * default sort is left out. Stable key order, so equal filters serialise equally.
 */
export function normaliseFilters(raw: unknown): DirectorySearchFilters {
  if (!isObj(raw)) return {};
  const keywords = typeof raw.keywords === "string" ? raw.keywords.trim().replace(/\s+/g, " ").slice(0, MAX_KEYWORDS_LENGTH) : "";
  const p = isObj(raw.person) ? raw.person : {};
  const c = isObj(raw.company) ? raw.company : {};
  const person = prune<PersonFilters>({
    titles: cleanIncEx(p.titles),
    titleValues: cleanTitleValues(p.titleValues),
    seniority: cleanList(p.seniority),
    department: cleanList(p.department),
    countries: cleanList(p.countries),
    states: cleanList(p.states),
    cities: cleanList(p.cities),
    hasEmail: cleanBool(p.hasEmail),
    hasPhone: cleanBool(p.hasPhone),
    emailStatus: cleanList(p.emailStatus),
    hasLinkedin: cleanBool(p.hasLinkedin),
    hasWorkEmail: cleanBool(p.hasWorkEmail),
    personalEmailOnly: cleanBool(p.personalEmailOnly),
    showFlagged: cleanBool(p.showFlagged),
    timeInRole: cleanTimeInRole(p.timeInRole) ?? undefined,
    near: cleanNear(p.near) ?? undefined,
    dataNewerThan: cleanDay(p.dataNewerThan),
  });
  const company = prune<CompanyFilters>({
    names: cleanIncEx(c.names),
    domains: cleanIncEx(c.domains),
    industries: cleanIncEx(c.industries),
    employees: cleanRange(c.employees),
    peopleSeen: cleanRange(c.peopleSeen),
    revenue: cleanRange(c.revenue),
    technologies: cleanList(c.technologies),
    founded: cleanRange(c.founded),
  });
  let sort: Sort | undefined;
  if (isObj(raw.sort) && (SORT_FIELDS as readonly unknown[]).includes(raw.sort.field)) {
    const dir: SortDir = raw.sort.dir === "asc" ? "asc" : "desc";
    const s = { field: raw.sort.field as SortField, dir };
    if (s.field !== DEFAULT_SORT.field || s.dir !== DEFAULT_SORT.dir) sort = s;
  }
  const smart = cleanSmart(raw.smart);
  const newIds = cleanNewIds(raw.newIds);
  return {
    ...(keywords ? { keywords } : {}),
    ...(person ? { person } : {}),
    ...(company ? { company } : {}),
    ...(sort ? { sort } : {}),
    ...(smart ? { smart } : {}),
    ...(newIds ? { newIds } : {}),
  };
}

/** [from, to) of whole ids with from < to, else undefined. */
function cleanNewIds(v: unknown): [number, number] | undefined {
  if (!Array.isArray(v) || v.length !== 2) return undefined;
  const [a, b] = v;
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) && a >= 0 && b > a ? [a, b] : undefined;
}

// ---------------------------------------------------------------------------
// URL <-> filters
// ---------------------------------------------------------------------------

type ListKey = { param: string; get: (f: DirectorySearchFilters) => string[] | undefined; set: (raw: RawFilters, v: string[]) => void };
type RawFilters = { keywords?: string; person: Record<string, unknown>; company: Record<string, unknown>; sort?: unknown; smart?: unknown; newIds?: unknown };

const incEx = (group: "person" | "company", key: string, side: "include" | "exclude") => (raw: RawFilters, v: string[]) => {
  const g = raw[group];
  g[key] = { ...(isObj(g[key]) ? g[key] : {}), [side]: v };
};

// Repeated params (?title=CEO&title=Founder), readable and order-preserving.
const LIST_KEYS: ListKey[] = [
  { param: "title", get: (f) => f.person?.titles?.include, set: incEx("person", "titles", "include") },
  { param: "title_not", get: (f) => f.person?.titles?.exclude, set: incEx("person", "titles", "exclude") },
  { param: "title_like", get: (f) => f.person?.titleValues, set: (r, v) => (r.person.titleValues = v) },
  { param: "seniority", get: (f) => f.person?.seniority, set: (r, v) => (r.person.seniority = v) },
  { param: "dept", get: (f) => f.person?.department, set: (r, v) => (r.person.department = v) },
  { param: "country", get: (f) => f.person?.countries, set: (r, v) => (r.person.countries = v) },
  { param: "state", get: (f) => f.person?.states, set: (r, v) => (r.person.states = v) },
  { param: "city", get: (f) => f.person?.cities, set: (r, v) => (r.person.cities = v) },
  { param: "email_status", get: (f) => f.person?.emailStatus, set: (r, v) => (r.person.emailStatus = v) },
  { param: "company", get: (f) => f.company?.names?.include, set: incEx("company", "names", "include") },
  { param: "company_not", get: (f) => f.company?.names?.exclude, set: incEx("company", "names", "exclude") },
  { param: "domain", get: (f) => f.company?.domains?.include, set: incEx("company", "domains", "include") },
  { param: "domain_not", get: (f) => f.company?.domains?.exclude, set: incEx("company", "domains", "exclude") },
  { param: "industry", get: (f) => f.company?.industries?.include, set: incEx("company", "industries", "include") },
  { param: "industry_not", get: (f) => f.company?.industries?.exclude, set: incEx("company", "industries", "exclude") },
  { param: "tech", get: (f) => f.company?.technologies, set: (r, v) => (r.company.technologies = v) },
];

const BOOL_KEYS = [
  { param: "has_email", key: "hasEmail" },
  { param: "has_phone", key: "hasPhone" },
  { param: "has_linkedin", key: "hasLinkedin" },
  { param: "work_email", key: "hasWorkEmail" },
  { param: "personal_email", key: "personalEmailOnly" },
] as const;

const RANGE_KEYS = [
  { param: "employees", key: "employees" },
  { param: "people_seen", key: "peopleSeen" },
  { param: "revenue", key: "revenue" },
  { param: "founded", key: "founded" },
] as const;

/** "51-200", "51-", "-200" -> a range. */
function parseRange(s: string): NumberRange | undefined {
  const m = /^(\d{0,15})-(\d{0,15})$/.exec(s.trim());
  if (!m) return undefined;
  return { ...(m[1] ? { min: Number(m[1]) } : {}), ...(m[2] ? { max: Number(m[2]) } : {}) };
}
const formatRange = (r: NumberRange) => `${r.min ?? ""}-${r.max ?? ""}`;

/** The filters in a query string (or URLSearchParams). Anything malformed is ignored. */
export function filtersFromQuery(query: string | URLSearchParams): DirectorySearchFilters {
  const sp = typeof query === "string" ? new URLSearchParams(query.startsWith("?") ? query.slice(1) : query) : query;
  const raw: RawFilters = { person: {}, company: {} };
  const q = sp.get("q");
  if (q) raw.keywords = q;
  for (const k of LIST_KEYS) {
    const v = sp.getAll(k.param);
    if (v.length) k.set(raw, v);
  }
  for (const b of BOOL_KEYS) {
    const v = sp.get(b.param);
    if (v === "1" || v === "0") raw.person[b.key] = v === "1";
  }
  for (const r of RANGE_KEYS) {
    const v = sp.get(r.param);
    const range = v ? parseRange(v) : undefined;
    if (range) raw.company[r.key] = range;
  }
  const tir = timeInRoleFromParam(sp.get("tir"));
  if (tir) raw.person.timeInRole = tir;
  const near = nearFromParam(sp.get("near"));
  if (near) raw.person.near = near;
  const fresh = sp.get("fresh");
  if (fresh) raw.person.dataNewerThan = fresh;
  const sq = sp.get("sq");
  if (sq !== null && (sq || sp.get("sc"))) {
    let chips: unknown = [];
    try {
      chips = JSON.parse(sp.get("sc") ?? "[]");
    } catch {
      chips = [];
    }
    raw.smart = { text: sq, chips };
  }
  const newRange = /^(\d{1,15})-(\d{1,15})$/.exec(sp.get("new") ?? "");
  if (newRange) raw.newIds = [Number(newRange[1]), Number(newRange[2])];
  const sort = sp.get("sort");
  if (sort) {
    const [field, dir] = sort.split(".");
    raw.sort = { field, dir };
  }
  return normaliseFilters(raw);
}

/** The query string for some filters (no leading "?"), in a stable order. */
export function filtersToQuery(filters: DirectorySearchFilters): string {
  const f = normaliseFilters(filters);
  const sp = new URLSearchParams();
  if (f.keywords) sp.set("q", f.keywords);
  for (const k of LIST_KEYS) for (const v of k.get(f) ?? []) sp.append(k.param, v);
  for (const b of BOOL_KEYS) {
    const v = f.person?.[b.key];
    if (v !== undefined) sp.set(b.param, v ? "1" : "0");
  }
  for (const r of RANGE_KEYS) {
    const v = f.company?.[r.key];
    if (v) sp.set(r.param, formatRange(v));
  }
  if (f.person?.timeInRole) sp.set("tir", timeInRoleToParam(f.person.timeInRole));
  if (f.person?.near) sp.set("near", nearToParam(f.person.near));
  if (f.person?.dataNewerThan) sp.set("fresh", f.person.dataNewerThan);
  if (f.smart) {
    sp.set("sq", f.smart.text);
    if (f.smart.chips.length) sp.set("sc", JSON.stringify(f.smart.chips));
  }
  if (f.sort) sp.set("sort", `${f.sort.field}.${f.sort.dir}`);
  if (f.newIds) sp.set("new", `${f.newIds[0]}-${f.newIds[1]}`);
  return sp.toString();
}

/** Filters plus paging as the search RPC's body. */
export function searchBody(ws: string, filters: DirectorySearchFilters, opts: { cursor?: string | null; limit?: number; facets?: readonly FacetName[] } = {}): SearchRequest {
  const f = withoutSmart(normaliseFilters(filters));
  return {
    ws,
    ...f,
    sort: f.sort ?? DEFAULT_SORT,
    facets: [...(opts.facets ?? FACETS)],
    cursor: opts.cursor ?? null,
    limit: Math.max(1, Math.min(100, opts.limit ?? 25)),
  };
}

export function addMatchingBody(ws: string, filters: DirectorySearchFilters, max: number, listId?: string | null): AddMatchingRequest {
  const { sort: _sort, ...f } = withoutSmart(normaliseFilters(filters));
  void _sort;
  return { ws, ...f, max: Math.max(1, Math.floor(max)), ...(listId ? { list_id: listId } : {}) };
}

// ---------------------------------------------------------------------------
// Sections (the filter panel's groups)
// ---------------------------------------------------------------------------

export const SECTIONS = ["titles", "seniority", "department", "role_time", "location", "distance", "company", "industry", "employees", "revenue", "technologies", "founded", "reach", "contact", "data_age"] as const;
export type SectionId = (typeof SECTIONS)[number];

export const SECTION_LABEL: Record<SectionId, string> = {
  titles: "Job titles",
  seniority: "Seniority",
  department: "Department",
  role_time: "Time in role",
  location: "Location",
  distance: "Distance",
  company: "Company",
  industry: "Industry",
  employees: "Employees",
  revenue: "Revenue",
  technologies: "Technologies",
  founded: "Founded",
  reach: "Can reach",
  contact: "Contact details",
  data_age: "Data age",
};

const n = (a?: unknown[]) => a?.length ?? 0;
const ie = (v?: IncludeExclude) => n(v?.include) + n(v?.exclude);

/** How many values each section has set. */
export function sectionCounts(f: DirectorySearchFilters): Record<SectionId, number> {
  const p = f.person ?? {};
  const c = f.company ?? {};
  return {
    titles: ie(p.titles) + (p.titleValues?.length ? 1 : 0),
    seniority: n(p.seniority),
    department: n(p.department),
    role_time: p.timeInRole ? 1 : 0,
    location: n(p.countries) + n(p.states) + n(p.cities),
    distance: p.near ? 1 : 0,
    company: ie(c.names) + ie(c.domains),
    industry: ie(c.industries),
    employees: (c.employees ? 1 : 0) + (c.peopleSeen ? 1 : 0),
    revenue: c.revenue ? 1 : 0,
    technologies: n(c.technologies),
    founded: c.founded ? 1 : 0,
    reach: [p.hasEmail, p.hasPhone, p.hasLinkedin].filter((b) => b !== undefined).length,
    contact: n(p.emailStatus) + [p.hasWorkEmail, p.personalEmailOnly, p.showFlagged].filter((b) => b !== undefined).length,
    data_age: p.dataNewerThan ? 1 : 0,
  };
}

/** Every filter value set (keywords count as one). */
export function activeFilterCount(f: DirectorySearchFilters): number {
  return Object.values(sectionCounts(f)).reduce((a, b) => a + b, 0) + (f.keywords ? 1 : 0);
}

/** The filters without one section's values. */
export function clearSection(f: DirectorySearchFilters, section: SectionId): DirectorySearchFilters {
  const person: PersonFilters = { ...f.person };
  const company: CompanyFilters = { ...f.company };
  switch (section) {
    case "titles": delete person.titles; delete person.titleValues; break;
    case "seniority": delete person.seniority; break;
    case "department": delete person.department; break;
    case "role_time": delete person.timeInRole; break;
    case "distance": delete person.near; break;
    case "location": delete person.countries; delete person.states; delete person.cities; break;
    case "company": delete company.names; delete company.domains; break;
    case "industry": delete company.industries; break;
    case "employees": delete company.employees; delete company.peopleSeen; break;
    case "revenue": delete company.revenue; break;
    case "technologies": delete company.technologies; break;
    case "founded": delete company.founded; break;
    case "reach": delete person.hasEmail; delete person.hasPhone; delete person.hasLinkedin; break;
    case "contact": delete person.emailStatus; delete person.hasWorkEmail; delete person.personalEmailOnly; delete person.showFlagged; break;
    case "data_age": delete person.dataNewerThan; break;
  }
  return normaliseFilters({ ...f, person, company });
}

/** Keeps the sort, drops every filter and the keywords. */
export const clearAll = (f: DirectorySearchFilters): DirectorySearchFilters => (f.sort ? { sort: f.sort } : {});

/** The filters as the search RPC takes them: the smart-search record is for people, not the search. */
const withoutSmart = ({ smart: _smart, ...f }: DirectorySearchFilters): DirectorySearchFilters => (void _smart, f);

// Most likely to be narrowing a search too far first: exclusions and
// contact requirements, then the small facets, then the broad ones.
const SUGGEST_ORDER: SectionId[] = ["data_age", "reach", "contact", "role_time", "distance", "technologies", "founded", "revenue", "employees", "titles", "company", "industry", "department", "seniority", "location"];

/** For "No one matches. Try removing …": the sections worth removing first. */
export function sectionsToTry(f: DirectorySearchFilters, max = 3): SectionId[] {
  const counts = sectionCounts(f);
  return SUGGEST_ORDER.filter((s) => counts[s] > 0).slice(0, max);
}

// ---------------------------------------------------------------------------
// Bands
// ---------------------------------------------------------------------------

/** The bands that lie inside a range (none when the range is unset). */
export function bandsInRange(range: NumberRange | undefined, bands: Band[]): string[] {
  if (!range) return [];
  return bands
    .filter((b) => {
      const lo = b.min ?? 0;
      if (range.min !== undefined && lo < range.min) return false;
      if (range.max === undefined) return true;
      return b.max !== undefined && b.max <= range.max;
    })
    .map((b) => b.value);
}

/** The smallest range covering the chosen bands (any bands in between are included). */
export function rangeFromBands(values: string[], bands: Band[]): NumberRange | undefined {
  const picked = bands.filter((b) => values.includes(b.value));
  if (!picked.length) return undefined;
  const mins = picked.map((b) => b.min ?? 0);
  const min = Math.min(...mins);
  const max = picked.some((b) => b.max === undefined) ? undefined : Math.max(...picked.map((b) => b.max as number));
  return { ...(min > 0 ? { min } : {}), ...(max !== undefined ? { max } : {}) };
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const whole = new Intl.NumberFormat("en-GB");
// en-US for the capital K and M (en-GB writes 1.2m).
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

export const formatNumber = (v: number) => whole.format(v);
/** 950, 12K, 1.2M. */
export const formatCompact = (v: number) => (v < 10_000 ? whole.format(v) : compact.format(v));

/** "About 1.2M people", "1,234 people", "1 person". */
export function formatTotal(total: number, estimate: boolean): string {
  const noun = total === 1 ? "person" : "people";
  return estimate ? `About ${formatCompact(total)} ${noun}` : `${formatNumber(total)} ${noun}`;
}

/**
 * How many of the matches are new to the workspace and how many it already has as leads, so nobody pays twice:
 * "1,166 new · 34 already in your leads", "All 12 are new", "All already in your leads". Null when unknown.
 */
export function formatNewHeld(total: number, held: number | null | undefined, estimate: boolean): string | null {
  if (typeof held !== "number" || !(total > 0)) return null;
  const h = Math.max(0, Math.min(held, total));
  const fresh = total - h;
  const n = (v: number) => (estimate ? formatCompact(v) : formatNumber(v));
  if (h === 0) return estimate ? "None in your leads yet" : total === 1 ? "New to your leads" : `All ${formatNumber(total)} are new`;
  if (fresh === 0 && !estimate) return "All already in your leads";
  return `${estimate ? "About " : ""}${n(fresh)} new · ${n(h)} already in your leads`;
}

export function formatRevenue(v: number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return `$${v < 1000 ? whole.format(v) : compact.format(v)}`;
}

export function formatEmployees(v: number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return `${formatCompact(v)} ${v === 1 ? "employee" : "employees"}`;
}

/**
 * A company's size as shown: its employees when a file or its website gave
 * them, else the people the Directory has there, labelled as such ("at least
 * 34 people seen") so it never reads as a headcount.
 */
export function formatCompanySize(co: { employees: number | null; people_seen?: number | null }): string | null {
  if (co.employees !== null && co.employees !== undefined) return formatEmployees(co.employees);
  const n = co.people_seen ?? 0;
  if (n <= 0) return null;
  return `At least ${formatCompact(n)} ${n === 1 ? "person" : "people"} seen`;
}

export function placeOf(p: { city?: string | null; state?: string | null; country?: string | null }): string {
  return [p.city, p.state, p.country ? countryLabel(p.country) : null].filter(Boolean).join(", ");
}

/**
 * The contact details to show. The Mac engine sends the full email, phone and
 * LinkedIn link for everyone; the hosted web app's search may send only the
 * masked email, so fall back to it (and to "on file" for a phone).
 */
export function contactOf(p: Pick<DirectoryPerson, "email" | "email_masked" | "has_email" | "phone" | "phone_display" | "has_phone" | "linkedin_url">): {
  email: string | null;
  emailMasked: string | null;
  phone: { tel: string; text: string } | null;
  phoneOnFile: boolean;
  linkedin: { url: string; text: string } | null;
} {
  const email = p.email?.trim() ? p.email.trim() : null;
  const phone = p.phone?.trim() ? p.phone.trim() : null;
  const url = p.linkedin_url?.trim() ? p.linkedin_url.trim() : null;
  return {
    email,
    emailMasked: email ? null : p.has_email ? (p.email_masked ?? null) : null,
    phone: phone ? { tel: phone.replace(/[^\d+]/g, "") || phone, text: p.phone_display?.trim() || phone } : null,
    phoneOnFile: !phone && p.has_phone,
    linkedin: url ? { url, text: url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "") } : null,
  };
}

/** "Added 3 people to your leads. 1 was already there." */
export function describeAddResult(r: Pick<AddToLeadsResult, "added" | "already" | "skipped" | "limited">): string {
  const parts = [
    r.added ? `Added ${formatNumber(r.added)} ${r.added === 1 ? "person" : "people"} to your leads.` : "",
    r.already ? `${formatNumber(r.already)} ${r.already === 1 ? "was" : "were"} already there.` : "",
    r.limited ? `${formatNumber(r.limited)} not added: your workspace has reached this month's Directory limit.` : "",
    r.skipped ? `${formatNumber(r.skipped)} can't be added any more.` : "",
  ].filter(Boolean);
  return parts.join(" ") || "Nothing to add.";
}

/** The steps the add-matching job reports (the worker should use these words). */
export const ADD_MATCHING_STAGES = ["Finding everyone who matches", "Adding people to your leads", "Adding their companies to your list"] as const;

/** The most "Add all matching" adds in one go. */
export const ADD_MATCHING_LIMIT = 50_000;

/** The existing add-to-leads RPC takes this many people per call. */
export const ADD_BATCH = 100;

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export class DirectoryError extends Error {}

const READABLE = new Set(["42501", "P0001", "P0002", "22023", "23505"]);

function fail(error: { code?: string; message?: string } | null | undefined, fallback: string): never {
  if (error?.code === "23505") throw new DirectoryError("A saved search with that name already exists.");
  throw new DirectoryError(error?.code && READABLE.has(error.code) && error.message ? error.message : fallback);
}

export type AddSelectedResult = { message: string; added: number[]; result: AddToLeadsResult };
export type AddToListResult = AddSelectedResult & { listAdded: number };

export interface DirectoryClient {
  search(req: SearchRequest, signal?: AbortSignal): Promise<SearchResponse>;
  /** Just the page of people (no counts): what the screen shows first. */
  searchPage(req: SearchRequest, signal?: AbortSignal): Promise<PageResponse>;
  /** Just the counts: the total, how many are already leads, and the facets asked for. */
  searchCounts(req: SearchRequest, signal?: AbortSignal): Promise<CountsResponse>;
  /** Up to ADD_BATCH people through the existing directory_add_to_leads. */
  addToLeads(ws: string, ids: number[]): Promise<AddSelectedResult>;
  /** Adds them to the leads, then their companies to a hand-picked list. */
  addToList(ws: string, ids: number[], list: LeadList): Promise<AddToListResult>;
  addMatching(req: AddMatchingRequest): Promise<{ job_request_id: string }>;
  listSaved(ws: string): Promise<SavedSearch[]>;
  createSaved(ws: string, name: string, filters: DirectorySearchFilters): Promise<SavedSearch>;
  renameSaved(id: string, name: string): Promise<SavedSearch>;
  deleteSaved(id: string): Promise<void>;
  /** Turns a saved search's alert on or off (owners and editors). */
  setSavedAlert?(id: string, on: boolean): Promise<SavedSearch>;
  /** What each saved search's alert last found on this Mac (the Mac app). */
  savedAlerts?(ws: string): Promise<Record<string, SavedAlert>>;
  /** Accept (saved to the record) or Reject a Possible LinkedIn. */
  decideLinkedIn(ws: string, id: number, url: string, decision: "accept" | "reject"): Promise<{ linkedin_url: string | null }>;
  /** Reads the company's home page for its name (quiet: reuse a recent read). Editors only. */
  findCompanyName?(ws: string, domain: string, quiet?: boolean): Promise<CompanyNameResult>;
}

const SAVED_COLUMNS = "id, workspace_id, name, filters, alert, created_by, created_at, updated_at";

const asSaved = (row: unknown): SavedSearch => {
  const r = row as SavedSearch;
  return { ...r, filters: normaliseFilters(r.filters) };
};

function toAddResult(data: unknown): AddSelectedResult {
  const r = (data ?? {}) as Partial<AddToLeadsResult>;
  const result: AddToLeadsResult = { added: Number(r.added ?? 0), already: Number(r.already ?? 0), skipped: Number(r.skipped ?? 0), limited: Number(r.limited ?? 0), people: Array.isArray(r.people) ? r.people : [] };
  const added = result.people.filter((p) => p.contact_id).map((p) => Number(p.person_id));
  return { message: describeAddResult(result), added, result };
}

export const cleanName = (s: string) => s.trim().replace(/\s+/g, " ").slice(0, 80);

/** The filters a saved search keeps: never the "new since the alert" range, which is this Mac's own. */
export function savable(filters: DirectorySearchFilters): DirectorySearchFilters {
  const { newIds: _n, ...rest } = normaliseFilters(filters);
  void _n;
  return rest;
}

/** The real client: the app's Supabase client against the Mac app's local server. */
export function createDirectoryClient(supabase: SupabaseClient): DirectoryClient {
  const call = async (req: SearchRequest, signal?: AbortSignal) => {
    let c = supabase.rpc("climbos_directory_search", req);
    if (signal) c = c.abortSignal(signal);
    const { data, error } = await c;
    if (error) fail(error, "The Directory search didn't work. Try again.");
    return (data ?? {}) as Partial<SearchResponse>;
  };
  const pageOf = (r: Partial<SearchResponse>): PageResponse => ({ people: Array.isArray(r.people) ? r.people : [], nextCursor: r.nextCursor ?? null, tookMs: Number(r.tookMs ?? 0) });
  const countsOf = (r: Partial<SearchResponse>): CountsResponse => ({
    total: Number(r.total ?? 0),
    totalIsEstimate: Boolean(r.totalIsEstimate),
    totalSampled: Boolean(r.totalSampled),
    facetsAreEstimates: Boolean(r.facetsAreEstimates),
    held: typeof r.held === "number" ? r.held : null,
    facets: (r.facets ?? {}) as Facets,
    tookMs: Number(r.tookMs ?? 0),
  });
  const client: DirectoryClient = {
    async search(req, signal) {
      const r = await call(req, signal);
      return { ...countsOf(r), ...pageOf(r) };
    },
    async searchPage(req, signal) {
      return pageOf(await call({ ...req, parts: "page" }, signal));
    },
    async searchCounts(req, signal) {
      return countsOf(await call({ ...req, parts: "counts" }, signal));
    },
    async addToLeads(ws, ids) {
      const { data, error } = await supabase.rpc("directory_add_to_leads", { ws, people: ids.slice(0, ADD_BATCH) });
      if (error) fail(error, "We couldn't add them. Try again.");
      return toAddResult(data);
    },
    async addToList(ws, ids, list) {
      const res = await client.addToLeads(ws, ids);
      const contactIds = res.result.people.map((p) => p.contact_id).filter((c): c is string => !!c);
      if (!contactIds.length) return { ...res, listAdded: 0 };
      const { data: rows, error: readError } = await supabase.from("contacts").select("company_id").in("id", contactIds);
      if (readError) fail(readError, "They're in your leads, but we couldn't add them to the list. Try again.");
      const companies = [...new Set(((rows ?? []) as { company_id: string | null }[]).map((r) => r.company_id).filter((c): c is string => !!c))];
      if (!companies.length) return { ...res, listAdded: 0 };
      const { data, error } = await supabase.rpc("add_companies_to_list", { ws, list_name: list.name, ids: companies });
      if (error) fail(error, "They're in your leads, but we couldn't add them to the list. Try again.");
      const row = ((data ?? []) as { added: number }[])[0];
      return { ...res, listAdded: Number(row?.added ?? 0) };
    },
    async decideLinkedIn(ws, id, url, decision) {
      const { data, error } = await supabase.rpc("climbos_directory_linkedin_decide", { ws, id, url, decision });
      if (error) fail(error, "We couldn't save that. Try again.");
      return { linkedin_url: ((data ?? {}) as { linkedin_url?: string | null }).linkedin_url ?? null };
    },
    async findCompanyName(ws, domain, quiet = false) {
      const { data, error } = await supabase.rpc("climbos_directory_company_name", { ws, domain, quiet });
      if (error) fail(error, "We couldn't read the company's website. Try again.");
      return data as CompanyNameResult;
    },
    async addMatching(req) {
      const { data, error } = await supabase.rpc("climbos_directory_add_matching", req);
      if (error) fail(error, "We couldn't start adding them. Try again.");
      const id = (data as { job_request_id?: string } | null)?.job_request_id;
      if (!id) throw new DirectoryError("We couldn't start adding them. Try again.");
      return { job_request_id: id };
    },
    async listSaved(ws) {
      const { data, error } = await supabase.from("directory_saved_searches").select(SAVED_COLUMNS).eq("workspace_id", ws).order("name").limit(200);
      if (error) fail(error, "We couldn't load your saved searches.");
      return (data ?? []).map(asSaved);
    },
    async createSaved(ws, name, filters) {
      const { data, error } = await supabase
        .from("directory_saved_searches")
        .insert({ workspace_id: ws, name: cleanName(name), filters: savable(filters) })
        .select(SAVED_COLUMNS)
        .single();
      if (error) fail(error, "We couldn't save the search. Try again.");
      return asSaved(data);
    },
    async renameSaved(id, name) {
      const { data, error } = await supabase
        .from("directory_saved_searches")
        .update({ name: cleanName(name), updated_at: new Date().toISOString() })
        .eq("id", id)
        .select(SAVED_COLUMNS)
        .single();
      if (error) fail(error, "We couldn't rename the search. Try again.");
      return asSaved(data);
    },
    async deleteSaved(id) {
      const { error } = await supabase.from("directory_saved_searches").delete().eq("id", id);
      if (error) fail(error, "We couldn't delete the search. Try again.");
    },
    async setSavedAlert(id, on) {
      const { data, error } = await supabase.from("directory_saved_searches").update({ alert: on }).eq("id", id).select(SAVED_COLUMNS).single();
      if (error) fail(error, on ? "We couldn't turn the alert on. Try again." : "We couldn't turn the alert off. Try again.");
      return asSaved(data);
    },
    async savedAlerts(ws) {
      const { data, error } = await supabase.rpc("climbos_directory_saved_alerts", { ws });
      if (error) fail(error, "We couldn't load the alerts.");
      return (data ?? {}) as Record<string, SavedAlert>;
    },
  };
  return client;
}
