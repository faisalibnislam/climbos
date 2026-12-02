import { WhyLine } from "@/components/why-line";
import { CopyValue } from "@/components/ui/copy-value";
import { whyForSignals } from "@/lib/why-suggested";
import type { Metadata } from "next";
import { AssistantRows } from "@/components/assistant/rows";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { SIGNAL_CATEGORIES, SIGNAL_STATUSES, SIGNAL_STATUS_LABEL, VERIFICATIONS, isSignalStatus, isVerification } from "@climbos/leads/intel";
import { DataTable, DataTableToolbar, EmptyState, Field, FilterTag, NumberInput, PageBody, Pill, Select, buttonClass, type Column } from "@/components/ui";
import { IconTarget } from "@/components/icons";
import { BADGE_LABEL, CATEGORY_LABEL, isCategory } from "@/lib/intel";
import { KIND_LABEL, SIGNAL_KINDS, isSignalKind, sourceLabel } from "@/lib/intent";
import { isUuid, param, withParams, type SearchParams } from "@/lib/leads-filters";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { ConfidenceBadge } from "../intel/badges";
import { INTEL_PAGE, day, pageLinks, pageOf, topicOptions, type TopicRow } from "../intel/list-params";
import { PageNav } from "../intel/page-nav";
import { SignalRowMenu } from "../intel/signal-row-menu";
import { AlertsView, MentionsView, ViewSwitch, viewOf } from "./views";
import { IntentContent } from "../intent/intent-view";
import { TendersContent } from "../tenders/tenders-view";
import { FiltersPopover, LinkMenu } from "../toolbar";
import { SmartUrlSearch } from "../smart-url-search";

// Leads › Signals: every buying signal climbOS has recorded, newest first,
// with where it came from, how sure climbOS is of it, its topic and status.

export const metadata: Metadata = { title: "Signals" };

type Params = Promise<{ slug: string }>;
type Search = Promise<SearchParams>;

