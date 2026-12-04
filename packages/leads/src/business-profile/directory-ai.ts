// Leads › Find › Directory's suggested searches from the business profile:
// 2 to 4 ready searches drawn from who buys, each with a one-line "why
// suggested" naming the profile facts it is made of. The Mac's small local Qwen
// picks which facts go together (climbos_directory_suggest,
// apps/mac/src-tauri/src/search/directory_ai.rs: it can only name the facts'
// ids, and its titles are checked); the rules here make them when there's no
// model that passed the gate, or its answer didn't pass the checks. Either way
// the filters and the "why" are built here from the facts themselves, so a
// suggestion never says or searches anything the profile doesn't. An empty
// profile makes none. Safe in the browser.

import { EMPLOYEE_BANDS } from "../clean/sizes";
import { countryCode, directoryIndustryValues } from "./search-chips";
import { hashOf, type ProfileTargets } from "./targets";
import { fitProfileOf, type FitProfile } from "./directory-fit";

export type SuggestFactKind = "role" | "industry" | "country" | "size" | "seniority" | "department" | "tech";

/** One profile fact a search can be made of; `values` are what the Directory filters by. */
export type SuggestFact = { id: string; kind: SuggestFactKind; label: string; values: string[]; range?: { min?: number; max?: number } };

export type DirectorySuggestion = {
  /** Stable for the same facts. */
  id: string;
  title: string;
  /** One line: the profile facts it comes from. */
  why: string;
  /** The Directory search's query string (apps/web/src/lib/directory-search.ts filtersFromQuery). */
  query: string;
  facts: string[];
  source: "model" | "rules";
};

/** What the Directory page needs from the profile: the facts, the rules' searches, the fit order's profile. */
export type DirectoryProfileAi = {
  /** Changes whenever a fact, an exclusion or the context changes: the suggestions' cache key. */
  version: string;
  facts: SuggestFact[];
  rules: DirectorySuggestion[];
  fit: FitProfile;
  /** What the team sells, for the model's choices (never shown or searched). */
  context: { oneLiner: string; pains: string[] };
  /** The never-suggest filters every suggestion carries. */
  exclusions: { industries: string[]; companies: string[] };
};

export const SENIORITY_WORD: Record<string, string> = {
  owner: "Owner",
  founder: "Founder",
  c_suite: "C-suite",
  partner: "Partner",
  vp: "Vice president",
  head: "Head",
  director: "Director",
  manager: "Manager",
  senior: "Senior",
  staff: "Individual contributor",
  entry: "Entry level",
  intern: "Intern",
};
const word = (v: string) => {
  const s = v.replace(/[_-]+/g, " ").trim();
  return s ? s[0]!.toUpperCase() + s.slice(1) : v;
};
export const DEPARTMENT_WORD: Record<string, string> = { human_resources: "People and HR", information_technology: "IT", customer_success: "Customer success" };

/** The profile facts the Directory can search by, in the order the model and the rules read them. */
export function directoryFacts(t: ProfileTargets): SuggestFact[] {
  const out: SuggestFact[] = [];
  t.roles
    .filter((r) => r.title)
    .slice(0, 4)
    .forEach((r, i) => out.push({ id: `role:${i}`, kind: "role", label: r.title, values: [r.title] }));
  for (const s of t.find.seniorities) out.push({ id: `seniority:${s}`, kind: "seniority", label: SENIORITY_WORD[s] ?? word(s), values: [s] });
  for (const d of t.find.departments) out.push({ id: `department:${d}`, kind: "department", label: DEPARTMENT_WORD[d] ?? word(d), values: [d] });
  t.industries.slice(0, 6).forEach((ind, i) => out.push({ id: `industry:${i}`, kind: "industry", label: ind.raw, values: directoryIndustryValues(ind.raw, ind.std) }));
  t.countries
    .map((name) => [name, countryCode(name)] as const)
    .filter((x): x is readonly [string, string] => !!x[1])
    .slice(0, 6)
    .forEach(([name, code], i) => out.push({ id: `country:${i}`, kind: "country", label: name, values: [code] }));
  if (t.sizes.length && (t.score.minPeople !== null || t.score.maxPeople !== null)) {
    const range = { ...(t.score.minPeople ? { min: t.score.minPeople } : {}), ...(t.score.maxPeople ? { max: t.score.maxPeople } : {}) };
    out.push({ id: "size", kind: "size", label: sizeLabel(range), values: [], range });
  }
  t.techUses.slice(0, 3).forEach((x, i) => out.push({ id: `tech:${i}`, kind: "tech", label: x, values: [x] }));
  return out;
}

