// Freshness decay profiles: how much a signal still counts as it ages. One
// profile per signal kind, else the workspace's default, else DEFAULT_DECAY.
// Each profile is six percentages for 0-7, 8-30, 31-60, 61-90, 91-180 and
// 180+ days, never rising. Safe in the browser.
//
// The SQL intent score uses DEFAULT_DECAY too (public.intent_recency, and
// intent/score.ts recencyFactor).

/** The upper bound (in days) of the first five buckets; the sixth is everything older. */
export const DECAY_BUCKETS = [7, 30, 60, 90, 180] as const;
export const DECAY_BUCKET_LABELS = ["0–7 days", "8–30 days", "31–60 days", "61–90 days", "91–180 days", "Over 180 days"] as const;
export const DEFAULT_DECAY: readonly number[] = [100, 85, 65, 40, 20, 5];

/** A profile per kind ("default" for the rest). */
export type DecayProfiles = Record<string, number[]>;

const DAY_MS = 86_400_000;

export function isProfile(v: unknown): v is number[] {
  if (!Array.isArray(v) || v.length !== 6) return false;
  let prev = 101;
  for (const x of v) {
    if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 100 || x > prev) return false;
    prev = x;
  }
  return true;
}

/** Valid profiles only (six never-rising percentages under a kind-like key). */
export function cleanProfiles(raw: unknown): DecayProfiles {
  const out: DecayProfiles = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const nums = Array.isArray(v) ? v.map((x) => (typeof x === "string" && x.trim() ? Number(x) : x)) : v;
    if (/^[a-z_]{1,40}$/.test(k) && isProfile(nums)) out[k] = (nums as number[]).map((x) => Math.round(x));
  }
  return out;
}

/**
 * Built-in profiles for kinds the default doesn't fit (intelligence step 2). A
 * workspace's own profile for the kind still wins. Reported accounts and
 * stated certifications stay true for a year or more; a competitor on their
 * site changes slowly; public posts go stale fast. Tenders count fully until
 * their deadline (signalFreshness() with the deadline); this profile is for a
 * tender without a published deadline.
 */
export const KIND_DECAY: DecayProfiles = {
  financials: [100, 100, 95, 90, 80, 60],
  compliance: [100, 100, 95, 90, 80, 60],
  competitor: [100, 95, 90, 85, 70, 50],
  tender: [100, 100, 95, 85, 50, 10],
  mention: [100, 80, 50, 30, 10, 5],
  // Dated from the day they started: a new person is open to change for about three months.
  new_in_role: [100, 100, 85, 60, 10, 0],
  // Dated from the Directory update that showed it: same window as a new start.
  job_change: [100, 100, 85, 60, 10, 0],
};

export function profileFor(kind: string, profiles: DecayProfiles | null | undefined): readonly number[] {
  return profiles?.[kind] ?? KIND_DECAY[kind] ?? profiles?.default ?? DEFAULT_DECAY;
}

/**
 * How much a signal still counts, for one that stays true until a known date
 * (a tender until its deadline): fully until then, not at all after. Without
 * that date, the profile's decay.
 */
export function signalFreshness(at: string | Date | null | undefined, now: Date, profile: readonly number[] = DEFAULT_DECAY, freshUntil?: string | null): number {
  const until = freshUntil ? Date.parse(freshUntil) : Number.NaN;
  if (Number.isFinite(until)) return now.getTime() <= until ? 1 : 0;
  return decayFactor(at, now, profile);
}

export function ageDays(at: string | Date | null | undefined, now: Date): number | null {
  if (!at) return null;
  const t = typeof at === "string" ? Date.parse(at) : at.getTime();
  return Number.isFinite(t) ? (now.getTime() - t) / DAY_MS : null;
}

/** The bucket (0..5) an age falls in. More than a day in the future counts as the oldest (a typo or a planned event). */
export function bucketOf(days: number): number {
  if (days < -1) return 5;
  const i = DECAY_BUCKETS.findIndex((b) => days <= b);
  return i === -1 ? 5 : i;
}

/** How much a signal from `at` still counts (0..1). An unknown date counts half. */
export function decayFactor(at: string | Date | null | undefined, now: Date, profile: readonly number[] = DEFAULT_DECAY): number {
  const days = ageDays(at, now);
  if (days === null) return 0.5;
  return (profile[bucketOf(days)] ?? 0) / 100;
}

/** "3 days ago" style freshness for an explanation. */
export function freshnessLabel(days: number | null): string {
  if (days === null) return "No dated evidence";
  if (days < 1) return "Today";
  if (days < 2) return "Yesterday";
  if (days <= 30) return `${Math.floor(days)} days ago`;
  if (days <= 180) return `${Math.floor(days / 30)} month${days >= 60 ? "s" : ""} ago`;
  return "Over six months ago";
}
