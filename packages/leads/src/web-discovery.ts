// Web-search discovery: a third source for Find, for businesses the maps don't list
// well (software, agencies, consultancies, online services). One search through the
// admin's search key (profile-search.ts), e.g. "software company in Austin, TX",
// keeps each result whose site looks like a company's own website. Directories,
// review sites, social networks, job boards and news are skipped. Only the
// search result's title and address are kept; the site itself is read later by
// enrichment, which respects robots.txt.

import { domainFromUrl } from "./osm";
import type { WebSearch } from "./profile-search";
import type { Company } from "./types";

/** Sites that list or talk about companies rather than being one. */
const NOT_A_COMPANY = new RegExp(
  "(^|\\.)(" +
    [
      "linkedin\\.com",
      "facebook\\.com",
      "instagram\\.com",
      "twitter\\.com",
      "x\\.com",
      "youtube\\.com",
      "tiktok\\.com",
      "pinterest\\.com",
      "reddit\\.com",
      "quora\\.com",
      "medium\\.com",
      "wikipedia\\.org",
      "wikidata\\.org",
      "yelp\\.[a-z.]+",
      "tripadvisor\\.[a-z.]+",
      "yellowpages\\.[a-z.]+",
      "yell\\.com",
      "bbb\\.org",
      "angi\\.com",
      "angieslist\\.com",
      "thumbtack\\.com",
      "houzz\\.[a-z.]+",
      "nextdoor\\.com",
      "foursquare\\.com",
      "mapquest\\.com",
      "manta\\.com",
      "chamberofcommerce\\.com",
      "trustpilot\\.com",
      "glassdoor\\.[a-z.]+",
      "indeed\\.[a-z.]+",
      "ziprecruiter\\.com",
      "monster\\.com",
      "builtin[a-z]*\\.com",
      "wellfound\\.com",
      "angel\\.co",
      "crunchbase\\.com",
      "pitchbook\\.com",
      "zoominfo\\.com",
      "apollo\\.io",
      "rocketreach\\.co",
      "dnb\\.com",
      "bloomberg\\.com",
      "clutch\\.co",
      "goodfirms\\.co",
      "designrush\\.com",
      "upcity\\.com",
      "sortlist\\.[a-z.]+",
      "g2\\.com",
      "capterra\\.[a-z.]+",
      "getapp\\.com",
      "softwareadvice\\.com",
      "trustradius\\.com",
      "producthunt\\.com",
      "expertise\\.com",
      "upwork\\.com",
      "fiverr\\.com",
      "freelancer\\.com",
      "amazon\\.[a-z.]+",
      "ebay\\.[a-z.]+",
      "etsy\\.com",
      "google\\.[a-z.]+",
      "apple\\.com",
      "forbes\\.com",
      "inc\\.com",
      "techcrunch\\.com",
      "businessinsider\\.com",
      "nytimes\\.com",
      "bbc\\.co\\.uk",
      "theguardian\\.com",
      "github\\.com",
      "gitlab\\.com",
      "medium\\.com",
      "companieshouse\\.gov\\.uk",
      "find-and-update\\.company-information\\.service\\.gov\\.uk",
      "opencorporates\\.com",
      "sec\\.gov",
    ].join("|") +
    ")$",
  "i",
);

/** Result titles that read like a list or an article, not a company's own page. */
const LISTICLE =
  /^\s*(the\s+)?(\d+|top|best|list of|leading|a guide|how to|what is|why )\b|\b(top \d+|best \d+|companies in|firms in|agencies in|near me|reviews?)\b/i;

/** "Acme Software | Custom apps for retailers" -> "Acme Software". */
export function companyNameFromTitle(title: string, domain: string): string {
  const first = title.split(/\s+[|–—\-:·•]\s+/)[0]?.trim() ?? "";
  const cleaned = first
    .replace(/^(home|welcome to|homepage)\s*[|:-]?\s*/i, "")
    .trim();
  if (
    cleaned.length >= 2 &&
    cleaned.length <= 80 &&
    !/^(home|homepage|welcome)$/i.test(cleaned)
  )
    return cleaned;
  // Fall back to the domain: "acme-software.com" -> "Acme Software".
  const root = domain.split(".")[0] ?? domain;
  return root.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Companies found by one web search. Never throws: a failed search (no key,
 * refused key, rate limit) is reported by the caller's search function and
 * simply gives no companies here.
 */
export async function discoverCompaniesOnWeb(
  category: string,
  place: string,
  search: WebSearch,
  limit = 20,
): Promise<Company[]> {
  const query = `${category.trim()} in ${place.trim()}`;
  const results = await search(query);
  const seen = new Set<string>();
  const out: Company[] = [];
  for (const r of results) {
    const domain = domainFromUrl(r.url);
    if (!domain || NOT_A_COMPANY.test(domain) || seen.has(domain)) continue;
    if (LISTICLE.test(r.title)) continue;
    seen.add(domain);
    let website: string;
    try {
      website = new URL(r.url).origin + "/";
    } catch {
      continue;
    }
    out.push({
      name: companyNameFromTitle(r.title, domain),
      website,
      domain,
      phone: null,
      email: null,
      address: null,
      city: null,
      postcode: null,
      country: null,
      lat: null,
      lon: null,
      category: category.trim().toLowerCase().slice(0, 60) || null,
      source: { kind: "web", url: r.url },
    });
    if (out.length >= limit) break;
  }
  return out;
}

export const WEB_ATTRIBUTION =
  "Some businesses were found by web search; their details come from their own websites.";
