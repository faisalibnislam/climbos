// profileTargets(): one reading of the workspace's own business profile that
// every suggestion path uses (fit scores, Leads › Find defaults, signal
// relevance and buying triggers, opportunities, technology gaps, tenders,
// mentions, news and job boards, smart search's default chips). The profile
// says who buys (the fit), what is sold and the pains it solves (relevance),
// which signals suggest a need (triggers) and who never to suggest
// (exclusions, a hard filter everywhere). Safe in the browser.

import { EMPLOYEE_BANDS, REVENUE_BANDS, type EmployeeBand } from "../clean/sizes";
import { standardIndustry } from "../clean/industries";
import { intentTerms, termMatches, type Term } from "../intent/terms";
import { categoryOf } from "../intel/taxonomy";
import { offerRelevance, type Offer } from "../intel/offers";
import { matchBuyerTitle } from "../intel/titles";
import type { Topic } from "../intel/topics";
import { companyKey, excludedBy, placeMatches, type ExcludedBy, type ExclusionFacts, type ScoreProfile } from "../score";
import {
  cleanProfile,
  customerWords,
  TRIGGER_LABEL,
  type BusinessProfileV2,
  type BuyerRole,
  type LegacyLeadSettings,
  type LegacyProfile,
  type Trigger,
} from "./types";

export type TargetsInput = {
  /** The v2 profile (any shape; cleaned here). */
  profile: unknown;
  /** The workspace's offers (workspace_offers, not archived). */
  offers?: readonly Offer[] | null;
  /** The first profile's columns, for workspaces that never filled v2. */
  legacy?: LegacyProfile | null;
  /** Leads › Settings' scoring targets, used only for parts the profile leaves empty. */
  lead?: (LegacyLeadSettings & { lookalike_on?: boolean | null }) | null;
  /** Leads › Scoring's intent keywords. */
  intentKeywords?: readonly string[] | null;
  /** Competitor sites from the growth plan (seo_competitors), as names. */
  seoCompetitors?: readonly string[] | null;
};

export type IndustryTarget = { raw: string; std: string | null; group: string | null };

export type ProfileTargets = {
  /** Nothing says who buys or what is sold: every path keeps its old behaviour. */
  empty: boolean;
  profile: BusinessProfileV2;
  industries: IndustryTarget[];
  sizes: EmployeeBand[];
  revenue: { min: number | null; max: number | null } | null;
  countries: string[];
  regions: string[];
  /** Countries, regions and markets together: every place a buyer may be. */
  places: string[];
  roles: BuyerRole[];
  buyerTitles: string[];
  techUses: string[];
  techLacks: string[];
  pains: string[];
  keywords: string[];
  triggers: Trigger[];
  competitors: string[];
  exclusions: { industries: IndustryTarget[]; companies: string[]; regions: string[]; sizes: EmployeeBand[] };
  /** The offers opportunities use: the team's own, filled in from the profile where an offer leaves a part empty; one from the pains when there are none. */
  offers: Offer[];
  /** The team's offers as typed (signal relevance weighs triggers on its own, so they aren't counted twice). */
  ownOffers: Offer[];
  /** Words for what the team sells and solves (tenders, mentions, news, job posts). */
  terms: Term[];
  /** The fit score's targets (score.ts). */
  score: ScoreProfile;
  /** Leads › Find and smart search's default filters. */
  find: { category: string | null; place: string | null; industries: string[]; places: string[]; sizes: EmployeeBand[]; titles: string[]; seniorities: string[]; departments: string[] };
  /** Opportunities only for buyers in the profile's places and sizes (the profile's switch), not just its industries. */
  requireBuyerFit: boolean;
  /** Hashes of what each stage depends on, so a profile change re-ranks only what it affects. */
  hashes: { fit: string; relevance: string; opportunities: string; terms: string };
};

