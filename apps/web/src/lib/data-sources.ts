// Admin › Data sources (docs/intelligence-plan.md, step 5): every source climbOS
// reads, with its switch (platform_settings), the key slot it needs (Admin keys,
// platform_secrets), its run record (intel_source_status), what it costs, its
// limits and its terms as checked. The figures here are the providers' published
// terms; nothing on the page is estimated except where it says so.

import type { Provider } from "@/app/admin/constants";

export type SourceGroup = "paid" | "intel" | "free";

export type DataSource = {
  id: string;
  name: string;
  group: SourceGroup;
  supplies: string;
  /** platform_settings key of its on/off switch (default on), when it has one. */
  switchKey?: string;
  /** The key slot it needs (or can use), when any. */
  key?: { provider: Provider; required: boolean; hint: string };
  /** intel_source_status.source ids that record its runs. */
  statusIds?: string[];
  /** web_search_usage.provider counted this month. */
  searchProvider?: string;
  /** intel_provider_spend.provider. */
  spendProvider?: "dataforseo" | "hunter" | "tomba" | "snov" | "pdl";
  cost: string;
  rateLimit: string;
  terms: string;
  checked?: string;
};

export const DATA_SOURCES: DataSource[] = [
  // Pay per use, off until a key is set.
  {
    id: "dataforseo",
    name: "DataForSEO",
    group: "paid",
    supplies: "Traffic, keyword and backlink estimates on the company page's Digital presence tab, labelled estimated. Also web search, third choice.",
    switchKey: "source_dataforseo_estimates",
    key: { provider: "dataforseo", required: true, hint: "login:password from the DataForSEO dashboard (API access)." },
    statusIds: ["dataforseo_labs"],
    searchProvider: "dataforseo",
    spendProvider: "dataforseo",
    cost: "Pay as you go, $50 minimum top-up. About $0.05 a company (three calls). Capped monthly below.",
    rateLimit: "10,000 calls a minute, 30 at once. climbOS sends 5 a second, weekly, up to 60 companies a run.",
    terms: "Shown to the team inside climbOS only; raw data isn't resold. No attribution required; always labelled estimated.",
    checked: "2026-12-01",
  },
  {
    id: "hunter",
    name: "Hunter",
    group: "paid",
    supplies: "Email verifier when Reacher can't tell (catch-all or unknown) and finder after the free guesses, labelled provider-reported.",
    switchKey: "source_hunter",
    key: { provider: "hunter", required: true, hint: "The API key from hunter.io › API." },
    spendProvider: "hunter",
    cost: "Free plan 50 credits a month; Starter $49 for 2,000. 1 credit per email found (none if not found), 0.5 per verification.",
    rateLimit: "Finder 15 a second and 500 a minute. climbOS sends 5 a second.",
    terms: "The team is the data controller (GDPR). People who opted out are dropped. No competing service.",
    checked: "2026-12-01",
  },
  {
    id: "tomba",
    name: "Tomba",
    group: "paid",
    supplies: "Email finder and verifier after Hunter, only when nothing verified was found; labelled provider-reported.",
    switchKey: "source_tomba",
    key: { provider: "tomba", required: true, hint: "Your Tomba API key and secret, pasted as key:secret." },
    spendProvider: "tomba",
    cost: "Free plan 25 searches a month; Basic $49 for 2,500. climbOS counts each call as one credit.",
    rateLimit: "Free plan: 1 a second, 2 a minute, 5 a day. climbOS sends one a second and stops at a refusal.",
    terms: "Own internal use; contacts refreshed or purged every 12 months, deleted within 90 days of cancelling; credited as the source.",
    checked: "2026-12-01",
  },
  {
    id: "snov",
    name: "Snov.io",
    group: "paid",
    supplies: "Email finder and verifier after Tomba, only when nothing verified was found; labelled provider-reported.",
    switchKey: "source_snov",
    key: { provider: "snov", required: true, hint: "Your API client ID and secret from Snov.io › Account › API, pasted as client_id:client_secret." },
    spendProvider: "snov",
    cost: "API on paid plans only: Starter $39 for 1,000 credits. 1 credit per email found (valid or unknown), 1 per verification.",
    rateLimit: "60 requests a minute. climbOS sends one a second.",
    terms: "For lead generation; no reselling; the team needs a lawful basis (GDPR).",
    checked: "2026-12-01",
  },
  {
    id: "pdl",
    name: "People Data Labs",
    group: "paid",
    supplies: "Work emails after Snov.io and company facts (size, founded, industry) that no register gave; labelled provider-reported.",
    switchKey: "source_pdl",
    key: { provider: "pdl", required: true, hint: "The API key from your People Data Labs dashboard." },
    spendProvider: "pdl",
    cost: "Free plan 100 person and 100 company matches a month (emails withheld on it); Pro from $98. Billed per match.",
    rateLimit: "Free: person 100 a minute, company 10 a minute. climbOS sends one every 6 seconds.",
    terms: "Own internal business use; no resale; opt-outs and deletion requests honoured.",
    checked: "2026-12-01",
  },
  {
    id: "serper",
    name: "Serper (Google search)",
    group: "paid",
    supplies: "Reddit and LinkedIn mentions, job and appointment posts, news; company websites and LinkedIn pages.",
    switchKey: "source_social_mentions",
    key: { provider: "serper", required: true, hint: "The API key from serper.dev." },
    statusIds: ["serper_mentions"],
    searchProvider: "serper",
    cost: "2,500 free queries, then $1.00 per 1,000 (down to $0.30 with bigger packs). Cached answers are free.",
    rateLimit: "50 to 300 queries a second by pack. Each workspace has a daily mention cap and a monthly search cap.",
    terms: "No mirroring results as they are. climbOS keeps titles, snippets, links and dates only, cached 6 days.",
    checked: "2026-12-01",
  },
  // The step 2 sources.
  {
    id: "sam_gov",
    name: "SAM.gov tenders",
    group: "intel",
    supplies: "Open US federal tenders matched to your offer, daily.",
    switchKey: "source_tenders_sam_gov",
    key: { provider: "sam_gov", required: true, hint: "The public API key from your SAM.gov account." },
    statusIds: ["sam_gov"],
    cost: "Free with a SAM.gov key.",
    rateLimit: "10 requests a day without a role, 1,000 with one. climbOS uses at most 3.",
    terms: "Public US government data.",
    checked: "2026-12-01",
  },
  { id: "ted", name: "TED tenders", group: "intel", supplies: "Open EU tenders that mention your offer, daily.", switchKey: "source_tenders_ted", statusIds: ["ted"], cost: "Free, no key.", rateLimit: "No published limit; climbOS sends one a second.", terms: "Free reuse, credited \"TED, © European Union\".", checked: "2026-12-01" },
  { id: "find_a_tender", name: "Find a Tender", group: "intel", supplies: "Open UK tenders above the thresholds, daily.", switchKey: "source_tenders_find_a_tender", statusIds: ["find_a_tender"], cost: "Free, no key.", rateLimit: "100 a page; waits when asked (429/503).", terms: "Open Government Licence v3.0; contact people never stored.", checked: "2026-12-01" },
  { id: "contracts_finder", name: "Contracts Finder", group: "intel", supplies: "Open UK opportunities below the Find a Tender thresholds, daily.", switchKey: "source_tenders_contracts_finder", statusIds: ["contracts_finder"], cost: "Free, no key.", rateLimit: "One request a run; 403 means wait 5 minutes.", terms: "Open Government Licence v3.0.", checked: "2026-12-01" },
  {
    id: "sec_edgar",
    name: "SEC EDGAR",
    group: "intel",
    supplies: "US registers, Form D funding and reported revenue, profit and assets (XBRL).",
    switchKey: "source_financials",
    key: { provider: "sec_user_agent", required: true, hint: "Your app name and a contact email, e.g. climbOS ops@example.com. The SEC requires it on every request." },
    cost: "Free.",
    rateLimit: "10 requests a second in total; climbOS spaces them 150 ms apart.",
    terms: "Public information; copy with the SEC cited.",
    checked: "2026-12-01",
  },
  {
    id: "companies_house",
    name: "Companies House",
    group: "intel",
    supplies: "UK company facts, directors and director changes, and accounts figures.",
    key: { provider: "companies_house", required: true, hint: "The REST API key from your Companies House developer account." },
    cost: "Free with a key.",
    rateLimit: "600 requests per 5 minutes per key; climbOS spaces them 600 ms apart.",
    terms: "Officer data is personal data: climbOS keeps no officer names in signals.",
    checked: "2026-12-01",
  },
  // National registers (1.1.02): facts during enrichment, and weekly status, address and officer-role changes.
  {
    id: "brreg",
    name: "Brønnøysund (Norway)",
    group: "intel",
    supplies: "Norwegian company facts (status, founded, industry, employees, registered office, website) and weekly register changes, officer roles only.",
    switchKey: "source_registry_no",
    cost: "Free, no key.",
    rateLimit: "No published limit; climbOS sends one request a second.",
    terms: "NLOD 2.0: commercial reuse allowed, crediting Brønnøysundregistrene. Officers' names and birth dates never kept.",
    checked: "2026-12-01",
  },
  {
    id: "recherche_entreprises",
    name: "Recherche d'entreprises (France)",
    group: "intel",
    supplies: "French company facts (status, founded, NAF activity, headcount band, registered office) and weekly register changes, officer roles only.",
    switchKey: "source_registry_fr",
    cost: "Free, no key.",
    rateLimit: "7 requests a second per address; climbOS sends one a second.",
    terms: "Licence Ouverte 2.0. A company opposing commercial prospecting keeps only its SIREN here. Needs a postcode or town to match.",
    checked: "2026-12-01",
  },
  {
    id: "prh",
    name: "PRH (Finland)",
    group: "intel",
    supplies: "Finnish company facts (status, registered, industry, registered office, website) and weekly status and address changes.",
    switchKey: "source_registry_fi",
    cost: "Free, no key.",
    rateLimit: "No published limit; climbOS sends one request a second.",
    terms: "CC BY 4.0, crediting PRH. No officers in the open data.",
    checked: "2026-12-01",
  },
  {
    id: "abr",
    name: "ABN Lookup (Australia)",
    group: "intel",
    supplies: "Australian business facts (ABN status, entity type, state and postcode) and weekly status changes. Matches need the postcode.",
    switchKey: "source_registry_au",
    key: { provider: "abr_guid", required: true, hint: "The GUID the ABR emails after you register for ABN Lookup web services." },
    cost: "Free with a GUID.",
    rateLimit: "No published limit; climbOS sends one request a second.",
    terms: "ABR Web Services Agreement; ABN data under CC BY 3.0 AU. No implied government endorsement.",
    checked: "2026-12-01",
  },
  // Free news (1.1.02), the daily news watch.
  {
    id: "gdelt",
    name: "GDELT news",
    group: "intel",
    supplies: "Global news about watched companies (when news otherwise uses a paid search) and your monitored topics, daily; the article is linked.",
    switchKey: "source_gdelt",
    statusIds: ["gdelt"],
    cost: "Free, no key.",
    rateLimit: "One request every 5 seconds (GDELT's limit); up to 60 companies and 5 topics a workspace a day.",
    terms: "Unlimited use, including commercial, citing \"The GDELT Project\" with a link to gdeltproject.org.",
    checked: "2026-12-01",
  },
  {
    id: "google_alerts",
    name: "Google Alerts feeds",
    group: "intel",
    supplies: "Your own Google Alerts, delivered as RSS and pasted in Leads › Scoring › Monitoring and alerts, matched to companies as news.",
    switchKey: "source_google_alerts",
    statusIds: ["google_alerts"],
    cost: "Free.",
    rateLimit: "Each feed is read at most every six hours.",
    terms: "Your own alert feeds, read like a feed reader. Google's robots.txt disallows /alerts/ for crawlers; turn this off if you'd rather not.",
    checked: "2026-12-01",
  },
  // Public job boards (1.1.02), the daily job board watch.
  {
    id: "remoteok",
    name: "Remote OK",
    group: "intel",
    supplies: "New remote job posts by your companies (matched by exact name, shown as unverified), daily; each links the job on Remote OK.",
    switchKey: "source_remoteok",
    statusIds: ["remoteok"],
    cost: "Free, no key.",
    rateLimit: "The newest ~100 jobs, read once a day.",
    terms: "Link back to the job on Remote OK and name it as the source; no logo. Titles, places and tags only.",
    checked: "2026-12-01",
  },
  {
    id: "usajobs",
    name: "USAJOBS",
    group: "intel",
    supplies: "US federal job posts by government agencies you track (a .gov or .mil website), weekly per agency.",
    switchKey: "source_usajobs",
    key: { provider: "usajobs", required: true, hint: "The email you requested the key with and the key, pasted as you@example.com:KEY." },
    statusIds: ["usajobs"],
    cost: "Free with a USAJOBS API key.",
    rateLimit: "No published limit; climbOS sends one request every 2 seconds, 20 agencies a workspace a day.",
    terms: "Public data, commercial use allowed; no implied OPM endorsement; each post links the official announcement.",
    checked: "2026-12-01",
  },
  { id: "team_pages", name: "Team page changes", group: "intel", supplies: "Executives joining or leaving a company's own team page, weekly. Roles only.", switchKey: "source_team_pages", cost: "Free.", rateLimit: "robots.txt, a second between pages, four pages a company a week.", terms: "The company's own public pages." },
  { id: "compliance", name: "Compliance and competitors", group: "intel", supplies: "Certifications, security.txt, cookie consent and your competitors on a company's site, weekly.", switchKey: "source_compliance", cost: "Free.", rateLimit: "Same as team pages.", terms: "The company's own public pages; all observed, not checked with the certifier." },
  // The older free sources.
  { id: "dns", name: "DNS records", group: "free", supplies: "Tools a company uses, from its SPF and verification records.", switchKey: "source_dns_records", cost: "Free.", rateLimit: "Your resolver's.", terms: "Public DNS." },
  { id: "rss", name: "Blog and press feeds", group: "free", supplies: "New posts on a company's own blog or newsroom.", switchKey: "source_rss_feeds", cost: "Free.", rateLimit: "Weekly per company.", terms: "The company's own feeds." },
  { id: "wayback", name: "Wayback Machine", group: "free", supplies: "History of team, careers and pricing pages.", switchKey: "source_wayback_machine", cost: "Free.", rateLimit: "Polite, a few requests a company.", terms: "Internet Archive terms; links back to the archive." },
  { id: "crtsh", name: "Certificate logs", group: "free", supplies: "New subdomains (shop., careers., app.).", switchKey: "source_certificate_logs", cost: "Free.", rateLimit: "crt.sh is slow; one query a company.", terms: "Public certificate transparency logs." },
  { id: "gov_contracts", name: "Government contracts", group: "free", supplies: "Contracts and grants a US or UK company won.", switchKey: "source_government_contracts", cost: "Free.", rateLimit: "USAspending.gov and Contracts Finder, a few a company.", terms: "Public data." },
  { id: "github", name: "GitHub", group: "free", supplies: "Public repositories, languages and activity of a company's GitHub account.", switchKey: "source_github", cost: "Free.", rateLimit: "60 requests an hour without a token.", terms: "Public data." },
  { id: "hacker_news", name: "Hacker News", group: "free", supplies: "Show HN, Launch HN and hiring posts by a company.", switchKey: "source_hacker_news", cost: "Free.", rateLimit: "Algolia's public API.", terms: "Public posts." },
  { id: "phones", name: "Phone number checks", group: "free", supplies: "Checks and formats every phone found (libphonenumber, on this computer).", switchKey: "source_phone_numbers", cost: "Free.", rateLimit: "None (local).", terms: "Open source (Apache 2.0)." },
  { id: "crux", name: "Chrome UX Report", group: "free", supplies: "Real visitors' Core Web Vitals in the growth plan.", switchKey: "source_chrome_ux_report", key: { provider: "crux", required: true, hint: "A Google API key with the Chrome UX Report API." }, cost: "Free with a Google key.", rateLimit: "150 queries a minute.", terms: "Google API terms." },
  {
    id: "common_crawl_ranks",
    name: "Link ranks (Common Crawl)",
    group: "free",
    supplies: "Each site's rank in Common Crawl's web graph, in the growth plan and on company pages.",
    switchKey: "source_common_crawl_ranks",
    cost: "Free. Each Mac downloads 2.5 GB and keeps about 1.2 GB, a few times a year when a new file comes out.",
    rateLimit: "Downloads only while the Mac is idle, plugged in and on Wi-Fi or Ethernet; pauses when it's used and resumes where it stopped.",
    terms: "Common Crawl terms of use; the web graph is free to use with attribution.",
  },
  { id: "common_crawl", name: "Common Crawl", group: "free", supplies: "An archived copy of a company's site when it's down or blocks our reader.", switchKey: "source_common_crawl", cost: "Free.", rateLimit: "Polite, page by page.", terms: "Common Crawl terms of use." },
];

