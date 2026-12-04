import type { Metadata } from "next";
import { RecordMarks } from "@/components/leads/lead-marks";
import { loadMarks, marksOfRecord } from "@/lib/lead-marks-data";
import { ShareButton } from "@/components/desktop/share";
import { Suspense, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { Banner, PageBody, PageHeader, Pill, SegmentedLinks } from "@/components/ui";
import { ManualRunButtons } from "@/components/manual-run/manual-run-buttons";
import { lastRunLine } from "@/lib/manual-run";
import { LinkTabs } from "@/components/ui/link-tabs";
import { createClient, currentUser } from "@/lib/supabase/server";
import { RecordLogMenu } from "@/components/leads/log-interaction";
import { personName, type Person } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import { must, mustRows } from "@/lib/must";
import { PageSkeleton } from "../../../page-header";
import { scoreTone } from "../score-tone";
import { currencySymbol, workspaceCurrency } from "../../currency";
import { IntentBadge } from "../../intent/intent-badge";
import { BandBadge, TrendBadge } from "../../intel/badges";
import { type CompanyValues } from "./company-forms";
import { CompanyActions } from "./company-actions";
import { COMPANY_COLUMNS, COMPANY_GROUPS, COMPANY_TABS, groupOf, readTab, tabHref, type CompanyRow, type CompanyTab, type TabProps } from "./company-shared";
import { DealsTab } from "./tab-deals";
import { CompanyDataTab, ContactsTab, DigitalTab, FinancialsTab, TechnologiesTab } from "./tabs-profile";
import { IntentTab, OpportunitiesTab, OverviewTab, SignalsTab, type ScoresRow } from "./tabs-intel";
import { HistoryTab } from "./tab-history";
import { InfrastructureTab } from "./tab-infra";
import { CompanyTopicSection } from "./company-topic";
import { RemovedBanner } from "./company-removal";

export const metadata: Metadata = { title: "Company" };
export const maxDuration = 60;

type Params = Promise<{ slug: string; id: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export default function CompanyPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={4} />}>
      <CompanyContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LOADING: Record<CompanyTab, string> = {
  overview: "Loading the scores",
  data: "Loading the company's details",
  contacts: "Loading the company's people",
  technologies: "Loading the company's tools",
  infrastructure: "Loading the company's infrastructure",
  financials: "Loading funding, contracts and grants",
  digital: "Loading the company's website readings",
  intent: "Loading buying intent",
  signals: "Loading signals",
  opportunities: "Loading opportunities",
  deals: "Loading the company's deals",
  history: "Loading the company's history",
};

/**
 * A company: the header (name, scores, actions) and six tabs, the groups of its twelve
 * sections. Only the open section's records load, so a big company opens as fast as a small one.
 */
async function CompanyContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const [{ slug, id }, sp] = await Promise.all([params, searchParams]);
  if (!UUID.test(id)) notFound();
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const canEdit = ws.role !== "viewer";
  const tab = readTab(sp.tab);
  const group = groupOf(tab);
  const pageParam = Number(Array.isArray(sp.page) ? sp.page[0] : sp.page);
  const page = Number.isFinite(pageParam) && pageParam >= 1 ? Math.min(Math.floor(pageParam), 200) - 1 : 0;
  const [companyRes, peopleRes, scoresRes, currency, membersRes, me, marks, mine] = await Promise.all([
    supabase.from("companies").select(COMPANY_COLUMNS).eq("id", id).eq("workspace_id", ws.id).maybeSingle(),
    // The header's actions need only names (the Contacts tab reads the rest).
    canEdit ? supabase.from("contacts").select("id, full_name, email").eq("company_id", id).eq("workspace_id", ws.id).order("created_at") : Promise.resolve({ data: [], error: null }),
    supabase.from("company_scores").select("fit, intent, signal, timing, opportunity, band, trend, confidence, topic_ids, explanation, computed_at").eq("company_id", id).eq("workspace_id", ws.id).maybeSingle(),
    // Only the deal form uses the currency, and only editors see it.
    canEdit ? workspaceCurrency(supabase, ws.id) : Promise.resolve("GBP"),
    // Log a call or meeting, New task: who a follow-up or task can be for.
    canEdit ? supabase.rpc("workspace_member_profiles", { ws: ws.id }) : Promise.resolve({ data: [], error: null }),
    canEdit ? currentUser() : Promise.resolve(null),
    // Owner, lead status and tags under the title.
    loadMarks(supabase, ws.id),
    marksOfRecord(supabase, "company", id),
  ]);
  const c = must(companyRes, "the company") as CompanyRow | null;
  if (!c) notFound();
  const people = mustRows(peopleRes as { data: { id: string; full_name: string | null; email: string | null }[] | null; error: null }, "the company's people");
  const scores = must(scoresRes, "the company's scores") as ScoresRow | null;

  const values: CompanyValues = {
    id: c.id,
    name: c.name,
    website: c.website,
    email: c.email,
    phone: c.phone,
    address: c.address,
    city: c.city,
    country: c.country,
    category: c.category,
    notes: c.notes,
    domain: c.domain,
  };
  const personOptions = people.map((p) => ({ id: p.id, name: p.full_name || p.email || "Unnamed" }));
  const members = ((membersRes.data ?? []) as (Person & { id: string })[]).map((m) => ({ id: m.id, name: personName(m) }));
  const base = `/app/${slug}/leads`;
  const props: TabProps = { slug, workspaceId: ws.id, c, canEdit, base };

  let body: ReactNode;
  switch (tab) {
    case "data":
      body = <CompanyDataTab {...props} />;
      break;
    case "contacts":
      body = <ContactsTab {...props} />;
      break;
    case "technologies":
      body = <TechnologiesTab {...props} />;
      break;
    case "infrastructure":
      body = <InfrastructureTab {...props} />;
      break;
    case "financials":
      body = <FinancialsTab {...props} />;
      break;
    case "digital":
      body = <DigitalTab {...props} />;
      break;
    case "intent":
      body = <IntentTab {...props} scores={scores} />;
      break;
    case "signals":
      body = <SignalsTab {...props} page={page} />;
      break;
    case "opportunities":
      body = <OpportunitiesTab {...props} />;
      break;
    case "deals":
      body = <DealsTab {...props} />;
      break;
    case "history":
      body = <HistoryTab {...props} />;
      break;
    default:
      body = (
        <div className="flex flex-col gap-section">
          <OverviewTab {...props} scores={scores} />
          <Suspense fallback={null}>
            <CompanyTopicSection slug={slug} workspaceId={ws.id} companyId={c.id} canEdit={canEdit} />
          </Suspense>
        </div>
      );
  }

  return (
    <>
      <PageHeader
        breadcrumb={[
          { label: "Leads", href: base },
          { label: "Companies", href: `${base}/companies` },
        ]}
        title={c.name}
        record
        description={lastRunLine(c.enriched_at, c.intent_checked_at)}
        tags={
          <>
            {c.fit_score !== null ? (
              <Pill tone={scoreTone(c.fit_score)}>
                <span className="tnum">Score {c.fit_score}</span>
              </Pill>
            ) : null}
            {c.intent_score !== null ? <IntentBadge score={c.intent_score} reasons={c.intent_reasons} /> : null}
            {scores?.band ? <BandBadge band={scores.band} score={scores.intent} /> : null}
            {scores?.trend ? <TrendBadge trend={scores.trend} /> : null}
          </>
        }
        actions={
          <>
            {/* climbOS for Mac: the company through the Mac's Share menu (File › Share… presses it). */}
            <ShareButton text={[c.name, c.website].filter(Boolean).join("\n")} url={c.website} />
            {canEdit ? (
              <>
                {/* Enrich / Re-enrich and Check buying intent: free sources first, paid lookups as a choice (Owner or Admin). */}
                <ManualRunButtons slug={slug} target={{ company_ids: [c.id] }} what={c.name} count={1} canPay={ws.role === "owner"} enrichedAt={c.enriched_at} />
                {/* Log a call or meeting, or add a task (docs/audit-basics-2026-12.md items 6 and 15). */}
                <RecordLogMenu slug={slug} people={personOptions} where={{ companyId: c.id }} members={members} me={me?.id ?? null} taskLinks={{ companyId: c.id }} linkLabel={c.name} />
                {/* Create deal, then the ⋯ menu last. */}
                <CompanyActions slug={slug} company={values} people={personOptions} symbol={currencySymbol(currency)} removed={!!c.removed_at} />
              </>
            ) : null}
          </>
        }
        tabs={<LinkTabs aria-label="Company" items={COMPANY_GROUPS.map((g) => ({ href: tabHref(base, c.id, g.tabs[0]!), label: g.label, active: g.key === group.key }))} />}
      />
      <PageBody>
        <RecordMarks ctx={{ slug, ...marks }} kind="company" id={c.id} name={c.name} owner={mine.owner} status={mine.status} auto={mine.auto} tagIds={mine.tagIds} canEdit={canEdit} />
        {c.removed_at ? <RemovedBanner slug={slug} id={c.id} canEdit={canEdit} /> : null}
        {canEdit && !c.website && !c.domain ? <Banner tone="info">Add their website under Edit details in the ⋯ menu, so climbOS can find people and emails.</Banner> : null}
        {group.tabs.length > 1 ? (
          <div className="max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <SegmentedLinks aria-label={group.label} size="sm" className="w-max max-w-none!" items={group.tabs.map((t) => ({ href: tabHref(base, c.id, t), label: COMPANY_TABS.find((x) => x.key === t)!.label, active: t === tab }))} />
          </div>
        ) : null}
        <Suspense key={`${tab}:${page}`} fallback={<PageSkeleton tiles={0} rows={4} header={false} label={LOADING[tab]} />}>
          {body}
        </Suspense>
      </PageBody>
    </>
  );
}
