// Company size and revenue as files write them ("50-200", "51 to 200",
// "1k–5k", "10,000+", "$10M", "£2.5m", "1B", "10 million") turned into
// numbers and standard bands. The Directory search uses the same bands and
// builds the same parsing as SQL from the patterns here
// (apps/mac/src/engine/directory/taxonomy.ts).

export const EMPLOYEE_BANDS = [
  { id: "1-10", label: "1–10", min: 1, max: 10 },
  { id: "11-50", label: "11–50", min: 11, max: 50 },
  { id: "51-200", label: "51–200", min: 51, max: 200 },
  { id: "201-500", label: "201–500", min: 201, max: 500 },
  { id: "501-1000", label: "501–1k", min: 501, max: 1000 },
  { id: "1001-5000", label: "1k–5k", min: 1001, max: 5000 },
  { id: "5001-10000", label: "5k–10k", min: 5001, max: 10000 },
  { id: "10001+", label: "10k+", min: 10001, max: null },
] as const;
export type EmployeeBand = (typeof EMPLOYEE_BANDS)[number]["id"];

/** Revenue bands (as the Directory search filters them): each includes its lower end. */
export const REVENUE_BANDS = [
  { id: "0-1M", label: "Under $1M", min: 0, max: 1e6 },
  { id: "1M-10M", label: "$1M–10M", min: 1e6, max: 1e7 },
  { id: "10M-50M", label: "$10M–50M", min: 1e7, max: 5e7 },
  { id: "50M-100M", label: "$50M–100M", min: 5e7, max: 1e8 },
  { id: "100M-500M", label: "$100M–500M", min: 1e8, max: 5e8 },
  { id: "500M-1B", label: "$500M–1B", min: 5e8, max: 1e9 },
  { id: "1B+", label: "Over $1B", min: 1e9, max: null },
] as const;
export type RevenueBand = (typeof REVENUE_BANDS)[number]["id"];

export type Range = { min: number | null; max: number | null };

// The patterns, RE2-compatible, applied to the lowercased value.
export const SIZE_CURRENCY = String.raw`[$£€¥]|usd|gbp|eur|cad|aud`;
export const SIZE_UNITS: Readonly<Record<string, number>> = {
  thousand: 1e3, k: 1e3, million: 1e6, millions: 1e6, m: 1e6, mm: 1e6, mn: 1e6, mil: 1e6, billion: 1e9, billions: 1e9, b: 1e9, bn: 1e9, trillion: 1e12, t: 1e12,
};
const UNIT_ALT = "thousand|millions?|billions?|trillion|mm|mn|mil|bn|k|m|b|t";
/** A number with an optional unit: "10,000", "2.5m", "1 billion". Group 1 the number, group 2 the unit. */
export const SIZE_NUMBER = String.raw`(\d{1,3}(?:[,.\s]\d{3})+|\d+(?:[.,]\d+)?)\s*(${UNIT_ALT})?\b`;
/** Thousands written with separators: "10,000", "10.000", "10 000". */
export const SIZE_THOUSANDS = String.raw`\d{1,3}(?:[,.\s]\d{3})+`;
/** Numbers that carry a unit (to tell "1-5k" from "1k-5k"). */
export const SIZE_UNIT_AFTER = String.raw`\d\s*(${UNIT_ALT})\b`;
/** "1-5k": a range whose unit is only written once, after the second number. */
export const SIZE_SHARED_UNIT = String.raw`^\D*\d+(?:[.,]\d+)?\s*(?:-|–|—|to)\s*`;
export const SIZE_PLUS = String.raw`\+|plus|or more|and (above|over|up)|over|more than|above|at least|>`;
export const SIZE_UNDER = String.raw`under|less than|below|fewer than|up to|<`;
export const SIZE_SELF_EMPLOYED = String.raw`(^|[^a-z])(self[- ]?employed|sole (trader|proprietor)|just me|myself only|freelance)([^a-z]|$)`;

