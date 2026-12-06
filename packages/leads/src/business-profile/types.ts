// The workspace's own business profile, version 2 (Settings › Business
// profile): what the team sells, who buys it, the pains it solves, the signals
// that suggest a need, competitors and who never to suggest. Every suggestion
// climbOS makes (leads, signals, intent, opportunities, tenders, mentions)
// reads it through profileTargets() (./targets.ts). Stored in
// public.business_profiles (migration 20261218100000_business_profile_v2.sql);
// offers stay in public.workspace_offers. Safe in the browser.

import { DEPARTMENTS, SENIORITIES, type Department, type Seniority } from "../clean/titles";
import { EMPLOYEE_BANDS, REVENUE_BANDS, type EmployeeBand, type RevenueBand } from "../clean/sizes";
import { SIGNAL_KINDS, isSignalKind, type SignalKind } from "../intent/kinds";

export { EMPLOYEE_BANDS, REVENUE_BANDS, SENIORITIES, DEPARTMENTS };
export type { EmployeeBand, RevenueBand, Seniority, Department };

/** Business models a buyer can have (the ICP's "business models"). */
export const BUYER_MODELS = ["b2b", "b2c", "ecommerce", "saas", "local_services", "agency", "marketplace", "manufacturer", "wholesale", "nonprofit", "public_sector"] as const;
export type BuyerModel = (typeof BUYER_MODELS)[number];
export const BUYER_MODEL_LABEL: Record<BuyerModel, string> = {
  b2b: "Sells to businesses",
  b2c: "Sells to consumers",
  ecommerce: "Online store",
  saas: "Software or subscription",
  local_services: "Local or service business",
  agency: "Agency",
  marketplace: "Marketplace",
  manufacturer: "Manufacturer",
  wholesale: "Wholesale or distribution",
  nonprofit: "Non-profit",
  public_sector: "Public sector",
};
export const isBuyerModel = (v: unknown): v is BuyerModel => typeof v === "string" && (BUYER_MODELS as readonly string[]).includes(v);

/** A buyer role: the title, and optionally the seniority and department it means. */
export type BuyerRole = { title: string; seniority: Seniority | null; department: Department | null };

/**
 * A buying trigger: a signal kind that suggests a need, optionally narrowed by
 * words ("hiring" + "operations, warehouse"; "tender" + "cleaning"; "tool_change"
 * + "Excel"). Without words, any signal of the kind counts.
 */
export type Trigger = { kind: SignalKind; words: string[] };

export const TRIGGER_LABEL: Record<SignalKind, string> = {
  funding: "Raised money",
  leadership: "New leader",
  expansion: "New location or market",
  budget: "Budget or contract award",
  hiring: "Hiring",
  launch: "Launched something",
  advertising: "Started advertising",
  tool_change: "Technology change",
  engagement: "Engaged with you",
  news: "In the news",
  website_change: "Changed their website",
  registry: "Registry change",
  tender: "Published a tender",
  financials: "Reported financials",
  mention: "Asked about it online",
  compliance: "Compliance or certification",
  competitor: "Uses or mentions a competitor",
  new_in_role: "Someone new in a buying role",
  job_change: "A lead changed jobs",
};

export type Icp = {
  industries: string[];
  sizes: EmployeeBand[];
  revenue: RevenueBand[];
  /** Regions, states and cities ("Ontario", "Greater London"). */
  regions: string[];
  /** Countries as written ("Canada", "UK"); matched loosely. */
  countries: string[];
  models: BuyerModel[];
  roles: BuyerRole[];
  /** Technologies the buyers use (a fit), e.g. "Shopify". */
  techUses: string[];
  /** Technologies or categories they lack (a need), e.g. "analytics", "CRM". */
  techLacks: string[];
};

export type Exclusions = { industries: string[]; companies: string[]; regions: string[]; sizes: EmployeeBand[] };

export type BusinessProfileV2 = {
  oneLiner: string;
  description: string;
  keywords: string[];
  icp: Icp;
  pains: string[];
  triggers: Trigger[];
  competitors: string[];
  exclusions: Exclusions;
  markets: string[];
  languages: string[];
  /**
   * Opportunities only for companies in the buyers' industries, countries or regions and sizes (unknown facts
   * don't block). On by default (owner, 2026-12-02): a profile that never set it reads true; a workspace may
   * turn it off to let any company in its buyers' industries get one.
   */
  requireBuyerFit: boolean;
};

