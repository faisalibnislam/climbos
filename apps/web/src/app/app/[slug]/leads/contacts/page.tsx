import type { Metadata } from "next";
import { AssistantRows } from "@/components/assistant/rows";
import Link from "next/link";
import { SelectRow } from "@/components/manual-run/selection";
import { PeopleSelectionBar } from "@/components/leads/people-selection-bar";
import { PersonRowMenu } from "@/components/leads/person-row-menu";
import { AddPersonButton } from "@/components/leads/add-person-dialog";
import { PeopleMoreMenu } from "@/components/leads/people-export-delete";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Banner, DataTable, DataTableToolbar, EmptyState, FilterTag, PageBody, Pill, Tooltip, buttonClass, type Column } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { CopyValue, EmailText } from "@/components/ui/copy-value";
import {
  CONTACTED,
  CONTACTED_LABEL,
  PAGE_SIZE,
  defaultDir,
  isUuid,
  pageLinks,
  pageOf,
  param,
  peopleFilter,
  readPeopleSort,
  readSortDir,
  sortChanges,
  withParams,
  type PeopleSort,
  type SearchParams,
} from "@/lib/leads-filters";
import { ColumnChooser } from "@/components/leads/column-chooser";
import { LastContacted, Pager, SortHeader, hiddenColumns } from "@/components/leads/table-basics";
import { must } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { emailBadge } from "../companies/score-tone";
import { PageSkeleton } from "../../page-header";
import { ScrollToHash } from "../../scroll-to-hash";
import { DuplicatesBanner } from "../duplicates/banner";
import { IntentBadge } from "../intent/intent-badge";
import { LinkMenu } from "../toolbar";
import { SmartUrlSearch } from "../smart-url-search";
import { roleSinceText, type TimeInRolePreset } from "@climbos/leads/directory-fields";
import { PeopleFilters } from "./people-filters";
import { FiltersPopover } from "../toolbar";
import { LEAD_FACT_KEYS, leadFactsFilter } from "@/lib/lead-facts-filter";
import { LeadFactFields } from "@/components/leads/lead-fact-fields";
import { MarksProvider, OwnerCell, OwnerFilterField, StatusFilterField, StatusPill, TagPills, TagsFilterField } from "@/components/leads/lead-marks";
import { loadMarks, tagsOf } from "@/lib/lead-marks-data";
import { ownerName, ownerText, readOwner, readStatuses, readTags, statusText, tagsText, type Tag } from "@/lib/lead-marks";

export const metadata: Metadata = { title: "People" };

type Search = Promise<SearchParams>;

export default function Contacts({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} header={false} label="Loading people" />}>
      <ContactsContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const consentLabel = { opted_in: ["Opted in", "good"], customer: ["Customer", "good"], legitimate_interest: ["Business interest", "info"], none: ["No consent yet", "neutral"] } as const;

type PersonRow = {
  id: string;
  full_name: string | null;
  role: string | null;
  email: string | null;
  phone?: string | null;
  linkedin_url?: string | null;
  email_status: string | null;
  email_check: unknown;
  consent: string;
  company_id: string | null;
  company_name: string | null;
  company_intent_score: number | null;
  company_intent_reasons: unknown;
  intent_score: number | null;
  intent_reasons: unknown;
  created_at: string;
  job_start_date?: string | null;
  last_contacted_at?: string | null;
  /** Owner, lead status and tags (lib/lead-marks.ts), added after the search. */
  assignee?: string | null;
  lead_status?: string;
  tags?: Tag[];
  k1: number;
  total: number;
};

/** The sort menu's words for each sort and direction. */
function sortLabel(sort: PeopleSort, dir: "asc" | "desc"): string {
  switch (sort) {
    case "new":
      return dir === "desc" ? "Newest" : "Oldest";
    case "intent":
      return dir === "desc" ? "Highest intent" : "Lowest intent";
    case "name":
      return dir === "asc" ? "Name, A to Z" : "Name, Z to A";
    case "company":
      return dir === "asc" ? "Company, A to Z" : "Company, Z to A";
    case "contacted":
      return dir === "desc" ? "Last contacted" : "Longest since contact";
  }
}

const n = (x: number) => x.toLocaleString("en-GB");

