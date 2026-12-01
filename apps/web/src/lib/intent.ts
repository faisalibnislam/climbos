// Buying intent in the web app: labels, tones and filters shared by the
// badge, the evidence panel, Overview's card and the settings. Safe in the browser.

import { KIND_LABEL, SIGNAL_KINDS, TIER_LABEL, TIER_RANGE, formatReasons, isSignalKind, parseReasons, tierOf, type IntentReason, type IntentTier, type SignalKind } from "@climbos/leads/intent";

export { KIND_LABEL, SIGNAL_KINDS, TIER_LABEL, formatReasons, isSignalKind, parseReasons, tierOf, type IntentReason, type IntentTier, type SignalKind };

export const TIER_TONE: Record<IntentTier, "good" | "warn" | "neutral"> = { hot: "good", warm: "warn", cold: "neutral" };

/** Where a signal came from, in words. */
export const SOURCE_LABEL: Record<string, string> = {
  sec_form_d: "SEC Form D",
  sec_edgar: "SEC EDGAR",
  companies_house: "Companies House",
  brreg: "Brønnøysund register",
  recherche_entreprises: "French company register",
  prh: "PRH register",
  abr: "ABN Lookup",
  gdelt_topic: "GDELT news",
  google_alerts: "Google Alerts",
  remoteok: "Remote OK",
  usajobs: "USAJOBS",
  gdelt: "GDELT news",
  serper_news: "News search",
  brave_news: "News search",
  dataforseo_news: "News search",
  npi: "NPI registry",
  website: "Their website",
  webappanalyzer: "Their website",
  outreach: "Your outreach",
  journeys: "Your journeys",
  landing_page: "Your landing page",
  site: "Your website",
  livoform: "Livoform",
  greenhouse: "Greenhouse",
  lever: "Lever",
  ashby: "Ashby",
  workable: "Workable",
  smartrecruiters: "SmartRecruiters",
  recruitee: "Recruitee",
  personio: "Personio",
  teamtailor: "Teamtailor",
  dns: "DNS records",
  rss: "Their blog or newsroom",
  wayback: "Wayback Machine",
  crtsh: "Certificate logs (crt.sh)",
  usaspending: "USAspending.gov",
  contracts_finder: "Contracts Finder",
  github: "GitHub",
  hackernews: "Hacker News",
  sam_gov: "SAM.gov",
  ted: "TED (EU tenders)",
  find_a_tender: "Find a Tender",
  team_page: "Their team page",
  serper_reddit: "Reddit (web search)",
  serper_linkedin: "LinkedIn (web search)",
};

export const sourceLabel = (source: string | null | undefined) => (source ? (SOURCE_LABEL[source] ?? source.replace(/_/g, " ")) : null);

export const INTENT_FILTERS = ["hot", "warm", "cold", "any"] as const;
export type IntentFilter = (typeof INTENT_FILTERS)[number];
export const isIntentFilter = (v: string): v is IntentFilter => (INTENT_FILTERS as readonly string[]).includes(v);

/** The score range a filter keeps: [min, max), or "any score at all". */
export function intentRange(f: IntentFilter): [number, number] {
  return f === "any" ? [0, 101] : TIER_RANGE[f];
}

/** The stored "Likely need", or null (also for "no clear fit"). */
export function likelyNeed(raw: unknown): { offering: string; because: string; signal_ids: string[]; at: string } | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.offering !== "string" || typeof r.because !== "string") return null;
  return { offering: r.offering, because: r.because, signal_ids: Array.isArray(r.signal_ids) ? r.signal_ids.filter((x): x is string => typeof x === "string") : [], at: typeof r.at === "string" ? r.at : "" };
}