/** Every editable field, as the editor, the save function and the suggestions name it. */
export const PROFILE_FIELDS = [
  "oneLiner",
  "description",
  "keywords",
  "icp.industries",
  "icp.sizes",
  "icp.revenue",
  "icp.regions",
  "icp.countries",
  "icp.models",
  "icp.roles",
  "icp.techUses",
  "icp.techLacks",
  "pains",
  "triggers",
  "competitors",
  "exclusions.industries",
  "exclusions.companies",
  "exclusions.regions",
  "exclusions.sizes",
  "markets",
  "languages",
  "requireBuyerFit",
] as const;
export type ProfileField = (typeof PROFILE_FIELDS)[number];
export const isProfileField = (v: unknown): v is ProfileField => typeof v === "string" && (PROFILE_FIELDS as readonly string[]).includes(v);

/** Fields holding one text; the rest are lists. */
export const TEXT_FIELDS: readonly ProfileField[] = ["oneLiner", "description"];
export const isTextField = (f: ProfileField) => TEXT_FIELDS.includes(f);

export const FIELD_LABEL: Record<ProfileField | "offers", string> = {
  oneLiner: "One-line description",
  description: "Description",
  keywords: "Keywords",
  "icp.industries": "Industries",
  "icp.sizes": "Company sizes",
  "icp.revenue": "Revenue",
  "icp.regions": "Regions",
  "icp.countries": "Countries",
  "icp.models": "Business models",
  "icp.roles": "Buyer roles",
  "icp.techUses": "Technologies they use",
  "icp.techLacks": "Technologies they lack",
  pains: "Pains you solve",
  triggers: "Buying triggers",
  competitors: "Competitors",
  "exclusions.industries": "Never suggest: industries",
  "exclusions.companies": "Never suggest: companies",
  "exclusions.regions": "Never suggest: regions",
  "exclusions.sizes": "Never suggest: sizes",
  markets: "Markets",
  languages: "Languages",
  requireBuyerFit: "Opportunities match your buyers' industry, place and size",
  offers: "What you sell",
};

/** Per field limits: how many items and how long each may be. */
export const LIMITS = { text: 300, description: 4000, item: 120, items: 40 } as const;

export const EMPTY_ICP: Icp = { industries: [], sizes: [], revenue: [], regions: [], countries: [], models: [], roles: [], techUses: [], techLacks: [] };
export const EMPTY_EXCLUSIONS: Exclusions = { industries: [], companies: [], regions: [], sizes: [] };
export const EMPTY_PROFILE: BusinessProfileV2 = {
  oneLiner: "",
  description: "",
  keywords: [],
  icp: EMPTY_ICP,
  pains: [],
  triggers: [],
  competitors: [],
  exclusions: EMPTY_EXCLUSIONS,
  markets: [],
  languages: [],
  requireBuyerFit: true,
};

const EMPLOYEE_IDS = new Set<string>(EMPLOYEE_BANDS.map((b) => b.id));
const REVENUE_IDS = new Set<string>(REVENUE_BANDS.map((b) => b.id));
const SENIORITY_SET = new Set<string>(SENIORITIES);
const DEPARTMENT_SET = new Set<string>(DEPARTMENTS);

