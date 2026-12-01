// Lead scoring: how well a company fits the business's ideal customer, 0 to
// 100, with the reasons. Deliberately simple and explainable; every point
// comes with a line the owner can read.
//
// Weights (max points, total 100):
//   category  25  the company's category matches a target category
//   location  20  it is in a target location (city, region or country)
//   size      15  size signals: people listed on its site, inside the wanted range
//   tech      10  it uses tools the business looks for (or any detectable site tools)
//   email     15  a verified work email (15), unverified or role address (7)
//   phone     10  a published phone number
//   website    5  it has a website we could read
//   hiring    +5  a bonus: open roles on its public job board (the total still caps at 100)
//   lookalike +10 an optional bonus (Leads › Scoring, "Similar to your customers"): how
//                 closely its website text reads like the workspace's example customers,
//                 by the local e5 model (packages/leads/src/topics/similar.ts)
// Without targets for a factor (say, no locations set), that factor gives
// half its points to everyone, so it neither helps nor hurts the ranking.
// Size uses the employee count from open registries when there is one,
// otherwise the people listed on the company's site. Hiring only appears in
// the reasons once a job board was checked.

import { lookalikePoints } from "./topics/similar";
import { BUSINESS_MODEL_LABEL, type BusinessModel } from "./profile/types";

export const SCORE_WEIGHTS = { category: 25, location: 20, size: 15, tech: 10, email: 15, phone: 10, website: 5 } as const;
/** Bonus points on top of the weights (the score still caps at 100). */
export const SCORE_BONUS = { hiring: 5, lookalike: 10 } as const;

const SOURCE_NAME: Record<string, string> = { wikidata: "Wikidata", companies_house: "Companies House", sec_edgar: "SEC EDGAR", gleif: "GLEIF" };
const PROVIDER_NAME: Record<string, string> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workable: "Workable" };

export type ScoreProfile = {
  categories: string[];
  locations: string[];
  tech: string[];
  minPeople?: number | null;
  maxPeople?: number | null;
  /** "Similar to your customers" is switched on (lead_settings.lookalike_on). */
  lookalike?: boolean;
};

/**
 * How closely a company reads like the example customers (company_topics.lookalike):
 * null when it has too little website text to compare; undefined when the caller
 * didn't load it (the factor is then left out rather than guessed).
 */
export type LookalikeInput = { score: number; nearest: string | null; seeds: number } | null;

export type ScoreInput = {
  category: string | null;
  city: string | null;
  country: string | null;
  address: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  tech: { name: string }[];
  /** People found at the company. */
  peopleCount: number;
  /** Best email status among the company and its people. */
  bestEmailStatus: "valid" | "risky" | "unverified" | "invalid" | null;
  /** Employees from open registries (companies.facts.employees.count), when known. */
  employees?: number | null;
  employeesSource?: string | null;
  /** The job-board summary: null or undefined when no board was checked or found. */
  hiring?: { open_roles: number; provider: string; more?: boolean } | null;
  lookalike?: LookalikeInput;
  /**
   * feat/ai-profiles: the company profile from its website (shown fields only, profile/profile.ts profileMatch).
   * When the category doesn't match a target, its business model or the industries it serves may.
   */
  profile?: { businessModel: string | null; industriesServed: string[] } | null;
};

export type ScoreFactor = keyof typeof SCORE_WEIGHTS | keyof typeof SCORE_BONUS;
/** `missing` marks a factor scored without the data it needs (unknown category, no email…), for the explanation's missing data. */
export type ScoreReason = { factor: ScoreFactor; points: number; max: number; text: string; missing?: true };
export type LeadScore = { score: number; reasons: ScoreReason[] };

const norm = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^a-z0-9 ]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** "dentists" ~ "dentist", "dental_clinic" ~ "dental clinic". */
function stem(w: string): string {
  return w.replace(/(ies)$/, "y").replace(/(es|s)$/, "");
}

function matches(value: string | null, targets: string[]): string | null {
  if (!value) return null;
  const v = norm(value);
  const vWords = new Set(v.split(" ").map(stem));
  for (const t of targets) {
    const n = norm(t);
    if (!n) continue;
    if (v.includes(n) || n.includes(v)) return t;
    const tWords = n.split(" ").map(stem);
    if (tWords.every((w) => vWords.has(w))) return t;
  }
  return null;
}

