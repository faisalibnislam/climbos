// Smart search's default chips from the business profile ("From your profile"
// under each search box): who buys read through smart search's own rules, so
// the values are the same codes and standard names the pages filter by
// (countries as ISO codes, industries and titles as the Directory cleans them),
// and the exclusions as "not" chips where the page has a "not" filter (Find:
// Not industry, Not company). Only fields the page supports. Safe in the browser.

import { chipId, fieldsFor, parseQuery, type Chip, type Field, type PageId } from "../search";
import type { ProfileTargets } from "./targets";
import { looksLikeIndustry } from "../clean/industries";

export { looksLikeIndustry };

const read = (text: string, field: Field): Chip | null => parseQuery(text, { page: "find" }).chips.find((c) => c.field === field) ?? null;

/** An industry as written in the profile → the Directory's industry values, as smart search reads it (else its standard name or itself). */
export function directoryIndustryValues(raw: string, std: string | null = null): string[] {
  const read_ = read(raw, "industry")?.values;
  if (read_) return read_;
  if (std) return [std];
  return looksLikeIndustry(raw) ? [raw.trim()] : [];
}


/** A country as written in the profile ("Canada", "UK", "Deutschland") → its ISO code ("CA", "GB", "DE"); null when it isn't one. */
export function countryCode(name: string): string | null {
  const s = name.trim().replace(/\s*-?\s*wide$/i, "");
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase() === "UK" ? "GB" : s.toUpperCase();
  return read(s, "country")?.values[0] ?? null;
}

const chip = (field: Field, values: string[], labels: string[], range?: Chip["range"]): Chip => ({
  id: chipId(field, values, range),
  field,
  values,
  labels,
  ...(range ? { range } : {}),
  span: [0, 0],
  confidence: 1,
  source: "rule",
  summary: "From your profile",
});

/** Merges chips of the same field into one (values and labels together). */
function merged(list: Chip[]): Chip[] {
  const by = new Map<Field, Chip>();
  for (const c of list) {
    const had = by.get(c.field);
    if (!had || c.range) {
      by.set(c.field, c);
      continue;
    }
    const values = [...had.values];
    const labels = [...had.labels];
    c.values.forEach((v, i) => {
      if (!values.some((x) => x.toLowerCase() === v.toLowerCase())) {
        values.push(v);
        labels.push(c.labels[i] ?? v);
      }
    });
    by.set(c.field, chip(c.field, values, labels));
  }
  return [...by.values()];
}

export type ProfileChips = { chips: Chip[]; not: Chip[] };

/**
 * The page's default chips from who buys. Pages whose industry filter takes one
 * value (Companies, Lists) get the first industry; Find gets them all. Nothing
 * when the profile says nothing the page can filter by.
 */
export function profileSearchChips(t: ProfileTargets, page: PageId): ProfileChips {
  const fields = fieldsFor(page);
  const out: Chip[] = [];
  const single = page !== "find";
  if (fields.has("industry")) {
    for (const ind of single ? t.industries.slice(0, 1) : t.industries.slice(0, 8)) {
      const values = directoryIndustryValues(ind.raw, ind.std);
      if (values.length) out.push(chip("industry", values, [ind.raw]));
    }
  }
  if (fields.has("country")) {
    const codes = t.countries.map((n) => [n, countryCode(n)] as const).filter((x): x is [string, string] => !!x[1]);
    if (codes.length) out.push(chip("country", codes.map((x) => x[1]), codes.map((x) => x[0])));
  }
  if (fields.has("title") && t.buyerTitles.length) out.push(chip("title", t.buyerTitles.slice(0, 8), t.buyerTitles.slice(0, 8)));
  if (fields.has("seniority") && t.find.seniorities.length) out.push(chip("seniority", t.find.seniorities, t.find.seniorities));
  if (fields.has("department") && t.find.departments.length) out.push(chip("department", t.find.departments, t.find.departments));
  if (fields.has("technology") && t.techUses.length) out.push(chip("technology", t.techUses.slice(0, 6), t.techUses.slice(0, 6)));
  if (fields.has("employees") && (t.score.minPeople !== null || t.score.maxPeople !== null) && t.sizes.length) {
    const range = { ...(t.score.minPeople ? { min: t.score.minPeople } : {}), ...(t.score.maxPeople ? { max: t.score.maxPeople } : {}) };
    out.push(chip("employees", [], [`${range.min ?? 1}–${range.max ?? "any"} staff`], range));
  }
  const not: Chip[] = [];
  if (fields.has("industry_not") && t.exclusions.industries.length) {
    const raws = t.exclusions.industries.map((i) => i.raw).slice(0, 8);
    not.push(chip("industry_not", raws.map((r) => read(r, "industry")?.values[0] ?? r), raws));
  }
  if (fields.has("company_not") && t.profile.exclusions.companies.length) {
    const names = t.profile.exclusions.companies.slice(0, 8);
    not.push(chip("company_not", names, names));
  }
  return { chips: merged(out), not };
}

/**
 * Leads › Find › Directory's default filters from who buys (the people search's query string, see
 * apps/web/src/lib/directory-search.ts): buyer titles, seniorities, departments, industries as smart search
 * reads them, countries as ISO codes (the Directory filters on cleaned two-letter codes and drops anything
 * else), technologies, and the exclusions as "not" filters. Empty when the profile says nothing.
 */
export function directoryBuyersQuery(t: ProfileTargets): string {
  const sp = new URLSearchParams();
  for (const x of t.buyerTitles.slice(0, 8)) sp.append("title", x);
  for (const x of t.find.seniorities) sp.append("seniority", x);
  for (const x of t.find.departments) sp.append("dept", x);
  const industries = t.industries.slice(0, 8).flatMap((i) => directoryIndustryValues(i.raw, i.std));
  for (const x of [...new Set(industries)]) sp.append("industry", x);
  for (const x of [...new Set(t.countries.map(countryCode).filter((c): c is string => !!c))].slice(0, 8)) sp.append("country", x);
  for (const x of t.techUses.slice(0, 5)) sp.append("tech", x);
  for (const x of t.exclusions.industries.map((i) => i.raw).slice(0, 8)) sp.append("industry_not", x);
  for (const x of t.profile.exclusions.companies.slice(0, 8)) sp.append("company_not", x);
  return sp.toString();
}