const clip = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Text items: trimmed, de-duplicated (ignoring case), at most LIMITS.items. A string is split on commas and new lines. */
export function cleanList(v: unknown, max: number = LIMITS.items): string[] {
  const raw = typeof v === "string" ? v.split(/\r?\n|[,;]/) : Array.isArray(v) ? v : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of raw) {
    const s = clip(x, LIMITS.item);
    if (!s || seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}

const pick = <T extends string>(v: unknown, ok: (x: string) => boolean): T[] => cleanList(v).filter(ok) as T[];

export function cleanRole(v: unknown): BuyerRole | null {
  if (typeof v === "string") return clip(v, LIMITS.item) ? { title: clip(v, LIMITS.item), seniority: null, department: null } : null;
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  const title = clip(r.title, LIMITS.item);
  const seniority = typeof r.seniority === "string" && SENIORITY_SET.has(r.seniority) ? (r.seniority as Seniority) : null;
  const department = typeof r.department === "string" && DEPARTMENT_SET.has(r.department) ? (r.department as Department) : null;
  if (!title && !seniority && !department) return null;
  return { title, seniority, department };
}

export function cleanRoles(v: unknown): BuyerRole[] {
  const raw = typeof v === "string" ? v.split(/\r?\n|[,;]/) : Array.isArray(v) ? v : [];
  const seen = new Set<string>();
  const out: BuyerRole[] = [];
  for (const x of raw) {
    const r = cleanRole(x);
    if (!r) continue;
    const key = `${r.title.toLowerCase()}|${r.seniority ?? ""}|${r.department ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
    if (out.length >= LIMITS.items) break;
  }
  return out;
}

/** "hiring: operations, warehouse" or { kind, words }. Unknown kinds are dropped. */
export function cleanTrigger(v: unknown): Trigger | null {
  if (typeof v === "string") {
    const at = v.indexOf(":");
    const k = at < 0 ? v : v.slice(0, at);
    const rest = at < 0 ? "" : v.slice(at + 1);
    const kind = (k ?? "").trim().toLowerCase().replace(/\s+/g, "_");
    return isSignalKind(kind) ? { kind, words: cleanList(rest ?? "", 12) } : null;
  }
  if (!v || typeof v !== "object") return null;
  const t = v as Record<string, unknown>;
  return isSignalKind(t.kind) ? { kind: t.kind, words: cleanList(t.words, 12) } : null;
}

export function cleanTriggers(v: unknown): Trigger[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/\r?\n|;/) : [];
  const byKind = new Map<SignalKind, Trigger>();
  for (const x of raw) {
    const t = cleanTrigger(x);
    if (!t) continue;
    const had = byKind.get(t.kind);
    // One trigger per kind; words gather (no words anywhere means "any").
    byKind.set(t.kind, had ? { kind: t.kind, words: had.words.length && t.words.length ? cleanList([...had.words, ...t.words], 12) : [] } : t);
  }
  return SIGNAL_KINDS.filter((k) => byKind.has(k)).map((k) => byKind.get(k)!);
}

/** A profile from anything (a stored row's json, a form, a model's answer): unknown parts become empty. */
export function cleanProfile(v: unknown): BusinessProfileV2 {
  const p = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const icp = (p.icp && typeof p.icp === "object" ? p.icp : {}) as Record<string, unknown>;
  const ex = (p.exclusions && typeof p.exclusions === "object" ? p.exclusions : {}) as Record<string, unknown>;
  return {
    oneLiner: clip(p.oneLiner ?? p.one_liner, LIMITS.text),
    description: typeof (p.description ?? "") === "string" ? String(p.description ?? "").trim().slice(0, LIMITS.description) : "",
    keywords: cleanList(p.keywords),
    icp: {
      industries: cleanList(icp.industries),
      sizes: pick<EmployeeBand>(icp.sizes, (x) => EMPLOYEE_IDS.has(x)),
      revenue: pick<RevenueBand>(icp.revenue, (x) => REVENUE_IDS.has(x)),
      regions: cleanList(icp.regions),
      countries: cleanList(icp.countries),
      models: pick<BuyerModel>(icp.models, isBuyerModel),
      roles: cleanRoles(icp.roles),
      techUses: cleanList(icp.techUses ?? icp.tech_uses),
      techLacks: cleanList(icp.techLacks ?? icp.tech_lacks),
    },
    pains: cleanList(p.pains),
    triggers: cleanTriggers(p.triggers),
    competitors: cleanList(p.competitors),
    exclusions: {
      industries: cleanList(ex.industries),
      companies: cleanList(ex.companies),
      regions: cleanList(ex.regions),
      sizes: pick<EmployeeBand>(ex.sizes, (x) => EMPLOYEE_IDS.has(x)),
    },
    markets: cleanList(p.markets),
    languages: cleanList(p.languages, 12),
    // On unless the workspace turned it off (absent: on).
    requireBuyerFit: !(p.requireBuyerFit === false || p.requireBuyerFit === "false"),
  };
}

/** The value at a field path ("icp.industries"). */
export function fieldValue(p: BusinessProfileV2, f: ProfileField): unknown {
  const [a, b] = f.split(".") as [string, string | undefined];
  const top = (p as unknown as Record<string, unknown>)[a];
  return b ? (top as Record<string, unknown>)[b] : top;
}

/** A copy of the profile with one field replaced (cleaned the same way as a whole profile). */
export function withField(p: BusinessProfileV2, f: ProfileField, value: unknown): BusinessProfileV2 {
  const [a, b] = f.split(".") as [string, string | undefined];
  const raw = JSON.parse(JSON.stringify(p)) as Record<string, Record<string, unknown> | unknown>;
  if (b) (raw[a] as Record<string, unknown>)[b] = value;
  else raw[a] = value;
  return cleanProfile(raw);
}

/** The field's value, cleaned on its own (what the save function stores). */
export function cleanField(f: ProfileField, value: unknown): unknown {
  return fieldValue(withField(EMPTY_PROFILE, f, value), f);
}

/** True when nothing in the profile says who buys or what is sold. */
export function isEmptyProfile(p: BusinessProfileV2): boolean {
  return !p.oneLiner && !p.description && !p.keywords.length && !p.pains.length && !p.triggers.length && !Object.values(p.icp).some((x) => x.length);
}

// ---------------------------------------------------------------------------
// From the first profile (migration): nothing lost
// ---------------------------------------------------------------------------

export type LegacyProfile = {
  offerings?: string | null;
  customers?: string | null;
  locations?: string[] | null;
  business_model?: string | null;
  goal?: string | null;
};
export type LegacyLeadSettings = {
  target_categories?: string[] | null;
  target_locations?: string[] | null;
  target_tech?: string[] | null;
  min_people?: number | null;
  max_people?: number | null;
};

/** The employee bands overlapping a min..max people range. */
export function bandsForRange(min: number | null | undefined, max: number | null | undefined): EmployeeBand[] {
  if ((min ?? null) === null && (max ?? null) === null) return [];
  const lo = min ?? 0;
  const hi = max ?? Number.POSITIVE_INFINITY;
  return EMPLOYEE_BANDS.filter((b) => b.min <= hi && (b.max ?? Number.POSITIVE_INFINITY) >= lo).map((b) => b.id);
}

/** Customer words as industries: "dentists, vets and physio clinics" → three. */
export function customerWords(customers: string | null | undefined): string[] {
  return cleanList(
    (customers ?? "")
      .split(/[,;\n]| and | or /i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3 && s.length <= 40),
    12,
  );
}

const COUNTRYISH = /^(uk|u\.k\.|united kingdom|great britain|england|scotland|wales|northern ireland|ireland|usa|us|u\.s\.|united states|canada|australia|new zealand|germany|france|spain|italy|netherlands|belgium|sweden|norway|denmark|finland|switzerland|austria|portugal|poland|india|singapore|uae|united arab emirates|south africa|japan|brazil|mexico)(\s*-?\s*wide)?$/i;

/**
 * The v2 profile the migration writes from the first profile and the lead
 * targets (tests/profile-v2.test.ts runs the SQL against this): the customers
 * and target categories become industries, locations split into countries and
 * regions, the team-size range becomes bands, target tech becomes "they use",
 * intent keywords stay keywords. The old columns are kept as they are.
 */
export function legacyToV2(legacy: LegacyProfile | null, lead: LegacyLeadSettings | null, keywords: readonly string[] | null): BusinessProfileV2 {
  const places = cleanList([...(legacy?.locations ?? []), ...(lead?.target_locations ?? [])]);
  // The team's own kind of business (legacy.business_model) says nothing certain about its buyers', so it isn't copied.
  return cleanProfile({
    keywords: keywords ?? [],
    icp: {
      industries: [...customerWords(legacy?.customers), ...(lead?.target_categories ?? [])],
      sizes: bandsForRange(lead?.min_people, lead?.max_people),
      countries: places.filter((p) => COUNTRYISH.test(p)).map((p) => p.replace(/\s*-?\s*wide$/i, "")),
      regions: places.filter((p) => !COUNTRYISH.test(p)),
      techUses: lead?.target_tech ?? [],
    },
  });
}
