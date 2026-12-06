// Buying-signal kinds: what each means, how strong it is by default, and how
// it reads. Safe in the browser (no Node imports).
//
// The default strengths follow Signal Prospector's KIND_STRENGTH
// (https://github.com/thomasproject-stack/signal-prospector, MIT,
// prospector/signals/base.py): "money and people moving" outrank generic
// news. A detector may set a stronger or weaker strength for one signal (a
// pricing-page change is stronger than a home-page one); a workspace scales a
// whole kind up or down (its own weights, or weights learned from its deals).
//
// Keep DEFAULT_STRENGTH in step with public.intent_default_strength() in
// supabase/migrations/20261201000000_intent_signals.sql (tests/intent.test.ts checks).

export const SIGNAL_KINDS = [
  "funding",
  "leadership",
  "expansion",
  "budget",
  "hiring",
  "launch",
  "advertising",
  "tool_change",
  "engagement",
  "news",
  "website_change",
  "registry",
  // Step 2 (docs/intelligence-plan.md): tenders, reported financials, public mentions, compliance and competitors.
  "tender",
  "financials",
  "mention",
  "compliance",
  "competitor",
  // A contact who started in their role within 90 days (their job start date): a buying trigger.
  "new_in_role",
  // A lead the Directory now shows with a new title or at a new company (docs/gaps-2026-12.md G8).
  "job_change",
] as const;

export type SignalKind = (typeof SIGNAL_KINDS)[number];

export const isSignalKind = (v: unknown): v is SignalKind => typeof v === "string" && (SIGNAL_KINDS as readonly string[]).includes(v);

/** Base intent strength per kind (0..1). */
export const DEFAULT_STRENGTH: Record<SignalKind, number> = {
  funding: 0.95,
  leadership: 0.85,
  expansion: 0.8,
  budget: 0.8,
  hiring: 0.7,
  launch: 0.55,
  advertising: 0.7,
  tool_change: 0.65,
  engagement: 0.6,
  news: 0.45,
  website_change: 0.4,
  registry: 0.3,
  tender: 0.9,
  financials: 0.5,
  mention: 0.45,
  compliance: 0.35,
  competitor: 0.6,
  new_in_role: 0.75,
  job_change: 0.8,
};

export const KIND_LABEL: Record<SignalKind, string> = {
  funding: "Funding",
  leadership: "Leadership change",
  expansion: "Expansion",
  budget: "Budget",
  hiring: "Hiring",
  launch: "Launch",
  advertising: "Started advertising",
  tool_change: "Tool change",
  engagement: "Engagement",
  news: "News",
  website_change: "Website change",
  registry: "Registry change",
  tender: "Tender",
  financials: "Reported financials",
  mention: "Public mention",
  compliance: "Compliance",
  competitor: "Competitor",
  new_in_role: "New in role",
  job_change: "Job change",
};

/** One line per kind for the settings page. */
export const KIND_HELP: Record<SignalKind, string> = {
  funding: "SEC Form D and S-1 filings by the company.",
  leadership: "Directors appointed or resigned (UK, company-level only), SEC 8-K officer changes, executives joining or leaving their team page, and appointment news.",
  expansion: "New locations, registrations and job posts in new cities.",
  budget: "Government contracts and grants they won (USAspending.gov, Contracts Finder).",
  hiring: "Open roles on their public job board, surges and roles that mention your offer.",
  launch: "Show HN and Launch HN posts, and new public GitHub repositories.",
  advertising: "Ad tags (Google Ads, Meta, LinkedIn, TikTok) appearing on their site.",
  tool_change: "Tools they started or stopped using on their site.",
  engagement: "Replies, clicks, visits, forms and survey answers from their people.",
  news: "Headlines about them in the news (a news search when one is set up, else GDELT).",
  website_change: "Changes to their home, pricing or careers page.",
  registry: "Changes in their public registry record.",
  tender: "Tenders and RFPs they published (SAM.gov, TED, Find a Tender, Contracts Finder).",
  financials: "Revenue, profit and assets growth or decline in their reported accounts (SEC EDGAR, Companies House).",
  mention: "Public Reddit and LinkedIn posts about them, including complaints (Google search through Serper).",
  compliance: "Certifications (ISO 27001, SOC 2, ISO 9001...), security.txt and cookie consent tools on their site.",
  competitor: "Your competitors named on their site, or a competitor's product in their stack.",
  new_in_role: "People in your leads who started their role in the last 90 days (their job start date from the Directory).",
  job_change: "Leads the Directory now shows with a new title or at a new company. A new company marks their old work email unverified.",
};

/** Kinds a workspace can turn off as detectors (engagement is first-party and always kept). */
export const WATCHABLE_KINDS: readonly SignalKind[] = SIGNAL_KINDS.filter((k) => k !== "engagement");

export const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** A workspace's weights: a strength per kind (0 turns a kind off for scoring). */
export type IntentWeights = Partial<Record<SignalKind, number>>;

/**
 * The weight in force for a kind: the workspace's own setting, then a learned
 * weight, then the default. Each is clamped to 0..1.
 */
export function weightFor(kind: SignalKind, manual?: IntentWeights | null, learned?: IntentWeights | null): number {
  const m = manual?.[kind];
  if (typeof m === "number" && Number.isFinite(m)) return clamp01(m);
  const l = learned?.[kind];
  if (typeof l === "number" && Number.isFinite(l)) return clamp01(l);
  return DEFAULT_STRENGTH[kind];
}

/** Cleans a weights object from a form or the database: known kinds, numbers 0..1, rounded to 2 places. */
export function cleanWeights(raw: unknown): IntentWeights {
  const out: IntentWeights = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const n = typeof v === "string" && v.trim() ? Number(v) : v;
    if (isSignalKind(k) && typeof n === "number" && Number.isFinite(n)) out[k] = Math.round(clamp01(n) * 100) / 100;
  }
  return out;
}
