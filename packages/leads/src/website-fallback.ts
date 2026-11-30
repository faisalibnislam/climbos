// A company saved without a website (a register filing, a map listing with
// none, a CSV row) still often says where its site is. Before paying for a
// web search, climbOS looks in the places it already has, cheapest first:
//
//   1. an address on the company's own domain: the company's email, then its
//      contacts' work emails (never a free mailbox like gmail.com);
//   2. the OpenStreetMap listing's website tag (read again: tags get added);
//   3. the Directory: people at a company of the same name with its domain;
//   4. Wikidata's official website (P856) for the company's item or name;
//   5. only then one web search (enrich-company.ts), within the monthly cap.
//
// When nothing turns up, enrichment still runs what needs no website
// (registries, people already known) and marks the company "website not
// found" instead of failing.

import { DISPOSABLE_DOMAINS } from "./disposable-domains";
import { safeFetch, type FetchLike } from "./http";
import { WIKIDATA_SPARQL } from "./wikidata";

export type WebsiteSource = "company_email" | "contact_email" | "openstreetmap" | "directory" | "wikidata" | "web_search";

export type WebsiteCandidate = { website: string; domain: string; source: WebsiteSource; note: string };

/** Mailbox providers anyone can sign up to: their domain is never a company's website. */
const FREE_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.co.uk", "live.com", "live.co.uk", "msn.com", "yahoo.com", "yahoo.co.uk", "ymail.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "gmx.com", "gmx.de", "gmx.net", "web.de", "zoho.com", "zohomail.com",
  "yandex.com", "yandex.ru", "mail.ru", "mail.com", "fastmail.com", "hey.com", "tutanota.com", "tuta.io", "qq.com", "163.com", "126.com", "naver.com",
  "orange.fr", "wanadoo.fr", "free.fr", "laposte.net", "btinternet.com", "sky.com", "virginmedia.com", "comcast.net", "verizon.net", "att.net", "sbcglobal.net",
  "bellsouth.net", "cox.net", "charter.net", "earthlink.net", "shaw.ca", "rogers.com", "bigpond.com", "optusnet.com.au", "t-online.de", "libero.it", "seznam.cz",
]);

/** The domain of a business address, or null for a free or throwaway mailbox. */
export function companyDomainFromEmail(email: string | null | undefined): string | null {
  const m = /^[^@\s]+@([a-z0-9.-]+\.[a-z]{2,})$/i.exec(email?.trim() ?? "");
  if (!m) return null;
  const domain = m[1]!.toLowerCase().replace(/^www\./, "");
  if (FREE_MAIL_DOMAINS.has(domain) || /^(mail|email|webmail)\./.test(domain) || DISPOSABLE_DOMAINS.has(domain)) return null;
  return domain;
}

const site = (domain: string) => ({ website: `https://${domain}/`, domain });

