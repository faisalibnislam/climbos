// One date style across the app: "29 Nov 2026" and "29 Nov 2026, 14:05".
const toDate = (v: string | number | Date) => (v instanceof Date ? v : new Date(v));

export function formatDate(v: string | number | Date | null | undefined, opts: { timeZone?: string } = {}): string {
  if (v === null || v === undefined || v === "") return "—";
  const d = toDate(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: opts.timeZone });
}

export function formatDateTime(v: string | number | Date | null | undefined, opts: { timeZone?: string } = {}): string {
  if (v === null || v === undefined || v === "") return "—";
  const d = toDate(v);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: opts.timeZone });
}

/** "Monday 3 March", for screen readers and calendar cells. */
export function friendlyDay(isoDay: string): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return isoDay;
  return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
}