/** The credit caps of the pay-per-use email providers (platform settings), with each one's default. */
export const CREDIT_CAPS: readonly { provider: "hunter" | "tomba" | "snov" | "pdl"; name: string; key: string; fallback: number; free: string }[] = [
  { provider: "hunter", name: "Hunter", key: "hunter_monthly_cap_credits", fallback: 50, free: "The free plan has 50." },
  { provider: "tomba", name: "Tomba", key: "tomba_monthly_cap_credits", fallback: 25, free: "The free plan has 25 searches." },
  { provider: "snov", name: "Snov.io", key: "snov_monthly_cap_credits", fallback: 50, free: "Starter has 1,000 credits." },
  { provider: "pdl", name: "People Data Labs", key: "pdl_monthly_cap_credits", fallback: 100, free: "The free plan has 100 person and 100 company matches." },
];

/**
 * Cloud AI spending limits in dollars (the AI router holds each cloud AI call against them through the team's
 * budget ledger; docs/mac-architecture-plan.md stage 2b, "Cloud AI spending"). Also in Admin › Local AI models.
 * 0 for a provider or the daily limit means no limit of its own; 0 for the total stops cloud AI.
 */
export const AI_SPEND_CAPS: readonly { key: string; name: string; fallback: number; note: string }[] = [
  { key: "ai_cloud_monthly_cap_usd", name: "Cloud AI, all providers, dollars a month", fallback: 10, note: "Every Mac in the team shares it; own-key runs count too. 0 keeps AI local." },
  { key: "ai_cloud_daily_cap_usd", name: "Cloud AI, dollars a day", fallback: 0, note: "0 means no daily limit." },
  { key: "ai_anthropic_monthly_cap_usd", name: "Anthropic (Claude), dollars a month", fallback: 0, note: "0 means only the total applies." },
  { key: "ai_openai_monthly_cap_usd", name: "OpenAI, dollars a month", fallback: 0, note: "0 means only the total applies." },
  { key: "ai_google_monthly_cap_usd", name: "Google Gemini, dollars a month", fallback: 0, note: "0 means only the total applies." },
];

