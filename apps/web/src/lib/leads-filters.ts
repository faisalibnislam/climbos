// The Companies and People filters, read from the address the same way by the
// pages, the bulk actions ("select all matching") and the list counts, so
// they always agree on which rows a filter means. The SQL side is
// companies_matching() in supabase/migrations/20261201020000_leads_area.sql.

import { nearFromParam, nearLabel, timeInRoleFromParam, timeInRoleLabel } from "@climbos/leads/directory-fields";
import { isTechGap } from "@climbos/leads/intel";
import { INTENT_FILTERS, intentRange, isIntentFilter, isSignalKind } from "@/lib/intent";
import { isLeadStatus, marksFilter } from "@/lib/lead-marks";
import { LEAD_FACT_KEYS, LEAD_FACT_LABEL, leadFactsFilter, tidyLeadFact, validLeadFact, type LeadFactKey } from "@/lib/lead-facts-filter";

export const COMPANY_FILTER_KEYS = ["q", "category", "city", "min_score", "has_email", "enriched", "intent", "signal", "topic", "tech_any", "tech_all", "tech_none", "tech_missing", "tech_outdated", "contacted", "owner", "status", "tags", "tag_mode", ...LEAD_FACT_KEYS] as const;
export type CompanyFilterKey = (typeof COMPANY_FILTER_KEYS)[number];
export type CompanyFilters = Partial<Record<CompanyFilterKey, string>>;

export const COMPANY_SORTS = ["score", "intent", "priority", "new", "name", "contacted"] as const;
export type CompanySort = (typeof COMPANY_SORTS)[number];
export const PEOPLE_SORTS = ["new", "intent", "name", "company", "contacted"] as const;
export type PeopleSort = (typeof PEOPLE_SORTS)[number];

/** Sort direction. Names and companies read A to Z by default; scores, dates and intent highest or newest first. */
export type SortDir = "asc" | "desc";
export const defaultDir = (sort: string): SortDir => (sort === "name" || sort === "company" ? "asc" : "desc");

/** `?dir=` when it differs from the sort's default (the address keeps only what changes the view). */
export function readSortDir(sp: SearchParams | URLSearchParams, sort: string): SortDir {
  const d = param(sp, "dir");
  return d === "asc" || d === "desc" ? d : defaultDir(sort);
}

/** The address changes for sorting by `sort` in `dir` (defaults stay out of the address). */
export function sortChanges(sort: string, dir: SortDir, fallback: string): Record<string, string | null> {
  return { sort: sort === fallback ? null : sort, dir: dir === defaultDir(sort) ? null : dir, page: null, after: null };
}

/** Last contacted: the filter's choices (contacted_matches() in 20261226400000_lists_and_tables.sql). */
export const CONTACTED = ["7d", "30d", "90d", "over30d", "over90d", "never"] as const;
export type Contacted = (typeof CONTACTED)[number];
export const CONTACTED_LABEL: Record<Contacted, string> = {
  "7d": "In the last 7 days",
  "30d": "In the last 30 days",
  "90d": "In the last 90 days",
  over30d: "Not in the last 30 days",
  over90d: "Not in the last 90 days",
  never: "Never",
};
export const isContacted = (v: unknown): v is Contacted => typeof v === "string" && (CONTACTED as readonly string[]).includes(v);

/** Rows per page on Companies and People. */
export const PAGE_SIZE = 100;

export type SearchParams = Record<string, string | string[] | undefined>;

/** One value of a search param, trimmed and capped. */
export const param = (sp: SearchParams | URLSearchParams, k: string, max = 100): string => {
  const v = sp instanceof URLSearchParams ? sp.get(k) : sp[k];
  return ((Array.isArray(v) ? v[0] : v) ?? "").trim().slice(0, max);
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);

