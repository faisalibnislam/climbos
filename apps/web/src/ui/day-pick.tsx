"use client";
// A day from a small calendar, drawn like every other control. A day is written "2027-01-31" and has no hour, so no time zone can move it.
import { Popover } from "@base-ui/react/popover";
import { useEffect, useRef, useState } from "react";
import { Button, cx, Icon } from "./kit";

const DAY = 86_400_000, at = (day: string) => Date.parse(`${day}T00:00:00Z`), written = (ms: number) => new Date(ms).toISOString().slice(0, 10), said = (day: string, how: Intl.DateTimeFormatOptions, where?: string) => new Intl.DateTimeFormat(where, { ...how, timeZone: "UTC" }).format(at(day));
/** Today where this person is. */
export const today = () => { const n = new Date(); return written(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())); };
/** A day as people read it. */
export const dayName = (day: string) => said(day, { dateStyle: "medium" });
/** The same day some months on, or that month's last day where it has no such day. */
const months = (day: string, n: number) => { const [y, m, d] = day.split("-").map(Number) as [number, number, number], last = new Date(Date.UTC(y, m + n, 0)).getUTCDate(); return written(Date.UTC(y, m - 1 + n, Math.min(d, last))); };
/** The weeks of a month, from `first` (1 is Monday, 7 Sunday). Null stands for a day of the month before or after. */
export function monthOf(month: string, first: number): (string | null)[][] {
  const [y, m] = month.split("-").map(Number) as [number, number], start = Date.UTC(y, m - 1, 1), many = new Date(Date.UTC(y, m, 0)).getUTCDate(), before = (new Date(start).getUTCDay() - first + 7) % 7;
  const days = [...Array<null>(before).fill(null), ...Array.from({ length: many }, (_, n) => written(start + n * DAY))], weeks = Math.ceil(days.length / 7);
  return Array.from({ length: weeks }, (_, w) => Array.from({ length: 7 }, (_, n) => days[w * 7 + n] ?? null));
}
/** The day a week begins on where this person lives. */
function firstDay(): number {
  try { const l = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }; return (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay ?? 1; } catch { return 1; }
}
const STEPS: Record<string, (day: string) => string> = { ArrowLeft: (d) => written(at(d) - DAY), ArrowRight: (d) => written(at(d) + DAY), ArrowUp: (d) => written(at(d) - 7 * DAY), ArrowDown: (d) => written(at(d) + 7 * DAY), PageUp: (d) => months(d, -1), PageDown: (d) => months(d, 1) };

export function DayPick({ label, value, empty, clear, from, to, onChange, disabled }: { label: string; value: string | null; /** What it says while no day is picked. */ empty: string; /** The choice of no day at all, if there is one. */ clear?: string; /** The first and the last day that may be picked. */ from: string; to?: string; onChange: (day: string | null) => void; disabled?: boolean }) {
  const within = (d: string) => (d < from ? from : to && d > to ? to : d), [open, setOpen] = useState(false), [on, setOn] = useState(() => within(value ?? from)), grid = useRef<HTMLDivElement>(null), walked = useRef(false);
  const here = () => grid.current?.querySelector<HTMLElement>("[tabindex='0']") ?? null, first = open ? firstDay() : 1, month = on.slice(0, 7), weeks = monthOf(month, first);
  // Only the keyboard takes the focus along. A click on "Next month" keeps it on that button.
  useEffect(() => { if (walked.current) { walked.current = false; here()?.focus(); } }, [on]);
  const choose = (d: string | null) => { setOpen(false); if (d !== value) onChange(d); };
  return (
    <Popover.Root open={open} onOpenChange={(o) => { if (o) setOn(within(value ?? from)); setOpen(o); }}>
      <Popover.Trigger disabled={disabled} render={<Button icon="calendar-clock" aria-label={`${label}: ${value ? dayName(value) : empty}`} />}>{value ? dayName(value) : empty}</Popover.Trigger>
      <Popover.Portal><Popover.Positioner sideOffset={4} align="end" className="z-50"><Popover.Popup aria-label={label} initialFocus={here} className="pop w-69 max-w-(--available-width) rounded-card bg-surface p-3 text-ui text-fg shadow-md outline-none">
        <div className="mb-2 flex items-center gap-1">
          <p aria-live="polite" className="flex-1 pl-1.5 font-semibold">{said(`${month}-01`, { month: "long", year: "numeric" }, "en-US")}</p>
          <button type="button" aria-label="Previous month" disabled={month <= from.slice(0, 7)} onClick={() => setOn(within(months(on, -1)))} className="grid size-9 place-items-center rounded-control text-fg-2 hover:bg-hover disabled:opacity-45"><Icon name="chevron-left" size={12} /></button>
          <button type="button" aria-label="Next month" disabled={to !== undefined && month >= to.slice(0, 7)} onClick={() => setOn(within(months(on, 1)))} className="grid size-9 place-items-center rounded-control text-fg-2 hover:bg-hover disabled:opacity-45"><Icon name="chevron-right" size={12} /></button>
        </div>
        <div ref={grid} role="group" aria-label={label} className="grid grid-cols-7 justify-items-center" onKeyDown={(e) => { const step = STEPS[e.key]; if (!step) return; e.preventDefault(); walked.current = true; const next = within(step(on)); if (next === on) walked.current = false; setOn(next); }}>
          {Array.from({ length: 7 }, (_, n) => <span key={n} aria-hidden className="grid h-7 place-items-center text-caption text-fg-2">{said(written(Date.UTC(2024, 0, first + n)), { weekday: "short" }, "en-US").slice(0, 2)}</span>)}
          {weeks.flat().map((d, n) => d === null ? <span key={n} /> : (
            <button key={n} type="button" data-day={d} tabIndex={d === on ? 0 : -1} aria-label={said(d, { weekday: "long", month: "long", day: "numeric", year: "numeric" }, "en-US")} aria-pressed={d === value} disabled={d < from || (to !== undefined && d > to)} onClick={() => choose(d)}
              className={cx("grid size-9 place-items-center rounded-control tabular-nums disabled:text-fg-3 disabled:opacity-45", d === value ? "bg-leaf font-semibold text-surface" : "enabled:hover:bg-hover", d === today() && d !== value && "font-semibold text-sage")}>{Number(d.slice(8))}</button>
          ))}
        </div>
        {clear && value && <Button kind="ghost" size="small" className="mt-2 w-full" onClick={() => choose(null)}>{clear}</Button>}
      </Popover.Popup></Popover.Positioner></Popover.Portal>
    </Popover.Root>
  );
}
