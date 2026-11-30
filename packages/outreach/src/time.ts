// Time zones, sending windows and the gaps between sends.
//
// Spacing and slot jitter follow Warmbly's sending engine (Apache-2.0,
// https://github.com/warmbly/warmbly, internal/scheduler/send_plan.go and
// helpers.go): a minimum gap after every send plus a random extra, and never
// landing on a round :00 second. Ported to TypeScript and simplified: climbOS
// sends one email per mailbox per job, so the gap is the whole schedule.

/** ISO weekday (1 = Monday ... 7 = Sunday) and minutes after local midnight. */
export type LocalParts = { isoDay: number; minute: number; second: number; ymd: string };

/** Days, hours and the zone they're in. Minutes after midnight; end is exclusive. */
export type SendWindow = { days: readonly number[]; startMinute: number; endMinute: number; timeZone: string | null };

const formatters = new Map<string, Intl.DateTimeFormat>();
const WEEKDAY: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** True when the IANA zone name is known to this runtime. */
export function isTimeZone(tz: string | null | undefined): tz is string {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hourCycle: "h23",
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** The local weekday, minute of the day and date of an instant in a zone (UTC when the zone is unknown). */
export function localParts(d: Date, timeZone: string | null | undefined): LocalParts {
  const tz = isTimeZone(timeZone) ? timeZone : "UTC";
  const parts = Object.fromEntries(formatter(tz).formatToParts(d).map((p) => [p.type, p.value]));
  const hour = Number(parts.hour) % 24;
  return {
    isoDay: WEEKDAY[parts.weekday ?? "Mon"] ?? 1,
    minute: hour * 60 + Number(parts.minute),
    second: Number(parts.second),
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

/** True when the instant falls inside the window. */
export function inWindow(d: Date, w: SendWindow): boolean {
  const p = localParts(d, w.timeZone);
  return w.days.includes(p.isoDay) && p.minute >= w.startMinute && p.minute < w.endMinute;
}

/** The first instant at or after `from` inside the window, or null when the window is empty. Handles DST by re-checking. */
export function nextWindowOpen(from: Date, w: SendWindow): Date | null {
  if (!w.days.length || w.endMinute <= w.startMinute) return null;
  let t = new Date(from.getTime());
  for (let i = 0; i < 24; i++) {
    const p = localParts(t, w.timeZone);
    if (w.days.includes(p.isoDay) && p.minute >= w.startMinute && p.minute < w.endMinute) return t;
    const add = w.days.includes(p.isoDay) && p.minute < w.startMinute ? w.startMinute - p.minute : 1440 - p.minute + w.startMinute;
    t = new Date(t.getTime() + add * 60_000 - p.second * 1000);
  }
  return null;
}

/**
 * The first instant at or after `from` inside every window (mailbox hours,
 * campaign schedule, the recipient's working hours), or null when they never
 * overlap within two weeks.
 */
export function nextOpenAll(from: Date, windows: readonly SendWindow[]): Date | null {
  let t = new Date(from.getTime());
  const limit = from.getTime() + 14 * 86_400_000;
  for (let i = 0; i < 64 && t.getTime() <= limit; i++) {
    let moved = false;
    for (const w of windows) {
      const n = nextWindowOpen(t, w);
      if (!n) return null;
      if (n.getTime() > t.getTime()) {
        t = n;
        moved = true;
      }
    }
    if (!moved) return t;
  }
  return null;
}

/** Midnight at the start of the local day, as an instant. */
export function startOfLocalDay(now: Date, timeZone: string | null | undefined): Date {
  const p = localParts(now, timeZone);
  // Walk back the local time of day, then fix up a DST shift by one more look.
  const t = new Date(now.getTime() - (p.minute * 60 + p.second) * 1000 - now.getUTCMilliseconds());
  const q = localParts(t, timeZone);
  if (q.minute === 0) return t;
  // A DST change earlier today: landed in yesterday's last hour, or an hour after midnight.
  return q.ymd !== p.ymd ? new Date(t.getTime() + (1440 - q.minute) * 60_000) : new Date(t.getTime() - q.minute * 60_000);
}

/** "09:30" for 570. */
export function minuteLabel(m: number): string {
  const h = Math.floor(m / 60) % 24;
  return `${String(h).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

export type Gap = { minGapMinutes: number; randomGapMinutes: number };

/**
 * When a mailbox may send again after a send at `at`: the minimum gap plus a
 * random extra (0 to randomGapMinutes), with the seconds randomised so sends
 * never line up on the minute.
 */
export function nextSendAfter(at: Date, gap: Gap, rand: () => number = Math.random): Date {
  const base = Math.max(1, gap.minGapMinutes) * 60;
  const extra = Math.max(0, gap.randomGapMinutes) * 60 * rand();
  let s = Math.round(base + extra);
  const t = new Date(at.getTime() + s * 1000);
  if (t.getUTCSeconds() === 0) s += 1 + Math.floor(rand() * 58);
  return new Date(at.getTime() + s * 1000);
}

/**
 * A start a little after a window opens (0 to 20 minutes, Warmbly's jitter
 * cap), so every mailbox doesn't fire on the hour.
 */
export function jitterOpen(open: Date, rand: () => number = Math.random): Date {
  return new Date(open.getTime() + Math.floor(rand() * 20 * 60 + 1) * 1000);
}

/** Working days (Mon to Fri) after a date, keeping the time of day. */
export function addDays(from: Date, n: number, businessDays: boolean, timeZone: string | null): Date {
  if (!businessDays) return new Date(from.getTime() + n * 86_400_000);
  let d = new Date(from.getTime());
  let left = n;
  while (left > 0) {
    d = new Date(d.getTime() + 86_400_000);
    if (localParts(d, timeZone).isoDay < 6) left -= 1;
  }
  return d;
}