/** The technology filters' values are comma-separated lists (companies_matching() reads them the same way). */
export const TECH_LIST_KEYS = ["tech_any", "tech_all", "tech_none", "tech_missing"] as const;
const TECH_LIST_MAX = 1_000;
/** How long a filter value may be: the technology lists are longer. */
const maxLength = (k: CompanyFilterKey) => ((TECH_LIST_KEYS as readonly string[]).includes(k) || k === "tags" ? TECH_LIST_MAX : 100);

/** A comma-separated list, trimmed, without repeats (case-insensitive), at most 20. */
export function techList(v: string | undefined | null): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of (v ?? "").split(",")) {
    const t = raw.trim().slice(0, 120);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
    if (out.length >= 20) break;
  }
  return out;
}

/** A value is kept only when it means something, so stray params don't count as filters. */
function valid(k: CompanyFilterKey, v: string): boolean {
  switch (k) {
    case "tech_any":
    case "tech_all":
    case "tech_none":
      return techList(v).length > 0;
    case "tech_missing":
      return techList(v).length > 0 && techList(v).every(isTechGap);
    case "tech_outdated":
      return v === "any" || v === "eol";
    case "contacted":
      return isContacted(v);
    case "min_score":
      return /^\d{1,3}$/.test(v) && Number(v) <= 100;
    case "has_email":
      return v === "any" || v === "verified";
    case "enriched":
      return v === "yes" || v === "no";
    case "intent":
      return isIntentFilter(v);
    case "signal":
      return isSignalKind(v);
    case "topic":
      // A topic group's id, or "none" for companies in no group (stage 2c item 12).
      return v === "none" || UUID.test(v);
    // Owner, lead status and tags (lib/lead-marks.ts).
    case "owner":
      return v === "me" || v === "none" || UUID.test(v);
    case "status":
      return v.split(",").every(isLeadStatus);
    case "tags":
      return v.split(",").every((x) => UUID.test(x));
    case "tag_mode":
      return v === "all";
    // Country, industry, size, revenue and email status (gap G5, lib/lead-facts-filter.ts).
    case "country":
    case "industry":
    case "size":
    case "revenue":
    case "email_status":
      return validLeadFact(k, v);
    default:
      return v.length > 0;
  }
}

const isLeadFactKey = (k: string): k is LeadFactKey => (LEAD_FACT_KEYS as readonly string[]).includes(k);

export type SavedList = { id: string; name: string; kind: string; filters: unknown };

/**
 * The filters in force: the address first, then a saved filter list's own
 * filters for anything the address doesn't set.
 */
export function readCompanyFilters(sp: SearchParams | URLSearchParams, list: SavedList | null = null): CompanyFilters {
  const saved = list?.kind === "filter" && list.filters && typeof list.filters === "object" ? (list.filters as Record<string, unknown>) : {};
  const out: CompanyFilters = {};
  for (const k of COMPANY_FILTER_KEYS) {
    const v = param(sp, k, maxLength(k)) || (typeof saved[k] === "string" ? String(saved[k]).trim().slice(0, maxLength(k)) : "");
    // Lists are stored tidied (trimmed, no repeats), so a saved search and the address agree.
    if (v && valid(k, v)) out[k] = (TECH_LIST_KEYS as readonly string[]).includes(k) ? techList(v).join(",") : isLeadFactKey(k) ? tidyLeadFact(k, v) : v;
  }
  return out;
}

export function readCompanySort(sp: SearchParams | URLSearchParams): CompanySort {
  const s = param(sp, "sort");
  return (COMPANY_SORTS as readonly string[]).includes(s) ? (s as CompanySort) : "score";
}

export function readPeopleSort(sp: SearchParams | URLSearchParams): PeopleSort {
  const s = param(sp, "sort");
  return (PEOPLE_SORTS as readonly string[]).includes(s) ? (s as PeopleSort) : "new";
}

/** The furthest page (the database pages up to an offset of 10,000,000). */
const MAX_PAGE = 100_000;

/** `?page=` (from 1). */
export function pageOf(sp: SearchParams | URLSearchParams): number {
  const n = Number(param(sp, "page", 7));
  return Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_PAGE) : 1;
}

