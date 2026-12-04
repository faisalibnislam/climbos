// Shared by the company page's tabs: labels for where a fact came from, and the columns the header reads.

export const SOURCE_LABEL: Record<string, string> = {
  website: "Their website",
  pattern: "Email pattern",
  checks: "Free checks",
  reacher: "Mailbox check",
  bettercontact: "Paid lookup",
  web_search: "LinkedIn search",
  hiring: "Job board",
  wikidata: "Wikidata",
  companies_house: "Companies House",
  sec_edgar: "SEC EDGAR",
  gleif: "GLEIF",
  brreg: "Brønnøysund (Norway)",
  recherche_entreprises: "French company register",
  prh: "PRH (Finland)",
  abr: "ABN Lookup (Australia)",
  tomba: "Tomba (provider-reported)",
  snov: "Snov.io (provider-reported)",
  pdl: "People Data Labs (provider-reported)",
  registries: "Open registries",
  csv: "CSV import",
  directory: "climbOS Directory",
  openstreetmap: "Public map data",
  manual: "Added by hand",
  phones: "Phone check",
  dns: "DNS records",
  feeds: "Blog and press feeds",
  wayback: "Wayback Machine",
  crtsh: "Certificate logs",
  gov_contracts: "Government contracts",
  github: "GitHub",
  hackernews: "Hacker News",
  commoncrawl: "Common Crawl's archived copy",
  sam_gov: "SAM.gov",
  ted: "TED",
  find_a_tender: "Find a Tender",
  contracts_finder: "Contracts Finder",
  team_page: "Their team page",
};
export const PHONE_TYPE: Record<string, string> = { mobile: "Mobile", fixed_line: "Landline", fixed_line_or_mobile: "Landline or mobile", toll_free: "Toll-free", voip: "Internet phone" };
export const sourceLabel = (s: string) => SOURCE_LABEL[s] ?? s;
export const TRIGGER_LABEL: Record<string, string> = { manual: "By hand", bulk: "Several at once", import: "After an import", auto: "Automatic" };

export const COMPANY_COLUMNS =
  "id, name, domain, website, email, phone, address, city, country, category, notes, tech, socials, enrichment, score_reasons, email_pattern, fit_score, intent_score, intent_reasons, intent_need, hiring, facts, enriched_at, tech_read_at, tech_pages, tech_groups, tech_outdated, intent_checked_at, profile, profile_at, removed_at";

/**
 * The company page's sections. Each keeps its own address (?tab=technologies), so old links
 * still open; since the UX audit (owner decision 2026-12-02) they sit in six groups, the
 * page's tabs, with a switch inside a group that holds more than one.
 */
export const COMPANY_TABS = [
  { key: "overview", label: "Overview" },
  { key: "contacts", label: "People" },
  { key: "intent", label: "Intent" },
  { key: "signals", label: "Signals" },
  { key: "opportunities", label: "Opportunities" },
  { key: "data", label: "Details" },
  { key: "technologies", label: "Technologies" },
  { key: "infrastructure", label: "Infrastructure" },
  { key: "financials", label: "Financials" },
  { key: "digital", label: "Digital presence" },
  { key: "deals", label: "Deals" },
  { key: "history", label: "History" },
] as const;
export type CompanyTab = (typeof COMPANY_TABS)[number]["key"];

export const COMPANY_GROUPS: { key: string; label: string; tabs: readonly CompanyTab[] }[] = [
  { key: "overview", label: "Overview", tabs: ["overview"] },
  { key: "people", label: "People", tabs: ["contacts"] },
  { key: "intel", label: "Signals and intent", tabs: ["intent", "signals", "opportunities"] },
  { key: "data", label: "Company data", tabs: ["data", "technologies", "infrastructure", "financials", "digital"] },
  { key: "deals", label: "Deals", tabs: ["deals"] },
  { key: "history", label: "History", tabs: ["history"] },
];

/** The group a section belongs to. */
export const groupOf = (tab: CompanyTab) => COMPANY_GROUPS.find((g) => g.tabs.includes(tab)) ?? COMPANY_GROUPS[0]!;

/** Other words for a section that links and the assistant use: ?tab=people, ?tab=intel. */
const ALIASES: Record<string, CompanyTab> = { people: "contacts", intel: "intent", company: "data", tech: "technologies" };

export function readTab(v: string | string[] | undefined): CompanyTab {
  const t = Array.isArray(v) ? v[0] : v;
  if (t && ALIASES[t]) return ALIASES[t]!;
  return COMPANY_TABS.some((x) => x.key === t) ? (t as CompanyTab) : "overview";
}

export const tabHref = (base: string, id: string, tab: CompanyTab, extra = "") => `${base}/companies/${id}${tab === "overview" ? (extra ? `?${extra}` : "") : `?tab=${tab}${extra ? `&${extra}` : ""}`}`;

export type Enrichment = Record<string, { source: string; confidence?: number; display?: string; phone_type?: string | null; captured_at?: string; reason?: string }>;
export type TechItem = { name: string; category: string; source?: string };

/** The company row as the header and every tab read it (loosely typed, as the client returns it). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type CompanyRow = Record<string, any> & { id: string; name: string };

export type TabProps = { slug: string; workspaceId: string; c: CompanyRow; canEdit: boolean; base: string };

/** The signal columns the tabs show. */
export const SIGNAL_COLUMNS = "id, kind, category, title, reason, detail, strength, verification, confidence, status, source, source_url, topic_id, event_at, detected_at, first_seen_at, last_seen_at, seen_at, contact_id";

/** True when the person's LinkedIn link came from a web search rather than their company's website. */
export function searchedLinkedIn(enrichment: unknown): boolean {
  const e = enrichment as { linkedin_url?: { source?: string } } | null;
  return e?.linkedin_url?.source === "web_search";
}
