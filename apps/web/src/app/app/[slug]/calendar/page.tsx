import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createIdeaFromPlanItem } from "@/app/content-actions";
import { buttonClass, PageBody, Pill, Section, SegmentedLinks, Tooltip } from "@/components/ui";
import { SubmitButton } from "@/components/submit-button";
import { IconArrowRight, IconPlus } from "@/components/icons";
import { myTimeZone } from "@/lib/me";
import { mustRows } from "@/lib/must";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { bucketByDay, dayIn, isDay, kindLabel, rangeLabel, shift, STATUS_LABEL, STATUS_TONE, timeIn, visibleRange, type CalendarView, type ContentStatus } from "@/lib/content";
import { PageHeader, PageSkeleton } from "../page-header";
import { latestOpenPlanItems } from "../plan/latest-items";
import { CalendarGrid, type CalendarItem } from "./calendar-grid";
import { ComposerProvider, QuickAddBar } from "./quick-add";

export const metadata: Metadata = { title: "Content calendar" };

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export default function Calendar({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton tiles={0} rows={6} title="Content calendar" label="Loading your content calendar" />}>
      <CalendarContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v ?? "").trim().slice(0, 20);

async function CalendarContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug } = await params;
  const sp = await searchParams;
  const [ws, supabase, tzSetting] = await Promise.all([workspaceBySlug(slug), createClient(), myTimeZone()]);
  if (!ws) notFound();
  // Days are laid out in the viewer's own time zone (Settings › Your profile), else UTC.
  const tz = tzSetting ?? "UTC";

  const view: CalendarView = one(sp.view) === "week" ? "week" : "month";
  const today = dayIn(new Date(), tz);
  const anchor = isDay(one(sp.date)) ? one(sp.date) : today;
  const range = visibleRange(anchor, view);

  const [items, ideas, fromPlan, approvals] = await Promise.all([
    supabase
      .from("content_items")
      .select("id, title, kind, status, channels, scheduled_at, approval_id")
      .eq("workspace_id", ws.id)
      .gte("scheduled_at", `${range.from}T00:00:00Z`)
      .lt("scheduled_at", `${range.to}T00:00:00Z`)
      .order("scheduled_at")
      .limit(1000)
      .then((r) => mustRows(r, "the calendar")),
    supabase
      .from("content_items")
      .select("id, title, kind, status")
      .eq("workspace_id", ws.id)
      .or("status.eq.idea,scheduled_at.is.null")
      .neq("status", "cancelled")
      .order("created_at", { ascending: false })
      .limit(50)
      .then((r) => mustRows(r, "your ideas")),
    // Open plan items that don't have an idea yet: only the few on screen are checked.
    latestOpenPlanItems(supabase, ws.id).then(async (plan) => {
      if (!plan.length) return [];
      const linked = mustRows(
        await supabase.from("content_items").select("plan_item_id").eq("workspace_id", ws.id).in("plan_item_id", plan.map((p) => p.id)),
        "your growth plan ideas",
      );
      const used = new Set(linked.map((l) => l.plan_item_id as string));
      return plan.filter((p) => !used.has(p.id)).slice(0, 8);
    }),
    supabase
      .from("approvals")
      .select("id")
      .eq("workspace_id", ws.id)
      .eq("kind", "content.publish")
      .eq("status", "pending")
      .then((r) => mustRows(r, "approvals")),
  ]);
  const pending = new Set(approvals.map((a) => a.id));
  const canEdit = ws.role !== "viewer";

  const calendarItems: CalendarItem[] = items.map((i) => ({
    id: i.id,
    title: i.title,
    kind: i.kind,
    status: i.status as ContentStatus,
    channels: i.channels ?? [],
    scheduledAt: i.scheduled_at as string,
    time: timeIn(i.scheduled_at as string, tz),
    waiting: !!i.approval_id && pending.has(i.approval_id),
  }));
  const byDay = Object.fromEntries(bucketByDay(calendarItems, tz));

  const base = `/app/${slug}/calendar`;
  const href = (v: CalendarView, d: string) => `${base}?view=${v}&date=${d}`;

  return (
    <ComposerProvider slug={slug} timeZone={tz}>
      <PageHeader
        title="Content calendar"
        description="Plan posts, blogs, emails and videos, day by day."
        actions={
          <>
            {canEdit ? <QuickAddBar /> : null}
            <Link href={`${base}/connections`} className={buttonClass("ghost", "md")}>
              Social accounts
            </Link>
          </>
        }
      />
      <PageBody>
        <div className="grid grid-cols-1 gap-section xl:grid-cols-[minmax(0,1fr)_280px]">
          <section aria-labelledby="calendar-range" className="min-w-0 overflow-hidden rounded-card border border-line bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
              <div className="flex flex-wrap items-center gap-1">
                <Tooltip content={view === "month" ? "Previous month" : "Previous week"}>
                  <Link href={href(view, shift(anchor, view, -1))} className={buttonClass("ghost", "sm", "w-7 px-0")} aria-label={view === "month" ? "Previous month" : "Previous week"}>
                    <IconArrowRight className="rotate-180" />
                  </Link>
                </Tooltip>
                <Link href={href(view, today)} className={buttonClass("secondary", "sm")}>
                  Today
                </Link>
                <Tooltip content={view === "month" ? "Next month" : "Next week"}>
                  <Link href={href(view, shift(anchor, view, 1))} className={buttonClass("ghost", "sm", "w-7 px-0")} aria-label={view === "month" ? "Next month" : "Next week"}>
                    <IconArrowRight />
                  </Link>
                </Tooltip>
                <h2 id="calendar-range" className="ml-2 text-section-title">
                  {rangeLabel(anchor, view)}
                </h2>
              </div>
              <SegmentedLinks
                size="sm"
                aria-label="View"
                items={(["month", "week"] as const).map((v) => ({ href: href(v, anchor), label: v === "month" ? "Month" : "Week", active: v === view }))}
              />
            </div>
            <CalendarGrid slug={slug} view={view} anchor={anchor} byDay={byDay} today={today} canEdit={canEdit} />
          </section>

          <div className="flex min-w-0 flex-col gap-section">
            <Section title="Ideas and unscheduled" card flush>
              {!ideas.length ? (
                <p className="px-4 pb-4 text-ui text-fg-2">No ideas yet. Add one without a day, or start from your growth plan.</p>
              ) : (
                <ul className="flex flex-col pb-1">
                  {ideas.map((i) => (
                    <li key={i.id} className="border-t border-line first:border-0">
                      <Link href={`${base}/${i.id}`} className="flex min-h-11 items-center justify-between gap-2 px-4 py-2 hover:bg-hover">
                        <span className="min-w-0">
                          <span className="block truncate text-ui font-medium text-fg">{i.title}</span>
                          <span className="text-meta text-fg-2">{kindLabel(i.kind)}</span>
                        </span>
                        <Pill tone={STATUS_TONE[i.status as ContentStatus]}>{STATUS_LABEL[i.status as ContentStatus]}</Pill>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Section>

            {canEdit && fromPlan.length ? (
              <Section title="From your growth plan" description="Turn a plan item into an idea." card flush>
                <ul className="flex flex-col pb-1">
                  {fromPlan.map((p) => (
                    <li key={p.id} className="flex min-h-11 items-center justify-between gap-2 border-t border-line px-4 py-1.5 first:border-0">
                      <Tooltip content={p.title} className="flex min-w-0 flex-1">
                        <span className="min-w-0 truncate text-ui text-fg">{p.title}</span>
                      </Tooltip>
                      <form action={createIdeaFromPlanItem}>
                        <input type="hidden" name="slug" value={slug} />
                        <input type="hidden" name="plan_item_id" value={p.id} />
                        <SubmitButton variant="ghost" size="sm" icon={<IconPlus />} aria-label={`Make "${p.title}" an idea`}>
                          Idea
                        </SubmitButton>
                      </form>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
          </div>
        </div>
      </PageBody>
    </ComposerProvider>
  );
}