export default function Signals({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Loading signals" />}>
      <SignalsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

type Row = {
  id: string;
  company_id: string | null;
  company_name: string | null;
  kind: string;
  category: string;
  title: string;
  reason: string | null;
  strength: number | null;
  confidence: number | null;
  verification: string;
  status: string;
  source: string | null;
  source_url: string | null;
  topic_id: string | null;
  topic_name: string | null;
  event_at: string | null;
  detected_at: string;
  first_seen_at: string;
  last_seen_at: string;
  total: number;
};

const SORTS = { newest: "Newest", strongest: "Strongest", oldest: "Oldest" } as const;
type Sort = keyof typeof SORTS;
const WINDOWS = ["7", "30", "90", "180", "365"] as const;
const KEYS = ["q", "category", "kind", "verification", "status", "topic", "since_days", "min_strength"] as const;
type Key = (typeof KEYS)[number];

/** The filters in the address that mean something. */
function readFilters(sp: SearchParams): Partial<Record<Key, string>> {
  const out: Partial<Record<Key, string>> = {};
  for (const k of KEYS) {
    const v = param(sp, k);
    if (!v) continue;
    const ok =
      k === "q"
        ? true
        : k === "category"
          ? isCategory(v)
          : k === "kind"
            ? /^[a-z_]{1,40}$/.test(v)
            : k === "verification"
              ? isVerification(v)
              : k === "status"
                ? isSignalStatus(v)
                : k === "topic"
                  ? isUuid(v)
                  : k === "since_days"
                    ? (WINDOWS as readonly string[]).includes(v)
                    : /^\d{1,3}$/.test(v) && Number(v) <= 100;
    if (ok) out[k] = v;
  }
  return out;
}

const n = (x: number) => x.toLocaleString("en-GB");
const kindLabel = (k: string) => (isSignalKind(k) ? KIND_LABEL[k] : k.replace(/_/g, " "));

async function SignalsContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const canEditWs = ws.role !== "viewer";
  // Mentions and Alerts are views of this page (?view=), each with its own query.
  const view = viewOf(sp);
  if (view === "mentions") return <MentionsView slug={slug} workspaceId={ws.id} sp={sp} canEdit={canEditWs} />;
  if (view === "alerts") return <AlertsView slug={slug} workspaceId={ws.id} sp={sp} />;
  if (view === "intent") return <IntentContent params={params} searchParams={searchParams} />;
  if (view === "tenders") return <TendersContent params={params} searchParams={searchParams} />;
  const supabase = await createClient();
  const filters = readFilters(sp);
  const sortParam = param(sp, "sort");
  const sort: Sort = sortParam in SORTS ? (sortParam as Sort) : "newest";
  const page = pageOf(sp);
  const f: Record<string, unknown> = { ...filters };
  if (filters.min_strength) f.min_strength = Number(filters.min_strength) / 100;

  const [pageRes, topicsRes] = await Promise.all([
    supabase.rpc("signal_search", { ws: ws.id, f, sort, lim: INTEL_PAGE, off: (page - 1) * INTEL_PAGE }),
    supabase.from("intent_topics").select("id, parent_id, kind, name, workspace_id").is("archived_at", null).or(`workspace_id.is.null,workspace_id.eq.${ws.id}`).order("name"),
  ]);
  const rows = (must(pageRes, "signals", []) as Row[]).map((r) => ({ ...r, total: Number(r.total) }));
  const topics = mustRows(topicsRes, "topics") as TopicRow[];
  const total = rows[0]?.total ?? 0;
  const base = `/app/${slug}/leads/signals`;
  const canEdit = ws.role !== "viewer";
  const filtered = Object.keys(filters).length > 0;
  const topicName = new Map(topics.map((t) => [t.id, t.name]));
  // Why each is relevant to this team: the trigger, pain, offer or competitor it matches.
  const whys = await whyForSignals(supabase, ws.id, rows);

  const keepForFilters: [string, string][] = [
    ["q", filters.q ?? ""],
    ["sort", param(sp, "sort")],
  ];
  const filterCount = KEYS.filter((k) => k !== "q" && filters[k]).length;

  const tagText = (k: Key, v: string): string => {
    switch (k) {
      case "q":
        return `"${v}"`;
      case "category":
        return `Category: ${isCategory(v) ? CATEGORY_LABEL[v] : v}`;
      case "kind":
        return `Kind: ${kindLabel(v)}`;
      case "verification":
        return isVerification(v) ? BADGE_LABEL[v] : v;
      case "status":
        return `Status: ${isSignalStatus(v) ? SIGNAL_STATUS_LABEL[v] : v}`;
      case "topic":
        return `Topic: ${topicName.get(v) ?? "unknown"}`;
      case "since_days":
        return `Last ${v} days`;
      case "min_strength":
        return `Strength ${v}% or more`;
    }
  };

  const columns: Column<Row>[] = [
    {
      key: "company",
      header: "Company",
      width: "w-48",
      cell: (r) =>
        r.company_id ? (
          <Link href={`/app/${slug}/leads/companies/${r.company_id}?tab=signals`} className="block max-w-48 truncate font-medium hover:underline">
            {r.company_name ?? "Unnamed"}
          </Link>
        ) : (
          <span className="text-meta text-fg-2">A person</span>
        ),
    },
    {
      key: "signal",
      header: "Signal",
      cell: (r) => {
        const from = sourceLabel(r.source);
        return (
          <span className="flex min-w-0 max-w-[28rem] flex-col">
            <span className="truncate">{r.reason ?? r.title}</span>
            <span className="truncate text-meta text-fg-2">
              {kindLabel(r.kind)}
              {r.source_url && /^https?:\/\//i.test(r.source_url) ? (
                <>
                  {" · "}
                  <CopyValue value={r.source_url} label="source link" open={r.source_url}>
                    <a href={r.source_url} target="_blank" rel="noreferrer" className="hover:text-fg hover:underline">
                      {from ? `Source: ${from}` : "Source"}
                    </a>
                  </CopyValue>
                </>
              ) : from ? (
                ` · Source: ${from}`
              ) : null}
            </span>
            <WhyLine text={whys.get(r.id)} />
          </span>
        );
      },
    },
    { key: "category", header: "Category", width: "w-32", priority: 2, cell: (r) => <Pill>{isCategory(r.category) ? CATEGORY_LABEL[r.category] : r.category}</Pill> },
    { key: "confidence", header: "Confidence", width: "w-36", cell: (r) => <ConfidenceBadge verification={r.verification} at={r.event_at ?? r.detected_at} href={r.source_url} /> },
    { key: "topic", header: "Topic", priority: 3, cell: (r) => (r.topic_name ? <span className="block max-w-40 truncate">{r.topic_name}</span> : null) },
    { key: "strength", header: "Strength", align: "right", width: "w-24", priority: 2, cell: (r) => (r.strength !== null ? <span className="tnum">{Math.round(r.strength * 100)}%</span> : <span className="text-meta text-fg-2">Default</span>) },
    {
      key: "seen",
      header: "Seen",
      width: "w-36",
      priority: 2,
      cell: (r) => {
        const first = day(r.event_at ?? r.first_seen_at);
        const last = day(r.last_seen_at);
        return (
          <span className="flex flex-col">
            <span className="tnum">{first}</span>
            {last && last !== day(r.first_seen_at) ? <span className="tnum text-meta text-fg-2">Last seen {last}</span> : null}
          </span>
        );
      },
    },
    ...(filters.status && filters.status !== "active"
      ? [{ key: "status", header: "Status", width: "w-28", cell: (r: Row) => <Pill>{isSignalStatus(r.status) ? SIGNAL_STATUS_LABEL[r.status] : r.status}</Pill> } as Column<Row>]
      : []),
  ];

  const sortItems = (Object.keys(SORTS) as Sort[]).map((s) => ({ label: SORTS[s], href: withParams(base, sp, { sort: s === "newest" ? null : s, page: null }), active: s === sort }));
  const tags = KEYS.filter((k) => filters[k]).map((k) => (
    <FilterTag key={k} clearHref={withParams(base, sp, { [k]: null, page: null })} label={`Remove filter: ${tagText(k, filters[k]!)}`}>
      {tagText(k, filters[k]!)}
    </FilterTag>
  ));
  const kinds = [...new Set<string>([...SIGNAL_KINDS, ...(filters.kind ? [filters.kind] : [])])];

  return (
    <PageBody>
      <AssistantRows type="signal" visible={rows.map((r) => r.id)} />
      <div className="flex flex-col gap-3">
        <ViewSwitch base={base} view="signals" />
        <DataTableToolbar
          search={<SmartUrlSearch ws={ws.id} page="signals" vocab={{ topics: topics.map((t) => ({ id: t.id, name: t.name })) }} placeholder="Try “funding in the last 90 days”" label="Search signals in plain language, or by company or words" />}
          filters={
            <FiltersPopover count={filterCount} keep={keepForFilters}>
              <Field label="Category">
                <Select name="category" defaultValue={filters.category ?? ""} options={[{ value: "", label: "Any category" }, ...SIGNAL_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABEL[c] }))]} />
              </Field>
              <Field label="Kind">
                <Select name="kind" defaultValue={filters.kind ?? ""} options={[{ value: "", label: "Any kind" }, ...kinds.map((k) => ({ value: k, label: kindLabel(k) }))]} />
              </Field>
              <Field label="Confidence">
                <Select name="verification" defaultValue={filters.verification ?? ""} options={[{ value: "", label: "Any" }, ...VERIFICATIONS.map((v) => ({ value: v, label: BADGE_LABEL[v] }))]} />
              </Field>
              <Field label="Status">
                <Select name="status" defaultValue={filters.status ?? ""} options={[{ value: "", label: "Active" }, ...SIGNAL_STATUSES.filter((s) => s !== "active").map((s) => ({ value: s, label: SIGNAL_STATUS_LABEL[s] }))]} />
              </Field>
              <Field label="Topic" className="sm:col-span-2">
                <Select name="topic" defaultValue={filters.topic ?? ""} options={topicOptions(topics)} />
              </Field>
              <Field label="When">
                <Select name="since_days" defaultValue={filters.since_days ?? ""} options={[{ value: "", label: "Any time" }, ...WINDOWS.map((d) => ({ value: d, label: `Last ${d} days` }))]} />
              </Field>
              <Field label="Strength at least (%)">
                <NumberInput name="min_strength" min={0} max={100} defaultValue={filters.min_strength ?? ""} placeholder="Any" />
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
          caption="Buying signals"
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          count={total ? `${n(total)} ${total === 1 ? "signal" : "signals"}` : undefined}
          actions={canEdit ? (r) => <SignalRowMenu slug={slug} id={r.id} status={r.status} title={r.reason ?? r.title} company={r.company_id ? { id: r.company_id, name: r.company_name ?? "this company" } : null} canPay={ws.role === "owner"} /> : undefined}
          empty={
            page > 1 ? (
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title="That's every signal"
                body="There are no more signals after this page."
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
                title="No signals match these filters"
                body="Try fewer filters, a longer time window or part of a name."
                action={
                  <Link href={base} className={buttonClass("secondary")}>
                    Clear filters
                  </Link>
                }
              />
            ) : (
              <EmptyState
                icon={<IconTarget />}
                title="No buying signals yet"
                body="climbOS checks the companies on a deal or in a list every week: hiring, funding, leadership, news, website and registry changes. They show up here as they're found."
                action={
                  <Link href={`/app/${slug}/leads/companies`} className={buttonClass("secondary")}>
                    Open Companies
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
