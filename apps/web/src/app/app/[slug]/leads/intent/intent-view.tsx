import { AssistantRows } from "@/components/assistant/rows";
import Link from "next/link";
import { RecheckCompanyButton } from "@/components/manual-run/recheck";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { BANDS, TRENDS } from "@climbos/leads/intel";
import { DataTable, DataTableToolbar, EmptyState, Field, FilterTag, NumberInput, PageBody, Select, Tooltip, buttonClass, type Column } from "@/components/ui";
import { IconTarget } from "@/components/icons";
import { BAND_LABEL, NOT_AVAILABLE, TREND_LABEL, isBand, isTrend } from "@/lib/intel";
import { isUuid, param, withParams, type SearchParams } from "@/lib/leads-filters";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { BandBadge, TrendBadge } from "../intel/badges";
import { INTEL_PAGE, day, pageLinks, pageOf, topicOptions, type TopicRow } from "../intel/list-params";
import { PageNav } from "../intel/page-nav";
import { RefreshIntelButton } from "../intel/refresh-button";
import { FiltersPopover, LinkMenu } from "../toolbar";
import { SmartUrlSearch } from "../smart-url-search";
import { ViewSwitch } from "../signals/views";
import { VisitingCompaniesPanel, WebsiteIntentPanel } from "./website-activity";

// Leads › Intent: companies by buying intent in what the team sells, with
// the band, the trend, the other scores and the topics behind them.

type Params = Promise<{ slug: string }>;
type Search = Promise<SearchParams>;

type Row = {
  company_id: string;
  name: string;
  category: string | null;
  city: string | null;
  fit: number | null;
  intent: number | null;
  signal: number | null;
  timing: number | null;
  opportunity: number | null;
  band: string | null;
  trend: string | null;
  confidence: number | null;
  topic_ids: string[] | null;
  evidence_at: string | null;
  open_opportunities: number;
  total: number;
};

const SORTS = { intent: "Highest intent", opportunity: "Best opportunity", signal: "Strongest signals", newest: "Newest evidence" } as const;
type Sort = keyof typeof SORTS;
const KEYS = ["q", "band", "trend", "topic", "min_intent"] as const;
type Key = (typeof KEYS)[number];

function readFilters(sp: SearchParams): Partial<Record<Key, string>> {
  const out: Partial<Record<Key, string>> = {};
  for (const k of KEYS) {
    const v = param(sp, k);
    if (!v) continue;
    const ok = k === "q" ? true : k === "band" ? isBand(v) : k === "trend" ? isTrend(v) : k === "topic" ? isUuid(v) : /^\d{1,3}$/.test(v) && Number(v) <= 100;
    if (ok) out[k] = v;
  }
  return out;
}

const n = (x: number) => x.toLocaleString("en-GB");
const score = (v: number | null) => (v === null ? <span className="text-meta text-fg-2">–</span> : <span className="tnum">{v}</span>);

