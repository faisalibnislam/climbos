import { WhyLine } from "@/components/why-line";
import { whyForCompanies } from "@/lib/why-suggested";
import type { Metadata } from "next";
import { AssistantRows } from "@/components/assistant/rows";
import Link from "next/link";
import { SelectRow, SelectionRunBar } from "@/components/manual-run/selection";
import { RunRowMenu } from "@/components/manual-run/run-row-menu";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, DataTableToolbar, Field, FilterTag, NumberInput, PageBody, Select, Tooltip, buttonClass, type Column } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { OPPORTUNITY_STATUS_LABEL, isOpportunityStatus } from "@/lib/intel";
import { param, withParams, type SearchParams } from "@/lib/leads-filters";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { StatusPill } from "../intel/badges";
import { FiltersPopover, LinkMenu, MoreGlyph } from "../toolbar";
import { SmartUrlSearch } from "../smart-url-search";
import { OpportunitiesEmpty } from "./empty";
import {
  OPP_FILTER_KEYS,
  OPP_PAGE_SIZE,
  OPP_SORTS,
  OPP_SORT_LABEL,
  STATUS_FILTERS,
  oppSqlFilter,
  readOppFilters,
  readOppSort,
  readPage,
  type OppFilterKey,
  type OppRow,
  type OppSort,
} from "./filters";
import { RefreshNowButton } from "./refresh-button";

export const metadata: Metadata = { title: "Opportunities" };

type Params = Promise<{ slug: string }>;
type Search = Promise<SearchParams>;

