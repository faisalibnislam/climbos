// Leads › Find › Directory's "Best fit" order: each shown person scored for
// fit to the business profile's buyers, from rule signals (a buyer role by
// title, the seniorities and departments, the company's industry, size and
// place, the same matchers as "why suggested" in why.ts) plus meaning: the
// Mac's e5 says how close a title is to a buyer role, or an industry to one the
// profile names (climbos_directory_fit_meaning), for titles the rules don't
// read. Only the page being shown is scored, never the Directory. Each person
// gets a short reason built from what matched. Reachability is a modest boost
// (a strong tie-breaker): it never lifts a clearly worse fit above a better
// one. Safe in the browser.

import { EMPLOYEE_BANDS, type EmployeeBand } from "../clean/sizes";
import { excludedBy, placeMatches, type ExclusionTargets } from "../score";
import { matchBuyerTitle } from "../intel/titles";
import { standardIndustry } from "../clean/industries";
import { countryCode } from "./search-chips";
import { industryMatches, type IndustryTarget, type ProfileTargets } from "./targets";
import type { BuyerRole } from "./types";

/** The profile as the fit order reads it: plain data, so the page can hand it to the window. */
export type FitProfile = {
  roles: BuyerRole[];
  buyerTitles: string[];
  seniorities: string[];
  departments: string[];
  industries: IndustryTarget[];
  sizes: EmployeeBand[];
  /** Countries as written and as ISO codes (the Directory's countries are codes). */
  countries: { name: string; code: string | null }[];
  regions: string[];
  exclusions: ExclusionTargets;
  /** What e5 compares the page's titles and industries with. */
  anchors: { titles: string[]; industries: string[] };
};

export function fitProfileOf(t: ProfileTargets): FitProfile {
  return {
    roles: t.roles,
    buyerTitles: t.buyerTitles,
    seniorities: t.find.seniorities,
    departments: t.find.departments,
    industries: t.industries.slice(0, 12),
    sizes: t.sizes,
    countries: t.countries.map((name) => ({ name, code: countryCode(name) })),
    regions: t.regions,
    exclusions: t.exclusions,
    anchors: { titles: t.buyerTitles.slice(0, 12), industries: t.industries.slice(0, 12).map((i) => i.raw) },
  };
}

/** Whether the profile says anything the fit order can score by. */
export const fitIsEmpty = (f: FitProfile) => !f.buyerTitles.length && !f.seniorities.length && !f.departments.length && !f.industries.length && !f.sizes.length && !f.countries.length && !f.regions.length;

export type FitPerson = {
  id: number;
  job_title: string | null;
  seniority: string | null;
  department: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  has_email: boolean;
  email_status: string | null;
  has_phone: boolean;
  company: { name: string | null; domain: string | null; industry: string | null; employees: number | null } | null;
};

/** e5's nearest anchor for the person's title and company industry (index into the anchors, cosine). */
export type FitMeaning = { title?: { i: number; score: number } | null; industry?: { i: number; score: number } | null };

export type Reach = "checked" | "unchecked" | "none";

export type PersonFit = {
  /** What the order sorts by (0..1): the fit, then the reach boost. */
  score: number;
  /** The fit alone (0..1). */
  fit: number;
  reach: Reach;
  excluded: boolean;
  reasons: string[];
  /** One short line: the first reasons. */
  why: string;
};

/** e5 cosines (e5-small, gate/directory.rs FIT_FLOOR and FIT_FULL): below the floor a meaning counts nothing. */
export const MEANING_FLOOR = 0.87;
export const MEANING_FULL = 0.93;
/** A meaning match counts a little less than an exact one. */
const MEANING_WEIGHT = 0.85;

/** Each signal's weight; only the ones the profile names count. */
export const FIT_WEIGHTS = { role: 0.35, seniority: 0.15, department: 0.15, industry: 0.2, size: 0.1, place: 0.1 } as const;

/** The reach boost on the 0..1 scale: a better fit by more than about 0.08 always stays ahead. */
export const REACH_BOOST: Record<Reach, number> = { checked: 0.04, unchecked: 0.015, none: -0.04 };

export function reachOf(p: Pick<FitPerson, "has_email" | "email_status" | "has_phone">): Reach {
  if (p.has_phone || (p.has_email && p.email_status === "valid")) return "checked";
  if (p.has_email && p.email_status !== "invalid") return "unchecked";
  return "none";
}

/** The profile's industry names the company's: the same standard industry (the Directory's are standard names), or its words (why.ts). */
function sameIndustry(t: IndustryTarget, industry: string): boolean {
  if (t.std && (t.std === industry || standardIndustry(industry)?.name === t.std)) return true;
  return industryMatches(t, { category: industry });
}

const meaningShare = (score: number | undefined) => (score === undefined ? 0 : Math.max(0, Math.min(1, (score - MEANING_FLOOR) / (MEANING_FULL - MEANING_FLOOR))) * MEANING_WEIGHT);

const SENIORITY_WORD: Record<string, string> = { c_suite: "C-suite", vp: "Vice president" };
const label = (v: string) => SENIORITY_WORD[v] ?? (v.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase()));

/**
 * How well one person fits the profile's buyers. A missing company only means no company signals (industry, size):
 * it is scored on what's known, like anyone else, with nothing taken off for it.
 */