/** First, Previous and Next for a page of `total` rows, and "Page 2 of 14" (null when everything fits on one page). */
export function pageLinks(base: string, sp: SearchParams, page: number, total: number, size = PAGE_SIZE): { first: string | null; prev: string | null; next: string | null; label: string } | null {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages <= 1 && page <= 1) return null;
  const at = (p: number) => withParams(base, sp, { after: null, page: p <= 1 ? null : String(p) });
  return {
    first: page > 2 ? at(1) : null,
    prev: page > 1 ? at(page - 1) : null,
    next: page < pages && page < MAX_PAGE ? at(page + 1) : null,
    label: `Page ${page.toLocaleString("en-GB")} of ${pages.toLocaleString("en-GB")}`,
  };
}

/**
 * The filter as company_search() and friends take it: the address's filters
 * (intent tiers as score ranges), plus the list in the address. The database
 * applies a saved list itself (a hand-picked list's members, or a saved
 * filter's own filters under these), so the page needn't read the list first.
 */
/** `?list=removed`: the companies removed from Companies, to see and restore (20261226100000_company_remove.sql). */
export const REMOVED_VIEW = "removed";

export function sqlFilter(sp: SearchParams | URLSearchParams): Record<string, unknown> {
  const filters = readCompanyFilters(sp);
  const f: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(filters)) if (k !== "intent") f[k] = v;
  if (filters.intent && isIntentFilter(filters.intent)) {
    const [lo, hi] = intentRange(filters.intent);
    f.intent_lo = lo;
    f.intent_hi = hi;
  }
  const list = param(sp, "list");
  if (isUuid(list)) {
    f.saved_list = list;
    f.intent_ranges = intentRanges();
  }
  // The "Removed" view: only companies removed from Companies (every other view leaves them out).
  if (list === REMOVED_VIEW) f.removed = "only";
  return f;
}

/** Every intent tier's score range, for lead_list_counts() to read saved filters with. */
export function intentRanges(): Record<string, [number, number]> {
  return Object.fromEntries(INTENT_FILTERS.map((t) => [t, intentRange(t)]));
}

export type Cursor = { k1: string; k2?: string; at: string; id: string };

/** The "Next page" cursor after a row: its sort keys, created_at and id. */
export function encodeCursor(row: { k1: number | string; k2?: number | string | null; created_at: string; id: string }): string {
  const parts = [String(row.k1), row.k2 === undefined || row.k2 === null ? "" : String(row.k2), row.created_at, row.id];
  return toBase64Url(parts.join("|"));
}

// Web-standard base64url (no padding), so the cursor works in the server and in the desktop window alike.
function toBase64Url(text: string): string {
  let bin = "";
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(raw: string): string {
  const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
}

/** The cursor from ?after=, or null when it's missing or not one of ours. */
export function decodeCursor(raw: string): Cursor | null {
  if (!raw || raw.length > 200) return null;
  let text: string;
  try {
    text = fromBase64Url(raw);
  } catch {
    return null;
  }
  const [k1, k2, at, id] = text.split("|");
  if (!k1 || !/^-?\d{1,4}(\.\d+)?$/.test(k1) || (k2 && !/^-?\d{1,4}(\.\d+)?$/.test(k2)) || !at || Number.isNaN(Date.parse(at)) || !isUuid(id)) return null;
  return { k1, ...(k2 ? { k2 } : {}), at, id };
}

/** The cursor as the SQL functions take it. */
export const sqlCursor = (c: Cursor | null) => (c ? { k1: c.k1, k2: c.k2 ?? "0", at: c.at, id: c.id } : null);

/** The address with some params changed (null or "" removes one). Paging starts over unless `after` is set. */
export function withParams(base: string, sp: SearchParams | URLSearchParams, changes: Record<string, string | null | undefined>): string {
  const next = new URLSearchParams();
  const entries = sp instanceof URLSearchParams ? [...sp.entries()] : Object.entries(sp).flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x] as const) : v === undefined ? [] : [[k, v] as const]));
  for (const [k, v] of entries) if (k !== "after" && !(k in changes) && v) next.append(k, v);
  for (const [k, v] of Object.entries(changes)) if (v) next.set(k, v);
  const qs = next.toString();
  return qs ? `${base}?${qs}` : base;
}

