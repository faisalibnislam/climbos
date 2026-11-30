// Values shared by the admin pages, their forms and the server actions.

export const PLANS = ["free", "starter", "growth", "pro", "agency"] as const;
export type Plan = (typeof PLANS)[number];

export const PROVIDERS = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI" },
  { value: "google_ai", label: "Google AI" },
  { value: "dataforseo", label: "DataForSEO" },
  { value: "bettercontact", label: "BetterContact" },
  { value: "resend", label: "Resend" },
  { value: "pagespeed", label: "PageSpeed Insights" },
  { value: "serper", label: "Serper (web search for LinkedIn profiles)" },
  { value: "brave_search", label: "Brave Search (web search for LinkedIn profiles)" },
  { value: "companies_house", label: "Companies House (UK company facts and directors)" },
  { value: "spamhaus_dqs", label: "Spamhaus Data Query Service (outreach blocklist checks)" },
] as const;
export type Provider = (typeof PROVIDERS)[number]["value"];

export const providerLabel = (p: string) => PROVIDERS.find((x) => x.value === p)?.label ?? p;

export const PAGE_SIZE = 50;