/** Every platform setting Data sources edits (switches and caps): shown only there, never twice. */
export const DATA_SOURCE_SETTINGS: readonly string[] = [
  ...DATA_SOURCES.flatMap((s) => (s.switchKey ? [s.switchKey] : [])),
  "dataforseo_monthly_cap_usd",
  "paid_finders_monthly_cap_usd",
  "ip_reveal_monthly_cap_usd",
  ...CREDIT_CAPS.map((c) => c.key),
  ...AI_SPEND_CAPS.map((c) => c.key),
];

export const GROUP_TITLE: Record<SourceGroup, string> = {
  paid: "Pay-per-use providers",
  intel: "Buying-signal sources",
  free: "Free public sources",
};

export type SourceStatusRow = { source: string; last_run_at: string | null; last_ok_at: string | null; last_error: string | null; usage: Record<string, unknown>; requests_today: number; requests_month: number };
export type DataSourcesData = {
  status: SourceStatusRow[];
  searches: { provider: string; purpose: string; n: number }[];
  spend: { provider: string; requests: number; cost_usd: number; credits: number }[];
  mention_caps: { workspace_id: string; name: string; slug: string; cap: number; used_today: number }[];
};

/** A key never comes back: only its last four characters. */
export const maskedKey = (last4: string | null | undefined) => (last4 ? `••••${last4.slice(-4)}` : null);

