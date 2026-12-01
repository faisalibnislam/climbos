import { sourcedField } from "./evidence";
import { e5BusinessModel, e5IndustriesServed, glinerLocations, qwenProfile, type TextModels } from "./models";
import { ruleProfile } from "./rules";
import {
  BUSINESS_MODEL_LABEL,
  PROFILE_FIELDS,
  SERVED_INDUSTRY_LABEL,
  type BusinessModel,
  type CompanyProfile,
  type ProfileField,
  type ProfileFieldKey,
  type ProfileMatch,
  type ProfileMethod,
  type ProfilePage,
  type ServedIndustry,
} from "./types";

// A company profile from its own website: rules first, then the local models
// where the rules leave a field empty or thin, then the quality gate decides
// which values are shown. Values from a step that failed the gate for that
// field are left out and listed in `held`.

/** Bump when the recipe changes: stored profiles from an older version are refreshed. */
export const PROFILE_VERSION = "profile:v1";

/** Which step may supply each field (packages/leads/quality/profiles.ts; the table is in docs/intelligence-reference.md 10). */
export type ProfileGate = Record<ProfileFieldKey, Partial<Record<ProfileMethod, boolean>>>;

/**
 * The quality gate's verdict (packages/leads/quality/profiles.ts, 48 recorded sites, 2026-12-01): a step is on
 * for a field only where its precision was 80% or more on the tuning half and stayed at 75% or more on the
 * held-out half. Summaries have no labels: the site's own description is its words; Qwen's were read by hand
 * (1.7B: 17 of 21 kept right; 4B: 31 of 32). Everything else is held back until it passes. Table: docs/intelligence-reference.md 10.
 */
export const PROFILE_GATE: ProfileGate = {
  summary: { rules: true, qwen: true },
  // Qwen 1.7B: 88.2% tuning, 71.4% held-out; 4B: 79.2% / 83.3%.
  sells: { rules: false, qwen: false },
  customer_types: { rules: false, qwen: false },
  industries_served: { rules: false, qwen: false, e5: false },
  // Rules: 71.4% / 53.3%.
  audience: { rules: false },
  // Rules: 78.9% / 75%: just under.
  sizes: { rules: false },
  // Rules: 78.9% / 64.7%; Qwen 27-47%; e5 50-60%.
  business_model: { rules: false, qwen: false, e5: false },
  // Rules (addresses): 70.6% / 55.6%; GLiNER 52.4% / 63%.
  locations: { rules: false, gliner: false },
  markets: { rules: false },
  // Rules: held-out 100% (1 value); the two tuning-half "misses" are certifications the labels left out (ISO 27001 on fintual.cl, Cyber Essentials on toybox.org.uk).
  certifications: { rules: true },
  // Rules: 100% / 100%.
  languages: { rules: true },
};

/** Every step allowed for every field: the quality gate measures with this. */
export const OPEN_GATE: ProfileGate = Object.fromEntries(PROFILE_FIELDS.map((f) => [f, { rules: true, qwen: true, e5: true, gliner: true }])) as ProfileGate;

export class Cancelled extends Error {
  override name = "Cancelled";
  constructor() {
    super("Cancelled.");
  }
}

export type BuildProfileOptions = {
  models?: TextModels | null;
  name?: string | null;
  gate?: ProfileGate;
  /** Which model steps may run (the Mac's switches); all by default when models are given. */
  steps?: { e5?: boolean; gliner?: boolean; qwen?: boolean };
  signal?: AbortSignal;
  now?: Date;
  onStep?: (stage: string) => void;
};

const SINGLE: ReadonlySet<ProfileFieldKey> = new Set(["summary", "audience", "business_model"]);

type ByMethod = Partial<Record<ProfileMethod, Partial<Record<ProfileFieldKey, ProfileField>>>>;

/** Picks each field from the allowed steps: the rules first, Qwen for summaries and for lists the rules leave thin. */
export function mergeProfileFields(by: ByMethod, gate: ProfileGate): { fields: Partial<Record<ProfileFieldKey, ProfileField>>; held: ProfileFieldKey[] } {
  const fields: Partial<Record<ProfileFieldKey, ProfileField>> = {};
  const held: ProfileFieldKey[] = [];
  for (const key of PROFILE_FIELDS) {
    const allowed = (m: ProfileMethod) => gate[key]?.[m] === true;
    const get = (m: ProfileMethod) => sourcedField(by[m]?.[key]);
    const order: ProfileMethod[] = key === "summary" ? ["qwen", "rules"] : SINGLE.has(key) ? ["rules", "qwen", "e5"] : ["rules", "qwen", "e5", "gliner"];
    let chosen: ProfileField | null = null;
    for (const m of order) {
      const f = allowed(m) ? get(m) : null;
      if (!f) continue;
      // A list from the rules with a single item gives way to Qwen's fuller list when Qwen may supply it.
      if (!SINGLE.has(key) && m === "rules" && f.items.length < 2 && allowed("qwen") && (get("qwen")?.items.length ?? 0) >= 2) continue;
      chosen = f;
      break;
    }
    if (chosen) fields[key] = chosen;
    else if (order.some((m) => !allowed(m) && get(m))) held.push(key);
  }
  return { fields, held };
}

