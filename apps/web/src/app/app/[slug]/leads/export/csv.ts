// The Leads CSV export (companies or people), shared by the Next.js route
// (route.ts) and the desktop app, which builds the file in the window
// (route.desktop.ts). It follows the page: the ticked rows, or what the page's
// filters, list or search show (companies_export / people_export, migration
// 20261226510100). Anything on the do-not-contact list (by address or whole
// domain) is left out, and every person's consent and its source are included
// so the file can't be mistaken for an opt-in list.

import { toCsv } from "@climbos/leads/csv";
import type { SupabaseClient } from "@supabase/supabase-js";
import { peopleFilter, sqlFilter } from "@/lib/leads-filters";
import { selectAll } from "@/lib/supabase/paginate";
import { LEAD_STATUS_LABEL, isLeadStatus, memberName } from "@/lib/lead-marks";

// The API returns at most 1,000 rows a request, so rows are read page by page up to these caps.
const MAX_ROWS = 50_000;
const MAX_SUPPRESSIONS = 500_000;
/** Ticked ids sent in one request. */
const ID_CHUNK = 1000;

export type LeadsExportKind = "companies" | "people";

/**
 * Which rows: `ids` (ticked), `filters` (the page's search params: the Companies filters and list for companies,
 * the People search and filters for people), or for people, those at `companyIds` / at the companies
 * `companyFilters` match (Companies › Export people). Nothing: every company or person ("All companies").
 */
export type LeadsExportScope = { ids?: string[]; filters?: string; companyIds?: string[]; companyFilters?: string };

