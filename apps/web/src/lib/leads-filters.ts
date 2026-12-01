// The Companies and People filters, read from the address the same way by the
// pages, the bulk actions ("select all matching") and the list counts, so
// they always agree on which rows a filter means. The SQL side is
// companies_matching() in supabase/migrations/20261201020000_leads_area.sql.

import { INTENT_FILTERS, intentRange, isIntentFilter, isSignalKind } from "@/lib/intent";

export const COMPANY_FILTER_KEYS = ["q", "category", "city", "min_score", "has_email", "enriched", "intent", "signal", "topic"] as const;
export type CompanyFilterKey = (typeof COMPANY_FILTER_KEYS)[number];
export type CompanyFilters = Partial<Record<CompanyFilterKey, string>>;

export const COMPANY_SORTS = ["score", "intent", "priority", "new"] as const;
export type CompanySort = (typeof COMPANY_SORTS)[number];
export const PEOPLE_SORTS = ["new", "intent"] as const;
export type PeopleSort = (typeof PEOPLE_SORTS)[number];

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

/** A value is kept only when it means something, so stray params don't count as filters. */
function valid(k: CompanyFilterKey, v: string): boolean {
  switch (k) {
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
    default:
      return v.length > 0;
  }
}

export type SavedList = { id: string; name: string; kind: string; filters: unknown };

/**
 * The filters in force: the address first, then a saved filter list's own
 * filters for anything the address doesn't set.
 */
export function readCompanyFilters(sp: SearchParams | URLSearchParams, list: SavedList | null = null): CompanyFilters {
  const saved = list?.kind === "filter" && list.filters && typeof list.filters === "object" ? (list.filters as Record<string, unknown>) : {};
  const out: CompanyFilters = {};
  for (const k of COMPANY_FILTER_KEYS) {
    const v = param(sp, k) || (typeof saved[k] === "string" ? String(saved[k]).trim().slice(0, 100) : "");
    if (v && valid(k, v)) out[k] = v;
  }
  return out;
}

export function readCompanySort(sp: SearchParams | URLSearchParams): CompanySort {
  const s = param(sp, "sort");
  return (COMPANY_SORTS as readonly string[]).includes(s) ? (s as CompanySort) : "score";
}

/**
 * The filter as company_search() and friends take it: the address's filters
 * (intent tiers as score ranges), plus the list in the address. The database
 * applies a saved list itself (a hand-picked list's members, or a saved
 * filter's own filters under these), so the page needn't read the list first.
 */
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
};
