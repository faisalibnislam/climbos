// Finds public LinkedIn profile links through a web search API, never by
// visiting LinkedIn: climbOS asks the search engine for
//   "Jane Doe" "Acme" site:linkedin.com/in
// and keeps a result only when its title carries the person's name and the
// result mentions the company. Profiles found this way are "likely": the page
// says so, and the owner confirms before relying on them.
//
// Providers: Serper (Google results; https://serper.dev) and Brave Search
// (https://brave.com/search/api). Brave's terms only allow keeping results on
// a plan with storage rights, so Serper is the default.

import { safeFetch, type FetchLike } from "./http";

/** `date` is the date the engine shows for the page, when it shows one ("Mar 10, 2022", "3 days ago"). */
export type SearchResult = { title: string; url: string; snippet: string; date?: string };
export type WebSearch = (query: string) => Promise<SearchResult[]>;
export type SearchProvider = "serper" | "brave";

const asText = (v: unknown) => (typeof v === "string" ? v : "");

/** Google results through Serper. One query costs one credit. */
export function serperSearch(apiKey: string, opts: { fetch?: FetchLike; timeoutMs?: number } = {}): WebSearch {
  return async (query) => {
    const res = await safeFetch("https://google.serper.dev/search", {
      fetch: opts.fetch,
      method: "POST",
      headers: { "X-API-KEY": apiKey },
      body: JSON.stringify({ q: query, num: 10 }),
      contentType: "application/json",
      accept: "application/json",
      trustedEndpoint: true,
      timeoutMs: opts.timeoutMs ?? 10_000,
      maxBytes: 1_000_000,
    });
    if (res.status === 401 || res.status === 403) throw new Error("The search key was refused. Check it in the admin console.");
    if (res.status === 429) throw new Error("Search limit reached; try again later.");
    if (res.status !== 200) throw new Error(`Search returned ${res.status}`);
    const data = JSON.parse(res.body) as { organic?: { title?: unknown; link?: unknown; snippet?: unknown; date?: unknown }[] };
    return (data.organic ?? []).map((r) => ({ title: asText(r.title), url: asText(r.link), snippet: asText(r.snippet), ...(asText(r.date) ? { date: asText(r.date) } : {}) })).filter((r) => r.url);
  };
}

/** Brave Search. Keeping results needs Brave's "storage rights" plan. */
export function braveSearch(apiKey: string, opts: { fetch?: FetchLike; timeoutMs?: number } = {}): WebSearch {
  return async (query) => {
    const url = new URL("https://api.search.brave.com/res/v1/web/search");
    url.searchParams.set("q", query);
    url.searchParams.set("count", "10");
    const res = await safeFetch(url.href, {
      fetch: opts.fetch,
      headers: { "X-Subscription-Token": apiKey },
      accept: "application/json",
      trustedEndpoint: true,
      timeoutMs: opts.timeoutMs ?? 10_000,
      maxBytes: 1_000_000,
    });
    if (res.status === 401 || res.status === 403) throw new Error("The search key was refused. Check it in the admin console.");
    if (res.status === 429) throw new Error("Search limit reached; try again later.");
    if (res.status !== 200) throw new Error(`Search returned ${res.status}`);
    const data = JSON.parse(res.body) as { web?: { results?: { title?: unknown; url?: unknown; description?: unknown }[] } };
    return (data.web?.results ?? []).map((r) => ({ title: asText(r.title), url: asText(r.url), snippet: asText(r.description) })).filter((r) => r.url);
  };
}