export async function IntentContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const filters = readFilters(sp);
  const sortParam = param(sp, "sort");
  const sort: Sort = sortParam in SORTS ? (sortParam as Sort) : "intent";
  const page = pageOf(sp);

  const [pageRes, topicsRes] = await Promise.all([
    supabase.rpc("intent_search", { ws: ws.id, f: filters, sort, lim: INTEL_PAGE, off: (page - 1) * INTEL_PAGE }),
    supabase.from("intent_topics").select("id, parent_id, kind, name, workspace_id").is("archived_at", null).or(`workspace_id.is.null,workspace_id.eq.${ws.id}`).order("name"),
  ]);
  const rows = (must(pageRes, "intent scores", []) as Row[]).map((r) => ({ ...r, total: Number(r.total), open_opportunities: Number(r.open_opportunities) }));
  const topics = mustRows(topicsRes, "topics") as TopicRow[];
  const topicName = new Map(topics.map((t) => [t.id, t.name]));
  const total = rows[0]?.total ?? 0;
  // A view of Leads › Signals (?view=intent); the old /leads/intent address redirects here.
  const base = `/app/${slug}/leads/signals`;
  const home = `${base}?view=intent`;
  const canEdit = ws.role !== "viewer";
  const filtered = Object.keys(filters).length > 0;

  const keepForFilters: [string, string][] = [
    ["view", "intent"],
    ["q", filters.q ?? ""],
    ["sort", param(sp, "sort")],
  ];
  const filterCount = KEYS.filter((k) => k !== "q" && filters[k]).length;
  const tagText = (k: Key, v: string) =>
    k === "q" ? `"${v}"` : k === "band" ? `Band: ${isBand(v) ? BAND_LABEL[v] : v}` : k === "trend" ? `Trend: ${isTrend(v) ? TREND_LABEL[v] : v}` : k === "topic" ? `Topic: ${topicName.get(v) ?? "unknown"}` : `Intent ${v} or more`;

  const columns: Column<Row>[] = [
    {
      key: "company",
      header: "Company",
      cell: (r) => {
        const sub = [r.category, r.city].filter(Boolean).join(", ");
        return (
          <span className="flex min-w-0 flex-col">
            <Link href={`/app/${slug}/leads/companies/${r.company_id}?tab=intent`} className="truncate font-medium hover:underline">
              {r.name}
            </Link>
            {sub ? <span className="truncate text-meta text-fg-2">{sub}</span> : null}
          </span>
        );
      },
    },
    { key: "intent", header: "Intent", width: "w-36", cell: (r) => (r.intent === null ? <span className="text-meta text-fg-2">{NOT_AVAILABLE}</span> : <BandBadge band={r.band} score={r.intent} />) },
    { key: "trend", header: "Trend", width: "w-24", cell: (r) => <TrendBadge trend={r.trend} /> },
    { key: "signal", header: "Signal", align: "right", width: "w-20", priority: 2, cell: (r) => score(r.signal) },
    { key: "opportunity", header: "Opportunity", align: "right", width: "w-28", cell: (r) => score(r.opportunity) },
    { key: "fit", header: "Fit", align: "right", width: "w-16", priority: 2, cell: (r) => score(r.fit) },
    {
      key: "topics",
      header: "Topics",
      priority: 3,
      cell: (r) => {
        const names = (r.topic_ids ?? []).map((id) => topicName.get(id)).filter((x): x is string => !!x);
        return names.length ? (
          <Tooltip content={<span className="block max-w-64">{names.join(", ")}</span>}>
            <span className="block max-w-48 truncate">{names.slice(0, 3).join(", ")}</span>
          </Tooltip>
        ) : null;
      },
    },
    {
      key: "opportunities",
      header: "Open opportunities",
      align: "right",
      width: "w-36",
      priority: 2,
      cell: (r) =>
        r.open_opportunities ? (
          <Link href={`/app/${slug}/leads/opportunities?company=${r.company_id}`} className="tnum text-sage hover:underline">
            {n(r.open_opportunities)}
          </Link>
        ) : (
          "0"
        ),
    },
    { key: "confidence", header: "Confidence", align: "right", width: "w-24", priority: 3, cell: (r) => (r.confidence !== null ? <span className="tnum">{Math.round(r.confidence * 100)}%</span> : null) },
    { key: "evidence", header: "Last evidence", width: "w-32", priority: 3, cell: (r) => (r.evidence_at ? <span className="tnum">{day(r.evidence_at)}</span> : null) },
  ];

  const sortItems = (Object.keys(SORTS) as Sort[]).map((s) => ({ label: SORTS[s], href: withParams(base, sp, { sort: s === "intent" ? null : s, page: null }), active: s === sort }));
  const tags = KEYS.filter((k) => filters[k]).map((k) => (
    <FilterTag key={k} clearHref={withParams(base, sp, { [k]: null, page: null })} label={`Remove filter: ${tagText(k, filters[k]!)}`}>
      {tagText(k, filters[k]!)}
    </FilterTag>
  ));

  return (
    <PageBody>
      <AssistantRows type="company" visible={rows.map((r) => r.company_id)} />
      <div className="flex flex-col gap-3">
      <ViewSwitch base={base} view="intent" />
        <DataTableToolbar
          search={<SmartUrlSearch ws={ws.id} page="intent" vocab={{ topics: topics.map((t) => ({ id: t.id, name: t.name })) }} placeholder="Try “high intent, rising, payments”" label="Search intent in plain language, or companies by name" />}
          filters={
            <FiltersPopover count={filterCount} keep={keepForFilters}>
              <Field label="Band">
                <Select name="band" defaultValue={filters.band ?? ""} options={[{ value: "", label: "Any band" }, ...BANDS.map((b) => ({ value: b, label: BAND_LABEL[b] }))]} />
              </Field>
              <Field label="Trend">
                <Select name="trend" defaultValue={filters.trend ?? ""} options={[{ value: "", label: "Any trend" }, ...TRENDS.map((t) => ({ value: t, label: TREND_LABEL[t] }))]} />
              </Field>
              <Field label="Topic" className="sm:col-span-2">
                <Select name="topic" defaultValue={filters.topic ?? ""} options={topicOptions(topics)} />
              </Field>
              <Field label="Intent at least">
                <NumberInput name="min_intent" min={0} max={100} defaultValue={filters.min_intent ?? ""} placeholder="Any" />
              </Field>
            </FiltersPopover>
          }
          sort={<LinkMenu label={SORTS[sort]} items={sortItems} align="end" />}
          actions={canEdit ? <RefreshIntelButton slug={slug} /> : null}
        >
          {tags.length ? (
            <>
              {tags}
              <Link href={home} replace scroll={false} className={buttonClass("ghost", "sm")}>
                Clear all
              </Link>
            </>
          ) : null}
        </DataTableToolbar>

        {page === 1 && !filtered ? (
          <Suspense fallback={null}>
            <WebsiteIntentPanel slug={slug} workspaceId={ws.id} />
          </Suspense>
        ) : null}
        {page === 1 && !filtered ? (
          <Suspense fallback={null}>
            <VisitingCompaniesPanel slug={slug} workspaceId={ws.id} canEdit={canEdit} />
          </Suspense>
        ) : null}
        <DataTable
          caption="Companies by buying intent"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.company_id}
          actions={canEdit ? (r) => <RecheckCompanyButton slug={slug} company={{ id: r.company_id, name: r.name }} canPay={ws.role === "owner"} /> : undefined}
          count={total ? `${n(total)} ${total === 1 ? "company" : "companies"}` : undefined}
          empty={
            page > 1 ? (
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title="That's everyone"
                body="There are no more companies after this page."
                action={
                  <Link href={withParams(base, sp, { page: null })} className={buttonClass("secondary")}>
                    Back to the first page
                  </Link>
                }
              />
            ) : filtered ? (
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title="No companies match these filters"
                body="Try another band or trend, or fewer filters."
                action={
                  <Link href={home} className={buttonClass("secondary")}>
                    Clear filters
                  </Link>
                }
              />
            ) : (
              <EmptyState
                icon={<IconTarget />}
                title="No intent scores yet"
                body="Scores appear once climbOS has signals and has matched them to topics. Intent measures interest in what you sell, so add your offers first."
                action={
                  <Link href={`/app/${slug}/settings/business`} className={buttonClass("secondary")}>
                    Add your offers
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
