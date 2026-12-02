// Job start date: when a person started in their current role (owner,
// 2026-12-02). Stored as written, with its precision, as an ISO 8601 date of
// reduced precision: "2017-06-01" (day), "2017-06" (month) or "2017" (year).
// Filters read a month as its 1st and a year as 1 January; display keeps the
// precision ("In role since Jun 2017", "since 2017").

export type JobStartPrecision = "day" | "month" | "year";
export type JobStartReject = "unreadable" | "future" | "too_old";
export type JobStartParse = { ok: true; value: string; precision: JobStartPrecision } | { ok: false; reason: JobStartReject };

/** Dates before this year are refused (and counted in the import's clean-up summary). */
export const JOB_START_MIN_YEAR = 1950;
/** People who started within this many days count as "New in role" (a buying trigger). */
export const NEW_IN_ROLE_DAYS = 90;

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
  aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};
const SHORT_MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function build(y: number, m: number | null, d: number | null, now: Date): JobStartParse {
  if (!Number.isInteger(y) || y < 1000 || y > 9999) return { ok: false, reason: "unreadable" };
  if (m !== null && (m < 1 || m > 12)) return { ok: false, reason: "unreadable" };
  if (d !== null && (m === null || d < 1 || d > daysIn(y, m))) return { ok: false, reason: "unreadable" };
  if (y < JOB_START_MIN_YEAR) return { ok: false, reason: "too_old" };
  // A value is in the future when its earliest possible day is after today.
  const first = Date.UTC(y, (m ?? 1) - 1, d ?? 1);
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  if (first > today) return { ok: false, reason: "future" };
  if (d !== null) return { ok: true, value: `${y}-${pad(m!)}-${pad(d)}`, precision: "day" };
  if (m !== null) return { ok: true, value: `${y}-${pad(m)}`, precision: "month" };
  return { ok: true, value: String(y), precision: "year" };
}

/** Excel's day number (1900 system, with its 1900 leap-year bug) to a UTC date. */
function fromExcelSerial(n: number): { y: number; m: number; d: number } {
  const ms = Date.UTC(1899, 11, 30) + Math.floor(n) * 86_400_000;
  const dt = new Date(ms);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
}

/**
 * A job start date as a file writes it: "2017-06-01", "2017-06", "06/2017",
 * "Jun 2017", "June 2017", "2017", "2017/06/01", "6/1/2017" (month first
 * unless the first number can't be a month), an ISO timestamp, or an Excel
 * day number (25569 = 1970-01-01). Null for an empty cell.
 */
export function parseJobStart(raw: string | number | null | undefined, now: Date = new Date()): JobStartParse | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim().replace(/^["']|["']$/g, "").trim();
  if (!s || /^(n\/?a|null|none|-+|unknown|present|current)$/i.test(s)) return null;
  let m: RegExpMatchArray | null;
  // ISO: 2017-06-01, 2017-06-01T00:00:00Z, 2017/06/01, 2017.06.01, 2017-06, 2017/6
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/))) {
    return build(+m[1]!, +m[2]!, m[3] ? +m[3] : null, now);
  }
  // 20170601
  if ((m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) return build(+m[1]!, +m[2]!, +m[3]!, now);
  // A year alone.
  if ((m = s.match(/^(\d{4})$/))) return build(+m[1]!, null, null, now);
  // An Excel day number (whole or with a time part): 1950 is 18,264; 2100 is 73,051.
  if ((m = s.match(/^(\d{5})(?:\.\d+)?$/))) {
    const n = +m[1]!;
    if (n < 10_000 || n > 80_000) return { ok: false, reason: "unreadable" };
    const d = fromExcelSerial(n);
    return build(d.y, d.m, d.d, now);
  }
  // 06/2017, 6-2017, 06.2017
  if ((m = s.match(/^(\d{1,2})[-/.](\d{4})$/))) return build(+m[2]!, +m[1]!, null, now);
  // 6/1/2017 or 25/12/2017 (US order unless the first number is over 12), 2-digit years refused.
  if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) {
    const a = +m[1]!, b = +m[2]!, y = +m[3]!;
    return a > 12 ? build(y, b, a, now) : build(y, a, b, now);
  }
  // Jun 2017, June 2017, Jun-2017, Jun '17 refused (two-digit year), 1 Jun 2017, June 1, 2017
  const words = s.toLowerCase().replace(/,/g, " ").replace(/\s+/g, " ").trim();
  if ((m = words.match(/^([a-z]+)\.?[ -](\d{4})$/)) && MONTHS[m[1]!]) return build(+m[2]!, MONTHS[m[1]!]!, null, now);
  if ((m = words.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.? (\d{4})$/)) && MONTHS[m[2]!]) return build(+m[3]!, MONTHS[m[2]!]!, +m[1]!, now);
  if ((m = words.match(/^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)? (\d{4})$/)) && MONTHS[m[1]!]) return build(+m[3]!, MONTHS[m[1]!]!, +m[2]!, now);
  return { ok: false, reason: "unreadable" };
}

