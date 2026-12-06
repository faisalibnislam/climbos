import { Suspense, type ReactNode } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, EmptyState, PageBody, PageHeader, PageSkeleton, Section, Skeleton, Stat, StatGrid } from "@/components/ui";
import { IconCoins, IconGlobe, IconInbox, IconSpark } from "@/components/icons";
import { loadApprovalCards, PENDING_COLUMNS, type ApprovalRow } from "@/lib/approvals";
import { formatDate } from "@/lib/format";
import { myProfile, myTimeZone } from "@/lib/me";
import { must, mustCount, mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import type { Person } from "@/lib/user-settings";
import { workspaceBySlug } from "@/lib/workspaces";
import { DoThisNext, GettingStarted, WaitingForYou } from "./overview-cards";
import { gettingStarted } from "@/lib/getting-started";
import { effortLabel } from "./plan/plan-item-parts";
import { RefreshWhileRunning } from "./plan/refresh-while-running";
import { RunAuditForm } from "./plan/run-audit-form";
import { loadPlanItemRuns } from "./plan/plan-item-run";
import { ThisWeek } from "./this-week";
import { HotThisWeek } from "./leads/intent/hot-this-week";
import { IntelSummary } from "./intel-summary";
import { BILLING_HIDDEN } from "@/lib/billing-hidden";
import { leadsFirst } from "@/lib/overview-order";
import { BusinessNumbers } from "./business-numbers";

// The weekly brief's AI action and the first website check run from this page.
export const maxDuration = 60;

export default function Overview({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <OverviewContent params={params} />
    </Suspense>
  );
}

/** How many approval cards the Overview shows before "See all". */
const WAITING_SHOWN = 2;

type Audit = {
  id: string;
  status: string;
  score: number | null;
  finished_at: string | null;
  plan_items: { id: string; key: string; title: string; why: string; effort: keyof typeof effortLabel; status: string; rank: number }[] | null;
};

async function OverviewContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [profileRes, waitingRes, balanceRes, auditsRes, me, tz, membersRes, leadsRes, mailboxesRes, campaignsRes] = await Promise.all([
    supabase.from("business_profiles").select("website_url, goal, business_model, profile").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("approvals").select(PENDING_COLUMNS, { count: "exact" }).eq("workspace_id", ws.id).eq("status", "pending").order("created_at", { ascending: true }).limit(WAITING_SHOWN),
    supabase.rpc("credit_balance", { ws: ws.id }),
    // The newest audits with their plan items, so the plan needs no second round.
    supabase.from("site_audits").select("id, status, score, finished_at, plan_items(id, key, title, why, effort, status, rank)").eq("workspace_id", ws.id).order("started_at", { ascending: false }).limit(3),
    myProfile(),
    myTimeZone(),
    supabase.rpc("workspace_member_profiles", { ws: ws.id }),
    // The getting-started checklist: whether there is one of each (one row at most, no counting).
    supabase.from("contacts").select("id").eq("workspace_id", ws.id).limit(1),
    supabase.from("outreach_mailboxes").select("id").eq("workspace_id", ws.id).limit(1),
    supabase.from("outreach_batches").select("id").eq("workspace_id", ws.id).neq("status", "draft").limit(1),
  ]);
  const profile = must(profileRes, "your business profile");
  const waitingRows = mustRows(waitingRes as { data: unknown[] | null; error: null }, "your approvals") as ApprovalRow[];
  const waitingCount = mustCount(waitingRes, "your approvals");
  const balance = must(balanceRes, "your credits");
  const audits = mustRows(auditsRes as { data: Audit[] | null; error: null }, "your growth plan");
  const people = new Map(mustRows(membersRes as { data: (Person & { id: string })[] | null; error: null }, "your team").map((m) => [m.id, m]));
  const { cards } = await loadApprovalCards(supabase, ws, waitingRows, { tz, people, me: me?.id ?? null });

  const latest = audits[0] ?? null;
  const lastDone = audits.find((a) => a.status === "done") ?? null;
  const running = !!latest && latest.status !== "done" && latest.status !== "failed";
  const top = (lastDone?.plan_items ?? [])
    .filter((i) => i.status === "suggested" || i.status === "accepted")
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 3);
  // Make it happen on the top items: their latest runs.
  const topRuns = await loadPlanItemRuns(supabase, ws.id, top.map((i) => i.id));
  const siteUrl = profile?.website_url ?? "";
  const site = siteUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const canEdit = ws.role !== "viewer";
  const firstName = me?.full_name?.trim().split(/\s+/)[0];
  // Counts the checklist can do without: a failed count just leaves that step undone.
  const steps = gettingStarted(slug, {
    profile,
    siteChecked: !!lastDone,
    leads: leadsRes.data?.length ?? 0,
    mailboxes: mailboxesRes.data?.length ?? 0,
    campaignsSent: campaignsRes.data?.length ?? 0,
  });

  /*
    Extra Overview cards from other areas go here, in the right column under
    "This week" (the buying-intent branch adds "Hot this week"). Build them
    with OverviewCard from ./overview-cards so they match.
  */
  // B2B teams see their leads first; local businesses and shops, the website check (lib/overview-order.ts).
  const leadsOn = leadsFirst(profile);
  const extra: ReactNode[] = leadsOn ? [] : [
    <Suspense key="hot-this-week" fallback={null}>
      <HotThisWeek slug={slug} workspaceId={ws.id} />
    </Suspense>,
    <Suspense key="intelligence" fallback={<Skeleton className="h-64 rounded-card" />}>
      <IntelSummary slug={slug} workspaceId={ws.id} />
    </Suspense>,
  ];

  return (
    <>
      <PageHeader
        title={firstName ? `Good to see you, ${firstName}` : "Good to see you"}
        description={profile?.goal ? `Goal: ${profile.goal}` : "What's waiting for your yes, and what to do this week."}
        actions={
          site ? (
            <ButtonLink href={`/app/${slug}/settings/business`} variant="ghost">
              <IconGlobe /> {site}
            </ButtonLink>
          ) : null
        }
      />
      <PageBody width="dashboard">
        {canEdit ? <GettingStarted steps={steps} /> : null}
        <Suspense fallback={null}>
          <BusinessNumbers slug={slug} workspaceId={ws.id} />
        </Suspense>
        {leadsOn ? (
          <section aria-label="Leads to act on" className="grid items-start gap-section lg:grid-cols-2">
            <Suspense fallback={<Skeleton className="h-48 rounded-card" />}>
              <HotThisWeek slug={slug} workspaceId={ws.id} />
            </Suspense>
            <Suspense fallback={<Skeleton className="h-64 rounded-card" />}>
              <IntelSummary slug={slug} workspaceId={ws.id} />
            </Suspense>
          </section>
        ) : null}
        {!lastDone && !running ? (
          // First run: one job and one button, no row of zero tiles.
          <Section card>
            <EmptyState
              icon={<IconSpark />}
              title={latest?.status === "failed" ? "The last check didn't finish" : "Start with your website"}
              body="climbOS checks your site's search basics and speed, then ranks what to fix first. It takes about a minute."
              action={canEdit ? <RunAuditForm slug={slug} url={siteUrl} label={latest?.status === "failed" ? "Try again" : "Check my website"} align="center" /> : undefined}
            />
          </Section>
        ) : !lastDone ? (
          <Section card title="Your growth plan is on its way" description="climbOS is checking your website now. This page updates when it's done.">
            <RefreshWhileRunning />
          </Section>
        ) : (
          <StatGrid count={BILLING_HIDDEN ? 2 : 3}>
            <Stat label="Waiting for your yes" icon={<IconInbox />} value={waitingCount.toLocaleString("en-GB")} href={`/app/${slug}/approvals`} />
            {/* The Mac app shows no credit counts (lib/billing-hidden.ts). */}
            {BILLING_HIDDEN ? null : <Stat label="Credits" icon={<IconCoins />} value={Number(balance ?? 0).toLocaleString("en-GB")} href={`/app/${slug}/settings/billing`} />}
            <Stat
              label="Site health"
              icon={<IconSpark />}
              value={
                <>
                  {lastDone.score ?? 0}
                  <span className="ml-1 text-meta font-normal text-fg-2">/ 100</span>
                </>
              }
              href={`/app/${slug}/plan`}
              sparkline={
                <span className="flex h-full flex-col justify-end gap-1.5">
                  <span className="block h-1.5 overflow-hidden rounded-full bg-hover">
                    <span className="block h-full rounded-full bg-leaf" style={{ width: `${Math.max(0, Math.min(100, lastDone.score ?? 0))}%` }} />
                  </span>
                  <span className="text-meta text-fg-2">{running ? "Checking again now" : `Checked ${formatDate(lastDone.finished_at, { timeZone: tz })}`}</span>
                </span>
              }
            />
          </StatGrid>
        )}

        <div className="grid items-start gap-section lg:grid-cols-2">
          <WaitingForYou slug={slug} cards={cards} total={waitingCount} canDecide={ws.role === "owner"} />
          <div className="flex min-w-0 flex-col gap-section">
            {lastDone ? <DoThisNext slug={slug} items={top} runs={topRuns} canEdit={canEdit} /> : null}
            <Suspense fallback={<Skeleton className="h-48 rounded-card" />}>
              <ThisWeek slug={slug} workspaceId={ws.id} canEdit={canEdit} />
            </Suspense>
            {extra}
          </div>
        </div>
      </PageBody>
    </>
  );
}