async function ContactsContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const sort = readPeopleSort(sp);
  const dir = readSortDir(sp, sort);
  const q = param(sp, "q");
  const page = pageOf(sp);
  const listParam = param(sp, "list");
  // People are paged in the database (contact_search, migration 20261226400000: any sort, either way, by page).
  // Smart search's chips (role, roles, seniority, has_email; migration 20261217100000), Last contacted, and a list of people (?list=).
  const people = peopleFilter(sp);
  // The Time in role counts follow the other filters (migration 20261221100000).
  const [res, countsRes, listsRes, settingsRes, marks] = await Promise.all([
    supabase.rpc("contact_search", { ws: ws.id, q: q || null, sort, after: null, lim: PAGE_SIZE, f: people.f, off: (page - 1) * PAGE_SIZE, dir }),
    supabase.rpc("contact_filter_counts", { ws: ws.id, q: q || null, f: people.f }),
    // Lists of people: the list switcher, and Add to list's choices.
    supabase.from("lead_lists").select("id, name").eq("workspace_id", ws.id).eq("entity", "people").order("name").limit(200),
    // The columns this person hid (user_settings.table_columns).
    supabase.from("user_settings").select("table_columns").maybeSingle(),
    // The team and the workspace's tags (owner, status and tag controls).
    loadMarks(supabase, ws.id),
  ]);
  const peopleLists = (listsRes.data ?? []) as { id: string; name: string }[];
  const activeList = peopleLists.find((l) => l.id === listParam) ?? null;
  const hidden = hiddenColumns((settingsRes.data as { table_columns?: unknown } | null)?.table_columns, "people");
  const roleCounts = ((countsRes.data as { time_in_role?: Partial<Record<TimeInRolePreset, number>> } | null)?.time_in_role ?? null);
  const found = (must(res, "people", []) as PersonRow[]).map((r) => ({ ...r, total: Number(r.total) }));
  // Phone and LinkedIn for this page's people (contact_search doesn't return them): nothing about a person is hidden.
  // And each one's owner, lead status and tags.
  const [extra, tagMap] = await Promise.all([
    found.length ? supabase.from("contacts").select("id, phone, linkedin_url, assignee, lead_status").in("id", found.map((r) => r.id)) : null,
    tagsOf(supabase, "person", found.map((r) => r.id)),
  ]);
  const more = new Map(((extra?.data ?? []) as { id: string; phone: string | null; linkedin_url: string | null; assignee: string | null; lead_status: string }[]).map((x) => [x.id, x]));
  const tagById = new Map(marks.tags.map((t) => [t.id, t]));
  // For the selection bar: campaigns that can still take people.
  const campaignsRes = ws.role !== "viewer" ? await supabase.from("outreach_batches").select("id, name").eq("workspace_id", ws.id).in("status", ["draft", "pending"]).order("created_at", { ascending: false }).limit(50) : null;
  const listNames = peopleLists.map((l) => l.name);
  const draftCampaigns = (campaignsRes?.data ?? []) as { id: string; name: string }[];
  const rows = found.map((r) => ({
    ...r,
    phone: more.get(r.id)?.phone ?? null,
    linkedin_url: more.get(r.id)?.linkedin_url ?? null,
    assignee: more.get(r.id)?.assignee ?? null,
    lead_status: more.get(r.id)?.lead_status ?? "new",
    tags: (tagMap.get(r.id) ?? []).map((id) => tagById.get(id)).filter((t): t is Tag => !!t),
  }));
  const marksCtx = { slug, ...marks };
  const memberNames = new Map(marks.members.map((m) => [m.id, m.name]));
  const tagNames = new Map(marks.tags.map((t) => [t.id, t.name]));
  const ownerF = readOwner(sp);
  const statusF = readStatuses(sp);
  const tagsF = readTags(sp);
  // Owner, lead status and tags, plus country, industry, size, revenue and email status (gap G5).
  const MARK_KEYS: string[] = ["owner", "status", "tags", "tag_mode", ...LEAD_FACT_KEYS];
  const facts = leadFactsFilter(sp);
  // The Filters popover keeps every other param (search, sort, list, chips) and replaces these.
  const keepForMarks: [string, string][] = Object.entries(sp).flatMap(([k, v]) =>
    MARK_KEYS.includes(k) || k === "page" || k === "after" || k === "erased" ? [] : (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string").map((x) => [k, x] as [string, string]),
  );
  const markChips: { key: string; text: string; clear: Record<string, string | null> }[] = [
    ...(ownerF ? [{ key: "owner", text: ownerText(ownerF, memberNames), clear: { owner: null } }] : []),
    ...(statusF.length ? [{ key: "status", text: statusText(statusF.join(",")), clear: { status: null } }] : []),
    ...(tagsF.ids.length ? [{ key: "tags", text: tagsText(tagsF.ids, tagsF.all, tagNames), clear: { tags: null, tag_mode: null } }] : []),
  ];
  const filtered = !!(q || people.tags.length || markChips.length);
  const total = rows[0]?.total ?? 0;
  const base = `/app/${slug}/leads/contacts`;
  // Every change but paging goes back to page 1 (and drops the old keyset cursor and the erased note).
  const at = (changes: Record<string, string | null>) => withParams(base, sp, { page: null, after: null, erased: null, ...changes });
  const pager = pageLinks(base, sp, page, total);
  const sortHead = (key: PeopleSort, label: string) => (
    <SortHeader label={label} active={sort === key} dir={dir} href={at(sortChanges(key, sort === key ? (dir === "asc" ? "desc" : "asc") : defaultDir(key), "new"))} />
  );
  const contacted = param(sp, "contacted");

  const canEdit = ws.role !== "viewer";
  const allColumns: Column<PersonRow>[] = [
    // Tick people to Enrich them or check their companies' buying intent (SelectionRunBar below).
    ...(canEdit ? [{ key: "select", header: <span className="sr-only">Select</span>, width: "w-8", cell: (p: PersonRow) => <SelectRow scope="people" id={p.id} value={p.id} label={p.full_name || p.email || "this person"} /> }] : []),
    {
      key: "name",
      header: sortHead("name", "Name"),
      cell: (p) => (
        <span id={`contact-${p.id}`} className="flex min-w-0 scroll-mt-20 flex-col">
          <Link href={`${base}/${p.id}`} className="truncate font-medium hover:underline">
            {p.full_name || p.email || "Unnamed"}
          </Link>
          {p.role ? <span className="truncate text-meta font-normal text-fg-2">{p.role}</span> : null}
          {roleSinceText(p.job_start_date) ? <span className="tnum truncate text-meta font-normal text-fg-2">{roleSinceText(p.job_start_date)}</span> : null}
          {p.linkedin_url ? (
            <CopyValue value={p.linkedin_url} label={`LinkedIn address for ${p.full_name || "this person"}`} open={p.linkedin_url}>
              <a href={p.linkedin_url} target="_blank" rel="noreferrer" className="text-meta font-normal text-sage hover:underline">
                LinkedIn
              </a>
            </CopyValue>
          ) : null}
        </span>
      ),
    },
    {
      key: "company",
      header: sortHead("company", "Company"),
      cell: (p) =>
        p.company_id && p.company_name ? (
          <Link href={`/app/${slug}/leads/companies/${p.company_id}`} className="block max-w-48 truncate hover:underline">
            {p.company_name}
          </Link>
        ) : null,
    },
    {
      key: "intent",
      header: sortHead("intent", "Intent"),
      width: "w-28",
      cell: (p) =>
        p.intent_score !== null ? (
          <IntentBadge score={p.intent_score} reasons={p.intent_reasons} />
        ) : (
          <IntentBadge score={p.company_intent_score} reasons={p.company_intent_reasons} via={p.company_name ? `From ${p.company_name}` : undefined} />
        ),
    },
    {
      key: "email",
      header: "Email and phone",
      priority: 2,
      cell: (p) => {
        if (!p.email && !p.phone) return null;
        const b = p.email ? emailBadge(p.email_status, p.email_check) : null;
        return (
          <span className="flex min-w-0 flex-col gap-0.5">
            {p.email && b ? (
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                <CopyValue value={p.email} label={`email for ${p.full_name || "this person"}`}>
                  <EmailText email={p.email} keep />
                </CopyValue>
                <Tooltip content={b.title}>
                  <span className="shrink-0">
                    <Pill tone={b.tone}>{b.label}</Pill>
                  </span>
                </Tooltip>
              </span>
            ) : null}
            {p.phone ? (
              <CopyValue value={p.phone} label={`phone for ${p.full_name || "this person"}`}>
                <span className="tnum whitespace-nowrap text-fg-2">{p.phone}</span>
              </CopyValue>
            ) : null}
          </span>
        );
      },
    },
    {
      key: "contacted",
      header: sortHead("contacted", "Last contacted"),
      width: "w-36",
      priority: 2,
      cell: (p) => <LastContacted at={p.last_contacted_at} />,
    },
    {
      key: "consent",
      header: "Permission",
      priority: 3,
      cell: (p) => {
        const [label, tone] = consentLabel[p.consent as keyof typeof consentLabel] ?? consentLabel.none;
        return <Pill tone={tone}>{label}</Pill>;
      },
    },
    { key: "owner", header: "Owner", width: "w-32", priority: 2, cell: (p) => <OwnerCell name={ownerName(marks, p.assignee ?? null)} /> },
    { key: "status", header: "Lead status", width: "w-32", priority: 2, cell: (p) => <StatusPill status={p.lead_status ?? "new"} /> },
    { key: "tags", header: "Tags", priority: 3, cell: (p) => <TagPills list={p.tags ?? []} /> },
  ];
  // The sorted column's header says so (aria-sort); "new" sorts by no column.
  const sortedKey: Record<string, PeopleSort> = { name: "name", company: "company", intent: "intent", contacted: "contacted" };
  const columns = allColumns
    .filter((c) => !hidden.includes(c.key))
    .map((c) => (sortedKey[c.key] === sort ? { ...c, sorted: dir === "asc" ? ("ascending" as const) : ("descending" as const) } : c));
  const listItems = [
    { label: "All people", href: at({ list: null }), active: !listParam },
    ...peopleLists.map((l) => ({ label: l.name, href: at({ list: l.id }), active: l.id === activeList?.id })),
    { label: "", separator: true },
    { label: "All lists", href: `/app/${slug}/leads/lists` },
  ];
  const contactedItems = [
    { label: "Any time", href: at({ contacted: null }), active: !contacted },
    ...CONTACTED.map((c) => ({ label: CONTACTED_LABEL[c], href: at({ contacted: c }), active: contacted === c })),
  ];
  const sortItems = (["new", "intent", "name", "company", "contacted"] as const).flatMap((s) => {
    const other = defaultDir(s) === "asc" ? "desc" : "asc";
    return [
      { label: sortLabel(s, defaultDir(s)), href: at(sortChanges(s, defaultDir(s), "new")), active: sort === s && dir === defaultDir(s) },
      ...(s === "new" || s === "contacted" ? [{ label: sortLabel(s, other), href: at(sortChanges(s, other, "new")), active: sort === s && dir === other }] : []),
    ];
  });
  const listMissing = isUuid(listParam) && !activeList;

  return (
    <PageBody>
      <MarksProvider value={marksCtx}>
      <AssistantRows type="contact" visible={rows.map((r) => r.id)} />
      <Suspense fallback={null}>
        <DuplicatesBanner slug={slug} workspaceId={ws.id} kind="people" />
      </Suspense>
      {param(sp, "erased") === "1" ? <Banner tone="good">Person erased. Their details are gone from this workspace.</Banner> : null}
      <div className="flex flex-col gap-3">
        <DataTableToolbar
          search={<SmartUrlSearch ws={ws.id} page="people" placeholder="Try “CTOs with verified emails”" label="Search people in plain language, or by name, email, job title or company" />}
          filters={<LinkMenu label={activeList?.name ?? (listMissing ? "List not found" : "All people")} items={listItems} />}
          actions={
            <>
              <ColumnChooser table="people" hidden={hidden} />
              {canEdit ? <AddPersonButton slug={slug} /> : null}
              <PeopleMoreMenu slug={slug} />
            </>
          }
          sort={<LinkMenu label={sortLabel(sort, dir)} align="end" items={sortItems} />}
        >
          <PeopleFilters counts={roleCounts} />
          <FiltersPopover count={markChips.length + facts.chips.length} keep={keepForMarks}>
            <LeadFactFields values={facts.f} />
            <OwnerFilterField ctx={marks} value={ownerF} />
            <StatusFilterField value={statusF[0] ?? null} />
            <TagsFilterField tags={marks.tags} value={tagsF.ids} all={tagsF.all} />
          </FiltersPopover>
          <LinkMenu label={contacted && (CONTACTED as readonly string[]).includes(contacted) ? `Last contacted: ${CONTACTED_LABEL[contacted as keyof typeof CONTACTED_LABEL].toLowerCase()}` : "Last contacted"} variant="ghost" items={contactedItems} />
          {filtered ? (
            <>
              {q ? (
                <FilterTag clearHref={at({ q: null })} label={`Remove search: ${q}`}>
                  &quot;{q}&quot;
                </FilterTag>
              ) : null}
              {people.tags.map((t) => (
                <FilterTag key={t.key} clearHref={at({ [t.key]: null })} label={`Remove ${t.label}`}>
                  {t.label}
                </FilterTag>
              ))}
              {markChips.map((t) => (
                <FilterTag key={t.key} clearHref={at(t.clear)} label={`Remove filter: ${t.text}`}>
                  {t.text}
                </FilterTag>
              ))}
            </>
          ) : null}
        </DataTableToolbar>
        <DataTable
          caption={activeList ? `People in ${activeList.name}` : "People"}
          columns={columns}
          rows={rows}
          rowKey={(p) => p.id}
          rowMenu={(p) => (
            <PersonRowMenu
              slug={slug}
              person={p}
              canEdit={canEdit}
              canPay={ws.role === "owner"}
              lists={listNames}
              list={activeList}
              marks={{ owner: p.assignee ?? null, status: p.lead_status ?? "new", tags: (p.tags ?? []).map((t) => t.id) }}
            />
          )}
          count={total ? `${n(total)} ${total === 1 ? "person" : "people"}${activeList ? ` in ${activeList.name}` : ""}` : undefined}
          empty={
            page > 1 ? (
              <EmptyState
                kind="no-results"
                icon={<IconUsers />}
                title="That's everyone"
                body="There are no more people after this page."
                action={
                  <Link href={at({})} className={buttonClass("secondary")}>
                    Back to the first page
                  </Link>
                }
              />
            ) : listMissing ? (
              <EmptyState
                kind="no-results"
                icon={<IconUsers />}
                title="That list isn't here any more"
                body="It may have been deleted, or it's a list of companies."
                action={
                  <Link href={`/app/${slug}/leads/lists`} className={buttonClass("secondary")}>
                    See your lists
                  </Link>
                }
              />
            ) : activeList && !filtered ? (
              <EmptyState
                kind="no-results"
                icon={<IconUsers />}
                title={`${activeList.name} is empty`}
                body="Tick people on All people and press Add to list."
                action={
                  <Link href={at({ list: null })} className={buttonClass("secondary")}>
                    See all people
                  </Link>
                }
              />
            ) : filtered ? (
              <EmptyState
                kind="no-results"
                icon={<IconUsers />}
                title="Nobody matches that search"
                body="Try part of a name, an email or a company."
                action={
                  <Link href={activeList ? withParams(base, {}, { list: activeList.id }) : base} className={buttonClass("secondary")}>
                    Clear search
                  </Link>
                }
              />
            ) : (
              <EmptyState
                icon={<IconUsers />}
                title="No people yet"
                body="People appear when climbOS finds them on a company's website, when someone fills in one of your forms, or when you add them."
                action={
                  canEdit ? (
                    <AddPersonButton slug={slug} />
                  ) : (
                    <Link href={`/app/${slug}/leads/companies`} className={buttonClass("primary", "lg")}>
                      Go to your companies
                    </Link>
                  )
                }
              />
            )
          }
          footer={rows.length ? <Pager links={pager} /> : null}
        />
      </div>
      {canEdit ? <PeopleSelectionBar slug={slug} canPay={ws.role === "owner"} total={total} lists={listNames} campaigns={draftCampaigns} list={activeList} /> : null}
      <ScrollToHash />
      </MarksProvider>
    </PageBody>
  );
}
