import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, PageBody, Pill, Skeleton, Stat, StatGrid } from "@/components/ui";
import { IconArrowRight, IconCoins, IconGlobe, IconInbox, IconSpark, IconTarget } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { effortLabel } from "./plan/plan-item-parts";
import { createClient } from "@/lib/supabase/server";
import { BUSINESS_MODELS, workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "./page-header";
import { ThisWeek } from "./this-week";
import { HotThisWeek } from "./leads/intent/hot-this-week";

// The weekly brief's AI action runs from this page.
export const maxDuration = 60;

export default function Overview({ params }: { params: Promise<{ slug: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <OverviewContent params={params} />
    </Suspense>
  );
}

async function OverviewContent({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();
  const [{ data: profile }, { count: pending }, { data: balance }, { data: audits }] = await Promise.all([
    supabase.from("business_profiles").select("website_url, business_model, goal").eq("workspace_id", ws.id).maybeSingle(),
    supabase.from("approvals").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id).eq("status", "pending"),
    supabase.rpc("credit_balance", { ws: ws.id }),
    supabase.from("site_audits").select("id, status, score, finished_at").eq("workspace_id", ws.id).order("started_at", { ascending: false }).limit(5),
  ]);
  const latest = audits?.[0] ?? null;
  const lastDone = (audits ?? []).find((a) => a.status === "done") ?? null;
  const { data: topItems } = lastDone
    ? await supabase
        .from("plan_items")
        .select("id, title, why, effort, status")
        .eq("audit_id", lastDone.id)
        .in("status", ["suggested", "accepted"])
        .order("rank")
        .limit(3)
    : { data: [] };
  const top = (topItems ?? []) as { id: string; title: string; why: string; effort: keyof typeof effortLabel; status: string }[];
  const running = latest && latest.status !== "done" && latest.status !== "failed";
  const model = BUSINESS_MODELS.find((m) => m.value === profile?.business_model)?.label ?? "Not set";
  const site = profile?.website_url?.replace(/^https?:\/\//, "");

  const canEdit = ws.role !== "viewer";

  return (
    <>
      <PageHeader
        title="Good to see you"
        description={`${ws.name} · ${model}${profile?.goal ? ` · Goal: ${profile.goal}` : ""}`}
        actions={
          <ButtonLink href={`/app/${slug}/settings/business`} variant="ghost">
            <IconGlobe /> {site ?? "Add your website"}
          </ButtonLink>
        }
      />
      <PageBody width="dashboard">
        {/* Only numbers in stat tiles; the website sits in the header. */}
        <StatGrid count={lastDone ? 3 : 2}>
          <Stat label="Waiting for approval" icon={<IconInbox />} value={String(pending ?? 0)} href={`/app/${slug}/approvals`} />
          <Stat label="Credits" icon={<IconCoins />} value={Number(balance ?? 0).toLocaleString("en-GB")} href={`/app/${slug}/settings/billing`} />
          {lastDone ? (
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
                  <span className="text-meta text-fg-2">{running ? "Checking again now…" : `Checked ${formatDate(lastDone.finished_at)}`}</span>
                </span>
              }
            />
          ) : null}
        </StatGrid>

        {lastDone ? (
          <PlanSummary slug={slug} items={top} />
        ) : (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="min-w-0">
                <h2 className="text-section-title">{running ? "Your growth plan is on its way" : "Your first growth plan"}</h2>
                <p className="text-meta text-fg-2">{running ? "climbOS is checking your website now. This page updates when it's done." : "Check your website to build it. It takes a few minutes."}</p>
              </div>
              <Link href={`/app/${slug}/plan`} className="text-ui font-medium text-sage hover:underline">Open growth plan</Link>
            </div>
            <ul>
              {[
                { icon: IconGlobe, title: "A check of your website's search basics and speed" },
                { icon: IconTarget, title: "A health score out of 100" },
                { icon: IconSpark, title: "A ranked plan, with effort and expected impact" },
              ].map(({ icon: Icon, title }) => (
                <li key={title} className="flex items-center gap-3 border-b border-line px-4 py-3 text-ui last:border-0">
                  <span className="grid size-7 place-items-center rounded-control bg-lime-soft text-sage"><Icon /></span>
                  {title}
                </li>
              ))}
            </ul>
          </Card>
        )}

        <Suspense fallback={<Skeleton className="h-48 rounded-card" />}>
          <ThisWeek slug={slug} workspaceId={ws.id} canEdit={canEdit} />
        </Suspense>
        <Suspense fallback={null}><HotThisWeek slug={slug} workspaceId={ws.id} /></Suspense>
      </PageBody>
    </>
  );
}

function PlanSummary({ slug, items }: { slug: string; items: { id: string; title: string; why: string; effort: keyof typeof effortLabel }[] }) {
  const [first, ...rest] = items;
  return (
    <Card className="flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 className="text-section-title">Do this next</h2>
          <Link href={`/app/${slug}/plan`} className="text-ui font-medium text-sage hover:underline">Whole plan</Link>
        </div>
        {first ? (
          <>
            <Link href={`/app/${slug}/plan/${first.id}`} className="group flex flex-col gap-1.5 border-b border-line px-4 py-3 hover:bg-hover">
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-body font-medium">{first.title}</span>
                <Pill tone="good">{effortLabel[first.effort] ?? "Next"}</Pill>
              </span>
              <span className="line-clamp-2 max-w-prose text-meta text-fg-2">{first.why}</span>
              <span className="inline-flex items-center gap-1 text-meta font-medium text-sage group-hover:text-fg">See how <IconArrowRight /></span>
            </Link>
            {rest.map((it) => (
              <Link key={it.id} href={`/app/${slug}/plan/${it.id}`} className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-ui last:border-0 hover:bg-hover">
                <span className="min-w-0 truncate">{it.title}</span>
                <IconArrowRight className="shrink-0 text-fg-3" />
              </Link>
            ))}
          </>
        ) : (
          <div className="flex flex-col items-start gap-2 px-4 py-4 text-ui text-fg-2">
            Every item in your plan is done or set aside. Check your website again to find what&apos;s next.
            <ButtonLink href={`/app/${slug}/plan`} variant="secondary" size="sm">Open growth plan</ButtonLink>
          </div>
        )}
    </Card>
  );
}