export function personFit(f: FitProfile, p: FitPerson, meaning: FitMeaning = {}): PersonFit {
  const reach = reachOf(p);
  const co = p.company;
  const excluded = co ? excludedBy({ name: co.name, domain: co.domain, category: co.industry, city: p.city, region: p.state, country: p.country, employees: co.employees }, f.exclusions) : null;
  if (excluded) return { score: 0, fit: 0, reach, excluded: true, reasons: [excluded.text], why: excluded.text };

  let got = 0;
  let of = 0;
  const reasons: string[] = [];
  const buyers: string[] = [];
  // A buyer role: the title by the rules, else by meaning.
  if (f.buyerTitles.length) {
    of += FIT_WEIGHTS.role;
    const hit = p.job_title ? matchBuyerTitle(f.buyerTitles, p.job_title) : undefined;
    if (hit) {
      got += FIT_WEIGHTS.role;
      reasons.push(`Buyer you target: ${hit}`);
    } else if (meaning.title && meaningShare(meaning.title.score) > 0) {
      const anchor = f.anchors.titles[meaning.title.i];
      got += FIT_WEIGHTS.role * meaningShare(meaning.title.score);
      if (anchor) reasons.push(`Role like ${anchor}`);
    }
  }
  if (f.seniorities.length) {
    of += FIT_WEIGHTS.seniority;
    if (p.seniority && f.seniorities.includes(p.seniority)) {
      got += FIT_WEIGHTS.seniority;
      if (!reasons.length) reasons.push(`Seniority you target: ${label(p.seniority)}`);
    }
  }
  if (f.departments.length) {
    of += FIT_WEIGHTS.department;
    if (p.department && f.departments.includes(p.department)) {
      got += FIT_WEIGHTS.department;
      if (!reasons.some((r) => r.startsWith("Buyer") || r.startsWith("Role"))) reasons.push(`Department you target: ${label(p.department)}`);
    }
  }
  if (f.industries.length) {
    of += FIT_WEIGHTS.industry;
    const ind = co?.industry ? f.industries.find((t) => sameIndustry(t, co.industry!)) : undefined;
    if (ind) {
      got += FIT_WEIGHTS.industry;
      buyers.push(ind.raw);
    } else if (co?.industry && meaning.industry && meaningShare(meaning.industry.score) > 0) {
      const anchor = f.anchors.industries[meaning.industry.i];
      got += FIT_WEIGHTS.industry * meaningShare(meaning.industry.score);
      if (anchor) buyers.push(`like ${anchor}`);
    }
  }
  if (f.sizes.length) {
    of += FIT_WEIGHTS.size;
    const n = co?.employees ?? null;
    const band = n && n > 0 ? EMPLOYEE_BANDS.find((b) => f.sizes.includes(b.id) && n >= b.min && (b.max === null || n <= b.max)) : undefined;
    if (band) {
      got += FIT_WEIGHTS.size;
      buyers.push(`${band.label} staff`);
    }
  }
  if (f.countries.length || f.regions.length) {
    of += FIT_WEIGHTS.place;
    const code = (p.country ?? "").toUpperCase();
    const c = f.countries.find((x) => (x.code && x.code === code) || placeMatches(x.name, p.city, p.state, p.country));
    const r = c ? null : f.regions.find((x) => placeMatches(x, p.city, p.state, p.country));
    if (c || r) {
      got += FIT_WEIGHTS.place;
      buyers.push(c ? c.name : r!);
    }
  }
  // The same words as "why suggested" (why.ts buyerMatches).
  if (buyers.length) reasons.push(`Matches your buyers: ${buyers.join(", ")}`);
  if (reach === "none") reasons.push("No email or phone yet");
  const fit = of > 0 ? got / of : 0;
  const score = Math.max(0, Math.min(1, fit + REACH_BOOST[reach]));
  const round = (x: number) => Math.round(x * 1000) / 1000;
  return { score: round(score), fit: round(fit), reach, excluded: false, reasons, why: reasons.slice(0, 3).join(" · ") };
}

/**
 * The people in fit order, page by page: each page of `pageSize` (in the order the search sent them) is sorted on
 * its own, best first, so rows already shown never move when more load and paging stays the search's. Ties keep the
 * search's order; excluded companies go last.
 */
export function rankByFit<T extends { id: number }>(people: readonly T[], fits: ReadonlyMap<number, PersonFit>, pageSize: number): T[] {
  const out: T[] = [];
  const size = Math.max(1, pageSize);
  for (let i = 0; i < people.length; i += size) {
    const page = people.slice(i, i + size).map((p, k) => ({ p, k, f: fits.get(p.id) }));
    page.sort((a, b) => (b.f?.score ?? -1) - (a.f?.score ?? -1) || a.k - b.k);
    out.push(...page.map((x) => x.p));
  }
  return out;
}

/** The distinct titles and industries on a page that e5 hasn't scored yet (only these are sent). */
export function meaningWanted(people: readonly FitPerson[], known: { titles: ReadonlySet<string>; industries: ReadonlySet<string> }): { titles: string[]; industries: string[] } {
  const titles = new Set<string>();
  const industries = new Set<string>();
  for (const p of people) {
    if (p.job_title && !known.titles.has(p.job_title)) titles.add(p.job_title);
    if (p.company?.industry && !known.industries.has(p.company.industry)) industries.add(p.company.industry);
  }
  return { titles: [...titles].slice(0, 200), industries: [...industries].slice(0, 200) };
}
