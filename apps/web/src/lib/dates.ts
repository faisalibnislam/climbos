// Days as "2026-12-20" in the reader's own time zone, and reading the ways people type them.
const pad = (n: number) => String(n).padStart(2, "0"), DAY = 86_400_000;
export const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const asDate = (day: string) => { const [y, m, d] = day.slice(0, 10).split("-").map(Number); return new Date(y!, m! - 1, d!); };
export const today = () => iso(new Date());
export const plus = (day: string, by: number) => { const d = asDate(day); d.setDate(d.getDate() + by); return iso(d); };
export function plusMonths(day: string, by: number) { const d = asDate(day), want = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + by); d.setDate(Math.min(want, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return iso(d); }
export const between = (a: string, b: string) => Math.round((asDate(b).getTime() - asDate(a).getTime()) / DAY);
/** 0 is Sunday. */
export const firstDay = () => { try { const l = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } }; return (l.getWeekInfo?.() ?? l.weekInfo)?.firstDay === 7 ? 0 : 1; } catch { return 1; } };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const real = (y: number, m: number, d: number) => { const t = new Date(y, m, d); return t.getFullYear() === y && t.getMonth() === m && t.getDate() === d ? iso(t) : null; };
const year = (t: string | undefined, now: string, m: number, d: number) => { if (t) return Number(t) < 100 ? 2000 + Number(t) : Number(t); const y = Number(now.slice(0, 4)), at = real(y, m, d); return at && between(at, now) > 180 ? y + 1 : y; };
/** "20 Dec", "12/20", "tomorrow", "next fri", "+3d", "2026-12-20". null when it can't be read. */
export function readDay(text: string, now = today(), monthFirst = new Intl.DateTimeFormat(undefined).formatToParts(new Date(2026, 0, 2)).find((p) => p.type === "month" || p.type === "day")?.type === "month"): string | null {
  const t = text.trim().toLowerCase().replace(/[,.]/g, " ").replace(/\s+/g, " "); let m: RegExpMatchArray | null;
  if (!t) return null;
  if (t === "today") return now; if (t === "tomorrow" || t === "tmr") return plus(now, 1); if (t === "yesterday") return plus(now, -1);
  if ((m = t.match(/^([+-]|in )\s?(\d{1,4}) ?(d|w|m|y)[a-z]*( ago)?$/))) { const n = Number(m[2]) * (m[1] === "-" || m[4] ? -1 : 1); return m[3] === "d" ? plus(now, n) : m[3] === "w" ? plus(now, n * 7) : plusMonths(now, m[3] === "m" ? n : n * 12); }
  if ((m = t.match(/^(\d{1,4}) (day|week|month|year)s? ago$/))) return m[2] === "day" ? plus(now, -m[1]!) : m[2] === "week" ? plus(now, -m[1]! * 7) : plusMonths(now, -m[1]! * (m[2] === "month" ? 1 : 12));
  if ((m = t.match(/^next (week|month|year)$/))) return m[1] === "week" ? plus(now, 7) : plusMonths(now, m[1] === "month" ? 1 : 12);
  if ((m = t.match(/^(?:(next|last) )?([a-z]{3,9})$/)) && DAYS.includes(m[2]!.slice(0, 3)) && /^(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)$/.test(m[2]!)) { const want = DAYS.indexOf(m[2]!.slice(0, 3)), off = (want - asDate(now).getDay() + 7) % 7; return m[1] === "last" ? plus(now, off - 7) : plus(now, off || 7); }
  if ((m = t.match(/^(\d{4})[-/ ](\d{1,2})[-/ ](\d{1,2})$/))) return real(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if ((m = t.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]{3,9})(?: (\d{4}|\d{2}))?$/)) && MONTHS.includes(m[2]!.slice(0, 3))) { const mo = MONTHS.indexOf(m[2]!.slice(0, 3)); return real(year(m[3], now, mo, Number(m[1])), mo, Number(m[1])); }
  if ((m = t.match(/^([a-z]{3,9}) (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}|\d{2}))?$/)) && MONTHS.includes(m[1]!.slice(0, 3))) { const mo = MONTHS.indexOf(m[1]!.slice(0, 3)); return real(year(m[3], now, mo, Number(m[2])), mo, Number(m[2])); }
  if ((m = t.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?$/))) { let [a, b] = [Number(m[1]), Number(m[2])]; if (!(monthFirst || b > 12) || a > 12) [a, b] = [b, a]; return real(year(m[3], now, a - 1, b), a - 1, b); }
  return null;
}
/** "9", "9:30", "2pm", "14.15" as "14:15". */
export function readTime(text: string): string | null {
  const m = text.trim().toLowerCase().match(/^(\d{1,2})(?:[:. ]?(\d{2}))?\s*(am|pm|a|p)?$/); if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2] ?? 0);
  if (m[3]) { if (h < 1 || h > 12) return null; h = (h % 12) + (m[3][0] === "p" ? 12 : 0); }
  return h > 23 || min > 59 ? null : `${pad(h)}:${pad(min)}`;
}
export const showTime = (t: string) => { const [h, m] = t.split(":").map(Number); return new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(new Date(2026, 0, 1, h, m)); };
export const showDay = (day: string, full = false) => new Intl.DateTimeFormat(undefined, full ? { weekday: "short", day: "numeric", month: "short", year: "numeric" } : { dateStyle: "medium" }).format(asDate(day));
/** Today, Tomorrow, Mon, or the date. */
export function nearDay(day: string, now = today()) { const off = between(now, day); return off === 0 ? "Today" : off === 1 ? "Tomorrow" : off === -1 ? "Yesterday" : off > 1 && off < 7 ? new Intl.DateTimeFormat(undefined, { weekday: "long" }).format(asDate(day)) : showDay(day); }
/** "Dhaka time" */
export const zoneName = (zone = Intl.DateTimeFormat().resolvedOptions().timeZone) => `${zone.split("/").at(-1)!.replaceAll("_", " ")} time`;
/** An ISO moment from a day and a time in this time zone, and back. */
export const moment = (day: string, time: string) => { const d = asDate(day), [h, m] = time.split(":").map(Number); d.setHours(h!, m!); return d.toISOString(); };
export const parts = (at: string | number) => { const d = new Date(at); return { day: iso(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
