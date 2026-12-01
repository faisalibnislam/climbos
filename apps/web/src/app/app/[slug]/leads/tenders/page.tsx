import type { Metadata } from "next";
import { AssistantRows } from "@/components/assistant/rows";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, DataTableToolbar, EmptyState, Field, FilterTag, PageBody, Pill, Select, buttonClass, type Column } from "@/components/ui";
import { IconTarget } from "@/components/icons";
import { param, withParams, type SearchParams } from "@/lib/leads-filters";
import { must } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { INTEL_PAGE, day, pageLinks, pageOf } from "../intel/list-params";
import { PageNav } from "../intel/page-nav";
import { LinkMenu, FiltersPopover } from "../toolbar";
import { SmartUrlSearch } from "../smart-url-search";
import { TenderRowMenu } from "./tender-row-menu";
import { Tooltip } from "@/components/ui/tooltip";

// Leads › Tenders: open tenders and RFPs from SAM.gov, TED, Find a Tender and
// Contracts Finder that fit the workspace's offer, or that a company it
// tracks published. Read daily (tender_watch); each row links to the notice.

export const metadata: Metadata = { title: "Tenders" };

type Params = Promise<{ slug: string }>;
type Search = Promise<SearchParams>;

export default function Tenders({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Loading tenders" />}>
      <TendersContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

type Row = {
  tender_id: string;
  source: string;
  notice_id: string;
  title: string;
  buyer: string | null;
  country: string | null;
  location: string | null;
  cpv: string[];
  naics: string[];
  procedure: string | null;
  budget_amount: number | null;
  budget_max: number | null;
  budget_currency: string | null;
  published_at: string | null;
  deadline_at: string | null;
  tender_status: string;
  url: string;
  score: number;
  terms: string[];
  reason: string;
  company_id: string | null;
  company_name: string | null;
  status: string;
  total: number;
};

const SOURCE_NAME: Record<string, string> = { sam_gov: "SAM.gov", ted: "TED", find_a_tender: "Find a Tender", contracts_finder: "Contracts Finder" };
const ATTRIBUTION: Record<string, string> = {
  sam_gov: "SAM.gov (U.S. General Services Administration)",
  ted: "TED, © European Union",
  find_a_tender: "Find a Tender. Contains public sector information licensed under the Open Government Licence v3.0.",
  contracts_finder: "Contracts Finder. Contains public sector information licensed under the Open Government Licence v3.0.",
};
const TENDER_STATUS: Record<string, string> = { open: "Open", planned: "Planned", closed: "Closed", awarded: "Awarded", cancelled: "Cancelled" };
const MATCH_STATUS: Record<string, string> = { new: "New", saved: "Saved", dismissed: "Dismissed" };
const SORTS = { deadline: "Deadline soonest", score: "Best fit", newest: "Newest" } as const;
type Sort = keyof typeof SORTS;
const KEYS = ["q", "source", "status", "open", "tracked"] as const;
type Key = (typeof KEYS)[number];

function readFilters(sp: SearchParams): Partial<Record<Key, string>> {
  const out: Partial<Record<Key, string>> = {};
  for (const k of KEYS) {
    const v = param(sp, k);
    if (!v) continue;
    const ok = k === "q" ? true : k === "source" ? v in SOURCE_NAME : k === "status" ? v in MATCH_STATUS : v === "true" || v === "false";
    if (ok) out[k] = v;
  }
  return out;
}

const n = (x: number) => x.toLocaleString("en-GB");

function budget(r: Row): string | null {
  if (r.budget_amount === null || !r.budget_currency) return null;
  const f = (v: number) => {
    try {
      return new Intl.NumberFormat("en-GB", { style: "currency", currency: r.budget_currency!, notation: v >= 1e6 ? "compact" : "standard", maximumFractionDigits: v >= 1e6 ? 1 : 0 }).format(v);
    } catch {
      return `${r.budget_currency} ${v.toLocaleString("en-GB")}`;
    }
  };
  return r.budget_max ? `${f(Number(r.budget_amount))} to ${f(Number(r.budget_max))}` : f(Number(r.budget_amount));
}

function daysLeft(deadline: string | null): string | null {
  if (!deadline) return null;
  const d = Math.ceil((Date.parse(deadline) - Date.now()) / 86_400_000);
  if (!Number.isFinite(d)) return null;
  return d < 0 ? "Deadline passed" : d === 0 ? "Due today" : `${d} day${d === 1 ? "" : "s"} left`;
}

async function TendersContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const filters = readFilters(sp);
  const sortParam = param(sp, "sort");
  const sort: Sort = sortParam in SORTS ? (sortParam as Sort) : "deadline";
  const page = pageOf(sp);
  const res = await supabase.rpc("tender_search", { ws: ws.id, f: filters, sort, lim: INTEL_PAGE, off: (page - 1) * INTEL_PAGE });
  const rows = (must(res, "tenders", []) as Row[]).map((r) => ({ ...r, total: Number(r.total) }));
  const total = rows[0]?.total ?? 0;
  const base = `/app/${slug}/leads/tenders`;
  const canEdit = ws.role !== "viewer";
  const filtered = Object.keys(filters).length > 0;
  const filterCount = KEYS.filter((k) => k !== "q" && filters[k]).length;
  const tagText = (k: Key, v: string): string =>
    k === "q" ? `"${v}"` : k === "source" ? `Source: ${SOURCE_NAME[v]}` : k === "status" ? `Status: ${MATCH_STATUS[v]}` : k === "open" ? (v === "false" ? "Closed ones too" : "Open only") : v === "true" ? "Published by a company you track" : "Any buyer";

  const columns: Column<Row>[] = [
    {
      key: "tender",
      header: "Tender",
      cell: (r) => (
        <span className="flex min-w-0 max-w-[30rem] flex-col">
          <Tooltip content={ATTRIBUTION[r.source]} className="flex min-w-0 max-w-full">
            <a href={r.url} target="_blank" rel="noreferrer" className="truncate font-medium hover:underline">
              {r.title}
            </a>
          </Tooltip>
          <span className="truncate text-meta text-fg-2">
            {r.company_id ? (
              <Link href={`/app/${slug}/leads/companies/${r.company_id}?tab=financials`} className="hover:text-fg hover:underline">
                {r.company_name ?? r.buyer}
              </Link>
            ) : (
              (r.buyer ?? "Buyer not named")
            )}
            {r.location || r.country ? ` · ${r.location ?? r.country}` : ""} · {SOURCE_NAME[r.source] ?? r.source}
          </span>
        </span>
      ),
    },
    { key: "fit", header: "Why it fits", width: "w-56", priority: 2, cell: (r) => <span className="block max-w-56 truncate text-meta">{r.reason}</span> },
    {
      key: "deadline",
      header: "Deadline",
      width: "w-36",
      cell: (r) => (
        <span className="flex flex-col">
          <span className="tnum">{r.deadline_at ? day(r.deadline_at) : "Not published"}</span>
          {daysLeft(r.deadline_at) ? <span className="text-meta text-fg-2">{daysLeft(r.deadline_at)}</span> : null}
        </span>
      ),
    },
    { key: "budget", header: "Budget", width: "w-36", priority: 2, align: "right", cell: (r) => (budget(r) ? <span className="tnum">{budget(r)}</span> : <span className="text-meta text-fg-2">Not published</span>) },
    {
      key: "status",
      header: "Status",
      width: "w-32",
      cell: (r) => (
        <span className="flex flex-wrap gap-1">
          <Pill>{TENDER_STATUS[r.tender_status] ?? r.tender_status}</Pill>
          {r.status !== "new" ? <Pill>{MATCH_STATUS[r.status] ?? r.status}</Pill> : null}
        </span>
      ),
    },
    { key: "published", header: "Published", width: "w-28", priority: 3, cell: (r) => <span className="tnum">{day(r.published_at)}</span> },
  ];

  const sortItems = (Object.keys(SORTS) as Sort[]).map((s) => ({ label: SORTS[s], href: withParams(base, sp, { sort: s === "deadline" ? null : s, page: null }), active: s === sort }));
  const tags = KEYS.filter((k) => filters[k]).map((k) => (
    <FilterTag key={k} clearHref={withParams(base, sp, { [k]: null, page: null })} label={`Remove filter: ${tagText(k, filters[k]!)}`}>
      {tagText(k, filters[k]!)}
    </FilterTag>
  ));

  return (
    <PageBody>
      <AssistantRows type="tender" visible={rows.map((r) => r.tender_id)} />
      <div className="flex flex-col gap-3">
        <DataTableToolbar
          search={<SmartUrlSearch ws={ws.id} page="tenders" placeholder="Try “open tenders on TED for cleaning”" label="Search tenders in plain language, or by title or buyer" />}
          filters={
            <FiltersPopover count={filterCount} keep={[["q", filters.q ?? ""], ["sort", param(sp, "sort")]]}>
              <Field label="Source">
                <Select name="source" defaultValue={filters.source ?? ""} options={[{ value: "", label: "Any source" }, ...Object.entries(SOURCE_NAME).map(([value, label]) => ({ value, label }))]} />
              </Field>
              <Field label="Your status">
                <Select name="status" defaultValue={filters.status ?? ""} options={[{ value: "", label: "New and saved" }, ...Object.entries(MATCH_STATUS).map(([value, label]) => ({ value, label }))]} />
              </Field>
              <Field label="Deadline">
                <Select name="open" defaultValue={filters.open ?? ""} options={[{ value: "", label: "Open only" }, { value: "false", label: "Closed ones too" }]} />
              </Field>
              <Field label="Buyer">
                <Select name="tracked" defaultValue={filters.tracked ?? ""} options={[{ value: "", label: "Any buyer" }, { value: "true", label: "A company you track" }]} />
              </Field>
            </FiltersPopover>
          }
          sort={<LinkMenu label={SORTS[sort]} items={sortItems} align="end" />}
        >
          {tags.length ? (
            <>
              {tags}
              <Link href={base} replace scroll={false} className={buttonClass("ghost", "sm")}>
                Clear all
              </Link>
            </>
          ) : null}
        </DataTableToolbar>

        <DataTable
          caption="Open tenders"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.tender_id}
          count={total ? `${n(total)} ${total === 1 ? "tender" : "tenders"}` : undefined}
          actions={canEdit ? (r) => <TenderRowMenu slug={slug} id={r.tender_id} status={r.status} title={r.title} company={r.company_id ? { id: r.company_id, name: r.company_name ?? r.buyer ?? "this company" } : null} canPay={ws.role === "owner"} /> : undefined}
          empty={
            filtered || page > 1 ? (
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title="No tenders match these filters"
                body="Try fewer filters, or include closed tenders."
                action={
                  <Link href={base} className={buttonClass("secondary")}>
                    Clear filters
                  </Link>
                }
              />
            ) : (
              <EmptyState
                icon={<IconTarget />}
                title="No tenders yet"
                body="Every day climbOS reads new tenders from SAM.gov, TED, Find a Tender and Contracts Finder and keeps the ones that mention your offer, or that a company you track published. Add keywords for your offer in Leads › Intent settings to widen the match."
                action={
                  <Link href={`/app/${slug}/leads/intent`} className={buttonClass("secondary")}>
                    Open Intent
                  </Link>
                }
              />
            )
          }
          footer={rows.length ? <PageNav links={pageLinks(base, sp, page, total)} /> : null}
        />
      </div>
    </PageBody>
  );
}
