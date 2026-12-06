// The evidence model's words: signal categories, verification levels and the
// confidence badges, statuses. Safe in the browser.
//
// Keep categoryOf in step with public.signal_category() and verificationOf
// with public.signal_verification() in
// supabase/migrations/20261202100000_intelligence.sql and 20261202302000_intel_step2_evidence.sql
// (tests/intelligence.test.ts checks).

export const SIGNAL_CATEGORIES = [
  "funding",
  "procurement",
  "leadership",
  "hiring",
  "growth",
  "product",
  "marketing",
  "technology",
  "engagement",
  "news",
  "web",
  "registry",
  // Step 2: reported accounts, public posts, compliance and competitors.
  "financials",
  "social",
  "compliance",
  "competition",
  "other",
] as const;
export type SignalCategory = (typeof SIGNAL_CATEGORIES)[number];

export const CATEGORY_LABEL: Record<SignalCategory, string> = {
  funding: "Funding",
  procurement: "Contracts and tenders",
  leadership: "Leadership",
  hiring: "Hiring",
  growth: "Growth",
  product: "Product",
  marketing: "Marketing",
  technology: "Technology",
  engagement: "Engagement",
  news: "News",
  web: "Website",
  registry: "Registry",
  financials: "Reported financials",
  social: "Reddit and LinkedIn",
  compliance: "Compliance",
  competition: "Competitors",
  other: "Other",
};

const KIND_CATEGORY: Record<string, SignalCategory> = {
  funding: "funding",
  budget: "procurement",
  leadership: "leadership",
  hiring: "hiring",
  expansion: "growth",
  launch: "product",
  advertising: "marketing",
  tool_change: "technology",
  engagement: "engagement",
  news: "news",
  website_change: "web",
  registry: "registry",
  tender: "procurement",
  financials: "financials",
  mention: "social",
  compliance: "compliance",
  competitor: "competition",
  new_in_role: "leadership",
  job_change: "leadership",
};

/** A kind's category; kinds this list doesn't know yet are "other". */
export function categoryOf(kind: string): SignalCategory {
  return KIND_CATEGORY[kind] ?? "other";
}

export const isCategory = (v: unknown): v is SignalCategory => typeof v === "string" && (SIGNAL_CATEGORIES as readonly string[]).includes(v);

export const VERIFICATIONS = ["verified", "reported", "estimated", "inferred", "unverified"] as const;
export type Verification = (typeof VERIFICATIONS)[number];
export const isVerification = (v: unknown): v is Verification => typeof v === "string" && (VERIFICATIONS as readonly string[]).includes(v);

const REGISTERS_AND_OWN = new Set([
  "sec_form_d",
  "sec_edgar",
  "companies_house",
  "npi",
  "usaspending",
  "contracts_finder",
  "gleif",
  "outreach",
  "journeys",
  "landing_page",
  "livoform",
  "website",
  "webappanalyzer",
  "greenhouse",
  "lever",
  "ashby",
  "workable",
  "smartrecruiters",
  "recruitee",
  "personio",
  "teamtailor",
  "dns",
  "crtsh",
  "github",
  "wayback",
  "rss",
  "sam_gov",
  "ted",
  "find_a_tender",
  "team_page",
]);
const REPORTED = new Set(["gdelt", "serper_news", "brave_news", "dataforseo_news", "hackernews", "serper_reddit", "serper_linkedin"]);

/** How sure climbOS can be of a signal, from where it came from (the database fills it the same way). */
export function verificationOf(source: string | null, kind: string, detail: Record<string, unknown> | null, reason: string | null): Verification {
  const d = detail ?? {};
  if (["ai", "e5", "qwen", "model"].includes(String(d.classified_by ?? ""))) return "inferred";
  if (String(d.estimated ?? "") === "true") return "estimated";
  if (String(d.ambiguous ?? "") === "true") return "unverified";
  if ((reason ?? "").toLowerCase().startsWith("probable match")) return "unverified";
  if (kind === "engagement") return "verified";
  if (source && REGISTERS_AND_OWN.has(source)) return "verified";
  if (source && REPORTED.has(source)) return "reported";
  if (!source && ["hiring", "registry", "website_change"].includes(kind)) return "verified";
  return source ? "reported" : "unverified";
}

/** The confidence a verification level gives when the detector set none. */
export const VERIFICATION_CONFIDENCE: Record<Verification, number> = { verified: 0.9, reported: 0.7, estimated: 0.5, inferred: 0.5, unverified: 0.3 };

/** The confidence badges on every piece of evidence. "Outdated" is about age, whatever the source. */
export const BADGES = ["verified", "reported", "estimated", "inferred", "unverified", "outdated"] as const;
export type Badge = (typeof BADGES)[number];
export const BADGE_LABEL: Record<Badge, string> = {
  verified: "Verified",
  reported: "Provider-reported",
  estimated: "Estimated",
  inferred: "AI-inferred",
  unverified: "Unverified",
  outdated: "Outdated",
};
export const BADGE_HELP: Record<Badge, string> = {
  verified: "Seen at the source itself: a public register, their own website or job board, or your own outreach.",
  reported: "Reported by a news or search provider, not checked at the source.",
  estimated: "An estimate, not a reported figure.",
  inferred: "A model's reading of the evidence. Check it before you rely on it.",
  unverified: "Possibly about another company with a similar name, or not yet checked.",
  outdated: "Older than six months. It may no longer be true.",
};

/** Evidence older than this is badged Outdated. */
export const OUTDATED_DAYS = 180;

export function badgeOf(verification: string | null | undefined, at: string | null | undefined, now: Date): Badge {
  const t = at ? Date.parse(at) : Number.NaN;
  if (Number.isFinite(t) && (now.getTime() - t) / 86_400_000 > OUTDATED_DAYS) return "outdated";
  return isVerification(verification) ? verification : "unverified";
}

export const SIGNAL_STATUSES = ["active", "dismissed", "duplicate", "contradicted", "expired"] as const;
export type SignalStatus = (typeof SIGNAL_STATUSES)[number];
export const SIGNAL_STATUS_LABEL: Record<SignalStatus, string> = {
  active: "Active",
  dismissed: "Dismissed",
  duplicate: "Duplicate",
  contradicted: "Contradicted",
  expired: "Expired",
};
export const isSignalStatus = (v: unknown): v is SignalStatus => typeof v === "string" && (SIGNAL_STATUSES as readonly string[]).includes(v);
