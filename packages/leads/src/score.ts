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
import { standardIndustry } from "./clean/industries";
import { EMPLOYEE_BANDS } from "./clean/sizes";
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
  /**
   * From the business profile (business-profile/targets.ts). sizeBands: employee bands that fit (any of them, so
   * "11-50" and "501-1000" don't make 11-1000); techLacks: technologies or categories the buyers lack,
   * a fit when the company's site was read and doesn't show them; exclusions: never suggested, score 0.
   */
  sizeBands?: readonly string[];
  techLacks?: readonly string[];
  revenue?: { min: number | null; max: number | null };
  exclusions?: ExclusionTargets;
};

/** The profile's "never suggest" lists, already read (see business-profile/targets.ts exclusionOf). */
export type ExclusionTargets = {
  industries: { raw: string; std: string | null; group: string | null }[];
  companies: string[];
  regions: string[];
  sizes: readonly string[];
};

/** Set when the company falls under one of the profile's exclusions (exclusionOf in business-profile/targets.ts). */
export type ExcludedBy = { part: "industry" | "company" | "region" | "size"; value: string; text: string };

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
  /** For the profile's exclusions and "why suggested": the name, domain, region and other industry words. */
  name?: string | null;
  domain?: string | null;
  region?: string | null;
  industryText?: string | null;
  /** The site was read for technology (companies.tech_read_at), so a missing tool is really missing. */
  techRead?: boolean;
  /** Worked out by the caller from the profile's exclusions (exclusionOf); scoreLead does it when left undefined. */
  excluded?: ExcludedBy | null;
  /**
   * feat/ai-profiles: the company profile from its website (shown fields only, profile/profile.ts profileMatch).
   * When the category doesn't match a target, its business model or the industries it serves may.
   */
  profile?: { businessModel: string | null; industriesServed: string[] } | null;
};

/** "excluded": the profile's exclusions put the score at 0 (score_reasons keeps the line). */
export type ScoreFactor = keyof typeof SCORE_WEIGHTS | keyof typeof SCORE_BONUS | "excluded";
/** `missing` marks a factor scored without the data it needs (unknown category, no email…), for the explanation's missing data. */
export type ScoreReason = { factor: ScoreFactor; points: number; max: number; text: string; missing?: true };
export type LeadScore = { score: number; reasons: ScoreReason[]; excluded?: ExcludedBy };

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