/** The most common business domain among addresses (a company's people usually share one). */
export function domainFromEmails(emails: readonly (string | null | undefined)[]): string | null {
  const counts = new Map<string, number>();
  for (const e of emails) {
    const d = companyDomainFromEmail(e);
    if (d) counts.set(d, (counts.get(d) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
}

/** A website value as stored in a tag or a register: "acme.com", "http://www.acme.com/about" -> a site and its domain. */
export function websiteFromValue(raw: string | null | undefined): { website: string; domain: string } | null {
  const v = raw?.trim().split(/[;\s]/)[0];
  if (!v) return null;
  try {
    const u = new URL(/^https?:\/\//i.test(v) ? v : `https://${v}`);
    const domain = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) return null;
    return { website: `${u.protocol}//${u.hostname.toLowerCase()}/`, domain };
  } catch {
    return null;
  }
}

/** Social and directory sites are never a company's own website, even when a tag says so. */
const NOT_OWN_SITE = /(^|\.)(facebook|instagram|linkedin|twitter|x|tiktok|youtube|yelp|tripadvisor|google|wix|squarespace|godaddysites|business\.site|linktr)\.(com|ee|site)$/i;

/** The website tag of an OpenStreetMap element ("node/123"), read from the OSM API. */
export async function osmWebsite(osmId: string, opts: { fetch?: FetchLike } = {}): Promise<{ website: string; domain: string } | null> {
  const m = /^(node|way|relation)\/(\d{1,15})$/.exec(osmId);
  if (!m) return null;
  const res = await safeFetch(`https://api.openstreetmap.org/api/0.6/${m[1]}/${m[2]}.json`, { fetch: opts.fetch, trustedEndpoint: true, accept: "application/json", timeoutMs: 10_000, maxBytes: 500_000 });
  if (res.status !== 200) return null;
  try {
    const el = ((JSON.parse(res.body) as { elements?: { tags?: Record<string, string> }[] }).elements ?? [])[0];
    const t = el?.tags ?? {};
    const found = websiteFromValue(t.website ?? t["contact:website"] ?? t.url ?? null);
    return found && !NOT_OWN_SITE.test(found.domain) ? found : null;
  } catch {
    return null;
  }
}

const LEGAL_SUFFIX = /[,\s]+(inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|lp|llp|plc|gmbh|ag|sa|sas|bv|pty)\.?$/i;
const sparqlString = (s: string) => `"${s.replace(/["\\\n\r]/g, " ").trim()}"`;

/** The SPARQL for an official website (P856) by item id or by exact English label. */
export function wikidataWebsiteQuery(q: { qid?: string | null; name?: string | null }): string | null {
  if (q.qid && /^Q\d{1,12}$/.test(q.qid)) return `SELECT ?website WHERE { wd:${q.qid} wdt:P856 ?website . } LIMIT 3`;
  let name = q.name?.trim() ?? "";
  for (let i = 0; i < 2; i++) name = name.replace(LEGAL_SUFFIX, "").trim();
  if (name.length < 3) return null;
  // Exact label, an organisation of some kind (business, company, organisation), with a website. Several matches: ambiguous.
  return `SELECT DISTINCT ?item ?website WHERE {
  VALUES ?label { ${sparqlString(name)}@en ${sparqlString(q.name!.trim())}@en }
  ?item rdfs:label ?label ; wdt:P856 ?website ; wdt:P31/wdt:P279* wd:Q43229 .
} LIMIT 5`;
}

/** Wikidata's official website for a company: by its Wikidata id when known, else by its exact name when only one item matches. */
export async function wikidataWebsite(q: { qid?: string | null; name?: string | null }, opts: { fetch?: FetchLike } = {}): Promise<{ website: string; domain: string } | null> {
  const query = wikidataWebsiteQuery(q);
  if (!query) return null;
  const url = `${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(query)}`;
  const res = await safeFetch(url, { fetch: opts.fetch, trustedEndpoint: true, accept: "application/sparql-results+json", timeoutMs: 20_000, maxBytes: 1_000_000 });
  if (res.status !== 200) return null;
  try {
    const rows = (JSON.parse(res.body) as { results?: { bindings?: Record<string, { value: string }>[] } }).results?.bindings ?? [];
    const items = new Set(rows.map((r) => r.item?.value ?? "id"));
    const sites = [...new Set(rows.map((r) => websiteFromValue(r.website?.value)?.domain).filter(Boolean))];
    if (items.size !== 1 || sites.length !== 1) return null;
    return site(sites[0]!);
  } catch {
    return null;
  }
}

export type WebsiteFallbackInput = {
  name: string;
  email: string | null;
  contactEmails: readonly (string | null)[];
  source: { kind?: string; id?: string } | null;
  /** Registry ids already known (companies.facts.registry_ids). */
  wikidataId?: string | null;
};

export type WebsiteFallbackDeps = {
  fetch?: FetchLike;
  /** The Directory's most common domain for a company of this name, when the Directory is set up. */
  directoryDomain?: (name: string) => Promise<string | null>;
  /** Skip the network lookups (OSM, Wikidata); tests and offline runs. */
  offline?: boolean;
};

/**
 * Every place a company's website could come from without a web search, in
 * order. Lookups that fail are skipped; never throws.
 */
export async function websiteFromKnownPlaces(c: WebsiteFallbackInput, deps: WebsiteFallbackDeps = {}): Promise<WebsiteCandidate | null> {
  const own = companyDomainFromEmail(c.email);
  if (own) return { ...site(own), source: "company_email", note: `From the company's email address (@${own}).` };
  const people = domainFromEmails(c.contactEmails);
  if (people) return { ...site(people), source: "contact_email", note: `From its people's work email addresses (@${people}).` };
  const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn();
    } catch {
      return null;
    }
  };
  if (!deps.offline && c.source?.kind === "openstreetmap" && c.source.id) {
    const osm = await safe(() => osmWebsite(c.source!.id!, { fetch: deps.fetch }));
    if (osm) return { ...osm, source: "openstreetmap", note: `From its OpenStreetMap listing's website tag (${osm.domain}).` };
  }
  if (deps.directoryDomain) {
    const d = await safe(() => deps.directoryDomain!(c.name));
    const domain = d ? websiteFromValue(d)?.domain : null;
    if (domain && !NOT_OWN_SITE.test(domain) && companyDomainFromEmail(`x@${domain}`)) return { ...site(domain), source: "directory", note: `From the Directory (people at ${c.name} use ${domain}).` };
  }
  if (!deps.offline) {
    const wd = await safe(() => wikidataWebsite({ qid: c.wikidataId ?? null, name: c.name }, { fetch: deps.fetch }));
    if (wd && !NOT_OWN_SITE.test(wd.domain)) return { ...wd, source: "wikidata", note: `From Wikidata's official website (${wd.domain}).` };
  }
  return null;
}