function sizeLabel(r: { min?: number; max?: number }): string {
  const band = EMPLOYEE_BANDS.find((b) => b.min === (r.min ?? 1) && b.max === (r.max ?? null));
  if (band) return `${band.label} staff`;
  if (r.max === undefined) return `${r.min ?? 1}+ staff`;
  return `${r.min ?? 1}–${r.max} staff`;
}

const definesPeople = (k: SuggestFactKind) => k === "role" || k === "industry" || k === "seniority" || k === "department";

const listText = (xs: string[], max = 2) => (xs.length <= max ? xs.join(", ") : `${xs.slice(0, max).join(", ")} and ${xs.length - max} more`);

/** A suggestion's title when the model wrote none (or one that said more than its facts). */
export function defaultTitle(chosen: SuggestFact[]): string {
  const of = (k: SuggestFactKind) => chosen.filter((f) => f.kind === k).map((f) => f.label);
  const role = of("role")[0];
  const head = role ?? ([...of("seniority"), ...of("department")].join(" ") || "People");
  const inds = of("industry");
  const countries = of("country");
  if (inds.length) return `${head} in ${listText(inds, 1)}`;
  if (countries.length) return `${head} in ${listText(countries, 1)}`;
  return head;
}

/** "From your profile: buyer role Operations Director · Logistics, Trucking · Canada · 51–200 staff". */
export function suggestionWhy(chosen: SuggestFact[]): string {
  const of = (k: SuggestFactKind) => chosen.filter((f) => f.kind === k).map((f) => f.label);
  const parts = [
    ...of("role").map((r) => `buyer role ${r}`),
    [...of("seniority"), ...of("department")].length ? `buyers: ${[...of("seniority"), ...of("department")].join(" ").toLowerCase()}` : "",
    of("industry").length ? `${of("industry").length > 1 ? "industries" : "industry"} ${listText(of("industry"), 3)}` : "",
    of("country").length ? listText(of("country"), 3) : "",
    ...of("size"),
    of("tech").length ? `uses ${listText(of("tech"))}` : "",
  ].filter(Boolean);
  return `From your profile: ${parts.join(" · ")}`;
}

/** The Directory query for some facts, with the profile's never-suggest filters. */
export function suggestionQuery(chosen: SuggestFact[], exclusions: DirectoryProfileAi["exclusions"]): string {
  const sp = new URLSearchParams();
  const add = (param: string, k: SuggestFactKind) => {
    for (const v of [...new Set(chosen.filter((f) => f.kind === k).flatMap((f) => f.values))]) sp.append(param, v);
  };
  add("title", "role");
  add("seniority", "seniority");
  add("dept", "department");
  add("country", "country");
  add("industry", "industry");
  add("tech", "tech");
  for (const x of exclusions.industries) sp.append("industry_not", x);
  for (const x of exclusions.companies) sp.append("company_not", x);
  const size = chosen.find((f) => f.kind === "size")?.range;
  if (size) sp.set("employees", `${size.min ?? ""}-${size.max ?? ""}`);
  return sp.toString();
}

