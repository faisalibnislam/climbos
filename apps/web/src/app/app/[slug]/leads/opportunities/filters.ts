// Leads › Opportunities filters, read from the address the same way by the
// list, the CSV export (route.ts) and its desktop twin, so they always agree.
// The SQL side is public.opportunity_search() in
// supabase/migrations/20261202100000_intelligence.sql. Safe in the browser.

import { OPPORTUNITY_STATUSES } from "@climbos/leads/intel";
import { param, type SearchParams } from "@/lib/leads-filters";

export const OPP_FILTER_KEYS = ["q", "status", "offer", "assignee", "min_score", "explained", "company"] as const;
export type OppFilterKey = (typeof OPP_FILTER_KEYS)[number];
export type OppFilters = Partial<Record<OppFilterKey, string>>;

export const OPP_SORTS = ["score", "newest", "updated"] as const;
export type OppSort = (typeof OPP_SORTS)[number];
export const OPP_SORT_LABEL: Record<OppSort, string> = { score: "Highest score", newest: "Newest", updated: "Recently updated" };

/** Rows per page on the list. */
export const OPP_PAGE_SIZE = 50;
/** Most rows one export takes. */
export const OPP_EXPORT_MAX = 5000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const STATUS_FILTERS = ["open", "all", ...OPPORTUNITY_STATUSES] as const;

function valid(k: OppFilterKey, v: string): boolean {
  switch (k) {
    case "status":
      return (STATUS_FILTERS as readonly string[]).includes(v);
    case "offer":
    case "company":
      return UUID.test(v);
    case "assignee":
      return v === "me" || v === "none" || UUID.test(v);
    case "min_score":
      return /^\d{1,3}$/.test(v) && Number(v) <= 100;
    case "explained":
      return v === "yes" || v === "no";
    default:
      return v.length > 0;
  }
}

/** The filters in the address that mean something (stray params don't count). */
export function readOppFilters(sp: SearchParams | URLSearchParams): OppFilters {
  const out: OppFilters = {};
  for (const k of OPP_FILTER_KEYS) {
    const v = param(sp, k);
    if (v && valid(k, v)) out[k] = v;
  }
  return out;
}

export function readOppSort(sp: SearchParams | URLSearchParams): OppSort {
  const s = param(sp, "sort");
  return (OPP_SORTS as readonly string[]).includes(s) ? (s as OppSort) : "score";
}

/** The 1-based page in the address. */
export function readPage(sp: SearchParams | URLSearchParams): number {
  const p = Number(param(sp, "page", 6));
  return Number.isInteger(p) && p >= 1 && p <= 200 ? p : 1;
}

/** The filter as opportunity_search() takes it (status "open" when none is chosen). */
export function oppSqlFilter(f: OppFilters): Record<string, string> {
  return { ...f, status: f.status ?? "open" };
}

export type OppRow = {
  id: string;
  company_id: string;
  company_name: string;
  offer_id: string | null;
  offer_name: string | null;
  contact_id: string | null;
  contact_name: string | null;
  contact_role: string | null;
  problem: string;
  score: number | null;
  confidence: number | null;
  status: string;
  assignee: string | null;
  generated_by: string;
  evidence_count: number;
  first_detected_at: string;
  last_updated_at: string;
  explained_at: string | null;
  total: number;
};

export const GENERATED_LABEL: Record<string, string> = { rules: "Found by rules", local: "Suggested by the Mac's model", ai: "Explained by AI" };
