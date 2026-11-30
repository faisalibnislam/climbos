import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ButtonLink, Card, Pill } from "@/components/ui";
import { IconArrowRight, IconArrowUpRight, IconCoins, IconGlobe, IconInbox, IconSpark, IconTarget } from "@/components/icons";
import { formatDate } from "@/lib/format";
import { effortLabel } from "./plan/plan-item-parts";
import { createClient } from "@/lib/supabase/server";
import { BUSINESS_MODELS, workspaceBySlug } from "@/lib/workspaces";
import { PageHeader, PageSkeleton } from "./page-header";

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

  const stats = [
    { label: "Waiting for approval", value: String(pending ?? 0), icon: IconInbox, href: `/app/${slug}/approvals` },
    { label: "Credits", value: Number(balance ?? 0).toLocaleString("en-GB"), icon: IconCoins, href: `/app/${slug}/settings/billing` },
    { label: "Website", value: site ?? "Not added", icon: IconGlobe, href: `/app/${slug}/settings/business`, small: true },
  ];

  return (
    <>
      <PageHeader title={`Good to see you`} subtitle={`${ws.name} · ${model}${profile?.goal ? ` · Goal: ${profile.goal}` : ""}`} />
      <div className="flex flex-col gap-6 p-6">
        <div className="grid gap-3 sm:grid-cols-3">
          {stats.map(({ label, value, icon: Icon, href, small }) => (
            <Link key={label} href={href} className="group">
              <Card interactive className="flex h-full flex-col gap-3 p-4">
                <div className="flex items-center justify-between text-fg-3">
                  <span className="flex items-center gap-1.5 text-xs"><Icon /> {label}</span>
                  <IconArrowUpRight className="opacity-0 group-hover:opacity-100" />
                </div>
                <span className={small ? "truncate text-[15px] font-medium" : "figure text-[28px] leading-none"}>{value}</span>
              </Card>
            </Link>
          ))}
        </div>

        {lastDone ? (
          <PlanSummary slug={slug} score={lastDone.score ?? 0} checkedOn={lastDone.finished_at} items={top} running={Boolean(running)} />
        ) : (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="min-w-0">
                <p className="text-[13px] font-medium">{running ? "Your growth plan is on its way" : "Your first growth plan"}</p>
                <p className="text-xs text-fg-3">{running ? "climbOS is checking your website now. This page updates when it's done." : "Check your website to build it. It takes a few minutes."}</p>
              </div>
              <Link href={`/app/${slug}/plan`} className="text-[13px] font-medium text-sage hover:underline">Open growth plan →</Link>
            </div>
            <ul>
              {[
                { icon: IconGlobe, title: "A check of your website's search basics and speed" },
                { icon: IconTarget, title: "A health score out of 100" },
                { icon: IconSpark, title: "A ranked plan, with effort and expected impact" },
              ].map(({ icon: Icon, title }) => (
                <li key={title} className="flex items-center gap-3 border-b border-line px-4 py-3 text-[13px] last:border-0 hover:bg-hover">
                  <span className="grid size-7 place-items-center rounded-md bg-lime-soft text-sage"><Icon /></span>
                  {title}
                </li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}

function PlanSummary({
  slug,
  score,
  checkedOn,
  items,
  running,
}: {
  slug: string;
  score: number;
  checkedOn: string | null;
  items: { id: string; title: string; why: string; effort: keyof typeof effortLabel }[];
  running: boolean;
}) {
  const [first, ...rest] = items;
  return (
    <div className="grid gap-3 lg:grid-cols-[240px_minmax(0,1fr)]">
      <Link href={`/app/${slug}/plan`} className="group">
        <Card interactive className="flex h-full flex-col gap-3 p-4">
          <div className="flex items-center justify-between text-xs text-fg-3">
            <span>Site health</span>
            <IconArrowUpRight className="opacity-0 group-hover:opacity-100" />
          </div>
          <div className="flex items-end gap-1.5">
            <span className="figure text-[36px] leading-none">{score}</span>
            <span className="pb-1 text-xs text-fg-3">/ 100</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-hover">
            <div className="h-full rounded-full bg-leaf" style={{ width: `${Math.max(0, Math.min(100, score))}%` }} />
          </div>
          <p className="text-xs text-fg-3">{running ? "Checking again now…" : `Checked ${formatDate(checkedOn)}`}</p>
        </Card>
      </Link>
      <Card className="flex flex-col overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
          <p className="text-[13px] font-medium">Do this next</p>
          <Link href={`/app/${slug}/plan`} className="text-[13px] font-medium text-sage hover:underline">Whole plan →</Link>
        </div>
        {first ? (
          <>
            <Link href={`/app/${slug}/plan/${first.id}`} className="group flex flex-col gap-1.5 border-b border-line px-4 py-3 hover:bg-hover">
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-medium">{first.title}</span>
                <Pill tone="good">{effortLabel[first.effort] ?? "Next"}</Pill>
              </span>
              <span className="line-clamp-2 text-xs text-fg-2">{first.why}</span>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-sage group-hover:text-fg">See how <IconArrowRight /></span>
            </Link>
            {rest.map((it) => (
              <Link key={it.id} href={`/app/${slug}/plan/${it.id}`} className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5 text-[13px] last:border-0 hover:bg-hover">
                <span className="min-w-0 truncate">{it.title}</span>
                <IconArrowRight className="shrink-0 text-fg-3" />
              </Link>
            ))}
          </>
        ) : (
          <div className="flex flex-col items-start gap-2 px-4 py-4 text-[13px] text-fg-2">
            Every item in your plan is done or set aside. Check your website again to find what&apos;s next.
            <ButtonLink href={`/app/${slug}/plan`} variant="secondary" size="sm">Open growth plan</ButtonLink>
          </div>
        )}
      </Card>
    </div>
  );
}