export function webSearchFor(provider: SearchProvider, apiKey: string, opts: { fetch?: FetchLike } = {}): WebSearch {
  return provider === "brave" ? braveSearch(apiKey, opts) : serperSearch(apiKey, opts);
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Lowercase, accents and punctuation removed: "Zoë O'Brien" -> "zoe obrien". */
export function fold(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const COMPANY_SUFFIX = /\b(ltd|limited|llc|inc|incorporated|plc|gmbh|co|corp|corporation|company|group|holdings|the)\b/g;

/** The words that identify a company: "UpMerch, Inc." -> "upmerch". */
function companyCore(name: string | null, domain: string | null): string[] {
  const out = new Set<string>();
  const fromName = fold(name ?? "").replace(COMPANY_SUFFIX, " ").replace(/\s+/g, " ").trim();
  if (fromName.length >= 3) out.add(fromName);
  const root = (domain ?? "").toLowerCase().replace(/^www\./, "").split(".")[0] ?? "";
  if (root.length >= 3) out.add(root.replace(/-/g, " "));
  if (fromName.includes(" ") && fromName.replace(/ /g, "").length >= 4) out.add(fromName.replace(/ /g, ""));
  return [...out];
}

/** A personal LinkedIn profile URL (any country subdomain), normalised to https://www.linkedin.com/in/<slug>. */
export function linkedInProfileUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/in\/([^/?#]+)\/?$/i);
    if (!m) return null;
    return `https://www.linkedin.com/in/${decodeURIComponent(m[1]!).toLowerCase()}`;
  } catch {
    return null;
  }
}

/** A company LinkedIn page URL, normalised to https://www.linkedin.com/company/<slug>. */
export function linkedInCompanyUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return null;
    const m = u.pathname.match(/^\/company\/([^/?#]+)\/?$/i);
    return m ? `https://www.linkedin.com/company/${decodeURIComponent(m[1]!).toLowerCase()}` : null;
  } catch {
    return null;
  }
}

export type ProfileMatch = { url: string; confidence: number; title: string };

/**
 * Picks the result that is this person at this company. Needs the full name
 * (first and last) in the result's title, or the first name only when the
 * last name isn't known, plus the company named in the title or snippet.
 */
export function pickProfile(
  results: readonly SearchResult[],
  person: { first: string; last: string | null },
  company: { name: string | null; domain: string | null },
): ProfileMatch | null {
  const first = fold(person.first);
  const last = person.last ? fold(person.last) : null;
  const cores = companyCore(company.name, company.domain);
  if (!first || !cores.length) return null;
  let best: ProfileMatch | null = null;
  for (const r of results) {
    const url = linkedInProfileUrl(r.url);
    if (!url) continue;
    const title = fold(r.title);
    // The name is the part of the title before " - " (LinkedIn titles read "Jane Doe - Head of Sales - Acme | LinkedIn").
    const nameBit = fold(r.title.split(/ [-–|] /)[0] ?? "");
    const words = new Set(nameBit.split(" "));
    const nameOk = words.has(first) && (last ? words.has(last) : true);
    if (!nameOk) continue;
    const text = `${title} ${fold(r.snippet)}`;
    const atCompany = cores.some((c) => ` ${text} `.includes(` ${c} `) || text.replace(/ /g, "").includes(c.replace(/ /g, "")));
    if (!atCompany) continue;
    const confidence = last ? 0.8 : 0.55;
    if (!best || confidence > best.confidence) best = { url, confidence, title: r.title.slice(0, 200) };
  }
  return best;
}

/** One search for a person's LinkedIn profile. Null when nothing matches well enough. */
export async function findLinkedInProfile(
  person: { fullName: string; first: string; last: string | null },
  company: { name: string | null; domain: string | null },
  search: WebSearch,
): Promise<ProfileMatch | null> {
  const companyName = company.name?.trim() || company.domain?.replace(/^www\./, "").split(".")[0] || "";
  if (!companyName) return null;
  const results = await search(`"${person.fullName}" "${companyName}" site:linkedin.com/in`);
  return pickProfile(results, person, company);
}

/** One search for the company's own LinkedIn page, when its website doesn't link it. */
export async function findLinkedInCompany(company: { name: string | null; domain: string | null }, search: WebSearch): Promise<string | null> {
  const cores = companyCore(company.name, company.domain);
  const companyName = company.name?.trim() || cores[0];
  if (!companyName || !cores.length) return null;
  const results = await search(`"${companyName}" site:linkedin.com/company`);
  for (const r of results) {
    const url = linkedInCompanyUrl(r.url);
    if (!url) continue;
    const text = fold(`${r.title} ${r.snippet}`);
    const slug = url.split("/company/")[1]!.replace(/-/g, " ");
    if (cores.some((c) => text.includes(c) || slug.includes(c) || slug.replace(/ /g, "") === c.replace(/ /g, ""))) return url;
  }
  return null;
}
