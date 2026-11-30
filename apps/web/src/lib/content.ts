// Content calendar helpers shared by the server and the browser: labels and
// date arithmetic on plain YYYY-MM-DD strings (UTC maths, so no time zone
// surprises), and the per-channel text a post would send.

import { NETWORKS, RULES, isNetwork, type Network } from "@climbos/social";

export type ContentKind = "blog" | "social" | "email" | "video" | "other";
export type ContentStatus = "idea" | "draft" | "scheduled" | "published" | "cancelled";
export type CalendarView = "month" | "week";

export const KINDS: { value: ContentKind; label: string }[] = [
  { value: "social", label: "Social post" },
  { value: "blog", label: "Blog post" },
  { value: "email", label: "Email" },
  { value: "video", label: "Video" },
  { value: "other", label: "Other" },
];
export const kindLabel = (k: string) => KINDS.find((x) => x.value === k)?.label ?? k;

export const STATUS_LABEL: Record<ContentStatus, string> = {
  idea: "Idea",
  draft: "Draft",
  scheduled: "Scheduled",
  published: "Published",
  cancelled: "Cancelled",
};
export const STATUS_TONE = { idea: "neutral", draft: "info", scheduled: "good", published: "good", cancelled: "bad" } as const;

export const CHANNELS = NETWORKS.map((n) => ({ value: n, label: RULES[n].label }));
export const channelLabel = (c: string) => (isNetwork(c) ? RULES[c].label : c);

export function cleanChannels(values: string[]): Network[] {
  return [...new Set(values.filter(isNetwork))].sort();
}

/** Posted through climbOS, so it needs an approval to be scheduled (matches content_goes_out in SQL). */
export const goesOut = (kind: string, channels: string[]) => kind === "social" || channels.length > 0;

/** The text for one channel: its own version, or the main text. */
export function textFor(body: string, channelText: Record<string, string>, channel: string): string {
  const own = channelText[channel]?.trim();
  return own ? channelText[channel]! : body;
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDay(s: string): boolean {
  const m = DATE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.toISOString().slice(0, 10) === s;
}

const toDay = (d: Date) => d.toISOString().slice(0, 10);
const fromDay = (s: string) => new Date(`${s}T00:00:00Z`);

export function addDays(day: string, n: number): string {
  const d = fromDay(day);
  d.setUTCDate(d.getUTCDate() + n);
  return toDay(d);
}

export function addMonths(day: string, n: number): string {
  const d = fromDay(day);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return toDay(target);
}

/** Monday of the week containing `day`. */
export function weekStart(day: string): string {
  const dow = fromDay(day).getUTCDay(); // 0 Sunday
  return addDays(day, -((dow + 6) % 7));
}

/** The 7 days of the week containing `day`, Monday first. */
export function weekDays(day: string): string[] {
  const start = weekStart(day);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Whole weeks (Monday first) covering the month of `day`: 4 to 6 rows of 7. */
export function monthGrid(day: string): string[][] {
  const first = `${day.slice(0, 7)}-01`;
  const last = addDays(addMonths(first, 1), -1);
  const rows: string[][] = [];
  for (let start = weekStart(first); start <= last; start = addDays(start, 7)) {
    rows.push(Array.from({ length: 7 }, (_, i) => addDays(start, i)));
  }
  return rows;
}

/** Moves the anchor one month or week. */
export function shift(day: string, view: CalendarView, dir: 1 | -1): string {
  return view === "month" ? addMonths(day, dir) : addDays(day, 7 * dir);
}

/** Days shown by a view, padded by a day each side for time zones. */
export function visibleRange(day: string, view: CalendarView): { from: string; to: string } {
  const days = view === "month" ? monthGrid(day).flat() : weekDays(day);
  return { from: addDays(days[0]!, -1), to: addDays(days[days.length - 1]!, 2) };
}

export function rangeLabel(day: string, view: CalendarView): string {
  if (view === "month") {
    return fromDay(day).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  }
  const days = weekDays(day);
  const a = fromDay(days[0]!);
  const b = fromDay(days[6]!);
  const opts = { day: "numeric", month: "short", timeZone: "UTC" } as const;
  return `${a.toLocaleDateString("en-GB", opts)} – ${b.toLocaleDateString("en-GB", { ...opts, year: "numeric" })}`;
}

// Time zones: the calendar buckets posts into days on the server, in the
// viewer's own time zone (Settings › Your profile), so the grid paints on
// first load and the composer turns a typed day and time back into an instant
// in that same zone.

const partsIn = (iso: string | Date, timeZone: string) => {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(
    typeof iso === "string" ? new Date(iso) : iso,
  );
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { day: `${get("year")}-${get("month")}-${get("day")}`, time: `${get("hour")}:${get("minute")}` };
};

/** The calendar day (YYYY-MM-DD) of an instant in a time zone. */
export const dayIn = (iso: string | Date, timeZone: string) => partsIn(iso, timeZone).day;

/** "14:05", the wall-clock time of an instant in a time zone. */
export const timeIn = (iso: string | Date, timeZone: string) => partsIn(iso, timeZone).time;

/** "YYYY-MM-DDTHH:MM" of an instant in a time zone, for a date-and-time field. */
export function localValueIn(iso: string | null, timeZone: string): string {
  if (!iso) return "";
  const p = partsIn(iso, timeZone);
  return `${p.day}T${p.time}`;
}

/**
 * The instant (ISO) of a wall-clock day and time in a time zone, or "" when
 * the day is missing or invalid. "2026-11-30", "09:00", "Europe/London".
 */
export function instantIn(day: string, time: string, timeZone: string): string {
  if (!isDay(day)) return "";
  const [h, m] = (/^\d{1,2}:\d{2}$/.test(time) ? time : "09:00").split(":").map(Number) as [number, number];
  const [y, mo, d] = day.split("-").map(Number) as [number, number, number];
  // Guess the instant as if the zone were UTC, then correct by the zone's offset at that moment (twice, for DST edges).
  let t = Date.UTC(y, mo - 1, d, h, m);
  for (let i = 0; i < 2; i++) {
    const p = partsIn(new Date(t), timeZone);
    const [py, pmo, pd] = p.day.split("-").map(Number) as [number, number, number];
    const [ph, pm] = p.time.split(":").map(Number) as [number, number];
    const shown = Date.UTC(py, pmo - 1, pd, ph, pm);
    t += Date.UTC(y, mo - 1, d, h, m) - shown;
  }
  return new Date(t).toISOString();
}

/** Items grouped by their day in a time zone, in time order. */
export function bucketByDay<T extends { scheduledAt: string }>(items: T[], timeZone: string): Map<string, T[]> {
  const byDay = new Map<string, T[]>();
  for (const it of [...items].sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))) {
    const d = dayIn(it.scheduledAt, timeZone);
    const list = byDay.get(d);
    if (list) list.push(it);
    else byDay.set(d, [it]);
  }
  return byDay;
}