function matches(value: string | null, targets: readonly string[]): string | null {
  if (!value) return null;
  // The same standard industry ("SaaS" and "Software Development") is a match too.
  const std = standardIndustry(value)?.name;
  if (std) {
    const t = targets.find((x) => standardIndustry(x)?.name === std);
    if (t) return t;
  }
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
  const W = { ...SCORE_WEIGHTS, ...SCORE_BONUS, excluded: 0 };
  const add = (factor: ScoreFactor, points: number, text: string, missing = false) =>
    reasons.push({ factor, points: Math.round(points), max: W[factor], text, ...(missing ? { missing: true as const } : {}) });

  if (!profile.categories.length) add("category", W.category / 2, "No target categories set yet.");
  else {
    const hit = matches(c.category, profile.categories);
    // Enrichment's industries count when the category itself doesn't match.
    const other = hit ? null : (c.industryText ?? "").split(/\s*[·,;|]\s*/).map((x) => x.trim()).filter(Boolean).map((x) => [x, matches(x, profile.categories)] as const).find(([, m]) => m);
    // feat/ai-profiles: the profile's business model, then the industries it serves (its website, cited on the company page).
    const bm = c.profile?.businessModel ?? null;
    const model = !hit && !other && bm ? (matches(BUSINESS_MODEL_LABEL[bm as BusinessModel] ?? bm, profile.categories) ?? matches(bm.replace(/_/g, " "), profile.categories)) : null;
    const served = !hit && !other && !model ? (c.profile?.industriesServed ?? []).map((i) => ({ i, t: matches(i.replace(/_/g, " "), profile.categories) })).find((x) => x.t) : undefined;
    if (hit) add("category", W.category, `Category "${c.category}" matches "${hit}".`);
    else if (other) add("category", W.category * 0.8, `Industry "${other[0]}" matches "${other[1]}".`);
    else if (model) add("category", W.category, `Their website shows a business of type "${(BUSINESS_MODEL_LABEL[bm as BusinessModel] ?? bm)!.toLowerCase()}", matching "${model}" (company profile).`);
    else if (served) add("category", W.category * 0.6, `They serve ${served.i.replace(/_/g, " ")}, matching "${served.t}" (company profile).`);
    else add("category", 0, c.category ? `Category "${c.category}" isn't a target.` : "Category unknown.", !c.category && !c.profile);
  }

  if (!profile.locations.length) add("location", W.location / 2, "No target locations set yet.");
  else {
    const hit = matches(c.city, profile.locations) ?? matches(c.region ?? null, profile.locations) ?? matches(c.address, profile.locations) ?? matches(c.country, profile.locations) ?? placeHit(profile.locations, c);
    const known = !!(c.city || c.address || c.country || c.region);
    add("location", hit ? W.location : 0, hit ? `In ${hit}.` : known ? "Outside the target locations." : "Location unknown.", !hit && !known);
  }

  const min = profile.minPeople ?? null;
  const max = profile.maxPeople ?? null;
  const bands = profile.sizeBands?.length ? EMPLOYEE_BANDS.filter((b) => profile.sizeBands!.includes(b.id)) : null;
  const fits = (n: number) => (bands ? bands.some((b) => n >= b.min && (b.max === null || n <= b.max)) : (min === null || n >= min) && (max === null || n <= max));
  const employees = c.employees && c.employees > 0 ? Math.round(c.employees) : null;
  const from = c.employeesSource ? ` (${SOURCE_NAME[c.employeesSource] ?? c.employeesSource})` : "";
  if (employees !== null) {
    const n = employees.toLocaleString("en");
    if (min === null && max === null) add("size", W.size * 0.67, `About ${n} employees${from}.`);
    else {
      const inRange = fits(employees);
      add("size", inRange ? W.size : W.size / 5, `About ${n} employees${from}${inRange ? ", in the wanted range" : ", outside the wanted range"}.`);
    }
  } else if (min === null && max === null) {
    add("size", c.peopleCount > 0 ? W.size * 0.67 : W.size / 2, c.peopleCount > 0 ? `${c.peopleCount} people listed on their site.` : "Size unknown.", c.peopleCount === 0);
  } else if (c.peopleCount === 0) add("size", W.size / 3, "Size unknown (no team listed).", true);
  else {
    const inRange = fits(c.peopleCount);
    add("size", inRange ? W.size : W.size / 5, `${c.peopleCount} people listed${inRange ? ", in the wanted range" : ", outside the wanted range"}.`);
  }

  const names = c.tech.map((t) => t.name);
  // A technology the buyers lack (profile): a fit only when the site was read and doesn't show it.
  const lacks = c.techRead && profile.techLacks?.length ? profile.techLacks.filter((t) => !names.some((n) => norm(n) === norm(t) || (c.tech as { name: string; group?: string }[]).some((x) => x.name === n && x.group && norm(x.group) === norm(t)))) : [];
  if (profile.tech.length) {
    const hits = profile.tech.filter((t) => names.some((n) => norm(n) === norm(t)));
    if (!hits.length && lacks.length) add("tech", W.tech, `Doesn't use ${lacks.slice(0, 2).join(" or ")} on their site (a gap you fill).`);
    else add("tech", hits.length ? W.tech : 0, hits.length ? `Uses ${hits.join(", ")}.` : "None of the tools you look for.");
  } else if (lacks.length) add("tech", W.tech, `Doesn't use ${lacks.slice(0, 2).join(" or ")} on their site (a gap you fill).`);
  else add("tech", names.length ? W.tech * 0.6 : W.tech * 0.3, names.length ? `Tools seen: ${names.slice(0, 3).join(", ")}.` : "No tools detected.", !names.length);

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

  const excluded = c.excluded !== undefined ? c.excluded : profile.exclusions ? excludedBy(c, profile.exclusions) : null;
  if (excluded) {
    reasons.unshift({ factor: "excluded", points: 0, max: 0, text: `${excluded.text} (your business profile), so it isn't suggested.` });
    return { score: 0, reasons, excluded };
  }
  const score = Math.max(0, Math.min(100, reasons.reduce((n, r) => n + r.points, 0)));
  return { score, reasons };
}

const UK = ["uk", "gb", "united kingdom", "great britain", "england", "scotland", "wales", "northern ireland"];
const US = ["us", "usa", "united states", "united states of america"];
const PLACE_ALIASES: Record<string, string[]> = {
  uk: UK, "united kingdom": UK, gb: UK, "great britain": UK, us: US, usa: US, "united states": US, "united states of america": US,
  canada: ["canada", "ca"], ca: ["canada", "ca"], australia: ["australia", "au"], au: ["australia", "au"],
  germany: ["germany", "de", "deutschland"], de: ["germany", "de", "deutschland"], ireland: ["ireland", "ie"], france: ["france", "fr"],
};

