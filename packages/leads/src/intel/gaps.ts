// Technology gaps: a category a company's website doesn't show (no analytics,
// no CRM, no cookie consent tool…) or a version that is outdated or past its
// end of life. Used by the Companies filters, the monitoring rules and gap
// opportunities. Safe in the browser.
//
// A gap is only ever claimed for a site climbOS actually read: a company whose
// site wasn't read is unknown, not missing. A gap becomes an opportunity
// candidate only when it matches one of the workspace's offers (its name,
// problems or signal words name the gap), and its evidence says what was read
// and when. Keep TECH_GAP_GROUP in step with public.tech_gap_group()
// (supabase/migrations/20261208100000_tech_filters.sql; tests/tech-filters.test.ts checks).

import type { Offer } from "./offers";

export const TECH_GAPS = ["analytics", "crm", "marketing_automation", "live_chat", "consent", "booking", "helpdesk", "advertising", "ecommerce", "payments", "cdn"] as const;
export type TechGap = (typeof TECH_GAPS)[number];
export const isTechGap = (v: unknown): v is TechGap => typeof v === "string" && (TECH_GAPS as readonly string[]).includes(v);

/** The tool group (tools.ts TOOL_GROUPS) whose absence each gap means. */
export const TECH_GAP_GROUP: Record<TechGap, string> = {
  analytics: "analytics",
  crm: "crm",
  marketing_automation: "email",
  live_chat: "chat",
  consent: "consent",
  booking: "booking",
  helpdesk: "support",
  advertising: "ads",
  ecommerce: "ecommerce",
  payments: "payments",
  cdn: "cdn",
};

/** The filter's words ("No analytics"). */
export const TECH_GAP_LABEL: Record<TechGap, string> = {
  analytics: "No analytics",
  crm: "No CRM",
  marketing_automation: "No email marketing or automation",
  live_chat: "No live chat",
  consent: "No cookie consent tool",
  booking: "No online booking",
  helpdesk: "No helpdesk",
  advertising: "No ad tags",
  ecommerce: "No online shop",
  payments: "No online payments",
  cdn: "No CDN",
};

/** What wasn't found, for the evidence ("found no analytics tag on 6 pages"). */
export const TECH_GAP_THING: Record<TechGap, string> = {
  analytics: "analytics tag",
  crm: "CRM form or tracking code",
  marketing_automation: "email marketing or marketing automation tool",
  live_chat: "live chat widget",
  consent: "cookie consent tool",
  booking: "online booking tool",
  helpdesk: "helpdesk widget",
  advertising: "advertising tag",
  ecommerce: "online shop platform",
  payments: "online payment provider",
  cdn: "CDN",
};

/** Words in an offer that make a gap relevant to it (the offer's name, problems or signal words). */
export const TECH_GAP_OFFER_WORDS: Record<TechGap | "outdated", string[]> = {
  analytics: ["analytics", "tracking", "measurement", "ga4", "conversion tracking", "web analytics", "reporting dashboard"],
  crm: ["crm", "customer relationship", "sales pipeline", "lead management", "salesforce", "hubspot setup"],
  marketing_automation: ["email marketing", "marketing automation", "newsletter", "email campaigns", "lifecycle marketing", "lead nurturing"],
  live_chat: ["live chat", "chatbot", "chat widget", "conversational marketing"],
  consent: ["cookie consent", "cookie banner", "consent management", "gdpr", "privacy compliance", "cookie compliance"],
  booking: ["online booking", "booking system", "appointment booking", "scheduling", "reservations"],
  helpdesk: ["helpdesk", "help desk", "ticketing", "customer service software", "support desk"],
  advertising: ["advertising", "ppc", "paid ads", "google ads", "paid social", "paid search", "ad management"],
  ecommerce: ["ecommerce", "e-commerce", "online shop", "online store", "shopify", "woocommerce"],
  payments: ["online payments", "payment processing", "checkout", "card payments", "payment gateway"],
  cdn: ["cdn", "site speed", "page speed", "website performance", "core web vitals"],
  outdated: ["website rebuild", "website redesign", "rebuild", "redesign", "website maintenance", "maintenance", "web development", "website support", "wordpress", "security updates", "upgrade", "migration", "replatform"],
};

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wordRe = (w: string) => new RegExp(`(?:^|[^a-z0-9])${escape(w.toLowerCase())}(?:$|[^a-z0-9])`);

/** The offers a gap is relevant to: their name, problems or signal words use one of the gap's words. */
export function offersForGap(gap: TechGap | "outdated", offers: readonly Offer[]): Offer[] {
  const words = TECH_GAP_OFFER_WORDS[gap].map(wordRe);
  return offers.filter((o) => {
    const text = [o.name, ...o.problems, ...o.signals].join(" \n ").toLowerCase();
    return words.some((re) => re.test(text));
  });
}