export type SourceState = "on" | "off" | "needs_key" | "error";

/** What the status pill says: off by switch, waiting for its key, failing on its last run, or on. */
export function sourceState(s: DataSource, opts: { switchOn: boolean; hasKey: boolean; status: SourceStatusRow[] }): SourceState {
  if (s.switchKey && !opts.switchOn) return "off";
  if (s.key?.required && !opts.hasKey) return "needs_key";
  const runs = opts.status.filter((r) => s.statusIds?.includes(r.source));
  if (runs.some((r) => r.last_error)) return "error";
  return "on";
}

export const STATE_LABEL: Record<SourceState, string> = { on: "On", off: "Off", needs_key: "Needs a key", error: "Last run failed" };

// ---------- Run now (migration 20261204100000_intel_source_run_now.sql) ----------

/** The scheduled task that reads each source; sources not listed run inside enrichment (no Run now). */
export type SourceRunTask = "tender_watch" | "mention_watch" | "digital_estimates" | "intent_watch" | "news_watch" | "job_board_watch";
export const RUN_TASK: Readonly<Record<string, SourceRunTask>> = {
  dataforseo: "digital_estimates",
  serper: "mention_watch",
  sam_gov: "tender_watch",
  ted: "tender_watch",
  find_a_tender: "tender_watch",
  contracts_finder: "tender_watch",
  sec_edgar: "intent_watch",
  companies_house: "intent_watch",
  brreg: "intent_watch",
  recherche_entreprises: "intent_watch",
  prh: "intent_watch",
  abr: "intent_watch",
  gdelt: "news_watch",
  google_alerts: "news_watch",
  remoteok: "job_board_watch",
  usajobs: "job_board_watch",
  team_pages: "intent_watch",
  compliance: "intent_watch",
  dns: "intent_watch",
  rss: "intent_watch",
  wayback: "intent_watch",
  crtsh: "intent_watch",
  gov_contracts: "intent_watch",
  github: "intent_watch",
  hacker_news: "intent_watch",
};

