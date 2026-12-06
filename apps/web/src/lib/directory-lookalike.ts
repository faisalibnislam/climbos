// "Find similar in the Directory" (gap G16, first step): the seed companies' industries,
// size and countries as Find filters, leaving the seeds themselves out, so the Directory
// can surface new companies like them. Later: embed Directory company profiles and rank by meaning.

import { EMPLOYEE_BANDS, filtersToQuery, type DirectorySearchFilters } from "@/lib/directory-search";

export type LookalikeSeed = { domain: string | null; country: string | null; facts: unknown };

const field = (facts: unknown, k: string): Record<string, unknown> | null => {
  const f = facts && typeof facts === "object" ? (facts as Record<string, unknown>)[k] : null;
  return f && typeof f === "object" ? (f as Record<string, unknown>) : null;
};
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

/** A seed's head-count band as numbers: its band ("51-200"), else the band its count falls in. */
function sizeBand(facts: unknown): { min?: number; max?: number } | null {
  const e = field(facts, "employees");
  if (!e) return null;
  const band = EMPLOYEE_BANDS.find((b) => b.value === e.value);
  if (band) return { min: band.min, max: band.max };
  const count = num(e.count) ?? num(e.min);
  if (count === null) return null;
  const hit = EMPLOYEE_BANDS.find((b) => (b.min ?? 0) <= count && (b.max === undefined || count <= b.max));
  return hit ? { min: hit.min, max: hit.max } : { min: count, max: count };
}

/** The Find filters for companies like these seeds, and what they use; null when the seeds say too little. */
export function directoryLookalike(seeds: LookalikeSeed[]): { filters: DirectorySearchFilters; query: string; uses: string[] } | null {
  const industries = new Map<string, number>();
  for (const s of seeds) {
    const v = field(s.facts, "industry")?.value;
    if (typeof v === "string" && v.trim()) industries.set(v.trim(), (industries.get(v.trim()) ?? 0) + 1);
  }
  const topIndustries = [...industries.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([v]) => v);
  const bands = seeds.map((s) => sizeBand(s.facts)).filter((b): b is { min?: number; max?: number } => !!b);
  const employees = bands.length
    ? {
        ...(bands.every((b) => b.min !== undefined) ? { min: Math.min(...bands.map((b) => b.min!)) } : {}),
        ...(bands.every((b) => b.max !== undefined) ? { max: Math.max(...bands.map((b) => b.max!)) } : {}),
      }
    : null;
  if (!topIndustries.length && !employees) return null;
  const countries = [...new Set(seeds.map((s) => s.country?.trim().toUpperCase() ?? "").filter((c) => /^[A-Z]{2}$/.test(c)))].slice(0, 5);
  const domains = [...new Set(seeds.map((s) => s.domain?.trim().toLowerCase() ?? "").filter(Boolean))].slice(0, 50);
  const filters: DirectorySearchFilters = {
    person: countries.length ? { countries } : {},
    company: {
      ...(topIndustries.length ? { industries: { include: topIndustries } } : {}),
      ...(employees && (employees.min !== undefined || employees.max !== undefined) ? { employees } : {}),
      ...(domains.length ? { domains: { exclude: domains } } : {}),
    },
  };
  const uses = [topIndustries.length ? "industry" : "", employees ? "size" : "", countries.length ? "country" : ""].filter(Boolean);
  return { filters, query: filtersToQuery(filters), uses };
}
