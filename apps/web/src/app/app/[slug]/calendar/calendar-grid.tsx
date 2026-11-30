import Link from "next/link";
import { Tooltip } from "@/components/ui";
import { channelLabel, monthGrid, weekDays, type CalendarView, type ContentStatus } from "@/lib/content";
import { friendlyDay } from "@/lib/format";
import { AddOnDay } from "./quick-add";

export type CalendarItem = {
  id: string;
  title: string;
  kind: string;
  status: ContentStatus;
  channels: string[];
  scheduledAt: string;
  /** "14:05" in the viewer's time zone. */
  time: string;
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

type GridProps = {
  slug: string;
  view: CalendarView;
  anchor: string;
  /** Items by their day in the viewer's time zone, bucketed on the server. */
  byDay: Record<string, CalendarItem[]>;
  /** Today in the viewer's time zone. */
  today: string;
  canEdit: boolean;
};

const addClass =
  "grid size-6 place-items-center rounded-chip text-ui text-fg-2 hover:bg-hover hover:text-fg max-sm:size-8 sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover:opacity-100 [@media(hover:none)]:opacity-100";

/**
 * A month or week grid, laid out on the server in the viewer's time zone so
 * it paints on first load. On phones the same grid stacks into a list of the
 * days that have something on them, plus today.
 */
export function CalendarGrid({ slug, view, anchor, byDay, today, canEdit }: GridProps) {
  const base = `/app/${slug}/calendar`;
  const month = anchor.slice(0, 7);
  const days = view === "week" ? weekDays(anchor) : monthGrid(anchor).flat();
  const shown = days.filter((d) => view === "week" || d.slice(0, 7) === month);
  const busy = shown.some((d) => byDay[d]?.length);

  return (
    <div>
      <div className="hidden grid-cols-7 border-b border-line bg-surface-2 sm:grid" aria-hidden="true">
        {DOW.map((d) => (
          <div key={d} className="px-2 py-1.5 text-meta font-medium text-fg-2">
            {d}
          </div>
        ))}
      </div>
      <ol className="grid grid-cols-1 sm:grid-cols-7">
        {days.map((d, i) => {
          const list = byDay[d] ?? [];
          const outside = view === "month" && d.slice(0, 7) !== month;
          const past = d < today;
          const isToday = d === today;
          // Phones list only the days with something on them, and today.
          const phoneHidden = outside || (!list.length && !isToday);
          return (
            <li
              key={d}
              aria-label={friendlyDay(d)}
              aria-current={isToday ? "date" : undefined}
              className={`group relative flex min-w-0 flex-col border-b border-line sm:[&:not(:nth-child(7n))]:border-r ${view === "week" ? "sm:min-h-64" : "sm:min-h-28"} ${phoneHidden ? "max-sm:hidden" : ""} ${outside || past ? "bg-surface-2" : "bg-surface"} ${isToday ? "ring-1 ring-inset ring-sage" : ""}`}
            >
              <div className="flex items-center justify-between gap-1 px-2 pb-0.5 pt-1.5">
                <span className="flex min-w-0 items-center gap-1.5 text-meta text-fg-2">
                  <span className="sm:hidden">{friendlyDay(d)}</span>
                  {view === "week" ? <span className="max-sm:hidden">{DOW[i % 7]}</span> : null}
                  <span
                    className={`tnum grid h-5 min-w-5 place-items-center rounded-chip px-1 max-sm:hidden ${isToday ? "font-semibold text-sage ring-2 ring-sage" : outside ? "text-fg-3" : past ? "text-fg-2" : "text-fg"}`}
                  >
                    {Number(d.slice(8))}
                  </span>
                  {isToday ? <span className="font-medium text-sage sm:sr-only">Today</span> : null}
                </span>
                {canEdit && !outside ? (
                  <AddOnDay day={d} className={addClass}>
                    <span aria-hidden="true">+</span>
                  </AddOnDay>
                ) : null}
              </div>
              <ul className="flex min-w-0 flex-col gap-1 px-1.5 pb-1.5">
                {(view === "month" ? list.slice(0, 4) : list).map((it) => (
                  <li key={it.id} className="min-w-0">
                    <Tooltip content={view === "month" ? `${it.time}, ${it.title}` : null} className="block min-w-0">
                      <Link
                        href={`${base}/${it.id}`}
                        className={`flex min-w-0 gap-1.5 rounded-chip px-1.5 py-1 hover:bg-hover max-sm:min-h-11 max-sm:items-center max-sm:border max-sm:border-line max-sm:bg-surface ${view === "week" ? "border border-line bg-surface sm:flex-col" : "items-center"}`}
                      >
                        <span className="flex shrink-0 items-center gap-1.5 text-meta text-fg-2">
                          <span className={`size-1.5 shrink-0 rounded-full ${dot[it.status]}`} aria-hidden="true" />
                          <span className="tnum">{it.time}</span>
                          {it.waiting ? <span className="text-blue">Waiting</span> : null}
                        </span>
                        <span className={`min-w-0 truncate text-meta font-medium text-fg ${it.status === "cancelled" ? "line-through opacity-60" : ""}`}>{it.title}</span>
                        {view === "week" && it.channels.length ? <span className="truncate text-meta text-fg-2 max-sm:hidden">{it.channels.map(channelLabel).join(", ")}</span> : null}
                      </Link>
                    </Tooltip>
                  </li>
                ))}
                {view === "month" && list.length > 4 ? (
                  <li>
                    <Link href={`${base}?view=week&date=${d}`} className="px-1.5 text-meta text-fg-2 hover:text-fg hover:underline">
                      {list.length - 4} more
                    </Link>
                  </li>
                ) : null}
              </ul>
            </li>
          );
        })}
      </ol>
      {!busy ? <p className="px-4 py-6 text-center text-ui text-fg-2 sm:hidden">Nothing scheduled {view === "week" ? "this week" : "this month"}.</p> : null}
    </div>
  );
}
