// Company facts from Wikidata (CC0), matched by the company's official
// website (P856): employees (P1128, the latest reading), inception (P571),
// industry (P452), headquarters (P159) and country (P17).
//
// The public SPARQL endpoint asks for a descriptive User-Agent and a gentle
// rate: requests from this process are at least a second apart.

import { nameSimilarity } from "./company-names";
import { safeFetch, type FetchLike } from "./http";
import { employeeRange, type CompanyFacts, type SourceResult } from "./facts";

export const WIKIDATA_SPARQL = "https://query.wikidata.org/sparql";

let lastRequest = 0;
let queue: Promise<void> = Promise.resolve();

/** Waits until at least `gapMs` has passed since this process's last Wikidata request. */
function politeTurn(gapMs: number): Promise<void> {
  const turn = queue.then(async () => {
    const wait = lastRequest + gapMs - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequest = Date.now();
  });
  queue = turn.catch(() => undefined);
  return turn;
}

/** The official-website URLs to look for: http(s), with and without www and a trailing slash. */
export function websiteVariants(domain: string): string[] {
  const host = domain.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) return [];
  const out: string[] = [];
  for (const scheme of ["https", "http"]) for (const h of [host, `www.${host}`]) for (const tail of ["", "/"]) out.push(`${scheme}://${h}${tail}`);
  return out;
}

export function wikidataQuery(domain: string): string | null {
  const urls = websiteVariants(domain);
  if (!urls.length) return null;
  return `SELECT ?item ?itemLabel ?employees ?asOf ?inception ?industryLabel ?hqLabel ?countryLabel WHERE {
  VALUES ?website { ${urls.map((u) => `<${u}>`).join(" ")} }
  ?item wdt:P856 ?website .
  OPTIONAL { ?item p:P1128 ?st . ?st ps:P1128 ?employees . OPTIONAL { ?st pq:P585 ?asOf } }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P452 ?industry }
  OPTIONAL { ?item wdt:P159 ?hq }
  OPTIONAL { ?item wdt:P17 ?country }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en". }
} LIMIT 200`;
}

type Binding = Record<string, { type: string; value: string } | undefined>;

/** A label Wikidata had no English text for comes back as its id ("Q123"): not useful. */
const label = (v: string | undefined) => (v && !/^Q\d+$/.test(v) ? v.trim().slice(0, 120) : null);

/**
 * Reads SPARQL JSON results into facts. With several items for one website,
 * the one whose name is closest to the company's wins.
 */
export function parseWikidata(body: unknown, companyName: string | null, at: string): SourceResult | null {
  const bindings = ((body as { results?: { bindings?: Binding[] } })?.results?.bindings ?? []).filter((b) => b.item?.value);
  if (!bindings.length) return null;
  const items = new Map<string, Binding[]>();
  for (const b of bindings) items.set(b.item!.value, [...(items.get(b.item!.value) ?? []), b]);
  const pick = [...items.entries()]
    .map(([item, rows]) => ({ item, rows, name: rows[0]!.itemLabel?.value ?? "", sim: companyName ? nameSimilarity(companyName, rows[0]!.itemLabel?.value ?? "") : 0 }))
    .sort((a, b) => b.sim - a.sim)[0]!;
  const qid = pick.item.split("/").pop()!;
  const url = `https://www.wikidata.org/wiki/${qid}`;
  const confidence = companyName && pick.sim < 0.5 ? 0.6 : 0.85;
  const src = { source: "wikidata" as const, at, url, confidence };
  const facts: CompanyFacts = { registry_ids: { value: { wikidata: qid }, at } };

  // Employees: the latest dated reading, else the largest undated one.
  const readings = pick.rows
    .map((r) => ({ n: Number(r.employees?.value), asOf: r.asOf?.value ?? null }))
    .filter((r) => Number.isFinite(r.n) && r.n > 0)
    .sort((a, b) => (b.asOf ?? "").localeCompare(a.asOf ?? "") || b.n - a.n);
  if (readings[0]) {
    const range = employeeRange(readings[0].n);
    facts.employees = { ...src, value: range.label, count: Math.round(readings[0].n), min: range.min, max: range.max, as_of: readings[0].asOf?.slice(0, 10) ?? null };
  }
  const founded = pick.rows
    .map((r) => r.inception?.value)
    .filter((v): v is string => !!v && /^-?\d{4}/.test(v))
    .sort()[0];
  if (founded) {
    const year = Number(founded.slice(0, 4));
    if (year > 1000 && year <= new Date(at).getUTCFullYear()) facts.founded = { ...src, value: founded.slice(0, 10), year };
  }
  const industries = [...new Set(pick.rows.map((r) => label(r.industryLabel?.value)).filter((v): v is string => !!v))].slice(0, 3);
  if (industries.length) facts.industry = { ...src, value: industries.join(", ") };
  const hq = pick.rows.map((r) => label(r.hqLabel?.value)).find(Boolean);
  const country = pick.rows.map((r) => label(r.countryLabel?.value)).find(Boolean);
  if (hq) facts.hq = { ...src, value: country && !hq.includes(country) ? `${hq}, ${country}` : hq };
  if (country) facts.country = { ...src, value: country };
  return { facts, id: qid, confidence };
}

export async function wikidataLookup(
  company: { name: string | null; domain: string | null },
  opts: { fetch?: FetchLike; at: string; gapMs?: number },
): Promise<SourceResult | null> {
  const query = company.domain ? wikidataQuery(company.domain) : null;
  if (!query) return null;
  await politeTurn(opts.gapMs ?? 1000);
  const res = await safeFetch(`${WIKIDATA_SPARQL}?format=json&query=${encodeURIComponent(query)}`, {
    fetch: opts.fetch,
    trustedEndpoint: true,
    timeoutMs: 20_000,
    maxBytes: 2_000_000,
    accept: "application/sparql-results+json",
  });
  if (res.status === 429) throw new Error("Wikidata asked us to slow down.");
  if (res.status !== 200) throw new Error(`Wikidata answered ${res.status}.`);
  let body: unknown;
  try {
    body = JSON.parse(res.body);
  } catch {
    throw new Error("Wikidata's answer couldn't be read.");
  }
  return parseWikidata(body, company.name, opts.at);
}