/** One suggestion from fact ids (unknown ids are dropped; null without a fact that says who the person is). */
export function suggestionFrom(ai: Pick<DirectoryProfileAi, "facts" | "exclusions">, ids: readonly string[], source: DirectorySuggestion["source"], title?: string | null): DirectorySuggestion | null {
  const byId = new Map(ai.facts.map((f) => [f.id, f]));
  const chosen = [...new Set(ids)].map((id) => byId.get(id)).filter((f): f is SuggestFact => !!f);
  if (!chosen.some((f) => definesPeople(f.kind))) return null;
  const facts = chosen.map((f) => f.id);
  return { id: hashOf([...facts].sort()), title: title?.trim() || defaultTitle(chosen), why: suggestionWhy(chosen), query: suggestionQuery(chosen, ai.exclusions), facts, source };
}

/**
 * The rules' searches (no model, or the model's answer didn't pass): one per buyer role (up to three) with the
 * industries, countries and size; one role with several industries gets one search per industry instead; without
 * roles, the seniorities and departments, then the industries one by one. At most four, none twice.
 */
export function rulesSuggestions(ai: Pick<DirectoryProfileAi, "facts" | "exclusions">): DirectorySuggestion[] {
  const ids = (k: SuggestFactKind) => ai.facts.filter((f) => f.kind === k).map((f) => f.id);
  const roles = ids("role");
  const inds = ids("industry");
  const place = [...ids("country"), ...ids("size")];
  const who = [...ids("seniority"), ...ids("department")];
  const plans: string[][] = [];
  if (roles.length === 1 && inds.length > 1) {
    for (const ind of inds.slice(0, 3)) plans.push([roles[0]!, ind, ...place]);
    plans.push([roles[0]!, ...inds, ...place]);
  } else if (roles.length) {
    for (const r of roles.slice(0, 3)) plans.push([r, ...inds, ...place]);
    if (who.length) plans.push([...who, ...inds, ...place]);
  } else {
    if (who.length) plans.push([...who, ...inds, ...place]);
    if (who.length && inds.length > 1) for (const ind of inds.slice(0, 2)) plans.push([...who, ind, ...place]);
    for (const ind of inds.slice(0, 3)) plans.push([ind, ...place]);
  }
  return unique(plans.map((p) => suggestionFrom(ai, p, "rules")));
}

function unique(list: (DirectorySuggestion | null)[]): DirectorySuggestion[] {
  const seen = new Set<string>();
  const out: DirectorySuggestion[] = [];
  for (const s of list) {
    if (!s || seen.has(s.query)) continue;
    seen.add(s.query);
    out.push(s);
    if (out.length >= 4) break;
  }
  return out;
}

/** The model's picks (climbos_directory_suggest's `searches`) as suggestions; null when fewer than two are usable. */
export function modelSuggestions(ai: Pick<DirectoryProfileAi, "facts" | "exclusions">, picked: unknown): DirectorySuggestion[] | null {
  const list = Array.isArray(picked) ? picked : [];
  const out = unique(
    list.map((p) => {
      const o = (p && typeof p === "object" ? p : {}) as { facts?: unknown; title?: unknown };
      const ids = Array.isArray(o.facts) ? o.facts.filter((x): x is string => typeof x === "string") : [];
      // Two buyer roles are two searches (the engine checks this too).
      if (ids.filter((id) => id.startsWith("role:")).length > 1) return null;
      return suggestionFrom(ai, ids, "model", typeof o.title === "string" ? o.title.slice(0, 60) : null);
    }),
  );
  return out.length >= 2 ? out : null;
}

/** Everything the Directory page needs from the profile; null when it says nothing the Directory can search by. */
export function directoryProfileAi(t: ProfileTargets): DirectoryProfileAi | null {
  const facts = directoryFacts(t);
  if (!facts.some((f) => definesPeople(f.kind))) return null;
  const exclusions = { industries: t.exclusions.industries.map((i) => i.raw).slice(0, 8), companies: t.profile.exclusions.companies.slice(0, 8) };
  const context = { oneLiner: t.profile.oneLiner, pains: t.pains.slice(0, 5) };
  const base = { facts, exclusions };
  return { version: hashOf([facts, exclusions, context]), facts, rules: rulesSuggestions(base), fit: fitProfileOf(t), context, exclusions };
}
