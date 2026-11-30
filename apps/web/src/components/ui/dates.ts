// Pure helpers for the date and time pickers. Dates travel as the same
// strings native inputs use ("YYYY-MM-DD", "HH:mm", "YYYY-MM-DDTHH:mm"),
// so server actions read them exactly as before.

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-30" → a local Date at midnight, or undefined when it isn't a real date. */
export function parseISODate(s: string | null | undefined): Date | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  if (!m) return undefined;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 ? d : undefined;
}

export function toISODate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Today's calendar date in a time zone (the workspace's), as a local midnight Date. */
export function todayIn(timeZone?: string, now = new Date()): Date {
  if (!timeZone) return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
    return parseISODate(parts) ?? new Date(now.getFullYear(), now.getMonth(), now.getDate());
  } catch {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
}

/** "30 Nov 2026" in British-style day-month order unless a locale says otherwise. */
export function formatDate(d: Date, locale = "en-GB") {
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(d);
}

/**
 * Reads what people type into a time field: "9", "930", "9:30", "09.30",
 * "2pm", "2:30 pm", "14:30". Returns "HH:mm" or null.
 */
export function parseTime(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/\s+/g, "");
  if (!s) return null;
  const m = /^(\d{1,2})(?:[:.h]?(\d{2}))?(am|pm|a|p)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const suffix = m[3];
  if (min > 59) return null;
  if (suffix) {
    if (h < 1 || h > 12) return null;
    if (suffix.startsWith("p") && h !== 12) h += 12;
    if (suffix.startsWith("a") && h === 12) h = 0;
  }
  if (h > 23) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** Every time of day in `step`-minute steps: "00:00", "00:15", … */
export function timeSteps(step = 15): string[] {
  const out: string[] = [];
  for (let m = 0; m < 24 * 60; m += step) out.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
  return out;
}

/** Moves a date by whole days, months or years, clamping the day (31 Jan + 1 month = 28/29 Feb). */
export function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}
export function addMonths(d: Date, n: number) {
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), last));
}
export function startOfMonth(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}