export const FILTER_LABEL: Record<CompanyFilterKey, string> = {
  q: "Search",
  category: "Category",
  city: "City",
  min_score: "Score",
  has_email: "Email",
  enriched: "Enriched",
  intent: "Intent",
  signal: "Signal",
  topic: "Topic",
  tech_any: "Uses any of",
  tech_all: "Uses all of",
  tech_none: "Doesn't use",
  tech_missing: "Missing on their site",
  tech_outdated: "Versions",
  contacted: "Last contacted",
  owner: "Owner",
  status: "Lead status",
  tags: "Tags",
  tag_mode: "Tags",
  ...LEAD_FACT_LABEL,
};

/** Leads › People's smart-search filters in the address (role, roles, seniority, has_email), as contact_search's `f`. */
export function peopleFilter(sp: SearchParams | URLSearchParams): { f: Record<string, unknown>; tags: { key: string; label: string }[] } {
  const f: Record<string, unknown> = {};
  const tags: { key: string; label: string }[] = [];
  const list = (k: string, sep: string, max: number) =>
    param(sp, k, 4_000)
      .split(sep)
      .map((x) => x.trim())
      .filter((x) => x && x.length <= 120)
      .slice(0, max);
  const roles = list("roles", "|", 100);
  if (roles.length) {
    f.roles = roles;
    tags.push({ key: "roles", label: `Title like: ${roles.slice(0, 2).join(", ")}${roles.length > 2 ? ` and ${roles.length - 2} more` : ""}` });
  }
  const any = list("role", ",", 20);
  if (any.length) {
    f.role_any = any;
    tags.push({ key: "role", label: `Title: ${any.join(", ")}` });
  }
  const seniority = list("seniority", ",", 4).filter((s) => ["owner", "director", "manager", "staff"].includes(s));
  if (seniority.length) {
    f.seniority = seniority;
    tags.push({ key: "seniority", label: `Seniority: ${seniority.join(", ")}` });
  }
  const email = param(sp, "has_email");
  if (email === "any" || email === "verified") {
    f.has_email = email;
    tags.push({ key: "has_email", label: email === "verified" ? "Verified email" : "Has email" });
  }
  // Time in role ("tir": a preset or "from..to") and distance ("near"), as Find writes them (directory-fields).
  const tir = timeInRoleFromParam(param(sp, "tir", 40) || null);
  if (tir) {
    f.time_in_role = tir;
    tags.push({ key: "tir", label: `Time in role: ${timeInRoleLabel(tir)}` });
  }
  const near = nearFromParam(param(sp, "near", 200) || null);
  if (near) {
    f.near = { lat: near.lat, lng: near.lng, km: near.km };
    tags.push({ key: "near", label: nearLabel(near) });
  }
  const contacted = param(sp, "contacted");
  if (isContacted(contacted)) {
    f.contacted = contacted;
    tags.push({ key: "contacted", label: `Last contacted: ${CONTACTED_LABEL[contacted].toLowerCase()}` });
  }
  // A people list in the address (?list=): the list switcher shows it, so it isn't a tag.
  const listId = param(sp, "list");
  if (isUuid(listId)) f.saved_list = listId;
  // Country, industry, size, revenue and email status (gap G5).
  const facts = leadFactsFilter(sp);
  Object.assign(f, facts.f);
  tags.push(...facts.chips);
  // Owner, lead status and tags (lib/lead-marks.ts): the page words their chips (it knows the names).
  Object.assign(f, marksFilter(sp));
  return { f, tags };
}
