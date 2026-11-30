// Company size and revenue as files write them ("50-200", "51 to 200",
// "1k–5k", "10,000+", "$10M", "£2.5m", "1B", "10 million") turned into
// numbers and standard bands. The search filters use the same bands.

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

export const REVENUE_BANDS = [
  { id: "0-1M", label: "Under $1M", min: 0, max: 1e6 },
  { id: "1M-10M", label: "$1M–10M", min: 1e6, max: 1e7 },
  { id: "10M-50M", label: "$10M–50M", min: 1e7, max: 5e7 },
  { id: "50M-100M", label: "$50M–100M", min: 5e7, max: 1e8 },
  { id: "100M-250M", label: "$100M–250M", min: 1e8, max: 2.5e8 },
  { id: "250M-500M", label: "$250M–500M", min: 2.5e8, max: 5e8 },
  { id: "500M-1B", label: "$500M–1B", min: 5e8, max: 1e9 },
  { id: "1B-10B", label: "$1B–10B", min: 1e9, max: 1e10 },
  { id: "10B+", label: "$10B+", min: 1e10, max: null },
] as const;
export type RevenueBand = (typeof REVENUE_BANDS)[number]["id"];

export type Range = { min: number | null; max: number | null };

const MULT: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, mn: 1e6, mil: 1e6, million: 1e6, millions: 1e6, b: 1e9, bn: 1e9, billion: 1e9, billions: 1e9, t: 1e12, trillion: 1e12 };

/** Numbers in a value with their multipliers: "1.5k" -> 1500, "$10 million" -> 1e7, "10,000" -> 10000, "2,5m" (European comma) -> 2.5e6. */
function numbers(raw: string): { values: number[]; plus: boolean; under: boolean } {
  const s = raw.toLowerCase().replace(/[$£€¥]|usd|gbp|eur|cad|aud|us\$|a\$|c\$/g, " ");
  const values: number[] = [];
  const re = /(\d{1,3}(?:[,.\s]\d{3})+|\d+(?:[.,]\d+)?)\s*(thousand|millions?|billions?|trillion|mm|mn|mil|bn|k|m|b|t)?\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    let n = m[1]!;
    // 10,000 / 10.000 / 10 000 are thousands; 2,5 and 2.5 are decimals.
    if (/^\d{1,3}(?:[,.\s]\d{3})+$/.test(n)) n = n.replace(/[,.\s]/g, "");
    else n = n.replace(",", ".");
    const v = Number(n) * (m[2] ? MULT[m[2]]! : 1);
    if (Number.isFinite(v)) values.push(v);
  }
  // "1-5k": the multiplier on the second number counts for the first too.
  const units = [...s.matchAll(/\d\s*(thousand|millions?|billions?|trillion|mm|mn|mil|bn|k|m|b|t)\b/g)];
  if (values.length === 2 && units.length === 1 && /^\D*\d+(?:[.,]\d+)?\s*(?:-|–|—|to)\s*/.test(s) && values[0]! < values[1]! / 100) {
    values[0] = values[0]! * MULT[units[0]![1]!]!;
  }
  return { values, plus: /\+|plus|or more|and (above|over|up)|over|more than|above|at least|>/.test(s), under: /under|less than|below|fewer than|up to|</.test(s) };
}

function toRange(raw: string | null | undefined): Range | null {
  if (!raw?.trim()) return null;
  const { values, plus, under } = numbers(raw);
  if (!values.length) return null;
  if (values.length >= 2) {
    const [a, b] = [values[0]!, values[1]!];
    return { min: Math.min(a, b), max: Math.max(a, b) };
  }
  const v = values[0]!;
  if (plus) return { min: v, max: null };
  if (under) return { min: 0, max: v };
  return { min: v, max: v };
}

function bandOf<B extends { id: string; min: number; max: number | null }>(bands: readonly B[], r: Range, open: boolean): B["id"] | null {
  if (r.min === null) return null;
  // An open range ("10,000+") starting on a band's top is the next band.
  let point: number;
  if (r.max === null) point = open ? r.min + 1 : r.min;
  else if (r.max === r.min) point = r.min;
  // A range across bands ("50-200") counts by its middle (geometric, for ranges a factor apart).
  else point = r.min > 0 ? Math.sqrt(r.min * r.max) : r.max / 2;
  const b = bands.find((x) => point >= x.min && (x.max === null || point <= x.max));
  return b?.id ?? null;
}

export type Employees = Range & { band: EmployeeBand | null };
/** "51 to 200" -> { min: 51, max: 200, band: "51-200" }; "Self-employed" -> 1. Null when it isn't a size. */
export function parseEmployees(raw: string | null | undefined): Employees | null {
  if (!raw) return null;
  if (/\b(self[- ]?employed|sole (trader|proprietor)|just me|myself only|freelance)\b/i.test(raw)) return { min: 1, max: 1, band: "1-10" };
  const r = toRange(raw);
  if (!r || r.min === null || r.min < 0 || r.min > 5e6 || (r.max !== null && r.max > 5e6)) return null;
  const min = Math.round(r.min);
  const max = r.max === null ? null : Math.round(r.max);
  const band = bandOf(EMPLOYEE_BANDS, { min, max }, true) as EmployeeBand | null;
  return { min, max, band };
}

export type Revenue = Range & { band: RevenueBand | null };
/**
 * "$10M" -> { min: 1e7, max: 1e7, band: "10M-50M" }; "$1M-$10M" -> 1e6..1e7. Amounts are as
 * written: a pound, euro or dollar figure is taken at face value (no exchange rate).
 */
export function parseRevenue(raw: string | null | undefined): Revenue | null {
  const r = toRange(raw);
  if (!r || r.min === null || r.min < 0 || r.min > 1e13) return null;
  // Bands exclude their top ("$1M-$10M" is the 1M-10M band, "$10M" the 10M-50M band).
  const point = r.max === null ? r.min : r.max === r.min ? r.min : r.min > 0 ? Math.sqrt(r.min * r.max) : r.max / 2;
  const band = REVENUE_BANDS.find((x) => point >= x.min && (x.max === null || point < x.max))?.id ?? null;
  return { min: r.min, max: r.max, band };
}