/** Rows read so far, for the progress bar. */
export type ExportProgress = (rows: number) => void;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const cleanIds = (ids: string[] | undefined) => (ids ? [...new Set(ids.filter((v) => UUID.test(v)))].slice(0, MAX_ROWS) : undefined);
const chunks = <T,>(xs: T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

type Page<T> = PromiseLike<{ data: T[] | null; error: { message: string } | null }>;
type Ordered<T> = { order: (c: string, o?: object) => Ordered<T>; range: (a: number, b: number) => Page<T> };

/** Every row the rpc returns, page by page; with ids, one request per chunk of ids. */
async function readRows<T>(call: (ids: string[] | null) => Ordered<T>, ids: string[] | undefined, orderBy: string, progress?: ExportProgress): Promise<T[]> {
  const out: T[] = [];
  const add = (rows: T[]) => {
    out.push(...rows);
    progress?.(out.length);
  };
  const page = (part: string[] | null) => (from: number, to: number) => call(part).order(orderBy, { ascending: false, nullsFirst: false }).order("id").range(from, to);
  if (ids) {
    for (const part of chunks(ids, ID_CHUNK)) {
      add(await selectAll<T>(page(part), { max: ID_CHUNK }));
      if (out.length >= MAX_ROWS) break;
    }
    return out.slice(0, MAX_ROWS);
  }
  add(await selectAll<T>(page(null), { max: MAX_ROWS }));
  return out;
}

/** The CSV for a workspace's companies or people, read through the signed-in person's client. */
export async function buildLeadsCsv(supabase: SupabaseClient, ws: { id: string }, kind: LeadsExportKind, scope: LeadsExportScope = {}, progress?: ExportProgress): Promise<string> {
  // The whole do-not-contact list (a partial list would let blocked domains into the file), read
  // at the same time as the rows (A3).
  const suppressions = selectAll(
    (from, to) => supabase.from("suppressions").select("value").eq("workspace_id", ws.id).order("value").range(from, to),
    { max: MAX_SUPPRESSIONS },
  );
  const blockedBy = (sup: { value: string }[]) => {
    const blocked = new Set(sup.map((s) => s.value));
    return (email: string | null, domain?: string | null) =>
      (!!email && (blocked.has(email.toLowerCase()) || blocked.has(email.toLowerCase().split("@")[1] ?? ""))) || (!!domain && blocked.has(domain));
  };
  const ids = cleanIds(scope.ids);
  // Owner, lead status and tags as words: the team's names and the workspace's tags.
  const namesP = Promise.all([
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    supabase.from("tags").select("id, name").eq("workspace_id", ws.id).limit(500),
  ]).then(([m, t]) => ({
    members: new Map(((m.data ?? []) as { id: string; full_name: string | null; email: string | null }[]).map((x) => [x.id, memberName(x)])),
    tags: new Map(((t.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name])),
  }));
  type Marks = { assignee: string | null; lead_status: string | null; tag_links: { tag_id: string }[] | null };
  const marksCells = (r: Marks, names: Awaited<typeof namesP>) => [
    r.assignee ? (names.members.get(r.assignee) ?? "Someone who left") : null,
    isLeadStatus(r.lead_status) ? LEAD_STATUS_LABEL[r.lead_status] : null,
    (r.tag_links ?? []).map((l) => names.tags.get(l.tag_id)).filter(Boolean).sort().join("; ") || null,
  ];

  let csv: string;
  if (kind === "companies") {
    type Company = Marks & { id: string; name: string; website: string | null; domain: string | null; email: string | null; phone: string | null; address: string | null; city: string | null; postcode: string | null; country: string | null; category: string | null; fit_score: number | null; enriched_at: string | null; created_at: string };
    const f = scope.filters !== undefined ? sqlFilter(new URLSearchParams(scope.filters.slice(0, 6000))) : {};
    const [sup, data, names] = await Promise.all([
      suppressions,
      readRows<Company>(
        (part) =>
          supabase
            .rpc("companies_export", { ws: ws.id, f: part ? null : f, ids: part })
            .select("id, name, website, domain, email, phone, address, city, postcode, country, category, fit_score, enriched_at, created_at, assignee, lead_status, tag_links:company_tags(tag_id)") as unknown as Ordered<Company>,
        ids,
        "fit_score",
        progress,
      ),
      namesP,
    ]);
    const isBlocked = blockedBy(sup);
    const rows = data.filter((c) => !isBlocked(c.email, c.domain));
    csv = toCsv(
      ["name", "website", "domain", "email", "phone", "address", "city", "postcode", "country", "category", "score", "owner", "lead_status", "tags", "enriched_at", "created_at"],
      rows.map((c) => [c.name, c.website, c.domain, c.email, c.phone, c.address, c.city, c.postcode, c.country, c.category, c.fit_score, ...marksCells(c, names), c.enriched_at, c.created_at]),
    );
  } else {
    // people_export() applies the do-not-contact list in the database; the domain check covers companies too.
    // The company's name and domain come embedded with each person, so there are no follow-up reads.
    type Person = Marks & {
      id: string;
      full_name: string | null;
      email: string | null;
      email_status: string | null;
      phone: string | null;
      role: string | null;
      seniority: string | null;
      linkedin_url: string | null;
      consent: string;
      consent_source: string | null;
      company_id: string | null;
      created_at: string;
      companies: { name: string; domain: string | null } | null;
    };
    const COLUMNS = "id, full_name, email, email_status, phone, role, seniority, linkedin_url, consent, consent_source, company_id, created_at, assignee, lead_status, tag_links:contact_tags(tag_id)";
    // The People search: its people are worked out once (every page of contact_search), then read by id.
    let personIds = ids;
    if (!personIds && scope.filters !== undefined) {
      const sp = new URLSearchParams(scope.filters.slice(0, 6000));
      const { data, error } = await supabase.rpc("contact_ids_matching", { ws: ws.id, q: sp.get("q")?.slice(0, 200) || null, f: peopleFilter(sp).f, lim: MAX_ROWS });
      if (error) throw new Error(error.message);
      personIds = ((data ?? []) as string[]).slice(0, MAX_ROWS);
    }
    const companyIds = cleanIds(scope.companyIds);
    const companyF = scope.companyFilters !== undefined ? sqlFilter(new URLSearchParams(scope.companyFilters.slice(0, 6000))) : null;
    const [sup, people, names] = await Promise.all([
      suppressions,
      readRows<Person>(
        (part) =>
          supabase
            .rpc("people_export", { ws: ws.id, ids: part, company_ids: companyIds ?? null, company_f: companyIds ? null : companyF })
            // id is selected so the pages can be ordered by it (a function's rows can only be ordered by selected columns).
            .select(`${COLUMNS}, companies(name, domain)`) as unknown as Ordered<Person>,
        personIds,
        "created_at",
        progress,
      ),
      namesP,
    ]);
    const isBlocked = blockedBy(sup);
    const rows = people.filter((p) => !isBlocked(p.email, p.companies?.domain ?? null));
    csv = toCsv(
      ["full_name", "email", "email_status", "phone", "role", "seniority", "linkedin_url", "company", "owner", "lead_status", "tags", "consent", "consent_source", "created_at"],
      rows.map((p) => [p.full_name, p.email, p.email_status, p.phone, p.role, p.seniority, p.linkedin_url, p.companies?.name ?? null, ...marksCells(p, names), p.consent, p.consent_source, p.created_at]),
    );
  }
  return csv;
}

/** The scope as search params on an export link. Ticked ids only up to 400, so links stay short. */
export function scopeParams(scope: LeadsExportScope): Record<string, string> {
  const out: Record<string, string> = {};
  if (scope.ids?.length) out.ids = scope.ids.slice(0, 400).join(",");
  if (scope.filters !== undefined) out.filters = scope.filters;
  if (scope.companyIds?.length) out.company_ids = scope.companyIds.slice(0, 400).join(",");
  if (scope.companyFilters !== undefined) out.company_filters = scope.companyFilters;
  return out;
}

/** The scope an export link names. */
export function scopeFrom(sp: URLSearchParams): LeadsExportScope {
  const list = (k: string) => (sp.get(k) ?? "").split(",").filter((v) => UUID.test(v));
  const scope: LeadsExportScope = {};
  if (sp.get("ids")) scope.ids = list("ids");
  if (sp.has("filters")) scope.filters = sp.get("filters") ?? "";
  if (sp.get("company_ids")) scope.companyIds = list("company_ids");
  if (sp.has("company_filters")) scope.companyFilters = sp.get("company_filters") ?? "";
  return scope;
}

/** An export link for a scope: `/app/<slug>/leads/export?kind=…&filters=…`. */
export function exportHref(slug: string, kind: LeadsExportKind, scope: LeadsExportScope = {}): string {
  return `/app/${slug}/leads/export?${new URLSearchParams({ kind, ...scopeParams(scope) })}`;
}