/** What each task is called on the page. */
export const TASK_LABEL: Record<SourceRunTask, string> = {
  tender_watch: "tender check",
  mention_watch: "mention search",
  digital_estimates: "DataForSEO estimates",
  intent_watch: "company checks",
  news_watch: "news check",
  job_board_watch: "job board check",
};

/** Why a run waits before it starts: each task shares a queue with others and runs one job at a time. */
export const TASK_QUEUE_NOTE: Record<SourceRunTask, string> = {
  tender_watch: "Waiting for the tender queue (one run at a time)",
  mention_watch: "Waiting for the mentions queue (one run at a time)",
  digital_estimates: "Waiting behind the website and company checks (they share a queue)",
  intent_watch: "Waiting behind the website checks and estimates (they share a queue)",
  news_watch: "Waiting for the news queue (one run at a time)",
  job_board_watch: "Waiting for the job board queue (one run at a time)",
};

/** One run of a source's task (admin_source_runs). */
export type SourceRun = {
  id: string;
  task: SourceRunTask;
  /** The Data sources id a person ran; null for a scheduled run. */
  source: string | null;
  status: "queued" | "running" | "done" | "failed";
  stage: string | null;
  detail: string | null;
  percent: number | null;
  error: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  updated_at: string;
};

export const runGoing = (r: SourceRun | null | undefined): r is SourceRun => !!r && (r.status === "queued" || r.status === "running");

/** Why Run now can't start (the database refuses the same cases), or null when it can. */
export function runBlocked(s: DataSource, opts: { switchOn: boolean; hasKey: boolean; running: SourceRun | null | undefined }): string | null {
  if (!RUN_TASK[s.id]) return "Runs during enrichment, not on its own.";
  if (s.switchKey && !opts.switchOn) return "Switched off. Turn it on to run it.";
  if (s.key?.required && !opts.hasKey) return "Needs its key before it can run.";
  if (runGoing(opts.running)) return "A run is already going.";
  return null;
}
