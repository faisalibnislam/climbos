"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { channelLabel, monthGrid, weekDays, type CalendarView, type ContentStatus } from "@/lib/content";

export type CalendarItem = {
  id: string;
  title: string;
  kind: string;
  status: ContentStatus;
  channels: string[];
  scheduledAt: string;
  waiting: boolean;
};

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const dot: Record<ContentStatus, string> = {
  idea: "bg-fg-3",
  draft: "bg-blue",
  scheduled: "bg-leaf",
  published: "bg-sage",
  cancelled: "bg-red",
};

// Dates are shown in the viewer's own time zone, which the server doesn't
// know, so the grid fills in after hydration.
const subscribe = () => () => {};
const useIsClient = () => useSyncExternalStore(subscribe, () => true, () => false);

/** The local calendar day (YYYY-MM-DD) of an instant. */
function localDay(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

export function CalendarGrid({ slug, view, anchor, items, canEdit }: { slug: string; view: CalendarView; anchor: string; items: CalendarItem[]; canEdit: boolean }) {
  const isClient = useIsClient();
  const byDay = new Map<string, CalendarItem[]>();
  if (isClient) {
    for (const it of items) {
      const d = localDay(it.scheduledAt);
      byDay.set(d, [...(byDay.get(d) ?? []), it]);
    }
  }
  const today = isClient ? localDay(new Date().toISOString()) : "";
  const month = anchor.slice(0, 7);
  const base = `/app/${slug}/calendar`;
  const addHref = (d: string) => `${base}?view=${view}&date=${anchor}&add=${d}#quick-add`;

  if (view === "week") {
    const days = weekDays(anchor);
    return (
      <div className="grid grid-cols-1 sm:grid-cols-7 sm:divide-x sm:divide-line">
        {days.map((d, i) => (
          <div key={d} className="flex min-h-64 flex-col border-b border-line sm:border-b-0">
            <DayHeading day={d} label={DOW[i]!} today={d === today} slug={slug} canEdit={canEdit} addHref={addHref(d)} />
            <ul className="flex flex-col gap-1 p-1.5">
              {(byDay.get(d) ?? []).map((it) => (
                <li key={it.id}>
                  <Link href={`${base}/${it.id}`} className="flex flex-col gap-0.5 rounded-md border border-line bg-surface-2 px-2 py-1.5 hover:border-line-3 hover:bg-hover">
                    <span className="flex items-center gap-1.5 text-[11px] text-fg-3">
                      <span className={`size-1.5 shrink-0 rounded-full ${dot[it.status]}`} aria-hidden="true" />
                      <span className="tnum">{time(it.scheduledAt)}</span>
                      {it.waiting ? <span className="text-blue">· waiting</span> : null}
                    </span>
                    <span className={`text-xs font-medium ${it.status === "cancelled" ? "line-through opacity-60" : ""}`}>{it.title}</span>
                    {it.channels.length ? <span className="text-[11px] text-fg-3">{it.channels.map(channelLabel).join(", ")}</span> : null}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    );
  }

  const rows = monthGrid(anchor);
  return (
    <div>
      <div className="hidden grid-cols-7 border-b border-line text-xs text-fg-3 sm:grid">
        {DOW.map((d) => (
          <div key={d} className="px-2 py-1.5 font-medium">{d}</div>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-7">
        {rows.flat().map((d, i) => {
          const list = byDay.get(d) ?? [];
          const outside = d.slice(0, 7) !== month;
          return (
            <div
              key={d}
              className={`flex min-h-24 flex-col border-b border-line sm:[&:not(:nth-child(7n))]:border-r ${outside ? "bg-surface-2 max-sm:hidden" : ""}`}
            >
              <DayHeading day={d} label={DOW[i % 7]!} today={d === today} slug={slug} canEdit={canEdit} addHref={addHref(d)} compact muted={outside} />
              <ul className="flex flex-col gap-0.5 px-1 pb-1">
                {list.slice(0, 4).map((it) => (
                  <li key={it.id}>
                    <Link
                      href={`${base}/${it.id}`}
                      title={`${time(it.scheduledAt)} · ${it.title}`}
                      className="flex items-center gap-1.5 rounded px-1 py-0.5 text-[11px] hover:bg-hover"
                    >
                      <span className={`size-1.5 shrink-0 rounded-full ${dot[it.status]}`} aria-hidden="true" />
                      <span className="tnum shrink-0 text-fg-3">{time(it.scheduledAt)}</span>
                      <span className={`truncate ${it.status === "cancelled" ? "line-through opacity-60" : ""}`}>{it.title}</span>
                    </Link>
                  </li>
                ))}
                {list.length > 4 ? (
                  <li>
                    <Link href={`${base}?view=week&date=${d}`} className="px-1 text-[11px] text-fg-3 hover:text-fg">
                      {list.length - 4} more
                    </Link>
                  </li>
                ) : null}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function DayHeading({ day, label, today, canEdit, addHref, compact, muted }: { day: string; label: string; today: boolean; slug: string; canEdit: boolean; addHref: string; compact?: boolean; muted?: boolean }) {
  const n = Number(day.slice(8));
  return (
    <div className={`group flex items-center justify-between ${compact ? "px-2 pt-1.5 pb-0.5" : "border-b border-line px-2 py-1.5"}`}>
      <span className={`flex items-center gap-1.5 text-xs ${muted ? "text-fg-3" : "text-fg-2"}`}>
        <span className={compact ? "sm:hidden" : ""}>{label}</span>
        <span className={`tnum grid min-w-5 place-items-center rounded-full px-1 ${today ? "bg-lime font-medium text-lime-ink" : ""}`}>{n}</span>
      </span>
      {canEdit ? (
        <Link
          href={addHref}
          scroll={false}
          className="rounded px-1 text-xs text-fg-3 opacity-0 hover:bg-hover hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
          aria-label={`Add on ${day}`}
        >
          +
        </Link>
      ) : null}
    </div>
  );
}