/** The precision of a stored value ("2017-06-01" day, "2017-06" month, "2017" year), or null when it isn't one. */
export function jobStartPrecision(value: string | null | undefined): JobStartPrecision | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return "day";
  if (/^\d{4}-\d{2}$/.test(value)) return "month";
  if (/^\d{4}$/.test(value)) return "year";
  return null;
}

/** The day filters use for a stored value: a month's 1st, a year's 1 January. */
export function jobStartDay(value: string | null | undefined): string | null {
  const p = jobStartPrecision(value);
  if (!p) return null;
  return p === "day" ? value! : p === "month" ? `${value}-01` : `${value}-01-01`;
}

/** The same in SQL (DuckDB and Postgres): a stored value to its filter day. */
export const jobStartDaySql = (col: string) =>
  `case when length(${col}) = 10 then cast(${col} as date) when length(${col}) = 7 then cast(${col} || '-01' as date) when length(${col}) = 4 then cast(${col} || '-01-01' as date) end`;

function parts(value: string): { y: number; m: number | null; d: number | null } | null {
  const p = jobStartPrecision(value);
  if (!p) return null;
  const [y, m, d] = value.split("-").map(Number);
  return { y: y!, m: p === "year" ? null : m!, d: p === "day" ? d! : null };
}

/** "Jun 2017" (a day or a month), "2017" (a year); with `full`, a day keeps its day: "1 Jun 2017". */
export function formatJobStart(value: string | null | undefined, opts: { full?: boolean } = {}): string | null {
  const p = value ? parts(value) : null;
  if (!p) return null;
  if (p.m === null) return String(p.y);
  if (p.d !== null && opts.full) return `${p.d} ${SHORT_MONTH[p.m - 1]} ${p.y}`;
  return `${SHORT_MONTH[p.m - 1]} ${p.y}`;
}

/** Whole months between a stored start and `now` (from its filter day), or null. */
export function monthsInRole(value: string | null | undefined, now: Date = new Date()): number | null {
  const p = value ? parts(value) : null;
  if (!p) return null;
  let months = (now.getUTCFullYear() - p.y) * 12 + (now.getUTCMonth() + 1 - (p.m ?? 1));
  if ((p.d ?? 1) > now.getUTCDate()) months -= 1;
  return Math.max(0, months);
}

/** "8 yrs", "1 yr", "5 mos", "1 mo", "under a month"; a year-only start never claims months it doesn't know. */
export function tenureText(value: string | null | undefined, now: Date = new Date()): string | null {
  const months = monthsInRole(value, now);
  if (months === null) return null;
  const years = Math.floor(months / 12);
  if (years >= 1) return `${years} ${years === 1 ? "yr" : "yrs"}`;
  if (jobStartPrecision(value) === "year") return "under a year";
  if (months >= 1) return `${months} ${months === 1 ? "mo" : "mos"}`;
  return "under a month";
}

/** "In role since Jun 2017 (8 yrs)", "In role since 2017 (9 yrs)"; null when unknown (show nothing). */
export function roleSinceText(value: string | null | undefined, now: Date = new Date()): string | null {
  const when = formatJobStart(value);
  const long = tenureText(value, now);
  if (!when || !long) return null;
  return `In role since ${when} (${long})`;
}

/** True when the person started within NEW_IN_ROLE_DAYS of `now` (a month or year start counts from its first day). */
export function isNewInRole(value: string | null | undefined, now: Date = new Date(), days = NEW_IN_ROLE_DAYS): boolean {
  const day = jobStartDay(value);
  if (!day) return false;
  const start = Date.parse(`${day}T00:00:00Z`);
  // A year-only value can't say the person is new: its 1 January is too rough.
  if (jobStartPrecision(value) === "year") return false;
  return start <= now.getTime() && now.getTime() - start <= days * 86_400_000;
}