export default function Opportunities({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Loading opportunities" />}>
      <OpportunitiesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const STATUS_FILTER_LABEL: Record<string, string> = { open: "Open (new, saved, reviewed)", all: "Any status" };
const statusLabel = (v: string) => STATUS_FILTER_LABEL[v] ?? (isOpportunityStatus(v) ? OPPORTUNITY_STATUS_LABEL[v] : v);
const n = (x: number) => x.toLocaleString("en-GB");

type Member = { id: string; full_name: string | null; email: string | null };

/** The address's params as pairs, without the page. */
const pairsOf = (sp: SearchParams, drop: string[] = []) =>
  Object.entries(sp).flatMap(([k, v]) => (k === "page" || drop.includes(k) || v === undefined ? [] : (Array.isArray(v) ? v : [v]).map((x) => [k, x] as [string, string])));

async function OpportunitiesContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const filters = readOppFilters(sp);
  const sort = readOppSort(sp);
  const page = readPage(sp);
  const [rowsRes, offersRes, membersRes] = await Promise.all([
    supabase.rpc("opportunity_search", { ws: ws.id, f: oppSqlFilter(filters), sort, lim: OPP_PAGE_SIZE, off: (page - 1) * OPP_PAGE_SIZE }),
    supabase.from("workspace_offers").select("id, name").eq("workspace_id", ws.id).is("archived_at", null).order("position"),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
  ]);
  const rows = (must(rowsRes, "opportunities", []) as OppRow[]).map((r) => ({ ...r, total: Number(r.total), evidence_count: Number(r.evidence_count) }));
  const offers = mustRows(offersRes, "your offers") as { id: string; name: string }[];
  const members = (mustRows(membersRes as { data: Member[] | null; error: null }, "your team") as Member[]).map((m) => ({ id: m.id, name: m.full_name || m.email || "Someone on the team" }));
  const memberName = new Map(members.map((m) => [m.id, m.name]));
  const offerName = new Map(offers.map((o) => [o.id, o.name]));
  // Why each is suggested: the business profile parts its company and evidence match.
  const whys = await whyForCompanies(supabase, ws.id, rows.map((r) => r.company_id));
  const total = rows[0]?.total ?? 0;
  const base = `/app/${slug}/leads/opportunities`;
  const filtered = OPP_FILTER_KEYS.some((k) => filters[k]);
  const pages = Math.max(1, Math.ceil(total / OPP_PAGE_SIZE));

  const tagText = (k: OppFilterKey, v: string): string => {
    switch (k) {
      case "q":
        return `"${v}"`;
      case "status":
        return `Status: ${statusLabel(v)}`;
      case "offer":
        return `Offer: ${offerName.get(v) ?? "removed offer"}`;
      case "assignee":
        return v === "me" ? "Assigned to me" : v === "none" ? "Not assigned" : `Assigned to ${memberName.get(v) ?? "someone"}`;
      case "min_score":
        return `Score ${v} or more`;
      case "explained":
        return v === "yes" ? "Explained by AI" : "Not explained yet";
      case "company":
        return `Company: ${rows.find((r) => r.company_id === v)?.company_name ?? "one company"}`;
    }
  };

  const canEdit = ws.role !== "viewer";
  const columns: Column<OppRow>[] = [
    // Tick opportunities to Enrich or re-check the companies behind them (SelectionRunBar below).
    ...(canEdit ? [{ key: "select", header: <span className="sr-only">Select</span>, width: "w-8", cell: (o: OppRow) => <SelectRow scope="opportunities" id={o.id} value={o.company_id} label={o.company_name ?? "this opportunity"} /> }] : []),
    {
      key: "opportunity",
      header: "Opportunity",
      cell: (o) => (
        <span className="flex min-w-0 flex-col">
          <Link href={`${base}/${o.id}`} className="truncate font-medium hover:underline">
            {o.problem}
          </Link>
          <Link href={`/app/${slug}/leads/companies/${o.company_id}`} className="truncate text-meta font-normal text-fg-2 hover:underline">
            {o.company_name}
          </Link>
          <WhyLine text={whys.get(o.company_id)} />
        </span>
      ),
    },
    { key: "score", header: "Score", width: "w-20", align: "right", cell: (o) => (o.score === null ? <span className="text-meta text-fg-3">–</span> : <span className="tnum">{o.score}</span>) },
    { key: "status", header: "Status", width: "w-28", cell: (o) => <StatusPill status={o.status} /> },
    { key: "offer", header: "Offer", priority: 2, cell: (o) => (o.offer_name ? <span className="block max-w-48 truncate">{o.offer_name}</span> : <span className="text-meta text-fg-3">–</span>) },
    {
      key: "decision",
      header: "Decision-maker",
      priority: 2,
      cell: (o) =>
        o.contact_name ? (
          <span className="flex min-w-0 max-w-52 flex-col">
            <span className="truncate">{o.contact_name}</span>
            {o.contact_role ? <span className="truncate text-meta text-fg-2">{o.contact_role}</span> : null}
          </span>
        ) : (
          <span className="text-meta text-fg-2">Not found yet</span>
        ),
    },
    {
      key: "evidence",
      header: "Evidence",
      align: "right",
      width: "w-24",
      priority: 3,
      cell: (o) => (
        <Tooltip content={`${o.evidence_count} cited signal${o.evidence_count === 1 ? "" : "s"}`}>
          <span className="tnum">{n(o.evidence_count)}</span>
        </Tooltip>
      ),
    },
    { key: "updated", header: "Updated", width: "w-32", priority: 3, cell: (o) => <span className="text-meta text-fg-2">{formatDate(o.last_updated_at)}</span> },
  ];

  const sortItems = OPP_SORTS.map((s: OppSort) => ({ label: OPP_SORT_LABEL[s], href: withParams(base, sp, { sort: s === "score" ? null : s, page: null }), active: s === sort }));
  const exportQuery = new URLSearchParams(pairsOf(sp)).toString();
  const moreItems = [
    { label: "Export CSV", href: `${base}/export${exportQuery ? `?${exportQuery}` : ""}`, download: true },
    { label: "", separator: true },
    { label: "Offers (Business profile)", href: `/app/${slug}/settings/business#offers` },
    { label: "Scoring settings", href: `/app/${slug}/leads/settings` },
  ];
  const keepForFilters: [string, string][] = [
    ["q", filters.q ?? ""],
    ["sort", param(sp, "sort")],
  ];
  const filterCount = OPP_FILTER_KEYS.filter((k) => k !== "q" && filters[k]).length;
  const tags = OPP_FILTER_KEYS.filter((k) => filters[k]).map((k) => (
    <FilterTag key={k} clearHref={withParams(base, sp, { [k]: null, page: null })} label={`Remove filter: ${tagText(k, filters[k]!)}`}>
      {tagText(k, filters[k]!)}
    </FilterTag>
  ));
  const pageHref = (p: number) => withParams(base, sp, { page: p === 1 ? null : String(p) });

  return (
    <PageBody>
      <AssistantRows type="opportunity" visible={rows.map((r) => r.id)} />
      <div className="flex flex-col gap-3">
        <DataTableToolbar
          search={<SmartUrlSearch ws={ws.id} page="opportunities" placeholder="Try “saved, score above 70”" label="Search opportunities in plain language, or by company or problem" />}
          filters={
            <FiltersPopover count={filterCount} keep={keepForFilters}>
              <Field label="Status">
                <Select name="status" defaultValue={filters.status ?? ""} options={[{ value: "", label: STATUS_FILTER_LABEL.open! }, ...STATUS_FILTERS.filter((s) => s !== "open").map((s) => ({ value: s, label: statusLabel(s) }))]} />
              </Field>
              <Field label="Offer">
                <Select name="offer" defaultValue={filters.offer ?? ""} options={[{ value: "", label: "Any offer" }, ...offers.map((o) => ({ value: o.id, label: o.name }))]} />
              </Field>
              <Field label="Assigned to">
                <Select
                  name="assignee"
                  defaultValue={filters.assignee ?? ""}
                  options={[{ value: "", label: "Anyone or no one" }, { value: "me", label: "Me" }, { value: "none", label: "No one yet" }, ...members.map((m) => ({ value: m.id, label: m.name }))]}
                />
              </Field>
              <Field label="Score at least">
                <NumberInput name="min_score" min={0} max={100} defaultValue={filters.min_score ?? ""} placeholder="Any" />
              </Field>
              <Field label="Explanation" className="sm:col-span-2">
                <Select
                  name="explained"
                  defaultValue={filters.explained ?? ""}
                  options={[
                    { value: "", label: "Explained or not" },
                    { value: "yes", label: "Explained by AI" },
                    { value: "no", label: "Not explained yet" },
                  ]}
                />
              </Field>
            </FiltersPopover>
          }
          sort={<LinkMenu label={OPP_SORT_LABEL[sort]} items={sortItems} align="end" />}
          actions={<LinkMenu label="" ariaLabel="More opportunity actions" icon={<MoreGlyph />} items={moreItems} align="end" />}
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
          caption="Opportunities"
          columns={columns}
          rows={rows}
          rowKey={(o) => o.id}
          // The Mac app's right-click on a row: Open, Open the company, and the runs for its company.
          rowMenu={(o) => (
            <RunRowMenu
              slug={slug}
              label={`Actions for ${o.problem}`}
              links={[
                { href: `${base}/${o.id}`, label: "Open" },
                { href: `/app/${slug}/leads/companies/${o.company_id}`, label: `Open ${o.company_name ?? "company"}` },
              ]}
              target={canEdit ? { company_ids: [o.company_id] } : null}
              what={o.company_name ?? "this company"}
              canPay={ws.role === "owner"}
            />
          )}
          count={total ? `${n(total)} ${total === 1 ? "opportunity" : "opportunities"}${pages > 1 ? `, page ${page} of ${pages}` : ""}` : undefined}
          empty={
            <OpportunitiesEmpty
              kind={page > 1 ? "past-end" : filtered ? "filtered" : "none"}
              slug={slug}
              clearHref={page > 1 ? pageHref(1) : base}
              refresh={<RefreshNowButton slug={slug} />}
            />
          }
          footer={
            page > 1 || page < pages ? (
              <>
                {page > 2 ? (
                  <Link href={pageHref(1)} className={buttonClass("secondary", "sm")}>
                    First page
                  </Link>
                ) : null}
                {page > 1 ? (
                  <Link href={pageHref(page - 1)} className={buttonClass("secondary", "sm")}>
                    Previous page
                  </Link>
                ) : null}
                {page < pages ? (
                  <Link href={pageHref(page + 1)} className={buttonClass("secondary", "sm")}>
                    Next page
                  </Link>
                ) : null}
              </>
            ) : null
          }
        />
      </div>
      {canEdit ? (
        <SelectionRunBar
          scope="opportunities"
          slug={slug}
          canPay={ws.role === "owner"}
          noun={["company", "companies"]}
          of="company"
          total={total}
          allTarget={{ opportunity_query: new URLSearchParams(pairsOf(sp)).toString() }}
        />
      ) : null}
    </PageBody>
  );
}
