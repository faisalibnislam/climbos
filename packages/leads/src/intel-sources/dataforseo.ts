// DataForSEO: traffic, keyword and backlink estimates for a company's domain, for
// the company page's Digital presence tab (docs/intelligence-plan.md, step 5).
// Always labelled estimated: these are DataForSEO's models of Google results,
// never the company's own figures. Off until the admin sets the "dataforseo"
// key (login:password, the same slot web search uses); the worker stops at the
// monthly spend cap (platform setting dataforseo_monthly_cap_usd).
//
// Checked 2026-12-01 against https://docs.dataforseo.com/v3/ and
// https://dataforseo.com/pricing:
//   - HTTP Basic auth; POST a JSON array with one task; HTTP is almost always 200
//     and the outcome is status_code (20000 OK) at the top and per task. Each
//     answer reports its own "cost" in dollars, which is what we count.
//   - Errors we stop on: 40100 unauthorised, 40200/40210 out of funds, 40202
//     rate limit, 40203 daily cost limit, 40209 too many at once; 40204 (an API
//     subscription not active) only skips that part.
//   - Limits: 10,000 calls a minute, 30 at once. Pay as you go, $50 minimum
//     top-up, funds don't expire.
//   - Labs bulk_traffic_estimation/live: metrics.organic/paid .etv and .count
//     per target (Labs rate about $0.012 a task + $0.00012 an item).
//     Labs ranked_keywords/live: items[].keyword_data.keyword, keyword_info
//     .search_volume, ranked_serp_element.serp_item.rank_group/.url/.etv
//     ($0.012 a task + $0.00012 an item). Backlinks summary/live: rank,
//     backlinks, referring_domains ($0.024 a task; pay as you go since
//     2026-07-01, no monthly commitment).
//   - Terms (legal FAQ): data may be shown to our own users inside the product;
//     reselling raw data needs an agreement; no attribution required. We show
//     "Estimated by DataForSEO" anyway.

import { SourceError, sourceClient, type SourceAdapterInfo, type SourceClient, type SourceClientDeps } from "./adapter";

export const DATAFORSEO: SourceAdapterInfo = {
  id: "dataforseo_labs",
  name: "DataForSEO",
  homepage: "https://dataforseo.com",
  auth: { kind: "key", provider: "dataforseo" },
  rateLimit: { requests: 5, perMs: 1_000, published: "10,000 calls a minute and 30 at once." },
  retry: { attempts: 3, baseMs: 2_000, maxWaitMs: 30_000 },
  cost: "Pay as you go ($50 minimum top-up). About $0.05 a company: traffic and keywords $0.012 a call plus $0.00012 an item, backlinks $0.024 a call.",
  terms: "Shown to the team inside climbOS only; raw data isn't resold. No attribution required; labelled estimated.",
  attribution: "Estimated by DataForSEO",
  checked: "2026-12-01",
};

export const DATAFORSEO_API = "https://api.dataforseo.com/v3";
/** What one company's three calls may cost at most, reserved against the cap before calling. */
export const DATAFORSEO_COMPANY_RESERVE_USD = 0.06;
export const TOP_KEYWORDS = 10;

export type DigitalMetric = "organic_traffic" | "paid_traffic" | "organic_keywords" | "paid_keywords" | "backlinks" | "referring_domains" | "domain_rank" | "top_keywords";
export type DigitalEstimate = { metric: DigitalMetric; value: number | null; detail: Record<string, unknown> };
export type TopKeyword = { keyword: string; volume: number | null; position: number | null; url: string | null };

type Envelope<T> = { status_code?: number; status_message?: string; cost?: number; tasks?: { status_code?: number; status_message?: string; cost?: number; result?: T[] | null }[] };