/** "Started as CTO in Oct 2026" (why suggested), or "Started in a new role in Oct 2026" without a title. */
export function newInRoleText(title: string | null | undefined, value: string | null | undefined): string | null {
  const when = formatJobStart(value);
  if (!when) return null;
  const t = title?.trim();
  return t ? `Started as ${t} in ${when}` : `Started in a new role in ${when}`;
}

// ---------------------------------------------------------------------------
// The "Time in role" filter
// ---------------------------------------------------------------------------

export const TIME_IN_ROLE_PRESETS = ["3m", "6m", "12m", "1-3y", "3y+"] as const;
export type TimeInRolePreset = (typeof TIME_IN_ROLE_PRESETS)[number];
export const TIME_IN_ROLE_LABEL: Record<TimeInRolePreset, string> = {
  "3m": "Started in the last 3 months",
  "6m": "Started in the last 6 months",
  "12m": "Started in the last 12 months",
  "1-3y": "1–3 years in role",
  "3y+": "3+ years in role",
};
/** Short chip words. */
export const TIME_IN_ROLE_SHORT: Record<TimeInRolePreset, string> = {
  "3m": "Last 3 months", "6m": "Last 6 months", "12m": "Last 12 months", "1-3y": "1–3 years", "3y+": "3+ years",
};

/** A Time in role filter: a preset, or a custom range of start days ("YYYY-MM-DD", either end open). */
export type TimeInRole = { preset: TimeInRolePreset } | { from?: string; to?: string };

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
function monthsBack(now: Date, months: number): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, now.getUTCDate()));
  return isoDay(d.getTime());
}

/** The start-day range a Time in role filter means on `now`: inclusive ends, either one open. */
export function timeInRoleRange(t: TimeInRole, now: Date = new Date()): { from: string | null; to: string | null } {
  if ("preset" in t) {
    const today = isoDay(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    switch (t.preset) {
      case "3m": return { from: monthsBack(now, 3), to: today };
      case "6m": return { from: monthsBack(now, 6), to: today };
      case "12m": return { from: monthsBack(now, 12), to: today };
      case "1-3y": return { from: monthsBack(now, 36), to: monthsBack(now, 12) };
      case "3y+": return { from: null, to: monthsBack(now, 36) };
    }
  }
  return { from: t.from && ISO_DAY.test(t.from) ? t.from : null, to: t.to && ISO_DAY.test(t.to) ? t.to : null };
}

/** A Time in role value from untrusted input (a request, a saved search, the address), or null. */
export function cleanTimeInRole(v: unknown): TimeInRole | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.preset === "string" && (TIME_IN_ROLE_PRESETS as readonly string[]).includes(o.preset)) return { preset: o.preset as TimeInRolePreset };
  const from = typeof o.from === "string" && ISO_DAY.test(o.from) ? o.from : undefined;
  const to = typeof o.to === "string" && ISO_DAY.test(o.to) ? o.to : undefined;
  if (!from && !to) return null;
  if (from && to && from > to) return { from: to, to: from };
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** The address form: "3m", "1-3y", "3y+" or "2024-01-01..2024-06-30" (either side may be empty). */
export function timeInRoleToParam(t: TimeInRole): string {
  return "preset" in t ? t.preset : `${t.from ?? ""}..${t.to ?? ""}`;
}
export function timeInRoleFromParam(s: string | null | undefined): TimeInRole | null {
  if (!s) return null;
  if ((TIME_IN_ROLE_PRESETS as readonly string[]).includes(s)) return { preset: s as TimeInRolePreset };
  const m = s.match(/^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/);
  return m ? cleanTimeInRole({ from: m[1], to: m[2] }) : null;
}

/** A chip's words: "Last 6 months", "Since 1 Jan 2024", "1 Jan – 30 Jun 2024". */
export function timeInRoleLabel(t: TimeInRole): string {
  if ("preset" in t) return TIME_IN_ROLE_SHORT[t.preset];
  const f = (d: string) => formatJobStart(d, { full: true })!;
  if (t.from && t.to) return `Started ${f(t.from)} – ${f(t.to)}`;
  if (t.from) return `Started since ${f(t.from)}`;
  return `Started before ${f(t.to!)}`;
}
