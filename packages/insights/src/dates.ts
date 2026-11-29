// UTC calendar helpers. All periods are UTC.

export const DAY_MS = 86_400_000;

export type Grain = "week" | "month";

/** Milliseconds of an ISO date or timestamp, or NaN. A bare date means UTC midnight. */
export const ms = (iso: string) => Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00Z` : iso);

/** YYYY-MM of an ISO timestamp (UTC). */
export const monthOf = (iso: string) => new Date(ms(iso)).toISOString().slice(0, 7);

/** Monday (YYYY-MM-DD, UTC) of the ISO week holding the timestamp. */
export function weekOf(iso: string): string {
  const d = new Date(ms(iso));
  const day = (d.getUTCDay() + 6) % 7; // Monday = 0
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString().slice(0, 10);
}

export const periodOf = (iso: string, grain: Grain) => (grain === "month" ? monthOf(iso) : weekOf(iso));

/** Months from one YYYY-MM to another, inclusive. */
export function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
  }
  return out;
}

/** Whole months from one YYYY-MM to another (to − from). */
export function monthsBetween(from: string, to: string): number {
  const [fy, fm] = from.split("-").map(Number) as [number, number];
  const [ty, tm] = to.split("-").map(Number) as [number, number];
  return (ty - fy) * 12 + (tm - fm);
}

/** Every period from the one holding `from` to the one holding `to`. */
export function periodRange(from: string, to: string, grain: Grain): string[] {
  if (grain === "month") return monthRange(monthOf(from), monthOf(to));
  const out: string[] = [];
  for (let t = ms(weekOf(from)), end = ms(weekOf(to)); t <= end; t += 7 * DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
