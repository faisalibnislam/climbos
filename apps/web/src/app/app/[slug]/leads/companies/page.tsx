import type { Metadata } from "next";
import { ShareLeadsButton } from "../export/share-list";
import { exportHref } from "../export/csv";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { DataTable, DataTableToolbar, EmptyState, FilterTag, Field, NumberInput, PageBody, Pill, Select, Tooltip, buttonClass, inputClass, type Column } from "@/components/ui";
import { SegmentedLinks } from "@/components/ui/segmented";
import { IconTarget } from "@/components/icons";
import { KIND_LABEL, SIGNAL_KINDS, TIER_LABEL, isSignalKind } from "@/lib/intent";
import {
  COMPANY_FILTER_KEYS,
  CONTACTED,
  CONTACTED_LABEL,
  PAGE_SIZE,
  REMOVED_VIEW,
  defaultDir,
  isContacted,
  pageLinks,
  pageOf,
  param,
  readCompanyFilters,
  readCompanySort,
  readSortDir,
  sortChanges,
  sqlFilter,
  withParams,
  type CompanyFilterKey,
  type CompanySort,
  type SavedList,
  type SearchParams,
  type SortDir,
} from "@/lib/leads-filters";
import { ColumnChooser } from "@/components/leads/column-chooser";
import { LastContacted, Pager, SortHeader, hiddenColumns } from "@/components/leads/table-basics";
import { must, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { PageSkeleton } from "../../page-header";
import { DuplicatesBanner } from "../duplicates/banner";
import { IntentBandBadge } from "../intent/intent-badge";
import { FiltersPopover, LinkMenu, MoreGlyph } from "../toolbar";
import { SmartUrlSearch } from "../smart-url-search";
import { BulkBar, RowCheck, SelectAll } from "./bulk-bar";
import { AddCompaniesMenu, CompanyRowMenu, SaveListDialog } from "./menus";
import type { CompaniesView } from "./remove-actions";
import { scoreTone } from "./score-tone";
import { WhyLine } from "@/components/why-line";
import { whyForCompanies } from "@/lib/why-suggested";
import { TopicGroups } from "./topic-groups";
import { TechFilterFields } from "./tech-filters";
import { TECH_GAP_LABEL, isTechGap } from "@climbos/leads/intel";
import { techList } from "@/lib/leads-filters";
import { leadFactText } from "@/lib/lead-facts-filter";
import { EMPLOYEE_BANDS } from "@/lib/directory-search";
import { LeadFactFields } from "@/components/leads/lead-fact-fields";
import { CopyValue, EmailText } from "@/components/ui/copy-value";
import { MarksProvider, OwnerCell, OwnerFilterField, StatusFilterField, StatusPill, TagPills, TagsFilterField } from "@/components/leads/lead-marks";
import { loadMarks, tagsOf } from "@/lib/lead-marks-data";
import { ownerName, ownerText, readOwner, readStatuses, readTags, statusText, tagsText, type Tag } from "@/lib/lead-marks";

export const metadata: Metadata = { title: "Companies" };
export const maxDuration = 120;

type Params = Promise<{ slug: string }>;
type Search = Promise<SearchParams>;

export default function Companies({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Loading companies" />}>
      <CompaniesContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

type CompanyRow = {
  id: string;
  name: string;
  domain: string | null;
  website: string | null;
  city: string | null;
  category: string | null;
  email: string | null;
  phone: string | null;
  tools: string[] | null;
  enriched_at: string | null;
  fit_score: number | null;
  intent_score: number | null;
  intent_reasons: unknown;
  /** From company_scores (intelligence step 1), added after the search. */
  intent_band?: string | null;
  intent_value?: number | null;
  intent_why?: string[];
  hiring: { open_roles?: number; more?: boolean } | null;
  people: number;
  created_at: string;
  last_contacted_at?: string | null;
  /** Owner, lead status and tags (lib/lead-marks.ts), added after the search. */
  assignee?: string | null;
  lead_status?: string;
  lead_status_manual?: boolean;
  /** The company's industry and size from its facts (gap G5), added after the search. */
  industry?: string | null;
  employees?: string | null;
  tags?: Tag[];
  k1: number;
  k2: number;
  total: number;
};

/** The sort menu's words for each sort and direction. */
function sortLabel(sort: CompanySort, dir: SortDir): string {
  const down = dir === defaultDir(sort);
  switch (sort) {
    case "score":
      return down ? "Best score" : "Lowest score";
    case "intent":
      return down ? "Highest intent" : "Lowest intent";
    case "priority":
      return down ? "Best fit and intent" : "Least fit and intent";
    case "new":
      return down ? "Newest" : "Oldest";
    case "name":
      return down ? "Name, A to Z" : "Name, Z to A";
    case "contacted":
      return down ? "Last contacted" : "Longest since contact";
  }
}

/** Names the owner and tag chips need. */
type ChipNames = { topics?: ReadonlyMap<string, string>; members?: ReadonlyMap<string, string>; tags?: ReadonlyMap<string, string>; tagsAll?: boolean };

/** The words on an active filter's tag. */
function tagText(k: CompanyFilterKey, v: string, names: ChipNames = {}): string {
  const topics = names.topics ?? new Map<string, string>();
  switch (k) {
    case "q":
      return `"${v}"`;
    case "category":
      return `Category: ${v}`;
    case "city":
      return `City: ${v}`;
    case "min_score":
      return `Score ${v} or more`;
    case "has_email":
      return v === "verified" ? "Has a checked person" : "Has a company email";
    case "enriched":
      return v === "yes" ? "Enriched" : "Not enriched";
    case "intent":
      return v === "any" ? "Has buying signals" : `Intent: ${TIER_LABEL[v as keyof typeof TIER_LABEL] ?? v}`;
    case "signal":
      return `Signal: ${isSignalKind(v) ? KIND_LABEL[v] : v}`;
    case "topic":
      return v === "none" ? "Not in a topic group" : `Topic: ${topics.get(v) ?? "a group that was regrouped"}`;
    case "tech_any":
      return `Uses ${techList(v).join(" or ")}`;
    case "tech_all":
      return `Uses ${techList(v).join(" and ")}`;
    case "tech_none":
      return `Doesn't use ${techList(v).join(" or ")}`;
    case "tech_missing":
      return techList(v)
        .filter(isTechGap)
        .map((g) => TECH_GAP_LABEL[g])
        .join(", ");
    case "tech_outdated":
      return v === "eol" ? "A version past its end of life" : "An outdated version";
    case "contacted":
      return `Last contacted: ${isContacted(v) ? CONTACTED_LABEL[v].toLowerCase() : v}`;
    case "owner":
      return ownerText(v, names.members ?? new Map());
    case "status":
      return statusText(v);
    case "tags":
      return tagsText(v.split(","), !!names.tagsAll, names.tags ?? new Map());
    case "tag_mode":
      return "All tags";
    case "country":
    case "industry":
    case "size":
    case "revenue":
    case "email_status":
      return leadFactText(k, v);
  }
}

const n = (x: number) => x.toLocaleString("en-GB");

/** A fact's value ({ industry: { value: "Software" } }), or null. */
function factValue(facts: unknown, k: string): string | null {
  const f = facts && typeof facts === "object" ? (facts as Record<string, unknown>)[k] : null;
  const v = f && typeof f === "object" ? (f as Record<string, unknown>).value : null;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** "120" from a head count, else the band ("51-200"), else null. */
function employeesText(facts: unknown): string | null {
  const f = facts && typeof facts === "object" ? (facts as Record<string, unknown>).employees : null;
  const count = f && typeof f === "object" ? Number((f as Record<string, unknown>).count) : NaN;
  if (Number.isFinite(count) && count > 0) return n(count);
  const band = factValue(facts, "employees");
  return band ? (EMPLOYEE_BANDS.find((b) => b.value === band)?.label ?? band) : null;
}

/** The address's params as pairs, without the page cursor. */
const pairsOf = (sp: SearchParams, drop: string[] = []) =>
  Object.entries(sp).flatMap(([k, v]) => (k === "after" || drop.includes(k) || v === undefined ? [] : (Array.isArray(v) ? v : [v]).map((x) => [k, x] as [string, string])));

async function CompaniesContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const sort = readCompanySort(sp);
  const dir = readSortDir(sp, sort);
  const page = pageOf(sp);
  const listParam = param(sp, "list");
  // Group by topic (stage 2c item 12): the groups instead of the list.
  const byTopic = param(sp, "view") === "topics";

  // One round: the lists and the page of companies together. The database applies a list in
  // the address itself (company_search, migration 20261201020000), so nothing waits for the lists.
  // Lists of companies only (lists of people open on People). Paged by offset (?page=), any sort either way
  // (company_search, migration 20261226400000).
  const [listsRes, pageRes, topicsRes, settingsRes, marks] = await Promise.all([
    supabase.from("lead_lists").select("id, name, kind, filters").eq("workspace_id", ws.id).eq("entity", "companies").order("name"),
    supabase.rpc("company_search", { ws: ws.id, f: sqlFilter(sp), sort, after: null, lim: byTopic ? 1 : PAGE_SIZE, off: byTopic ? 0 : (page - 1) * PAGE_SIZE, dir }),
    supabase.from("topic_clusters").select("id, label, size").eq("workspace_id", ws.id).order("size", { ascending: false }).limit(200),
    // The columns this person hid (user_settings.table_columns).
    supabase.from("user_settings").select("table_columns").maybeSingle(),
    // The team and the workspace's tags (owner, status and tag controls).
    loadMarks(supabase, ws.id),
  ]);
  const hidden = hiddenColumns((settingsRes.data as { table_columns?: unknown } | null)?.table_columns, "companies");
  const topicOptions = ((topicsRes.data ?? []) as { id: string; label: string; size: number }[]).filter((t) => t.size > 0);
  const topicNames = new Map(topicOptions.map((t) => [t.id, t.label]));
  const lists = mustRows(listsRes, "lists") as SavedList[];
  const rows0 = (must(pageRes, "companies", []) as CompanyRow[]).map((r) => ({ ...r, total: Number(r.total), people: Number(r.people) }));
  // The intent band and the evidence behind it, for this page's companies only (company_scores, step 1).
  // And why each is suggested: the business profile parts it matches (lib/why-suggested.ts).
  // And each one's owner, lead status and tags.
  const pageIds = rows0.map((r) => r.id);
  const [bandsRes, whys, marksRes, tagMap] = await Promise.all([
    rows0.length ? supabase.from("company_scores").select("company_id, band, intent, why:explanation->intent->positives").in("company_id", pageIds) : Promise.resolve({ data: [] }),
    whyForCompanies(supabase, ws.id, pageIds),
    rows0.length ? supabase.from("companies").select("id, assignee, lead_status, lead_status_manual, facts").in("id", pageIds) : Promise.resolve({ data: [] }),
    tagsOf(supabase, "company", pageIds),
  ]);
  const bands = new Map(((bandsRes.data ?? []) as { company_id: string; band: string | null; intent: number | null; why: unknown }[]).map((b) => [b.company_id, b]));
  const marksOf = new Map(((marksRes.data ?? []) as { id: string; assignee: string | null; lead_status: string; lead_status_manual: boolean; facts: unknown }[]).map((m) => [m.id, m]));
  const tagById = new Map(marks.tags.map((t) => [t.id, t]));
  const rows = rows0.map((r) => {
    const b = bands.get(r.id);
    const m = marksOf.get(r.id);
    return {
      ...r,
      intent_band: b?.band ?? null,
      intent_value: b?.intent ?? null,
      intent_why: Array.isArray(b?.why) ? (b.why as unknown[]).filter((x): x is string => typeof x === "string") : [],
      assignee: m?.assignee ?? null,
      lead_status: m?.lead_status ?? "new",
      lead_status_manual: !!m?.lead_status_manual,
      industry: factValue(m?.facts, "industry") ?? r.category,
      employees: employeesText(m?.facts),
      tags: (tagMap.get(r.id) ?? []).map((id) => tagById.get(id)).filter((t): t is Tag => !!t),
    };
  });
  const memberNames = new Map(marks.members.map((m) => [m.id, m.name]));
  const tagNames = new Map(marks.tags.map((t) => [t.id, t.name]));
  const marksCtx = { slug, ...marks };
  const activeList = lists.find((l) => l.id === listParam) ?? null;
  // Removed from Companies (?list=removed): hidden everywhere else, kept here to restore.
  const removedView = !activeList && listParam === REMOVED_VIEW;
  const view: CompaniesView = removedView
    ? { kind: "removed" }
    : activeList
      ? { kind: activeList.kind === "static" ? "list" : "filter", id: activeList.id, name: activeList.name }
      : { kind: "all" };
  const viewName = removedView ? "Removed" : (activeList?.name ?? "All companies");
  const filters = readCompanyFilters(sp, activeList);
  const own = readCompanyFilters(sp);
  const total = rows[0]?.total ?? 0;
  const canEdit = ws.role !== "viewer";
  const base = `/app/${slug}/leads/companies`;
  const query = new URLSearchParams(pairsOf(sp)).toString();
  const filtered = Object.keys(filters).length > 0 || !!activeList || removedView;
  const pager = pageLinks(base, sp, page, total);
  // Every change but paging goes back to page 1 (and drops the old keyset cursor).
  const at = (changes: Record<string, string | null>) => withParams(base, sp, { page: null, after: null, ...changes });
  const sortHead = (key: CompanySort, label: string) => (
    <SortHeader label={label} active={sort === key} dir={dir} href={at(sortChanges(key, sort === key ? (dir === "asc" ? "desc" : "asc") : defaultDir(key), "score"))} />
  );

  // The params the search and the filters popover keep when they change.
  const keepForFilters: [string, string][] = [
    ["q", own.q ?? ""],
    ["sort", param(sp, "sort")],
    ["dir", param(sp, "dir")],
    ["list", listParam],
  ];
  const filterCount = COMPANY_FILTER_KEYS.filter((k) => k !== "q" && k !== "tag_mode" && own[k]).length;
  const viewItems = [
    { href: withParams(base, sp, { view: null, after: null }), label: "List", active: !byTopic },
    { href: withParams(base, {}, { view: "topics" }), label: "Group by topic", active: byTopic },
  ];

  const allColumns: Column<CompanyRow>[] = [
    {
      key: "company",
      header: sortHead("name", "Company"),
      cell: (c) => {
        const sub = [c.category, c.city].filter(Boolean).join(", ");
        return (
          <span className="flex min-w-0 flex-col">
            <span className="flex min-w-0 items-center gap-1.5">
              <Link href={`${base}/${c.id}`} className="truncate font-medium hover:underline">
                {c.name}
              </Link>
              {c.hiring?.open_roles ? (
                <Tooltip content={`${c.hiring.open_roles}${c.hiring.more ? "+" : ""} open roles on their job board`}>
                  <span className="shrink-0">
                    <Pill tone="good">Hiring</Pill>
                  </span>
                </Tooltip>
              ) : null}
            </span>
            {sub ? <span className="truncate text-meta font-normal text-fg-2">{sub}</span> : null}
            <WhyLine text={whys.get(c.id)} />
          </span>
        );
      },
    },
    {
      key: "score",
      header: sortHead("score", "Score"),
      width: "w-24",
      cell: (c) =>
        c.fit_score === null ? null : (
          <Pill tone={scoreTone(c.fit_score)}>
            <span className="tnum">{c.fit_score}</span>
          </Pill>
        ),
    },
    { key: "intent", header: sortHead("intent", "Intent"), width: "w-28", cell: (c) => <IntentBandBadge band={c.intent_band} score={c.intent_value} reasons={c.intent_why} fallback={{ score: c.intent_score, reasons: c.intent_reasons }} /> },
    {
      key: "contact",
      header: "Contact",
      priority: 2,
      cell: (c) =>
        c.email || c.phone || c.domain ? (
          <span className="flex min-w-0 max-w-72 flex-col">
            {c.email ? (
              <CopyValue value={c.email} label={`email for ${c.name}`}>
                <EmailText email={c.email} keep />
              </CopyValue>
            ) : null}
            {c.phone ? (
              <CopyValue value={c.phone} label={`phone for ${c.name}`}>
                <span className="tnum min-w-0 whitespace-nowrap">{c.phone}</span>
              </CopyValue>
            ) : null}
            {c.domain ? (
              // Copy and ↗ (opens the site in the browser); the row's own links open the climbOS record.
              <CopyValue value={c.domain} label={`website for ${c.name}`} open={c.website ?? c.domain} className={c.email || c.phone ? "text-meta text-fg-2" : ""}>
                <span className="min-w-0 [overflow-wrap:anywhere]">{c.domain}</span>
              </CopyValue>
            ) : null}
          </span>
        ) : null,
    },
    {
      key: "people",
      header: "People",
      align: "right",
      width: "w-24",
      priority: 2,
      cell: (c) => (c.people ? n(c.people) : c.enriched_at ? "0" : <span className="text-meta text-fg-2">Not yet</span>),
    },
    { key: "industry", header: "Industry", width: "w-40", priority: 3, cell: (c) => c.industry ?? <span className="text-meta text-fg-2">Not known</span> },
    { key: "employees", header: "Employees", width: "w-28", priority: 3, cell: (c) => c.employees ?? <span className="text-meta text-fg-2">Not known</span> },
    {
      key: "contacted",
      header: sortHead("contacted", "Last contacted"),
      width: "w-36",
      priority: 2,
      cell: (c) => <LastContacted at={c.last_contacted_at} />,
    },
    { key: "owner", header: "Owner", width: "w-32", priority: 2, cell: (c) => <OwnerCell name={ownerName(marks, c.assignee)} /> },
    { key: "status", header: "Lead status", width: "w-32", priority: 2, cell: (c) => <StatusPill status={c.lead_status} /> },
    { key: "tags", header: "Tags", priority: 3, cell: (c) => <TagPills list={c.tags ?? []} /> },
    {
      key: "tools",
      header: "Tools",
      priority: 3,
      cell: (c) =>
        c.tools?.length ? (
          <span className="flex max-w-56 flex-wrap gap-1">
            {c.tools.map((t) => (
              <Pill key={t}>{t}</Pill>
            ))}
          </span>
        ) : null,
    },
  ];

  // The sorted column's header says so (aria-sort).
  const sortedKey: Record<string, CompanySort> = { company: "name", score: "score", intent: "intent", contacted: "contacted" };
  const columns = allColumns
    .filter((c) => c.key === "company" || !hidden.includes(c.key))
    .map((c) => (sortedKey[c.key] === sort ? { ...c, sorted: dir === "asc" ? ("ascending" as const) : ("descending" as const) } : c));
  const listItems = [
    { label: "All companies", href: at({ list: null }), active: !activeList && !removedView },
    ...lists.map((l) => ({ label: l.name, hint: l.kind === "filter" ? "Updates itself" : "Picked", href: at({ list: l.id }), active: activeList?.id === l.id })),
    { label: "", separator: true },
    { label: "Removed", hint: "To restore", href: at({ list: REMOVED_VIEW }), active: removedView },
  ];
  const sortItems = (["score", "intent", "priority", "new", "name", "contacted"] as const).flatMap((s) => {
    const other: SortDir = defaultDir(s) === "asc" ? "desc" : "asc";
    return [
      { label: sortLabel(s, defaultDir(s)), href: at(sortChanges(s, defaultDir(s), "score")), active: sort === s && dir === defaultDir(s) },
      ...(s === "contacted" ? [{ label: sortLabel(s, other), href: at(sortChanges(s, other, "score")), active: sort === s && dir === other }] : []),
    ];
  });
  const moreItems = [
    // The view as shown: its list, saved filter or Removed view, and its filters (leads/export/csv.ts).
    { label: "Export these companies", href: exportHref(slug, "companies", { filters: query }), download: true },
    { label: "Export their people", href: exportHref(slug, "people", { companyFilters: query }), download: true },
    { label: "", separator: true },
    { label: "Find duplicates", href: `/app/${slug}/leads/duplicates` },
    { label: "Scoring and buying signals", href: `/app/${slug}/leads/settings` },
  ];

  const chipNames: ChipNames = { topics: topicNames, members: memberNames, tags: tagNames, tagsAll: filters.tag_mode === "all" };
  const tags = COMPANY_FILTER_KEYS.filter((k) => filters[k] && k !== "tag_mode").map((k) => {
    // A filter that comes from the saved list (not the address) clears by leaving the list.
    const fromList = !own[k];
    const text = tagText(k, filters[k]!, chipNames);
    return (
      <FilterTag key={k} clearHref={fromList ? at({ list: null }) : at(k === "tags" ? { tags: null, tag_mode: null } : { [k]: null })} label={`Remove filter: ${text}`}>
        {text}
      </FilterTag>
    );
  });

  if (byTopic) {
    return (
      <PageBody>
        <div className="flex flex-col gap-3">
          <SegmentedLinks aria-label="Companies view" items={viewItems} size="sm" className="self-start" />
          <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Loading topic groups" />}>
            <TopicGroups slug={slug} workspaceId={ws.id} canEdit={canEdit} base={base} total={total} />
          </Suspense>
        </div>
      </PageBody>
    );
  }

  return (
    <PageBody>
      <MarksProvider value={marksCtx}>
      <Suspense fallback={null}>
        <DuplicatesBanner slug={slug} workspaceId={ws.id} kind="companies" />
      </Suspense>
      <div className="flex flex-col gap-3">
        <SegmentedLinks aria-label="Companies view" items={viewItems} size="sm" className="self-start" />
        <DataTableToolbar
          search={<SmartUrlSearch ws={ws.id} page="companies" vocab={{ topics: topicOptions.map((t) => ({ id: t.id, name: t.label })) }} placeholder="Try “logistics companies in London using HubSpot”" label="Search companies in plain language, or by name or website" />}
          filters={
            <>
              <LinkMenu label={viewName} items={listItems} />
              <FiltersPopover count={filterCount} keep={keepForFilters}>
                <Field label="Intent">
                  <Select
                    name="intent"
                    defaultValue={own.intent ?? ""}
                    options={[
                      { value: "", label: "Any intent" },
                      { value: "hot", label: "Hot" },
                      { value: "warm", label: "Warm" },
                      { value: "cold", label: "Cold" },
                      { value: "any", label: "Has buying signals" },
                    ]}
                  />
                </Field>
                {topicOptions.length ? (
                  <Field label="Topic">
                    <Select
                      name="topic"
                      defaultValue={own.topic ?? ""}
                      options={[{ value: "", label: "Any topic" }, ...topicOptions.map((t) => ({ value: t.id, label: `${t.label} (${n(t.size)})` })), { value: "none", label: "Not in a group" }]}
                    />
                  </Field>
                ) : null}
                <Field label="Signal">
                  <Select name="signal" defaultValue={own.signal ?? ""} options={[{ value: "", label: "Any signal" }, ...SIGNAL_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))]} />
                </Field>
                <Field label="Category">
                  <input name="category" defaultValue={own.category ?? ""} placeholder="dentist" maxLength={100} className={inputClass} />
                </Field>
                <Field label="City">
                  <input name="city" defaultValue={own.city ?? ""} placeholder="Leeds" maxLength={100} className={inputClass} />
                </Field>
                <LeadFactFields values={own} />
                <Field label="Score at least">
                  <NumberInput name="min_score" min={0} max={100} defaultValue={own.min_score ?? ""} placeholder="Any" />
                </Field>
                <Field label="Email">
                  <Select
                    name="has_email"
                    defaultValue={own.has_email ?? ""}
                    options={[
                      { value: "", label: "Any" },
                      { value: "any", label: "Has a company email" },
                      { value: "verified", label: "Has a checked person" },
                    ]}
                  />
                </Field>
                <Field label="Enriched">
                  <Select
                    name="enriched"
                    defaultValue={own.enriched ?? ""}
                    options={[
                      { value: "", label: "Enriched or not" },
                      { value: "yes", label: "Enriched" },
                      { value: "no", label: "Not enriched yet" },
                    ]}
                  />
                </Field>
                <Field label="Last contacted">
                  <Select name="contacted" defaultValue={own.contacted ?? ""} options={[{ value: "", label: "Any time" }, ...CONTACTED.map((c) => ({ value: c, label: CONTACTED_LABEL[c] }))]} />
                </Field>
                <OwnerFilterField ctx={marks} value={readOwner(sp)} />
                <StatusFilterField value={readStatuses(sp)[0] ?? null} />
                <TagsFilterField tags={marks.tags} value={readTags(sp).ids} all={readTags(sp).all} />
                <TechFilterFields slug={slug} initial={{ tech_any: own.tech_any, tech_all: own.tech_all, tech_none: own.tech_none, tech_missing: own.tech_missing, tech_outdated: own.tech_outdated }} />
              </FiltersPopover>
            </>
          }
          sort={<LinkMenu label={sortLabel(sort, dir)} items={sortItems} align="end" />}
          actions={
            <>
              <ColumnChooser table="companies" hidden={hidden} />
              {/* On the first run the empty state carries the one primary button. */}
              {canEdit ? <AddCompaniesMenu slug={slug} wsId={ws.id} primary={rows.length > 0 || filtered || page > 1} /> : null}
              {/* climbOS for Mac: the list through the Mac's Share menu (File › Share… presses it). */}
              <ShareLeadsButton slug={slug} filters={query} />
              <LinkMenu label="" ariaLabel="More company actions" icon={<MoreGlyph />} items={moreItems} align="end" />
            </>
          }
        >
          {tags.length ? (
            <>
              {tags}
              {canEdit && Object.keys(own).length ? <SaveListDialog slug={slug} query={query} /> : null}
              <Link href={activeList || removedView ? withParams(base, {}, { list: listParam }) : base} replace scroll={false} className={buttonClass("ghost", "sm")}>
                Clear all
              </Link>
            </>
          ) : null}
        </DataTableToolbar>

        {removedView ? <p className="text-meta text-fg-2">Hidden from Companies, lists and search. Their people and data stay.</p> : null}
        <DataTable
          caption={removedView ? "Removed companies" : activeList ? `Companies in ${activeList.name}` : "Companies"}
          columns={columns}
          rows={rows}
          rowKey={(c) => c.id}
          count={total ? `${n(total)} ${removedView ? "removed" : total === 1 ? "company" : "companies"}${activeList ? ` in ${activeList.name}` : ""}` : undefined}
          selection={canEdit ? { header: <SelectAll />, cell: (c) => <RowCheck id={c.id} label={c.name} /> } : undefined}
          actions={(c) => (
            <CompanyRowMenu
              slug={slug}
              id={c.id}
              name={c.name}
              enriched={!!c.enriched_at}
              canEdit={canEdit}
              canPay={ws.role === "owner"}
              email={c.email}
              phone={c.phone}
              website={c.website ?? c.domain}
              view={view}
              marks={{ owner: c.assignee ?? null, status: c.lead_status ?? "new", tags: (c.tags ?? []).map((t) => t.id) }}
            />
          )}
          empty={
            page > 1 ? (
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title="That's everyone"
                body="There are no more companies after this page."
                action={
                  <Link href={at({})} className={buttonClass("secondary")}>
                    Back to the first page
                  </Link>
                }
              />
            ) : removedView && !Object.keys(own).length ? (
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title="Nothing removed"
                body="Companies you remove show here, ready to restore."
                action={
                  <Link href={base} className={buttonClass("secondary")}>
                    See all companies
                  </Link>
                }
              />
            ) : filtered ? (
              <EmptyState
                kind="no-results"
                icon={<IconTarget />}
                title={activeList && !Object.keys(own).length ? `${activeList.name} is empty` : "No companies match these filters"}
                body={activeList && !Object.keys(own).length ? "Tick companies on All companies and add them to this list." : "Try fewer filters, or part of a name."}
                action={
                  <Link href={base} className={buttonClass("secondary")}>
                    {activeList && !Object.keys(own).length ? "See all companies" : "Clear filters"}
                  </Link>
                }
              />
            ) : (
              <EmptyState
                icon={<IconTarget />}
                title="No companies yet"
                body="Find businesses that fit, and climbOS reads each website for people, emails and the tools they use."
                action={
                  canEdit ? (
                    <Link href={`/app/${slug}/leads`} className={buttonClass("primary", "lg")}>
                      Find businesses
                    </Link>
                  ) : null
                }
              />
            )
          }
          footer={rows.length ? <Pager links={pager} /> : null}
        />
      </div>
      {canEdit && rows.length ? (
        <BulkBar slug={slug} canPay={ws.role === "owner"} total={total} query={query} lists={lists.filter((l) => l.kind === "static").map((l) => l.name)} view={view} />
      ) : null}
      </MarksProvider>
    </PageBody>
  );
}