export function scoreLead(c: ScoreInput, profile: ScoreProfile): LeadScore {
  const reasons: ScoreReason[] = [];
  const W = { ...SCORE_WEIGHTS, ...SCORE_BONUS };
  const add = (factor: ScoreFactor, points: number, text: string, missing = false) =>
    reasons.push({ factor, points: Math.round(points), max: W[factor], text, ...(missing ? { missing: true as const } : {}) });

  if (!profile.categories.length) add("category", W.category / 2, "No target categories set yet.");
  else {
    const hit = matches(c.category, profile.categories);
    // feat/ai-profiles: the profile's business model, then the industries it serves (its website, cited on the company page).
    const bm = c.profile?.businessModel ?? null;
    const model = !hit && bm ? (matches(BUSINESS_MODEL_LABEL[bm as BusinessModel] ?? bm, profile.categories) ?? matches(bm.replace(/_/g, " "), profile.categories)) : null;
    const served = !hit && !model ? (c.profile?.industriesServed ?? []).map((i) => ({ i, t: matches(i.replace(/_/g, " "), profile.categories) })).find((x) => x.t) : undefined;
    if (hit) add("category", W.category, `Category "${c.category}" matches "${hit}".`);
    else if (model) add("category", W.category, `Their website shows a business of type "${(BUSINESS_MODEL_LABEL[bm as BusinessModel] ?? bm)!.toLowerCase()}", matching "${model}" (company profile).`);
    else if (served) add("category", W.category * 0.6, `They serve ${served.i.replace(/_/g, " ")}, matching "${served.t}" (company profile).`);
    else add("category", 0, c.category ? `Category "${c.category}" isn't a target.` : "Category unknown.", !c.category && !c.profile);
  }

  if (!profile.locations.length) add("location", W.location / 2, "No target locations set yet.");
  else {
    const hit = matches(c.city, profile.locations) ?? matches(c.address, profile.locations) ?? matches(c.country, profile.locations);
    const known = !!(c.city || c.address || c.country);
    add("location", hit ? W.location : 0, hit ? `In ${hit}.` : known ? "Outside the target locations." : "Location unknown.", !hit && !known);
  }

  const min = profile.minPeople ?? null;
  const max = profile.maxPeople ?? null;
  const employees = c.employees && c.employees > 0 ? Math.round(c.employees) : null;
  const from = c.employeesSource ? ` (${SOURCE_NAME[c.employeesSource] ?? c.employeesSource})` : "";
  if (employees !== null) {
    const n = employees.toLocaleString("en");
    if (min === null && max === null) add("size", W.size * 0.67, `About ${n} employees${from}.`);
    else {
      const inRange = (min === null || employees >= min) && (max === null || employees <= max);
      add("size", inRange ? W.size : W.size / 5, `About ${n} employees${from}${inRange ? ", in the wanted range" : ", outside the wanted range"}.`);
    }
  } else if (min === null && max === null) {
    add("size", c.peopleCount > 0 ? W.size * 0.67 : W.size / 2, c.peopleCount > 0 ? `${c.peopleCount} people listed on their site.` : "Size unknown.", c.peopleCount === 0);
  } else if (c.peopleCount === 0) add("size", W.size / 3, "Size unknown (no team listed).", true);
  else {
    const inRange = (min === null || c.peopleCount >= min) && (max === null || c.peopleCount <= max);
    add("size", inRange ? W.size : W.size / 5, `${c.peopleCount} people listed${inRange ? ", in the wanted range" : ", outside the wanted range"}.`);
  }

  const names = c.tech.map((t) => t.name);
  if (profile.tech.length) {
    const hits = profile.tech.filter((t) => names.some((n) => norm(n) === norm(t)));
    add("tech", hits.length ? W.tech : 0, hits.length ? `Uses ${hits.join(", ")}.` : "None of the tools you look for.");
  } else add("tech", names.length ? W.tech * 0.6 : W.tech * 0.3, names.length ? `Tools seen: ${names.slice(0, 3).join(", ")}.` : "No tools detected.", !names.length);

  const s = c.bestEmailStatus;
  if (s === "valid") add("email", W.email, "Has a verified email.");
  else if (s === "risky" || s === "unverified" || (c.email && s !== "invalid")) add("email", W.email * 0.47, "Has an email, not verified yet.");
  else add("email", 0, s === "invalid" ? "Emails found didn't check out." : "No email.", s !== "invalid");

  add("phone", c.phone ? W.phone : 0, c.phone ? "Has a published phone number." : "No phone.", !c.phone);
  add("website", c.website ? W.website : 0, c.website ? "Has a website." : "No website.", !c.website);
  if (c.hiring) {
    const board = PROVIDER_NAME[c.hiring.provider] ?? c.hiring.provider;
    const n = c.hiring.open_roles;
    add("hiring", n > 0 ? W.hiring : 0, n > 0 ? `Hiring: ${n}${c.hiring.more ? "+" : ""} open role${n === 1 && !c.hiring.more ? "" : "s"} on ${board}.` : `No open roles on their ${board} job board.`);
  }

  if (profile.lookalike && c.lookalike !== undefined) {
    const l = c.lookalike;
    if (!l) add("lookalike", 0, "Too little website text to compare with your example customers.", true);
    else {
      const points = lookalikePoints(l.score);
      const who = l.nearest ? `"${l.nearest}"` : "one of your example customers";
      const how = `similarity ${l.score.toFixed(2)} by website text, local model, ${l.seeds} example customers`;
      add("lookalike", points, points > 0 ? `Reads like your customer ${who} (${how}).` : `Not much like your example customers; closest is ${who} (${how}).`);
    }
  }

  const score = Math.max(0, Math.min(100, reasons.reduce((n, r) => n + r.points, 0)));
  return { score, reasons };
}

