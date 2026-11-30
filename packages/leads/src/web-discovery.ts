// Web-search discovery: a third source for Find, for businesses the maps don't list
// well (software, agencies, consultancies, online services). One search through the
// admin's search key (profile-search.ts), e.g. "software company in Austin, TX",
// keeps each result whose site looks like a company's own website. Directories,
// review sites, social networks, job boards and news are skipped. Only the
// search result's title and address are kept; the site itself is read later by
// enrichment, which respects robots.txt.

import { domainMatchesName, nameSimilarity } from "./company-names";
import { domainFromUrl } from "./osm";
import type { WebSearch } from "./profile-search";
import type { Company } from "./types";
import { usStateCode } from "./us-states";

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

/** Words that make a page title part a page name, not a business name. */
const PAGE_WORDS = /^(home|homepage|home page|welcome|about|about us|contact|contact us|services|our services|official site|official website|website)$/i;
/** A part that reads like an SEO tagline: "Logistics Services in Dallas, TX and the Surrounding Areas". */
const TAGLINE = /\b(in|near|serving|across|throughout|for)\s+(the\s+)?[A-Z]?[a-z]+|\b(surrounding areas?|near me|best|top|leading|affordable|trusted|#1)\b/i;
/** Words common in business names, used to split a domain like "riverafreight" into "Rivera Freight". */
const NAME_WORDS = [
  "logistics", "freight", "trucking", "transport", "transportation", "express", "delivery", "shipping", "couriers", "courier", "moving", "movers",
  "services", "service", "solutions", "group", "partners", "consulting", "consultants", "agency", "studio", "studios", "labs", "media", "digital",
  "marketing", "design", "software", "systems", "tech", "technologies", "dental", "dentistry", "clinic", "health", "care", "law", "legal",
  "plumbing", "roofing", "electric", "electrical", "construction", "builders", "realty", "homes", "capital", "financial", "insurance", "accounting",
  "landscaping", "cleaning", "auto", "motors", "warehouse", "warehousing", "supply", "distribution", "global", "international",
  "worldwide", "forwarding", "forwarders", "forwarder", "cargo", "carriers", "lines", "company", "plus", "ww",
];
/** Words that describe a trade rather than name a business: a title part made only of these is a description. */
const GENERIC_WORDS = new Set([
  ...NAME_WORDS,
  "and", "of", "the", "a", "inc", "llc", "ltd", "co", "companies", "provider", "providers", "chain", "management", "full", "truckload",
  "3pl", "ltl", "ftl", "air", "ocean", "sea", "road", "rail", "local", "national", "professional", "commercial", "residential", "best",
]);
const UPPER_WORDS = new Set(["cpa", "hvac", "llc", "usa", "us", "uk", "it", "ai", "seo", "pr", "ltl", "3pl", "ww"]);

const titleCase = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (UPPER_WORDS.has(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");

const NAME_WORDS_LONGEST_FIRST = [...NAME_WORDS].sort((a, b) => b.length - a.length);

/** "acme-freight.com" -> "Acme Freight"; "riverafreight.com" -> "Rivera Freight"; "acmelogisticsgroup.com" -> "Acme Logistics Group". */
export function nameFromDomain(domain: string): string {
  const root = (domain.replace(/^www\./i, "").split(".")[0] ?? domain).toLowerCase();
  if (/[-_]/.test(root)) return titleCase(root.replace(/[-_]+/g, " "));
  // Peel known business words off the end, up to three times, keeping a head of at least 2 letters.
  const tail: string[] = [];
  let head = root;
  for (let i = 0; i < 3; i++) {
    const w = NAME_WORDS_LONGEST_FIRST.find((x) => head.endsWith(x) && head.length >= x.length + 2);
    if (!w) break;
    tail.unshift(w);
    head = head.slice(0, -w.length);
  }
  // A short head before known words is usually initials: "aitworldwide" -> "AIT Worldwide".
  const headWord = tail.length > 0 && head.length <= 3 ? head.toUpperCase() : head;
  return titleCase([headWord, ...tail].join(" "));
}

const PLACE_FILLER = new Set(["and", "the", "area", "areas", "metro", "greater", "city", "county", "usa", "us", "uk", "united", "states"]);

/** True when a title part is only a place: "Dallas, TX", "Dallas", "Texas". */
function onlyPlace(part: string, placeWords: ReadonlySet<string>): boolean {
  const words = part
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  return words.length > 0 && words.every((w) => placeWords.has(w) || PLACE_FILLER.has(w) || usStateCode(w) !== null);
}

const wordsOf = (part: string) =>
  part
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/** True when a title part only describes the trade: "Global Logistics, Freight, Cargo", "Dallas Freight Forwarder". */
function onlyDescription(part: string, placeWords: ReadonlySet<string>): boolean {
  const words = wordsOf(part);
  return words.length > 0 && words.every((w) => GENERIC_WORDS.has(w) || placeWords.has(w) || PLACE_FILLER.has(w));
}

/** "Averitt Dallas, TX" -> "Averitt": drops the place from the end of a name. */
function withoutTrailingPlace(name: string, placeWords: ReadonlySet<string>): string {
  const tokens = name.split(/\s+/);
  while (tokens.length > 1) {
    const w = tokens[tokens.length - 1]!.toLowerCase().replace(/[^a-z0-9]/g, "");
    // A two-letter state code counts only after a comma ("Dallas, TX"), so "Acme Co" keeps its "Co".
    const isState = w.length === 2 ? tokens[tokens.length - 2]!.endsWith(",") && usStateCode(w) !== null : usStateCode(w) !== null;
    if (!w || placeWords.has(w) || isState) tokens.pop();
    else break;
  }
  return tokens.join(" ").replace(/[\s,–—-]+$/, "");
}

/**
 * The business's name from a search result: the title part that best looks
 * like a name (spelled by the domain, short, not the place, not a tagline),
 * else a name built from the domain.
 * "Dallas, TX | Rivera Freight" -> "Rivera Freight"; "Logistics Services in Dallas, TX" (riverafreight.com) -> "Rivera Freight".
 */
export function companyNameFromTitle(title: string, domain: string, context: { place?: string } = {}): string {
  const placeWords = new Set(
    (context.place ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1),
  );
  const parts = title
    .split(/\s+[|–—\-:·•]\s+|\s*[|–—·•]\s*/)
    .map((p) => p.replace(/^(home|welcome to|homepage)\s*[|:-]?\s*/i, "").trim())
    .filter(Boolean);
  let best: { name: string; score: number } | null = null;
  parts.forEach((p, i) => {
    if (p.length < 2 || p.length > 80 || PAGE_WORDS.test(p) || onlyPlace(p, placeWords)) return;
    const byDomain = domainMatchesName(domain, p);
    if (byDomain < 0.5 && onlyDescription(p, placeWords)) return;
    const words = p.split(/\s+/).length;
    let score = 2 - i * 0.25;
    score += byDomain * 4;
    if (TAGLINE.test(p)) score -= 3;
    if (words > 6) score -= 2;
    if (p.length > 45) score -= 1;
    if (p.split(/[^A-Za-z0-9]+/).some((w) => placeWords.has(w.toLowerCase()))) score -= 1;
    const name = withoutTrailingPlace(p, placeWords);
    if (!best || score > best.score) best = { name, score };
  });
  const chosen = best as { name: string; score: number } | null;
  return chosen && chosen.score > 0.5 ? chosen.name : nameFromDomain(domain);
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
      name: companyNameFromTitle(r.title, domain, { place }),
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

export type FoundWebsite = { website: string; domain: string; url: string; confidence: number };

const LEGAL_SUFFIX = /[,\s]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|lp|l\.p|llp|plc|pbc)\.?$/i;

/**
 * A company's own website by one web search, for a company saved without one
 * (an SEC Form D filer, a map listing with no website). Keeps the first result
 * whose domain spells the name, or whose title is the name; directories,
 * social networks and news are skipped. Null when nothing fits.
 */
export async function findCompanyWebsite(
  company: { name: string; city?: string | null; region?: string | null },
  search: WebSearch,
): Promise<FoundWebsite | null> {
  let core = company.name.trim();
  for (let i = 0; i < 2; i++) core = core.replace(LEGAL_SUFFIX, "").trim();
  if (core.length < 2) return null;
  const query = [`"${core}"`, company.city?.trim(), company.region?.trim()].filter(Boolean).join(" ");
  const results = await search(query);
  for (const r of results.slice(0, 8)) {
    const domain = domainFromUrl(r.url);
    if (!domain || NOT_A_COMPANY.test(domain) || LISTICLE.test(r.title)) continue;
    const byDomain = domainMatchesName(domain, company.name);
    const byTitle = nameSimilarity(companyNameFromTitle(r.title, domain), company.name);
    if (byDomain < 0.5 && byTitle < 0.85) continue;
    let website: string;
    try {
      website = new URL(r.url).origin + "/";
    } catch {
      continue;
    }
    return { website, domain, url: r.url, confidence: byDomain === 1 ? 0.85 : byDomain >= 0.5 && byTitle >= 0.85 ? 0.8 : 0.6 };
  }
  return null;
}