/** True when one of the texts names the place, word-wise ("Canada" in "Toronto, ON, Canada"; "UK" in "Leeds, England"). */
export function placeMatches(target: string, ...texts: (string | null | undefined)[]): boolean {
  const t = norm(target.replace(/\s*-?\s*wide$/i, ""));
  if (t.length < 2) return false;
  const aliases = PLACE_ALIASES[t] ?? [t];
  return texts.some((x) => {
    const v = ` ${norm(x ?? "")} `;
    return aliases.some((a) => v.includes(` ${a} `));
  });
}

/** The first target place the company's place fields name. */
function placeHit(targets: readonly string[], c: Pick<ScoreInput, "city" | "region" | "country" | "address">): string | null {
  return targets.find((t) => placeMatches(t, c.city, c.region, c.country, c.address)) ?? null;
}

/** "ACME Ltd." / "https://www.acme.com/about" → "acme": one key for a company's name or site. */
export function companyKey(v: string | null | undefined): string {
  return (v ?? "")
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "")
    .replace(/\.(com|co|net|org|io|ai|app|biz|info|co\.uk|org\.uk|uk|ca|de|fr|es|it|nl|au|com\.au|ie|us)$/g, "")
    .replace(/\b(ltd|limited|llc|inc|incorporated|plc|gmbh|sa|sas|bv|pty|co|corp|corporation|company|group)\b\.?/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export type ExclusionFacts = Partial<Pick<ScoreInput, "name" | "domain" | "website" | "category" | "industryText" | "city" | "region" | "country" | "address" | "employees">>;

/** The first profile exclusion a company falls under, or null. Unknown facts never exclude. */
export function excludedBy(c: ExclusionFacts, ex: ExclusionTargets): ExcludedBy | null {
  const key = companyKey;
  if (ex.companies.length) {
    const keys = [key(c.name), key(c.domain), key(c.website)].filter(Boolean);
    const hit = ex.companies.find((k) => keys.includes(k));
    if (hit) return { part: "company", value: c.name ?? hit, text: `You chose never to suggest ${c.name ?? hit}` };
  }
  const std = standardIndustry(c.category ?? null)?.name ?? null;
  const text = norm([c.category, c.industryText].filter(Boolean).join(" "));
  const words = new Set(text.split(" ").map(stem));
  // An exclusion written as a standard industry's own name covers every way of writing that industry; any other
  // exclusion ("Moving company", "Casinos") needs its own words in the company's industry, so a sub-type doesn't
  // take its whole sector with it (standard industries lump moving companies in with all of logistics).
  const ind = ex.industries.find((t) => (std && norm(t.raw) === norm(std)) || (norm(t.raw) && norm(t.raw).split(" ").map(stem).every((w) => words.has(w))));
  if (ind && text) return { part: "industry", value: ind.raw, text: `Excluded industry: ${ind.raw}` };
  const reg = placeHit(ex.regions, { city: c.city ?? null, region: c.region ?? null, country: c.country ?? null, address: c.address ?? null });
  if (reg) return { part: "region", value: reg, text: `Excluded region: ${reg}` };
  const n = c.employees ?? null;
  if (n && n > 0 && ex.sizes.length) {
    const band = EMPLOYEE_BANDS.find((b) => ex.sizes.includes(b.id) && n >= b.min && (b.max === null || n <= b.max));
    if (band) return { part: "size", value: band.label, text: `Excluded size: ${band.label} staff` };
  }
  return null;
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
  /** For the profile's exclusions and "why suggested" (apps/worker/src/business-profile.ts COMPANY_PROFILE_SQL). */
  name?: string | null;
  domain?: string | null;
  industry_text?: string | null;
  tech_read?: boolean | null;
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
      name: c.name ?? null,
      domain: c.domain ?? null,
      industryText: c.industry_text ?? null,
      techRead: !!c.tech_read,
      ...(c.profile?.fields
        ? { profile: { businessModel: c.profile.fields.business_model?.items?.[0]?.value ?? null, industriesServed: (c.profile.fields.industries_served?.items ?? []).map((i) => i.value) } }
        : {}),
    },
    profile,
  );
}