/** The profile from pages already read. Cancelling (opts.signal) throws Cancelled between steps. */
export async function buildCompanyProfile(read: { url: string; pages: readonly ProfilePage[] }, opts: BuildProfileOptions = {}): Promise<CompanyProfile> {
  const t0 = Date.now();
  const check = () => {
    if (opts.signal?.aborted) throw new Cancelled();
  };
  const gate = opts.gate ?? PROFILE_GATE;
  const m = opts.models ?? null;
  const steps = { e5: true, gliner: true, qwen: true, ...opts.steps };
  const by: ByMethod = {};
  opts.onStep?.("Reading what the pages say");
  by.rules = ruleProfile(read.pages).fields;
  check();
  const wants = (method: ProfileMethod, keys: ProfileFieldKey[]) => keys.some((k) => gate[k]?.[method]);
  if (m && steps.e5 && m.has.embed && wants("e5", ["business_model", "industries_served"])) {
    opts.onStep?.("Comparing with known business types (e5)");
    by.e5 = {};
    if (!by.rules.business_model && gate.business_model.e5) {
      const f = await e5BusinessModel(m, read.pages);
      if (f) by.e5.business_model = f;
    }
    check();
    if (gate.industries_served.e5) {
      const f = await e5IndustriesServed(m, read.pages);
      if (f) by.e5.industries_served = f;
    }
    check();
  }
  if (m && steps.gliner && m.has.entities && gate.locations.gliner && !by.rules.locations) {
    opts.onStep?.("Finding places on contact pages (GLiNER)");
    const f = await glinerLocations(m, read.pages);
    if (f) by.gliner = { locations: f };
    check();
  }
  if (m && steps.qwen && m.has.llm && wants("qwen", ["summary", "sells", "customer_types", "industries_served", "business_model"])) {
    opts.onStep?.("Writing the summary and lists (Qwen)");
    const only = (["summary", "sells", "customer_types", "industries_served", "business_model"] as ProfileFieldKey[]).filter((k) => gate[k]?.qwen);
    by.qwen = await qwenProfile(m, read.pages, opts.name ?? null, { only });
    check();
  }
  const { fields, held } = mergeProfileFields(by, gate);
  return {
    version: PROFILE_VERSION,
    at: (opts.now ?? new Date()).toISOString(),
    url: read.url,
    pages: read.pages.map((p) => ({ url: p.url, kind: p.kind })),
    fields,
    held,
    tier: m ? m.tier : "rules",
    ms: Date.now() - t0,
  };
}

const values = (f: ProfileField | undefined) => f?.items.map((i) => i.value) ?? [];

/** What the fit score, topics and offer matching read from a profile (shown fields only). */
export function profileMatch(p: CompanyProfile | null | undefined): ProfileMatch | null {
  if (!p?.fields) return null;
  const f = p.fields;
  return {
    businessModel: f.business_model?.items[0]?.value ?? null,
    industriesServed: values(f.industries_served),
    sells: values(f.sells),
    customerTypes: values(f.customer_types),
    summary: f.summary?.items[0]?.value ?? null,
  };
}

/** Words for matching: the business model's and served industries' names, what they sell, the summary. */
export function profileMatchText(p: CompanyProfile | null | undefined): string {
  const m = profileMatch(p);
  if (!m) return "";
  return [
    m.businessModel ? (BUSINESS_MODEL_LABEL[m.businessModel as BusinessModel] ?? m.businessModel) : null,
    ...m.industriesServed.map((i) => SERVED_INDUSTRY_LABEL[i as ServedIndustry] ?? i),
    ...m.sells,
    ...m.customerTypes,
    m.summary,
  ]
    .filter(Boolean)
    .join(". ")
    .replace(/\s+/g, " ")
    .slice(0, 1000);
}

/** True when a stored profile is still fresh: the same recipe and younger than `maxAgeDays`. */
export function profileFresh(p: { version?: string; at?: string } | null | undefined, now: Date, maxAgeDays = 30): boolean {
  if (!p?.at || p.version !== PROFILE_VERSION) return false;
  const at = Date.parse(p.at);
  return Number.isFinite(at) && now.getTime() - at < maxAgeDays * 86_400_000;
}