/**
 * Score targets from the business profile when no lead settings are saved:
 * customer words become categories, the profile's locations are the targets.
 */
export function profileFromBusiness(bp: { customers?: string | null; locations?: string[] | null } | null): ScoreProfile {
  const categories = (bp?.customers ?? "")
    .split(/[,;\n]| and | or /i)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3 && s.length <= 40)
    .slice(0, 12);
  return { categories, locations: (bp?.locations ?? []).filter(Boolean).slice(0, 20), tech: [] };
}

type LeadTargets = {
  target_categories?: string[] | null;
  target_locations?: string[] | null;
  target_tech?: string[] | null;
  min_people?: number | null;
  max_people?: number | null;
  lookalike_on?: boolean | null;
};

/**
 * The profile scoring uses: the saved lead targets when any are set, otherwise
 * targets read from the business profile. Team-size limits come from the settings.
 */
export function scoreProfileFrom(settings: LeadTargets | null, business: { customers?: string | null; locations?: string[] | null } | null): ScoreProfile {
  const hasTargets = settings && (settings.target_categories?.length || settings.target_locations?.length || settings.target_tech?.length);
  const base = hasTargets
    ? { categories: settings.target_categories ?? [], locations: settings.target_locations ?? [], tech: settings.target_tech ?? [] }
    : profileFromBusiness(business);
  return { ...base, minPeople: settings?.min_people ?? null, maxPeople: settings?.max_people ?? null, lookalike: !!settings?.lookalike_on };
}

/** A company as stored, with its people's email checks. */
export type StoredCompany = {
  category: string | null;
  city: string | null;
  country: string | null;
  address: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  tech: { name: string }[] | null;
  contacts: { email_status: string | null }[] | null;
  facts?: { employees?: { count?: number | null; source?: string } } | null;
  hiring?: { open_roles: number; provider: string; more?: boolean } | null;
  /** company_topics' look-alike score (see scoreLead); leave undefined when not loaded. */
  lookalike?: LookalikeInput;
  /** feat/ai-profiles: companies.profile (only its business model and industries served are read). */
  profile?: { fields?: Record<string, { items?: { value: string }[] } | undefined> } | null;
};

const EMAIL_RANK: Record<string, number> = { valid: 3, risky: 2, unverified: 1, invalid: 0 };

/** Re-scores a company from what is already stored (no fetching). */
export function scoreStoredCompany(c: StoredCompany, profile: ScoreProfile): LeadScore {
  const people = c.contacts ?? [];
  const best = people
    .map((p) => p.email_status)
    .filter((s): s is NonNullable<ScoreInput["bestEmailStatus"]> => !!s && s in EMAIL_RANK)
    .sort((a, b) => EMAIL_RANK[b]! - EMAIL_RANK[a]!)[0] ?? null;
  return scoreLead(
    {
      category: c.category,
      city: c.city,
      country: c.country,
      address: c.address,
      website: c.website,
      email: c.email,
      phone: c.phone,
      tech: c.tech ?? [],
      peopleCount: people.length,
      bestEmailStatus: best ?? (c.email ? "unverified" : null),
      employees: c.facts?.employees?.count ?? null,
      employeesSource: c.facts?.employees?.source ?? null,
      hiring: c.hiring ?? null,
      ...(c.lookalike !== undefined ? { lookalike: c.lookalike } : {}),
      ...(c.profile?.fields
        ? { profile: { businessModel: c.profile.fields.business_model?.items?.[0]?.value ?? null, industriesServed: (c.profile.fields.industries_served?.items ?? []).map((i) => i.value) } }
        : {}),
    },
    profile,
  );
}