/** FNV-1a, enough to tell two settings apart. */
export function hashOf(v: unknown): string {
  const s = JSON.stringify(v);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

const industryTarget = (raw: string): IndustryTarget => {
  const s = standardIndustry(raw);
  return { raw, std: s?.name ?? null, group: s?.group ?? null };
};

const TRIGGER_KINDS_OF = (t: readonly Trigger[]) => t.map((x) => x.kind);

/**
 * The workspace's targets, read from its business profile. Parts the profile
 * leaves empty fall back to the older settings (Leads › Settings' scoring
 * targets, the first profile's customers and locations, the intent keywords),
 * so nothing a team typed before is ignored.
 */
export function profileTargets(input: TargetsInput): ProfileTargets {
  const profile = cleanProfile(input.profile);
  const icp = profile.icp;
  const lead = input.lead ?? null;
  const legacy = input.legacy ?? null;

  const industriesRaw = icp.industries.length ? icp.industries : lead?.target_categories?.length ? lead.target_categories : customerWords(legacy?.customers);
  const placesV2 = [...icp.countries, ...icp.regions];
  const regions = placesV2.length ? icp.regions : (lead?.target_locations?.length ? lead.target_locations : (legacy?.locations ?? [])).filter(Boolean);
  const countries = placesV2.length ? icp.countries : [];
  const places = [...new Set([...countries, ...regions, ...(placesV2.length ? profile.markets : [])])].slice(0, 40);
  const techUses = icp.techUses.length ? icp.techUses : (lead?.target_tech ?? []);
  const sizes = icp.sizes;
  const fromBands = sizes.length ? bandRange(sizes) : null;
  const minPeople = fromBands ? fromBands.min : (lead?.min_people ?? null);
  const maxPeople = fromBands ? fromBands.max : (lead?.max_people ?? null);
  const revenue = icp.revenue.length ? revenueRange(icp.revenue) : null;
  const buyerTitles = icp.roles.map((r) => r.title).filter(Boolean);
  const keywords = [...new Set([...profile.keywords, ...(input.intentKeywords ?? [])].map((k) => k.trim()).filter(Boolean))].slice(0, 40);
  const competitors = [...new Set([...profile.competitors, ...(input.seoCompetitors ?? [])].map((c) => c.trim()).filter(Boolean))].slice(0, 20);

  const offers = offersFor(input.offers ?? [], profile, industriesRaw, buyerTitles);
  const terms = intentTerms({
    keywords: [...keywords, ...profile.pains, ...offers.flatMap((o) => [o.name, ...o.problems])].filter((x) => x !== PAIN_OFFER_NAME),
    offerings: legacy?.offerings ?? null,
  });

  const exclusions = {
    industries: profile.exclusions.industries.map(industryTarget),
    companies: profile.exclusions.companies.map(companyKey).filter(Boolean),
    regions: profile.exclusions.regions,
    sizes: profile.exclusions.sizes,
  };

  const score: ScoreProfile = {
    categories: industriesRaw.slice(0, 40),
    locations: places,
    tech: techUses,
    minPeople,
    maxPeople,
    lookalike: !!lead?.lookalike_on,
    ...(sizes.length ? { sizeBands: sizes } : {}),
    ...(icp.techLacks.length ? { techLacks: icp.techLacks } : {}),
    ...(revenue ? { revenue } : {}),
    ...(exclusions.industries.length || exclusions.companies.length || exclusions.regions.length || exclusions.sizes.length ? { exclusions } : {}),
  };

  const empty = !industriesRaw.length && !places.length && !techUses.length && !sizes.length && !keywords.length && !profile.pains.length && !offers.length && !profile.triggers.length && !buyerTitles.length;

  const find = {
    category: industriesRaw[0] ?? null,
    place: regions[0] ?? countries[0] ?? null,
    industries: industriesRaw.slice(0, 12),
    places: places.slice(0, 12),
    sizes,
    titles: buyerTitles.slice(0, 12),
    seniorities: [...new Set(icp.roles.map((r) => r.seniority).filter((x): x is NonNullable<typeof x> => !!x))],
    departments: [...new Set(icp.roles.map((r) => r.department).filter((x): x is NonNullable<typeof x> => !!x))],
  };

  return {
    empty,
    profile,
    industries: industriesRaw.map(industryTarget),
    sizes,
    revenue,
    countries,
    regions,
    places,
    roles: icp.roles,
    buyerTitles,
    techUses,
    techLacks: icp.techLacks,
    pains: profile.pains,
    keywords,
    triggers: profile.triggers,
    competitors,
    exclusions,
    offers,
    ownOffers: [...(input.offers ?? [])],
    terms,
    score,
    find,
    requireBuyerFit: profile.requireBuyerFit,
    hashes: {
      fit: hashOf([score, icp.models]),
      relevance: hashOf([offers, profile.pains, keywords, profile.triggers, competitors, exclusions]),
      opportunities: hashOf([offers, profile.pains, profile.triggers, buyerTitles, exclusions, industriesRaw, profile.requireBuyerFit, profile.requireBuyerFit ? [places, sizes] : null]),
      terms: hashOf(terms.map((t) => t.words)),
    },
  };
}

function bandRange(ids: readonly EmployeeBand[]): { min: number | null; max: number | null } {
  const bands = EMPLOYEE_BANDS.filter((b) => ids.includes(b.id));
  const min = Math.min(...bands.map((b) => b.min));
  const max = bands.some((b) => b.max === null) ? null : Math.max(...bands.map((b) => b.max ?? 0));
  return { min: Number.isFinite(min) ? min : null, max };
}

function revenueRange(ids: readonly string[]): { min: number | null; max: number | null } {
  const bands = REVENUE_BANDS.filter((b) => ids.includes(b.id));
  const min = Math.min(...bands.map((b) => b.min));
  const max = bands.some((b) => b.max === null) ? null : Math.max(...bands.map((b) => b.max ?? 0));
  return { min: Number.isFinite(min) ? min : null, max };
}

export const PAIN_OFFER_ID = "profile:pains";
export const PAIN_OFFER_NAME = "What you solve";

/**
 * Offers as matching reads them. An offer that lists no industries, buyer
 * titles or signals takes the profile's (who buys, the triggers' kinds and
 * words); with no offers at all, the pains make one, so evidence about a pain
 * the team solves still becomes an opportunity.
 */
function offersFor(offers: readonly Offer[], p: BusinessProfileV2, industries: readonly string[], titles: readonly string[]): Offer[] {
  const triggerSignals = p.triggers.flatMap((t) => [t.kind, ...t.words]);
  const out = offers.map((o) => ({
    ...o,
    industries: o.industries.length ? o.industries : [...industries],
    buyerTitles: o.buyerTitles.length ? o.buyerTitles : [...titles],
    signals: o.signals.length ? o.signals : triggerSignals,
  }));
  if (!out.length && p.pains.length) {
    out.push({ id: PAIN_OFFER_ID, name: PAIN_OFFER_NAME, problems: p.pains, industries: [...industries], signals: triggerSignals, buyerTitles: [...titles] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Exclusions: a hard filter on every path
// ---------------------------------------------------------------------------

export type CompanyFacts = ExclusionFacts;
export type Exclusion = ExcludedBy;
export { companyKey, placeMatches };

/** The first profile exclusion a company falls under, or null. Unknown facts never exclude (score.ts excludedBy). */
export function exclusionOf(c: CompanyFacts, targets: Pick<ProfileTargets, "exclusions">): Exclusion | null {
  return excludedBy(c, targets.exclusions);
}

/** Whether an industry target names the company's industry: the same standard industry, or all its words. */
export function industryMatches(t: IndustryTarget, c: Pick<CompanyFacts, "category" | "industryText">): boolean {
  return !!excludedBy(c, { industries: [t], companies: [], regions: [], sizes: [] });
}

// ---------------------------------------------------------------------------
// Signals: relevance to what the team sells, weighted by its triggers
// ---------------------------------------------------------------------------

export type SignalForProfile = { id: string; kind: string; text: string; topicId: string | null };

export type SignalRelevance = {
  value: number;
  offerId: string | null;
  /** Which profile parts it matches, for "why suggested". */
  matched: { offer?: string; pain?: string; keyword?: string; trigger?: string; competitor?: string; buyer?: string };
  why: string;
};

/** The trigger a signal fulfils: its kind is chosen and, when the trigger lists words, the text names one. */
export function triggerOf(kind: string, text: string, triggers: readonly Trigger[]): { trigger: Trigger; word: string | null } | null {
  for (const t of triggers) {
    if (t.kind !== kind) continue;
    if (!t.words.length) return { trigger: t, word: null };
    const w = t.words.find((x) => intentTerms({ keywords: [x] }).some((term) => termMatches(term, text)));
    if (w) return { trigger: t, word: w };
  }
  return null;
}

/**
 * How relevant a signal is to this team (0..1), from its profile:
 *   the best of its offers' relevance (offers.ts), a pain or keyword it names (1)
 *   and a competitor it names (0.9 for competitor and mention signals, else 0.6);
 *   a buying trigger it fulfils lifts it (to at least 0.8 with the trigger's words,
 *   0.6 for the kind alone, plus 0.2 when it also matches what the team sells);
 *   when the team chose triggers, other kinds count three quarters.
 */
export function signalRelevance(t: ProfileTargets, s: SignalForProfile, topicsById: ReadonlyMap<string, Topic>): SignalRelevance {
  let best = { value: 0, offerId: null as string | null, why: "" };
  const matched: SignalRelevance["matched"] = {};
  for (const o of t.ownOffers) {
    const r = offerRelevance(o, s, topicsById);
    if (r.value > best.value) {
      best = { value: r.value, offerId: o.id, why: r.why };
      matched.offer = o.name;
    }
  }
  const pain = t.pains.find((p) => intentTerms({ keywords: [p] }).some((term) => termMatches(term, s.text)));
  if (pain) {
    matched.pain = pain;
    if (best.value < 1) best = { value: 1, offerId: best.offerId, why: `mentions "${pain}"` };
  }
  const kw = !pain ? t.keywords.find((k) => intentTerms({ keywords: [k] }).some((term) => termMatches(term, s.text))) : undefined;
  if (kw) {
    matched.keyword = kw;
    if (best.value < 1) best = { value: 1, offerId: best.offerId, why: `mentions "${kw}"` };
  }
  const comp = t.competitors.find((c) => intentTerms({ keywords: [c] }).some((term) => termMatches(term, s.text)));
  if (comp) {
    matched.competitor = comp;
    const v = s.kind === "competitor" || s.kind === "mention" ? 0.9 : 0.6;
    if (best.value < v) best = { value: v, offerId: best.offerId, why: `names ${comp}` };
  }
  // Someone new in their role counts when they're who buys (the profile's buyer roles, by title and seniority).
  if (s.kind === "new_in_role") {
    const title = s.text.match(/^Started as (.+?) in (?:[A-Z][a-z]{2} )?\d{4}$/)?.[1] ?? null;
    const buyer = buyerRoleMatch(t, title);
    if (buyer) {
      matched.buyer = buyer.title;
      if (best.value < 0.85) best = { value: 0.85, offerId: best.offerId, why: `a buyer you target (${buyer.title})` };
    }
  }
  let value = best.value;
  const trig = triggerOf(s.kind, s.text, t.triggers);
  if (trig) {
    matched.trigger = trig.word ? `${TRIGGER_LABEL[trig.trigger.kind]}: ${trig.word}` : TRIGGER_LABEL[trig.trigger.kind];
    value = Math.max(value, trig.word ? 0.8 : 0.6) + (best.value >= 0.5 ? 0.2 : 0);
  } else if (t.triggers.length && TRIGGER_KINDS_OF(t.triggers).length && !TRIGGER_KINDS_OF(t.triggers).includes(s.kind as Trigger["kind"]) && s.kind !== "engagement") {
    value *= 0.75;
  }
  value = Math.round(Math.max(0, Math.min(1, value)) * 1000) / 1000;
  const why = [best.why, matched.trigger ? `a trigger you chose (${matched.trigger})` : ""].filter(Boolean).join("; ");
  return { value, offerId: best.offerId, matched, why };
}

/** The category of each trigger kind, for monitoring's watched categories. */
export const triggerCategories = (t: Pick<ProfileTargets, "triggers">) => [...new Set(t.triggers.map((x) => categoryOf(x.kind)))];

/** A contact whose title fits the profile's buyer roles (by function; see intel/titles.ts), or null. */
export function buyerRoleMatch(t: Pick<ProfileTargets, "roles" | "buyerTitles">, title: string | null | undefined): BuyerRole | null {
  if (!title || !t.roles.length) return null;
  const hit = matchBuyerTitle(t.buyerTitles, title);
  return hit ? (t.roles.find((r) => r.title === hit) ?? null) : null;
}


/**
 * Whether a company may get opportunities under the profile's "buyers only" switch: in one of its places and
 * sizes when the profile names them. Unknown facts don't block (as with exclusions). Always true when the switch
 * is off: then opportunities need only the buyers' industry (offers.ts offerFitsIndustry).
 */
export function buyerFitForOpportunities(t: Pick<ProfileTargets, "requireBuyerFit" | "places" | "sizes">, c: CompanyFacts): { ok: boolean; why: string } {
  if (!t.requireBuyerFit) return { ok: true, why: "" };
  const known = [c.city, c.region, c.country, c.address].some(Boolean);
  if (t.places.length && known && !t.places.some((p) => placeMatches(p, c.city, c.region, c.country, c.address))) return { ok: false, why: "outside your buyers' places" };
  const n = c.employees ?? null;
  if (t.sizes.length && n && n > 0 && !EMPLOYEE_BANDS.some((b) => t.sizes.includes(b.id) && n >= b.min && (b.max === null || n <= b.max))) return { ok: false, why: "outside your buyers' sizes" };
  return { ok: true, why: "" };
}
