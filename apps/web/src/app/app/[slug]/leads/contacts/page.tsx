import type { Metadata } from "next";
import { AssistantRows } from "@/components/assistant/rows";
import Link from "next/link";
import { SelectRow } from "@/components/manual-run/selection";
import { PeopleSelectionBar } from "@/components/leads/people-bulk-actions";
import { PersonRowMenu } from "@/components/leads/person-row-menu";
import { AddPersonButton } from "@/components/leads/add-person-dialog";
import { PeopleMoreMenu } from "@/components/leads/people-export-delete";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { Banner, DataTable, DataTableToolbar, EmptyState, FilterTag, PageBody, Pill, Tooltip, buttonClass, type Column } from "@/components/ui";
import { IconUsers } from "@/components/icons";
import { CopyValue, EmailText } from "@/components/ui/copy-value";
import { PAGE_SIZE, decodeCursor, encodeCursor, param, peopleFilter, sqlCursor, withParams, type SearchParams } from "@/lib/leads-filters";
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
  k1: number;
  total: number;
};

const n = (x: number) => x.toLocaleString("en-GB");

async function ContactsContent({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Search }) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const sort = param(sp, "sort") === "intent" ? "intent" : "new";
  const q = param(sp, "q");
  const after = decodeCursor(param(sp, "after", 200));
  // People are keyset-paged in the database (contact_search, migration 20261201020000), so everyone is reachable.
  // Smart search's chips (role, roles, seniority, has_email; migration 20261217100000).
  const people = peopleFilter(sp);
  // The Time in role counts follow the other filters (migration 20261221100000).
  const [res, countsRes] = await Promise.all([
    supabase.rpc("contact_search", { ws: ws.id, q: q || null, sort, after: sqlCursor(after), lim: PAGE_SIZE, f: people.f }),
    supabase.rpc("contact_filter_counts", { ws: ws.id, q: q || null, f: people.f }),
  ]);
  const roleCounts = ((countsRes.data as { time_in_role?: Partial<Record<TimeInRolePreset, number>> } | null)?.time_in_role ?? null);
  const found = (must(res, "people", []) as PersonRow[]).map((r) => ({ ...r, total: Number(r.total) }));
  // Phone and LinkedIn for this page's people (contact_search doesn't return them): nothing about a person is hidden.
  const extra = found.length ? await supabase.from("contacts").select("id, phone, linkedin_url").in("id", found.map((r) => r.id)) : null;
  const more = new Map(((extra?.data ?? []) as { id: string; phone: string | null; linkedin_url: string | null }[]).map((x) => [x.id, x]));
  // For the selection bar: hand-picked lists and campaigns that can still take people.
  const [listsRes, campaignsRes] = ws.role !== "viewer"
    ? await Promise.all([
        supabase.from("lead_lists").select("name").eq("workspace_id", ws.id).eq("kind", "static").order("created_at", { ascending: false }).limit(50),
        supabase.from("outreach_batches").select("id, name").eq("workspace_id", ws.id).in("status", ["draft", "pending"]).order("created_at", { ascending: false }).limit(50),
      ])
    : [null, null];
  const staticLists = ((listsRes?.data ?? []) as { name: string }[]).map((l) => l.name);
  const draftCampaigns = (campaignsRes?.data ?? []) as { id: string; name: string }[];
  const rows = found.map((r) => ({ ...r, phone: more.get(r.id)?.phone ?? null, linkedin_url: more.get(r.id)?.linkedin_url ?? null }));
  const total = rows[0]?.total ?? 0;
  const base = `/app/${slug}/leads/contacts`;
  const nextHref = rows.length === PAGE_SIZE && total > PAGE_SIZE ? withParams(base, sp, { after: encodeCursor(rows.at(-1)!) }) : null;

  const canEdit = ws.role !== "viewer";
  const columns: Column<PersonRow>[] = [
    // Tick people to Enrich them or check their companies' buying intent (SelectionRunBar below).
    ...(canEdit ? [{ key: "select", header: <span className="sr-only">Select</span>, width: "w-8", cell: (p: PersonRow) => <SelectRow scope="people" id={p.id} value={p.id} label={p.full_name || p.email || "this person"} /> }] : []),
    {
      key: "name",
      header: "Name",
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
      header: "Company",
      cell: (p) =>
        p.company_id && p.company_name ? (
          <Link href={`/app/${slug}/leads/companies/${p.company_id}`} className="block max-w-48 truncate hover:underline">
            {p.company_name}
          </Link>
        ) : null,
    },
    {
      key: "intent",
      header: "Intent",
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
      key: "consent",
      header: "Permission",
      priority: 3,
      cell: (p) => {
        const [label, tone] = consentLabel[p.consent as keyof typeof consentLabel] ?? consentLabel.none;
        return <Pill tone={tone}>{label}</Pill>;
      },
    },
  ];

  return (
    <PageBody>
      <AssistantRows type="contact" visible={rows.map((r) => r.id)} />
      <Suspense fallback={null}>
        <DuplicatesBanner slug={slug} workspaceId={ws.id} kind="people" />
      </Suspense>
      {param(sp, "erased") === "1" ? <Banner tone="good">Person erased. Their details are gone from this workspace.</Banner> : null}
      <div className="flex flex-col gap-3">
        <DataTableToolbar
          search={<SmartUrlSearch ws={ws.id} page="people" placeholder="Try “CTOs with verified emails”" label="Search people in plain language, or by name, email, job title or company" />}
          actions={
            <>
              {canEdit ? <AddPersonButton slug={slug} /> : null}
              <PeopleMoreMenu slug={slug} />
            </>
          }
          sort={
            <LinkMenu
              label={sort === "intent" ? "Highest intent" : "Newest"}
              align="end"
              items={[
                { label: "Newest", href: withParams(base, sp, { sort: null, erased: null }), active: sort === "new" },
                { label: "Highest intent", href: withParams(base, sp, { sort: "intent", erased: null }), active: sort === "intent" },
              ]}
            />
          }
        >
          <PeopleFilters counts={roleCounts} />
          {q || people.tags.length ? (
            <>
              {q ? (
                <FilterTag clearHref={withParams(base, sp, { q: null })} label={`Remove search: ${q}`}>
                  &quot;{q}&quot;
                </FilterTag>
              ) : null}
              {people.tags.map((t) => (
                <FilterTag key={t.key} clearHref={withParams(base, sp, { [t.key]: null })} label={`Remove ${t.label}`}>
                  {t.label}
                </FilterTag>
              ))}
            </>
          ) : null}
        </DataTableToolbar>
        <DataTable
          caption="People"
          columns={columns}
          rows={rows}
          rowKey={(p) => p.id}
          rowMenu={(p) => <PersonRowMenu slug={slug} person={p} canEdit={canEdit} canPay={ws.role === "owner"} />}
          count={total ? `${n(total)} ${total === 1 ? "person" : "people"}` : undefined}
          empty={
            q || after || people.tags.length ? (
              <EmptyState
                kind="no-results"
                icon={<IconUsers />}
                title={after ? "That's everyone" : "Nobody matches that search"}
                body={after ? "There are no more people after this page." : "Try part of a name, an email or a company."}
                action={
                  <Link href={base} className={buttonClass("secondary")}>
                    {after ? "Back to the first page" : "Clear search"}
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
          footer={
            after || nextHref ? (
              <>
                {after ? (
                  <Link href={withParams(base, sp, {})} className={buttonClass("secondary", "sm")}>
                    First page
                  </Link>
                ) : null}
                {nextHref ? (
                  <Link href={nextHref} className={buttonClass("secondary", "sm")}>
                    Next page
                  </Link>
                ) : null}
              </>
            ) : null
          }
        />
      </div>
      {canEdit ? <PeopleSelectionBar slug={slug} canPay={ws.role === "owner"} total={total} lists={staticLists} campaigns={draftCampaigns} /> : null}
      <ScrollToHash />
    </PageBody>
  );
}