export type GapLabel = "Observed signal" | "AI-inferred problem";

/** A gap signal (company_signals kind tool_change, detail.change "gap"); written only when an offer matches. */
export type GapSignal = {
  kind: "tool_change";
  title: string;
  reason: string;
  detail: {
    change: "gap";
    gap: TechGap | "outdated";
    group: string | null;
    offer_ids: string[];
    problem: string;
    problem_label: GapLabel;
    read_at: string;
    pages: number | null;
    tool?: string;
    version?: string;
    version_status?: string;
    evidence?: string | null;
    confidence?: number | null;
  };
  strength: number;
  eventAt: string;
  source: "website";
  sourceUrl: string | null;
  dedupeKey: string;
};

export type GapInput = {
  /** When the site was last read for technology, and how many pages (null when not known). */
  readAt: string | null;
  pages: number | null;
  url: string | null;
  /** Groups of the tools the company uses now (companies.tech_groups). */
  groups: readonly string[];
  /** Tools with a version flagged outdated or end of life (confidence 0.6 or more). */
  outdated: readonly { name: string; version: string; status: "outdated" | "eol"; why: string | null; evidence: string | null; confidence: number | null }[];
  offers: readonly Offer[];
  /** Gaps to look for (default all). */
  gaps?: readonly TechGap[];
};

const day = (iso: string) => iso.slice(0, 10);
const pagesText = (n: number | null) => (n === null ? "the pages it read" : `${n} page${n === 1 ? "" : "s"}`);

/**
 * Gap signals for one company: a missing category or an outdated version,
 * each only when one of the offers is for it. Nothing for a site that wasn't read.
 */
export function techGapSignals(input: GapInput): GapSignal[] {
  if (!input.readAt || !input.offers.length) return [];
  const out: GapSignal[] = [];
  const read = day(input.readAt);
  const url = input.url && /^https?:\/\//.test(input.url) ? input.url : null;
  for (const gap of input.gaps ?? TECH_GAPS) {
    if (input.groups.includes(TECH_GAP_GROUP[gap])) continue;
    const offers = offersForGap(gap, input.offers);
    if (!offers.length) continue;
    const thing = TECH_GAP_THING[gap];
    out.push({
      kind: "tool_change",
      title: `${TECH_GAP_LABEL[gap]} on their website`,
      reason: `climbOS read the site on ${read} and found no ${thing} on ${pagesText(input.pages)}`,
      detail: { change: "gap", gap, group: TECH_GAP_GROUP[gap], offer_ids: offers.map((o) => o.id), problem: `${TECH_GAP_LABEL[gap]} on their website`, problem_label: "Observed signal", read_at: input.readAt, pages: input.pages },
      strength: 0.4,
      eventAt: input.readAt,
      source: "website",
      sourceUrl: url,
      dedupeKey: `tech:gap:${gap}`,
    });
  }
  const offers = offersForGap("outdated", input.offers);
  for (const t of offers.length ? input.outdated : []) {
    const state = t.status === "eol" ? "past its end of life" : "outdated";
    out.push({
      kind: "tool_change",
      title: `${t.name} ${t.version} is ${state}`,
      reason: `climbOS read the site on ${read} and found ${t.name} ${t.version}${t.evidence ? ` (${t.evidence.slice(0, 120)})` : ""}, which is ${state}`,
      detail: {
        change: "gap",
        gap: "outdated",
        group: null,
        offer_ids: offers.map((o) => o.id),
        // Inferred from the version: they may need the site maintained or rebuilt.
        problem: `${t.name} ${t.version} ${t.status === "eol" ? "is past its end of life" : "is out of date"}: the site may need maintenance or a rebuild`,
        problem_label: "AI-inferred problem",
        read_at: input.readAt,
        pages: input.pages,
        tool: t.name,
        version: t.version,
        version_status: t.status,
        evidence: t.why ?? t.evidence,
        confidence: t.confidence,
      },
      strength: t.status === "eol" ? 0.5 : 0.4,
      eventAt: input.readAt,
      source: "website",
      sourceUrl: url,
      dedupeKey: `tech:gap:outdated:${t.name.toLowerCase()}:${t.version}`,
    });
  }
  return out;
}

/** Gap keys a company no longer has (it uses the group now), whose earlier gap signals have expired. */
export function closedGaps(groups: readonly string[]): TechGap[] {
  return TECH_GAPS.filter((g) => groups.includes(TECH_GAP_GROUP[g]));
}
