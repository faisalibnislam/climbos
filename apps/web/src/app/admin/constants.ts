// Values shared by the admin pages, their forms and the server actions.

export const PLANS = ["free", "starter", "growth", "pro", "agency"] as const;
export type Plan = (typeof PLANS)[number];

export const PROVIDERS = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI" },
  { value: "google_ai", label: "Google AI" },
  { value: "openrouter", label: "OpenRouter (the assistant's models through one key)" },
  { value: "dataforseo", label: "DataForSEO (web and news search; paste login:password)" },
  { value: "bettercontact", label: "BetterContact (paid email and phone lookups)" },
  { value: "reacher", label: "Reacher (email checks; paste its address and secret)" },
  { value: "resend", label: "Resend" },
  { value: "pagespeed", label: "PageSpeed Insights" },
  { value: "crux", label: "Chrome UX Report (real visitors' Core Web Vitals; a Google API key)" },
  { value: "serper", label: "Serper (web and news search)" },
  { value: "brave_search", label: "Brave Search (web and news search)" },
  { value: "companies_house", label: "Companies House (UK company facts and directors)" },
  { value: "spamhaus_dqs", label: "Spamhaus Data Query Service (outreach blocklist checks)" },
  { value: "sam_gov", label: "SAM.gov (US federal tenders; the public API key from your SAM.gov account)" },
  { value: "hunter", label: "Hunter (email finder and verifier, provider-reported)" },
  { value: "abr_guid", label: "ABN Lookup GUID (Australian company facts; the GUID the ABR emails you)" },
  { value: "tomba", label: "Tomba (email finder and verifier, provider-reported; paste key:secret)" },
  { value: "snov", label: "Snov.io (email finder and verifier, provider-reported; paste client_id:client_secret)" },
  { value: "pdl", label: "People Data Labs (person and company enrichment, provider-reported)" },
  { value: "usajobs", label: "USAJOBS (US federal job postings; paste your-email:key, the email you requested the key with)" },
  { value: "sec_user_agent", label: "SEC EDGAR contact (the app name and a contact email the SEC requires, e.g. climbOS ops@example.com)" },
] as const;
export type Provider = (typeof PROVIDERS)[number]["value"];

export const providerLabel = (p: string) => PROVIDERS.find((x) => x.value === p)?.label ?? p;

/** The provider's name alone ("DataForSEO"), for places that list several. */
export const providerName = (p: string) => providerLabel(p).replace(/\s*\(.*$/, "");

/**
 * What each data provider key powers, for Platform status and the keys page.
 * Web search keys are tried in this order: Serper, Brave Search, DataForSEO.
 */
export const PROVIDER_POWERS: { provider: Provider; powers: string; env: string[]; fallback?: { provider: Provider; env: string[]; label: string } }[] = [
  { provider: "serper", powers: "Web search, tried first: finding company websites, LinkedIn profiles and company pages, news for buying signals, businesses on the web in Find, Directory LinkedIn lookups", env: ["SERPER_API_KEY"] },
  { provider: "brave_search", powers: "Web search, second choice: the same uses as Serper", env: ["BRAVE_SEARCH_API_KEY"] },
  { provider: "dataforseo", powers: "Web search, third choice: Google results and Google News, with the cheaper queued mode for the weekly news watch", env: ["DATAFORSEO_LOGIN", "DATAFORSEO_PASSWORD"] },
  { provider: "reacher", powers: "Email checks: whether a mailbox exists (Reacher on Fly, wakes on request)", env: ["REACHER_URL"] },
  { provider: "bettercontact", powers: "Paid email and phone lookups, only for workspaces that turn paid lookups on", env: ["BETTERCONTACT_API_KEY"] },
  { provider: "companies_house", powers: "UK company facts, directors and director changes, and accounts figures", env: ["COMPANIES_HOUSE_API_KEY"] },
  {
    provider: "sam_gov",
    powers: "Open US federal tenders (SAM.gov opportunities), read once a day. A SAM.gov account without a role allows 10 requests a day; climbOS uses at most 3.",
    env: ["SAM_GOV_API_KEY"],
  },
  {
    provider: "hunter",
    powers: "Email verifier when Reacher can't tell (catch-all or unknown), and finder after the free guesses and Reacher, labelled provider-reported, within the monthly credit cap (Admin › Data sources).",
    env: ["HUNTER_API_KEY"],
  },
  { provider: "abr_guid", powers: "Australian company facts and ABN status changes from ABN Lookup. Without it Australia's register is skipped.", env: ["ABR_GUID"] },
  { provider: "tomba", powers: "Email finder and verifier after Hunter, only when nothing verified was found, within its monthly credit cap; provider-reported.", env: ["TOMBA_KEY", "TOMBA_SECRET"] },
  { provider: "snov", powers: "Email finder and verifier after Tomba, only when nothing verified was found, within its monthly credit cap; provider-reported.", env: ["SNOV_CLIENT_ID", "SNOV_CLIENT_SECRET"] },
  { provider: "pdl", powers: "Person and company enrichment from People Data Labs, within its monthly cap; provider-reported.", env: ["PDL_API_KEY"] },
  { provider: "usajobs", powers: "US federal job postings (USAJOBS) as hiring signals for government buyers.", env: ["USAJOBS_EMAIL", "USAJOBS_API_KEY"] },
  {
    provider: "sec_user_agent",
    powers: "SEC EDGAR reads (registers, Form D funding, reported financials): the SEC requires an app name and a contact email with every request.",
    env: ["SEC_USER_AGENT"],
  },
  {
    provider: "crux",
    powers: "Real visitors' Core Web Vitals in the growth plan, for your site and competitors. Without a key (or the PageSpeed one) the plan leaves them out.",
    env: ["CRUX_API_KEY"],
    fallback: { provider: "pagespeed", env: ["PAGESPEED_API_KEY"], label: "Using the PageSpeed key" },
  },
];

export const PAGE_SIZE = 50;
