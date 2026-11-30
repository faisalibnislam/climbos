import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { createIdeaFromPlanItem } from "@/app/content-actions";
import { buttonClass, Card, Eyebrow, Pill, Tooltip } from "@/components/ui";
import { IconArrowRight, IconPlus, IconSpark } from "@/components/icons";
import { createClient } from "@/lib/supabase/server";
import { workspaceBySlug } from "@/lib/workspaces";
import { isDay, kindLabel, rangeLabel, shift, STATUS_LABEL, STATUS_TONE, visibleRange, type CalendarView, type ContentStatus } from "@/lib/content";
import { PageHeader, PageSkeleton } from "../page-header";
import { latestOpenPlanItems } from "../plan/latest-items";
import { CalendarGrid, type CalendarItem } from "./calendar-grid";
import { QuickAdd } from "./quick-add";

export const metadata: Metadata = { title: "Content calendar" };

type Params = Promise<{ slug: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export default function Calendar({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CalendarContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v ?? "").trim().slice(0, 20);

async function CalendarContent({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ws = await workspaceBySlug(slug);
  if (!ws) notFound();
  const supabase = await createClient();

  const view: CalendarView = one(sp.view) === "week" ? "week" : "month";
  const today = new Date().toISOString().slice(0, 10);
  const anchor = isDay(one(sp.date)) ? one(sp.date) : today;
  const range = visibleRange(anchor, view);
  const add = isDay(one(sp.add)) ? one(sp.add) : "";

  const [{ data: items }, { data: ideas }, { data: planItems }, { data: linked }, { data: approvals }] = await Promise.all([
    supabase
      .from("content_items")
      .select("id, title, kind, status, channels, scheduled_at, approval_id")
      .eq("workspace_id", ws.id)
      .gte("scheduled_at", `${range.from}T00:00:00Z`)
      .lt("scheduled_at", `${range.to}T00:00:00Z`)
      .order("scheduled_at")
      .limit(1000),
    supabase
      .from("content_items")
      .select("id, title, kind, status, channels, scheduled_at")
      .eq("workspace_id", ws.id)
      .or("status.eq.idea,scheduled_at.is.null")
      .neq("status", "cancelled")
      .order("created_at", { ascending: false })
      .limit(50),
    latestOpenPlanItems(supabase, ws.id).then((data) => ({ data })),
    supabase.from("content_items").select("plan_item_id").eq("workspace_id", ws.id).not("plan_item_id", "is", null).limit(1000),
    supabase.from("approvals").select("id").eq("workspace_id", ws.id).eq("kind", "content.publish").eq("status", "pending"),
  ]);
  const pending = new Set((approvals ?? []).map((a) => a.id));
  const used = new Set((linked ?? []).map((l) => l.plan_item_id as string));
  const fromPlan = (planItems ?? []).filter((p) => !used.has(p.id)).slice(0, 8);
  const canEdit = ws.role !== "viewer";

  const calendarItems: CalendarItem[] = (items ?? []).map((i) => ({
    id: i.id,
    title: i.title,
    kind: i.kind,
    status: i.status as ContentStatus,
    channels: i.channels ?? [],
    scheduledAt: i.scheduled_at as string,
    waiting: !!i.approval_id && pending.has(i.approval_id),
  }));

  const base = `/app/${slug}/calendar`;
  const href = (v: CalendarView, d: string) => `${base}?view=${v}&date=${d}`;

  return (
    <>
      <PageHeader
        title="Content calendar"
        subtitle="Plan posts, blogs, emails and videos in one place. Social posts are scheduled only after they're approved, then go out to your connected accounts."
        actions={
          <Link href={`/app/${slug}/calendar/connections`} className={buttonClass("secondary", "sm")}>
            Connect social accounts
          </Link>
        }
      />
      <div className="flex flex-col gap-4 p-6">
        {canEdit ? <QuickAdd key={add || "new"} slug={slug} day={add} /> : null}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_280px]">
          <Card className="min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <Link href={href(view, shift(anchor, view, -1))} className={buttonClass("ghost", "sm")} aria-label={view === "month" ? "Previous month" : "Previous week"}>
                  <IconArrowRight className="rotate-180" />
                </Link>
                <Link href={href(view, today)} className={buttonClass("secondary", "sm")}>Today</Link>
                <Link href={href(view, shift(anchor, view, 1))} className={buttonClass("ghost", "sm")} aria-label={view === "month" ? "Next month" : "Next week"}>
                  <IconArrowRight />
                </Link>
                <h2 className="ml-2 text-[15px]">{rangeLabel(anchor, view)}</h2>
              </div>
              <div className="flex rounded-md border border-line-2 p-0.5" role="group" aria-label="View">
                {(["month", "week"] as const).map((v) => (
                  <Link
                    key={v}
                    href={href(v, anchor)}
                    aria-current={v === view ? "page" : undefined}
                    className={`rounded-[5px] px-2.5 py-1 text-xs font-medium ${v === view ? "bg-hover text-fg" : "text-fg-2 hover:text-fg"}`}
                  >
                    {v === "month" ? "Month" : "Week"}
                  </Link>
                ))}
              </div>
            </div>
            <CalendarGrid slug={slug} view={view} anchor={anchor} items={calendarItems} canEdit={canEdit} />
          </Card>

          <div className="flex min-w-0 flex-col gap-4">
            <Card className="p-4">
              <Eyebrow>Ideas and unscheduled</Eyebrow>
              {!ideas?.length ? (
                <p className="mt-2 text-[13px] text-fg-2">No ideas yet. Add one above without a date, or start from your growth plan.</p>
              ) : (
                <ul className="mt-2 flex flex-col">
                  {ideas.map((i) => (
                    <li key={i.id}>
                      <Link href={`${base}/${i.id}`} className="-mx-2 flex items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-hover">
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium">{i.title}</span>
                          <span className="text-xs text-fg-3">{kindLabel(i.kind)}</span>
                        </span>
                        <Pill tone={STATUS_TONE[i.status as ContentStatus]}>{STATUS_LABEL[i.status as ContentStatus]}</Pill>
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            {canEdit && fromPlan.length ? (
              <Card className="p-4">
                <Eyebrow>From your growth plan</Eyebrow>
                <ul className="mt-2 flex flex-col gap-1">
                  {fromPlan.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2">
                      <Tooltip content={p.title}>
                        <span className="min-w-0 truncate text-[13px]">{p.title}</span>
                      </Tooltip>
                      <form action={createIdeaFromPlanItem}>
                        <input type="hidden" name="slug" value={slug} />
                        <input type="hidden" name="plan_item_id" value={p.id} />
                        <Tooltip content="Make this an idea">
                          <button type="submit" className={buttonClass("ghost", "sm")}>
                            <IconPlus /> Idea
                          </button>
                        </Tooltip>
                      </form>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}

            <Card className="p-4">
              <div className="flex items-start gap-2">
                <IconSpark className="mt-0.5 shrink-0 text-fg-3" />
                <p className="text-xs text-fg-2">
                  Asking to schedule a social post creates an approval with the exact text, channels and time. Change any of them and it needs approving again.
                </p>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </>
  );
}