const re = (p: string, f = "") => new RegExp(p, f);

/** A matched number's value: separators out of thousands, a decimal comma read as a point, times its unit. */
function valueOf(num: string, unit: string | undefined): number {
  const n = re(`^${SIZE_THOUSANDS}$`).test(num) ? num.replace(/[,.\s]/g, "") : num.replace(",", ".");
  return Number(n) * (unit ? SIZE_UNITS[unit]! : 1);
}

function toRange(raw: string | null | undefined): Range | null {
  if (!raw?.trim()) return null;
  const s = raw.toLowerCase().replace(re(SIZE_CURRENCY, "g"), " ");
  const values = [...s.matchAll(re(SIZE_NUMBER, "g"))].map((m) => valueOf(m[1]!, m[2])).filter(Number.isFinite);
  const units = [...s.matchAll(re(SIZE_UNIT_AFTER, "g"))];
  if (values.length === 2 && units.length === 1 && re(SIZE_SHARED_UNIT).test(s) && values[0]! < values[1]! / 100) values[0] = values[0]! * SIZE_UNITS[units[0]![1]!]!;
  if (!values.length) return null;
  if (values.length >= 2) return { min: Math.min(values[0]!, values[1]!), max: Math.max(values[0]!, values[1]!) };
  const v = values[0]!;
  if (re(SIZE_PLUS).test(s)) return { min: v, max: null };
  if (re(SIZE_UNDER).test(s)) return { min: 0, max: v };
  return { min: v, max: v };
}

/**
 * One number that stands for a range, for bands and search filters: the value
 * itself, the middle (geometric, for ranges a factor apart) of a range, and
 * just past the start of an open one ("10,000+" is over 10,000), rounded.
 */
export function sizePoint(r: Range, open: boolean): number | null {
  if (r.min === null) return null;
  let p: number;
  if (r.max === null) p = open ? r.min + 1 : r.min;
  else if (r.max === r.min) p = r.min;
  else p = r.min > 0 ? Math.sqrt(r.min * r.max) : r.max / 2;
  return Math.round(p);
}

export const employeeBandOf = (point: number | null): EmployeeBand | null =>
  point === null ? null : (EMPLOYEE_BANDS.find((b) => b.max === null || point <= b.max)?.id ?? null);
export const revenueBandOf = (point: number | null): RevenueBand | null =>
  point === null ? null : (REVENUE_BANDS.find((b) => b.max === null || point < b.max)?.id ?? null);

export type Employees = Range & { point: number | null; band: EmployeeBand | null };
/** "51 to 200" -> { min: 51, max: 200, point: 101, band: "51-200" }; "Self-employed" -> 1. Null when it isn't a size. */
export function parseEmployees(raw: string | null | undefined): Employees | null {
  if (!raw) return null;
  if (re(SIZE_SELF_EMPLOYED).test(raw.toLowerCase())) return { min: 1, max: 1, point: 1, band: "1-10" };
  const r = toRange(raw);
  if (!r || r.min === null || r.min < 0 || r.min > 5e6 || (r.max !== null && r.max > 5e6)) return null;
  const min = Math.round(r.min);
  const max = r.max === null ? null : Math.round(r.max);
  const point = sizePoint({ min, max }, true);
  return { min, max, point, band: employeeBandOf(point) };
}

export type Revenue = Range & { point: number | null; band: RevenueBand | null };
/**
 * "$10M" -> { min: 1e7, max: 1e7, band: "10M-50M" }; "$1M-$10M" -> 1e6..1e7. Amounts are as
 * written: a pound, euro or dollar figure is taken at face value (no exchange rate).
 */
export function parseRevenue(raw: string | null | undefined): Revenue | null {
  const r = toRange(raw);
  if (!r || r.min === null || r.min < 0 || r.min > 1e13) return null;
  const point = sizePoint(r, false);
  return { min: r.min, max: r.max, point, band: revenueBandOf(point) };
}