const STOP = new Set([40100, 40200, 40210, 40202, 40203, 40209]);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The domain DataForSEO wants: no scheme, no www, no path. */
export function targetDomain(domainOrUrl: string): string | null {
  const host = domainOrUrl.trim().toLowerCase().replace(/^https?:\/\//, "").split(/[/?#]/)[0]!.replace(/^www\./, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

export function dataForSeoClient(deps: SourceClientDeps = {}): SourceClient {
  return sourceClient(DATAFORSEO, deps);
}

/** Calls one live endpoint; returns the task's first result and what it cost. Null result when the task found nothing or the API isn't on for this account. */
async function call<T>(client: SourceClient, auth: string, path: string, task: Record<string, unknown>): Promise<{ result: T | null; cost: number }> {
  const { body } = await client.json<Envelope<T>>({
    url: `${DATAFORSEO_API}${path}`,
    method: "POST",
    body: JSON.stringify([task]),
    contentType: "application/json",
    headers: { Authorization: `Basic ${auth}` },
  });
  const top = body?.status_code ?? 0;
  if (top !== 20000) {
    throw new SourceError(`DataForSEO answered ${top}${body?.status_message ? ` (${body.status_message.slice(0, 80)})` : ""}.`, null, STOP.has(top));
  }
  const t = body?.tasks?.[0];
  const cost = num(body?.cost) ?? num(t?.cost) ?? 0;
  const code = t?.status_code ?? 0;
  if (code === 40204 || code === 40102) return { result: null, cost }; // not on this account, or no results
  if (code !== 20000) throw new SourceError(`DataForSEO answered ${code}${t?.status_message ? ` (${t.status_message.slice(0, 80)})` : ""}.`, null, STOP.has(code));
  return { result: t?.result?.[0] ?? null, cost };
}

type TrafficResult = { items?: { target?: string; metrics?: { organic?: { etv?: number; count?: number } | null; paid?: { etv?: number; count?: number } | null } }[] | null };
type RankedResult = {
  total_count?: number;
  items?: { keyword_data?: { keyword?: string; keyword_info?: { search_volume?: number | null } | null } | null; ranked_serp_element?: { serp_item?: { rank_group?: number | null; url?: string | null; etv?: number | null } | null } | null }[] | null;
};
type BacklinksResult = { rank?: number; backlinks?: number; referring_domains?: number; referring_main_domains?: number; first_seen?: string | null };

/**
 * One company's estimates: monthly organic and paid traffic (estimated visits) and
 * keyword counts, the top keywords it ranks for, backlinks and referring domains,
 * and DataForSEO's 0-100 domain rank. `costUsd` is what DataForSEO reported.
 */
export async function dataForSeoEstimates(
  domainOrUrl: string,
  opts: { login: string; password: string; client: SourceClient; locationCode?: number; languageCode?: string },
): Promise<{ domain: string; estimates: DigitalEstimate[]; costUsd: number }> {
  const domain = targetDomain(domainOrUrl);
  if (!domain) throw new SourceError("Not a domain DataForSEO can look up.");
  const auth = Buffer.from(`${opts.login}:${opts.password}`).toString("base64");
  const place = { ...(opts.locationCode ? { location_code: opts.locationCode } : {}), ...(opts.languageCode ? { language_code: opts.languageCode } : {}) };
  const estimates: DigitalEstimate[] = [];
  let costUsd = 0;

  const traffic = await call<TrafficResult>(opts.client, auth, "/dataforseo_labs/google/bulk_traffic_estimation/live", { targets: [domain], item_types: ["organic", "paid"], ...place });
  costUsd += traffic.cost;
  const m = traffic.result?.items?.find((i) => (i.target ?? domain) === domain)?.metrics;
  if (m) {
    estimates.push({ metric: "organic_traffic", value: num(m.organic?.etv), detail: {} });
    estimates.push({ metric: "organic_keywords", value: num(m.organic?.count), detail: {} });
    estimates.push({ metric: "paid_traffic", value: num(m.paid?.etv), detail: {} });
    estimates.push({ metric: "paid_keywords", value: num(m.paid?.count), detail: {} });
  }

  const ranked = await call<RankedResult>(opts.client, auth, "/dataforseo_labs/google/ranked_keywords/live", {
    target: domain,
    limit: TOP_KEYWORDS,
    order_by: ["keyword_data.keyword_info.search_volume,desc"],
    ...place,
  });
  costUsd += ranked.cost;
  const top: TopKeyword[] = (ranked.result?.items ?? [])
    .map((i) => ({
      keyword: (i.keyword_data?.keyword ?? "").slice(0, 120),
      volume: num(i.keyword_data?.keyword_info?.search_volume),
      position: num(i.ranked_serp_element?.serp_item?.rank_group),
      url: typeof i.ranked_serp_element?.serp_item?.url === "string" && /^https?:\/\//.test(i.ranked_serp_element.serp_item.url) ? i.ranked_serp_element.serp_item.url.slice(0, 500) : null,
    }))
    .filter((k) => k.keyword)
    .slice(0, TOP_KEYWORDS);
  if (ranked.result) estimates.push({ metric: "top_keywords", value: null, detail: { keywords: top, total: num(ranked.result.total_count) } });

  const links = await call<BacklinksResult>(opts.client, auth, "/backlinks/summary/live", { target: domain, rank_scale: "one_hundred", include_subdomains: true });
  costUsd += links.cost;
  if (links.result) {
    estimates.push({ metric: "backlinks", value: num(links.result.backlinks), detail: {} });
    estimates.push({ metric: "referring_domains", value: num(links.result.referring_domains), detail: { main_domains: num(links.result.referring_main_domains) } });
    estimates.push({ metric: "domain_rank", value: num(links.result.rank), detail: { scale: "0-100" } });
  }
  return { domain, estimates, costUsd: Math.round(costUsd * 10_000) / 10_000 };
}

/** Whether another company fits under the monthly cap (dollars), reserving the most it could cost. */
export const dataForSeoFits = (spentUsd: number, capUsd: number, reserve = DATAFORSEO_COMPANY_RESERVE_USD) => capUsd > 0 && spentUsd + reserve <= capUsd;
