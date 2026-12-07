// Visitor reveal (owner decision 2026-12-07, docs/site-intent.md "Companies visiting your site"):
// the company behind a consenting visitor's network, never the person.
//
// Why here and not on the Mac: only the relay ever sees a visitor's IP address (the request comes
// to sync.climbos.app). Resolving it on the Mac would mean the relay keeping the address until the
// Mac pulls (up to 30 days) and sending it on. Resolving it here, while the request is in flight,
// means the address is used for one lookup and then dropped: it is never written to storage, never
// logged and never sent anywhere but the chosen provider. What is kept:
//
// - On the event: the company's domain, name and kind (business, education, government, banking).
// - In the site's cache: a salted SHA-256 of the address's range (/24 for IPv4, /48 for IPv6) with
//   the answer, so a range is paid for once a month at most. The salt is random per site and never
//   leaves the Durable Object, so the hashes can't be matched against a list of ranges elsewhere.
//
// Only for visitors who accepted tracking (the script sends a visitor id only after consent), only
// for sites whose workspace turned reveal on (the Mac's registration says so), and only when the
// relay has a provider key (a Worker secret, never in the script or on the Mac).
//
// Free first (owner, 2026-12-07; G1 "paid finders on demand only, one team monthly cap"):
// 1. Cloudflare's own AS organisation (free, on every request) drops plain ISPs, carriers, hosts and
//    VPNs before any lookup.
// 2. Up to `revealDailyMax` lookups a site a day (default 500) are the provider's free allowance
//    (ipapi.is: 1,000 a day free with a key).
// 3. Past that, a lookup is paid and happens only when an Owner or Admin turned on "Pay for more
//    lookups" for the site (the registration's `revealPaid`). Each paid lookup first reserves its
//    price (REVEAL_PAID_USD) from the team's monthly cap in the team's budget ledger (budget.ts,
//    provider `ip_reveal`, the same ledger the Macs' paid finders use) and settles or releases it
//    after. No reservation, no lookup.
//
// Not companies, so never kept: ISPs and mobile carriers (home and phone connections), VPNs, proxies,
// Tor, hosting and cloud providers, crawlers and private addresses. Checked three times: Cloudflare's
// own AS organisation before paying for a lookup, the provider's flags and type, and a list of
// network words in the name and domain.

import type { SqlLike } from "./site";

export type CompanyKind = "business" | "education" | "government" | "banking";
export type RevealCompany = { domain: string; name: string; kind: CompanyKind };

/** A provider's answer reduced to what the filter needs. */
export type ProviderAnswer = {
  company: { name: string | null; domain: string | null; type: string | null } | null;
  /** The network's (AS) type and organisation, when the provider gives them. */
  networkType: string | null;
  networkOrg: string | null;
  vpn: boolean;
  proxy: boolean;
  tor: boolean;
  hosting: boolean;
  mobile: boolean;
  crawler: boolean;
  bogon: boolean;
};

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** One IP-to-company provider. `lookup` gets the address and nothing else about the visitor. */
export interface RevealProvider {
  readonly id: string;
  lookup(ip: string, fetcher: Fetcher, signal?: AbortSignal): Promise<ProviderAnswer>;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const truthy = (v: unknown): boolean => Boolean(v);

/**
 * ipapi.is (default): free with an API key for 1,000 requests a day, the full answer on every plan
 * (company name, domain and type; VPN, proxy, Tor, datacenter, mobile and crawler flags). Paid plans
 * from $20/month for 20,000 a day, or one-time credits (30,000 per dollar). Prices read from
 * ipapi.is/pricing.html on 2026-12-07. Key in the Authorization header, so it stays out of URLs.
 */
export const ipapiIs = (key: string): RevealProvider => ({
  id: "ipapi_is",
  async lookup(ip, fetcher, signal) {
    const res = await fetcher(`https://api.ipapi.is/?q=${encodeURIComponent(ip)}`, { headers: { authorization: `Bearer ${key}`, accept: "application/json" }, signal });
    if (!res.ok) throw new ProviderError(res.status);
    const j = (await res.json()) as Record<string, unknown>;
    const c = (j.company ?? null) as Record<string, unknown> | null;
    const asn = (j.asn ?? null) as Record<string, unknown> | null;
    return {
      company: c ? { name: str(c.name), domain: str(c.domain), type: str(c.type) } : null,
      networkType: str(asn?.type),
      networkOrg: str(asn?.org),
      vpn: truthy(j.is_vpn),
      proxy: truthy(j.is_proxy),
      tor: truthy(j.is_tor),
      hosting: truthy(j.is_datacenter),
      mobile: truthy(j.is_mobile),
      crawler: truthy(j.is_crawler),
      bogon: truthy(j.is_bogon),
    };
  },
});

/**
 * Ipregistry: 20,000 free lookups once at sign-up, then $29/month for 100,000 (or one-time packs,
 * 100,000 for $50); company data on every plan. Prices read from ipregistry.co/pricing on
 * 2026-12-07. Key in the Authorization header ("ApiKey <key>").
 */
export const ipregistry = (key: string): RevealProvider => ({
  id: "ipregistry",
  async lookup(ip, fetcher, signal) {
    const res = await fetcher(`https://api.ipregistry.co/${encodeURIComponent(ip)}?fields=company,connection,carrier,security`, { headers: { authorization: `ApiKey ${key}`, accept: "application/json" }, signal });
    if (!res.ok) throw new ProviderError(res.status);
    const j = (await res.json()) as Record<string, unknown>;
    const c = (j.company ?? null) as Record<string, unknown> | null;
    const conn = (j.connection ?? null) as Record<string, unknown> | null;
    const carrier = (j.carrier ?? null) as Record<string, unknown> | null;
    const sec = (j.security ?? {}) as Record<string, unknown>;
    return {
      company: c ? { name: str(c.name), domain: str(c.domain), type: str(c.type) } : null,
      networkType: str(conn?.type),
      networkOrg: str(conn?.organization),
      vpn: truthy(sec.is_vpn),
      proxy: truthy(sec.is_proxy) || truthy(sec.is_relay) || truthy(sec.is_residential_proxy) || truthy(sec.is_anonymous),
      tor: truthy(sec.is_tor) || truthy(sec.is_tor_exit),
      hosting: truthy(sec.is_cloud_provider),
      mobile: Boolean(str(carrier?.name)),
      crawler: false,
      bogon: truthy(sec.is_bogon),
    };
  },
});

export class ProviderError extends Error {
  constructor(readonly status: number) {
    // The status only: never the address or the key.
    super(`provider answered ${status}`);
  }
}

export const PROVIDERS = { ipapi_is: ipapiIs, ipregistry } as const;

/**
 * What one paid lookup costs, in dollars, for the team ledger: REVEAL_PAID_USD when set, else the
 * provider's list price (ipapi.is one-time credits, 30,000 per dollar; Ipregistry packs, 100,000
 * for $50). Prices read on 2026-12-07.
 */
export function paidLookupUsd(env: { REVEAL_PAID_USD?: string }, providerId: string | null): number {
  const set = Number(env.REVEAL_PAID_USD);
  if (env.REVEAL_PAID_USD && Number.isFinite(set) && set > 0 && set <= 1) return set;
  return providerId === "ipregistry" ? 0.0005 : 0.0001;
}
export type ProviderId = keyof typeof PROVIDERS;

/** The provider the Worker's secrets name (REVEAL_PROVIDER, default ipapi_is; REVEAL_API_KEY), or null without a key. */
export function providerFromEnv(env: { REVEAL_PROVIDER?: string; REVEAL_API_KEY?: string }): RevealProvider | null {
  const key = env.REVEAL_API_KEY?.trim();
  if (!key) return null;
  const id = (env.REVEAL_PROVIDER?.trim() || "ipapi_is") as ProviderId;
  const make = PROVIDERS[id];
  return make ? make(key) : null;
}

// ---------------------------------------------------------------- addresses

const V4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function v4Parts(ip: string): number[] | null {
  const m = V4.exec(ip);
  if (!m) return null;
  const p = m.slice(1).map(Number);
  return p.every((n) => n <= 255) ? p : null;
}

/** Private, shared, loopback, link-local, multicast and documentation ranges: never looked up. */
function v4Private(parts: number[]): boolean {
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
}

/** The eight 16-bit groups of an IPv6 address, or null. */
function v6Groups(ip: string): number[] | null {
  if (!/^[0-9a-f:]+$/i.test(ip) || ip.split("::").length > 2) return null;
  const [head, tail] = ip.includes("::") ? ip.split("::") : [ip, null];
  const h = head ? head.split(":") : [];
  const t = tail === null ? [] : tail ? tail.split(":") : [];
  const fill = tail === null ? 0 : 8 - h.length - t.length;
  if (fill < 0 || (tail === null && h.length !== 8)) return null;
  const all = [...h, ...Array(fill).fill("0"), ...t];
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

/**
 * The range an address is cached under: its /24 (IPv4) or /48 (IPv6). A company's office network
 * sits in one such block; a home connection's block belongs to its ISP and is filtered anyway.
 * Null for anything that isn't a public address.
 */
export function ipRange(ip: string | null | undefined): string | null {
  if (!ip) return null;
  const v4 = v4Parts(ip.trim());
  if (v4) return v4Private(v4) ? null : `${v4[0]}.${v4[1]}.${v4[2]}.0/24`;
  const g = v6Groups(ip.trim().toLowerCase());
  if (!g) return null;
  // Public unicast is 2000::/3; everything else (loopback, link-local, unique local, multicast, mapped) is skipped.
  if (g[0]! < 0x2000 || g[0]! > 0x3fff || g[0] === 0x2001 && g[1] === 0x0db8) return null;
  return `${g.slice(0, 3).map((x) => x.toString(16)).join(":")}::/48`;
}

// ---------------------------------------------------------------- what isn't a company

// Words that mark a network operator, not a company whose staff browse from it. Matched as whole
// words in the name, and in the domain without its last label (so "acme.net" or "acme.cloud" pass).
// The lists lean towards dropping: a company missed costs one row; an ISP shown as a company is wrong.
const NETWORK_WORDS = [
  "isp", "telecom", "telecommunications", "telekom", "telecomunicacoes", "telefonica", "telco", "broadband", "cable", "cablevision", "fiber", "fibre",
  "wireless", "mobile", "cellular", "lte", "5g", "4g", "gsm", "dsl", "adsl", "internet", "communications", "comunicaciones",
  "hosting", "host", "hosted", "datacenter", "datacentre", "data center", "data centre", "colocation", "colo", "cloud", "server", "servers", "vps", "cdn",
  "vpn", "proxy", "tor", "anonymous", "residential", "satellite", "starlink",
];
const NETWORK_RE = new RegExp(`(^|[^a-z0-9])(${NETWORK_WORDS.join("|")})([^a-z0-9]|$)`, "i");

// Operators whose names don't say what they are: big ISPs, carriers, clouds and VPNs.
const NETWORK_NAMES = [
  "comcast", "xfinity", "verizon", "at&t", "att", "t-mobile", "tmobile", "sprint", "charter", "spectrum", "cox", "centurylink", "lumen", "frontier",
  "windstream", "altice", "optimum", "mediacom", "suddenlink", "rogers", "bell canada", "telus", "shaw", "videotron", "vodafone", "orange", "o2", "ee limited",
  "british telecommunications", "bt", "sky", "virgin media", "talktalk", "deutsche telekom", "telia", "telenor", "swisscom", "kpn", "ziggo", "proximus",
  "free sas", "sfr", "bouygues", "iliad", "movistar", "claro", "jio", "reliance jio", "airtel", "bharti", "bsnl", "singtel", "starhub",
  "optus", "telstra", "tpg", "ntt", "kddi", "softbank", "china telecom", "china unicom", "china mobile", "chunghwa", "pldt", "etisalat",
  "stc", "mtn", "safaricom", "amazon", "amazon.com", "aws", "amazon web services", "google cloud", "google fiber", "microsoft azure", "azure",
  "digitalocean", "linode", "akamai", "ovh", "hetzner", "vultr", "cloudflare", "fastly", "oracle cloud", "alibaba cloud", "aliyun", "tencent cloud", "leaseweb",
  "contabo", "scaleway", "ionos", "godaddy", "hostinger", "choopa", "m247", "datacamp", "nordvpn", "expressvpn", "surfshark", "private internet access",
  "protonvpn", "proton ag", "mullvad", "cyberghost", "zscaler", "netskope", "icloud private relay", "apple private relay",
];
const NETWORK_DOMAINS = [
  "comcast.net", "comcast.com", "verizon.com", "verizon.net", "att.com", "att.net", "t-mobile.com", "charter.com", "spectrum.com", "cox.com", "cox.net",
  "centurylink.com", "lumen.com", "frontier.com", "rogers.com", "bell.ca", "telus.com", "shaw.ca", "vodafone.com", "orange.com", "bt.com", "sky.com",
  "virginmedia.com", "telekom.de", "telia.com", "telenor.com", "swisscom.ch", "kpn.com", "jio.com", "airtel.in", "singtel.com", "telstra.com",
  "ntt.com", "softbank.jp", "amazon.com", "amazonaws.com", "aws.amazon.com", "googleusercontent.com", "azure.com",
  "digitalocean.com", "linode.com", "akamai.com", "ovh.com", "ovh.net", "hetzner.com", "hetzner.de", "vultr.com", "cloudflare.com", "fastly.com",
  "aliyun.com", "leaseweb.com", "contabo.com", "scaleway.com", "ionos.com", "godaddy.com", "hostinger.com",
  "nordvpn.com", "expressvpn.com", "surfshark.com", "privateinternetaccess.com", "proton.me", "protonvpn.com", "mullvad.net", "zscaler.com",
];

const normName = (s: string) => s.toLowerCase().replace(/[.,]/g, " ").replace(/\s+/g, " ").trim();

/** Whether a name or domain belongs to a network operator (ISP, carrier, host, cloud, VPN), not a company. */
export function looksLikeNetwork(name: string | null | undefined, domain?: string | null): boolean {
  const d = domain?.toLowerCase().replace(/^www\./, "") ?? "";
  if (d && NETWORK_DOMAINS.some((x) => d === x || d.endsWith(`.${x}`))) return true;
  if (d && NETWORK_RE.test(d.split(".").slice(0, -1).join(" ").replace(/-/g, " "))) return true;
  if (!name) return false;
  const n = normName(name);
  if (NETWORK_RE.test(n)) return true;
  return NETWORK_NAMES.some((x) => n === x || n.startsWith(`${x} `) || n.endsWith(` ${x}`) || n.includes(` ${x} `));
}

/**
 * Cloudflare's AS organisation for the request (free, before any paid lookup): when it is plainly a
 * network operator the lookup is skipped. A company with its own AS (a large firm) passes.
 */
export function skipBeforeLookup(asOrganization: string | null | undefined): boolean {
  return Boolean(asOrganization) && looksLikeNetwork(asOrganization);
}

const DOMAIN = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const KINDS: readonly CompanyKind[] = ["business", "education", "government", "banking"];

export type Classified = { company: RevealCompany } | { skip: "vpn" | "proxy" | "tor" | "hosting" | "mobile" | "crawler" | "bogon" | "isp" | "no_company" | "network_name" };

/** The company in a provider's answer, or why there isn't one. */
export function classify(a: ProviderAnswer): Classified {
  if (a.bogon) return { skip: "bogon" };
  if (a.crawler) return { skip: "crawler" };
  if (a.tor) return { skip: "tor" };
  if (a.vpn) return { skip: "vpn" };
  if (a.proxy) return { skip: "proxy" };
  if (a.hosting) return { skip: "hosting" };
  if (a.mobile) return { skip: "mobile" };
  const type = a.company?.type?.toLowerCase() ?? null;
  if (type === "isp" || type === "hosting" || type === "inactive") return { skip: type === "hosting" ? "hosting" : "isp" };
  // A network that is an ISP or host and no company of its own on the block.
  const net = a.networkType?.toLowerCase() ?? null;
  if (!type && (net === "isp" || net === "hosting")) return { skip: net === "hosting" ? "hosting" : "isp" };
  const domain = a.company?.domain?.toLowerCase().replace(/^www\./, "") ?? null;
  const name = a.company?.name?.replace(/\s+/g, " ").trim().slice(0, 200) ?? null;
  if (!domain || !DOMAIN.test(domain) || domain.length > 253 || !name) return { skip: "no_company" };
  if (looksLikeNetwork(name, domain)) return { skip: "network_name" };
  const kind = (KINDS as readonly string[]).includes(type ?? "") ? (type as CompanyKind) : "business";
  return { company: { domain, name, kind } };
}

// ---------------------------------------------------------------- the per-site cache and daily cap

export const REVEAL = {
  /** A company's range is looked up again after this. */
  companyTtlMs: 30 * 86_400_000,
  /** A range with no company (an ISP, a VPN) is looked up again after this. */
  noneTtlMs: 7 * 86_400_000,
  /** A failed lookup isn't retried for this long. */
  errorTtlMs: 60 * 60_000,
  defaultDailyMax: 500,
  timeoutMs: 2500,
  cacheMax: 50_000,
} as const;

export type RevealOutcome = "cached" | "looked_up" | "skipped" | "capped" | "error" | "off";

/**
 * A paid lookup's hold on the team's monthly cap: `reserve` asks the team ledger for one lookup's
 * price (false: the cap is spent, or the team doesn't recognise the site's token), then `settle`
 * after an answer or `release` after a failure.
 */
export interface PaidLookups {
  reserve(): Promise<{ granted: boolean; token: string | null }>;
  settle(token: string): Promise<void>;
  release(token: string): Promise<void>;
}
export type RevealResult = { company: RevealCompany | null; outcome: RevealOutcome };

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

/** The salted range cache and the daily counts, in the site's own SQLite (meta and reveal_cache tables). */
export class RevealCache {
  private ready = false;
  constructor(private readonly sql: SqlLike, private readonly now: () => number = Date.now) {}

  private init() {
    if (this.ready) return;
    this.sql.exec("create table if not exists meta (key text primary key, value text not null)");
    this.sql.exec("create table if not exists reveal_cache (range_hash text primary key, at integer not null, expires integer not null, company text)");
    this.sql.exec("create index if not exists reveal_cache_expires on reveal_cache (expires)");
    this.ready = true;
  }

  private meta(key: string): string | null {
    return (this.sql.exec<{ value: string }>("select value from meta where key = ?", key).toArray()[0]?.value ?? null) as string | null;
  }

  private set(key: string, value: string) {
    this.sql.exec("insert into meta (key, value) values (?, ?) on conflict (key) do update set value = excluded.value", key, value);
  }

  /** A random salt per site, made once. */
  private salt(): string {
    let s = this.meta("reveal_salt");
    if (!s) {
      const b = new Uint8Array(32);
      crypto.getRandomValues(b);
      s = hex(b.buffer);
      this.set("reveal_salt", s);
    }
    return s;
  }

  /** The cache key of a range: SHA-256 of the site's salt and the range. The range itself is never stored. */
  async key(range: string): Promise<string> {
    this.init();
    return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${this.salt()}|${range}`)));
  }

  /** The cached answer: a company, null for "no company", or undefined when there is none or it expired. */
  get(hash: string): RevealCompany | null | undefined {
    this.init();
    const row = this.sql.exec<{ expires: number; company: string | null }>("select expires, company from reveal_cache where range_hash = ?", hash).toArray()[0];
    if (!row || Number(row.expires) <= this.now()) return undefined;
    return row.company ? (JSON.parse(row.company) as RevealCompany) : null;
  }

  put(hash: string, company: RevealCompany | null, ttlMs: number) {
    this.init();
    const now = this.now();
    this.sql.exec(
      "insert into reveal_cache (range_hash, at, expires, company) values (?, ?, ?, ?) on conflict (range_hash) do update set at = excluded.at, expires = excluded.expires, company = excluded.company",
      hash,
      now,
      now + ttlMs,
      company ? JSON.stringify(company) : null,
    );
  }

  private today(): string {
    return new Date(this.now()).toISOString().slice(0, 10);
  }

  /** Today's counts (UTC): paid lookups, cache hits, companies found, skipped. */
  counts(): { day: string; lookups: number; paid: number; cached: number; matched: number; skipped: number; capped: number; errors: number; ranges: number } {
    this.init();
    const day = this.today();
    const same = this.meta("reveal_day") === day;
    const n = (k: string) => (same ? Number(this.meta(`reveal_${k}`) ?? 0) : 0);
    const ranges = Number(this.sql.exec<{ n: number }>("select count(*) as n from reveal_cache").toArray()[0]?.n ?? 0);
    return { day, lookups: n("lookups"), paid: n("paid"), cached: n("cached"), matched: n("matched"), skipped: n("skipped"), capped: n("capped"), errors: n("errors"), ranges };
  }

  bump(key: "lookups" | "paid" | "cached" | "matched" | "skipped" | "capped" | "errors") {
    this.init();
    const day = this.today();
    if (this.meta("reveal_day") !== day) {
      this.sql.exec("delete from meta where key like 'reveal\\_%' escape '\\' and key not in ('reveal_salt', 'reveal_day', 'reveal_ledger')");
      this.set("reveal_day", day);
    }
    this.sql.exec("insert into meta (key, value) values (?, '1') on conflict (key) do update set value = cast(cast(value as integer) + 1 as text)", `reveal_${key}`);
  }

  /** The team ledger's last answer for paid lookups (this month's spend and cap, in dollars), for the status. */
  ledger(): { spent: number; cap: number; month: string } | null {
    this.init();
    const raw = this.meta("reveal_ledger");
    return raw ? (JSON.parse(raw) as { spent: number; cap: number; month: string }) : null;
  }

  setLedger(v: { spent: number; cap: number; month: string }) {
    this.init();
    this.set("reveal_ledger", JSON.stringify(v));
  }

  /** Expired entries go; past the size limit the oldest go too. */
  expire() {
    this.init();
    this.sql.exec("delete from reveal_cache where expires <= ?", this.now());
    this.sql.exec("delete from reveal_cache where range_hash in (select range_hash from reveal_cache order by at desc limit -1 offset ?)", REVEAL.cacheMax);
  }

  /** Everything (the site was removed, or reveal turned off). The salt goes too, so old hashes mean nothing. */
  clear() {
    this.init();
    this.sql.exec("delete from reveal_cache");
    this.sql.exec("delete from meta where key like 'reveal\\_%' escape '\\'");
  }
}

/**
 * The company behind an address, from the cache or one paid lookup. The address is used here and in
 * the provider's request only; the caller drops it afterwards.
 */
export async function revealCompany(opts: {
  ip: string | null;
  asOrganization: string | null;
  cache: RevealCache;
  provider: RevealProvider | null;
  /** Free lookups a day for the site. */
  dailyMax: number;
  /** Paid lookups past the free ones, or null when the site's Owner or Admin hasn't turned them on. */
  paid?: PaidLookups | null;
  fetcher: Fetcher;
}): Promise<RevealResult> {
  const { cache, provider } = opts;
  if (!provider) return { company: null, outcome: "off" };
  const range = ipRange(opts.ip);
  if (!range) return { company: null, outcome: "skipped" };
  const hash = await cache.key(range);
  const hit = cache.get(hash);
  if (hit !== undefined) {
    cache.bump("cached");
    if (hit) cache.bump("matched");
    return { company: hit, outcome: "cached" };
  }
  // Plainly an ISP, carrier, host or VPN by Cloudflare's own AS data: no paid lookup.
  if (skipBeforeLookup(opts.asOrganization)) {
    cache.put(hash, null, REVEAL.noneTtlMs);
    cache.bump("skipped");
    return { company: null, outcome: "skipped" };
  }
  // Free first: today's free lookups, then a paid one only with a hold on the team's monthly cap.
  let hold: string | null = null;
  if (cache.counts().lookups >= opts.dailyMax) {
    const granted = opts.paid ? await opts.paid.reserve().catch(() => ({ granted: false, token: null })) : { granted: false, token: null };
    if (!granted.granted || !granted.token) {
      cache.bump("capped");
      return { company: null, outcome: "capped" };
    }
    hold = granted.token;
    cache.bump("paid");
  } else cache.bump("lookups");
  let answer: ProviderAnswer;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), REVEAL.timeoutMs);
  try {
    answer = await provider.lookup(opts.ip!.trim(), opts.fetcher, ctl.signal);
  } catch {
    // Not retried for an hour, so a provider outage or a spent quota doesn't turn every event into a lookup.
    cache.put(hash, null, REVEAL.errorTtlMs);
    cache.bump("errors");
    if (hold) await opts.paid!.release(hold).catch(() => undefined);
    return { company: null, outcome: "error" };
  } finally {
    clearTimeout(timer);
  }
  if (hold) await opts.paid!.settle(hold).catch(() => undefined);
  const c = classify(answer);
  if ("skip" in c) {
    cache.put(hash, null, REVEAL.noneTtlMs);
    cache.bump("skipped");
    return { company: null, outcome: "skipped" };
  }
  cache.put(hash, c.company, REVEAL.companyTtlMs);
  cache.bump("matched");
  return { company: c.company, outcome: "looked_up" };
}

// ---------------------------------------------------------------- the team ledger (paid lookups)

/** The ledger provider paid lookups are held under (budget.ts; the Macs read the same name). */
export const REVEAL_LEDGER = "ip_reveal";

type Ledger = { manage(action: "budget_reserve" | "budget_settle" | "budget_release", input: unknown): Response };
export type LedgerAnswer = { granted: boolean; token: string | null; spent: number | null; cap: number | null; month: string | null };

/**
 * One step of a paid lookup's hold, run in the team's object after it checked the site's token:
 * reserve one lookup's price with the team's cap (the newest cap wins, as for the Macs' holds), or
 * settle or release a hold. Never more than one lookup's price at a time.
 */
export async function ledgerStep(b: Ledger, op: "reserve" | "settle" | "release", a: { token?: string; amountUsd?: number; capUsd?: number; setAt?: number }): Promise<LedgerAnswer> {
  const read = async (r: Response) => (r.ok ? ((await r.json()) as Record<string, unknown>) : {});
  if (op === "reserve") {
    const b2 = new Uint8Array(16);
    crypto.getRandomValues(b2);
    const token = hex(b2.buffer);
    const out = await read(b.manage("budget_reserve", { provider: REVEAL_LEDGER, token, device: "00000000", amount: a.amountUsd, cap: { cap: a.capUsd, unit: "usd", setAt: a.setAt } }));
    const num = (v: unknown) => (typeof v === "number" ? v : null);
    return { granted: out.granted === true, token: out.granted === true ? token : null, spent: num(out.spent), cap: num(out.cap), month: typeof out.month === "string" ? out.month : null };
  }
  const token = String(a.token ?? "");
  const out = await read(op === "settle" ? b.manage("budget_settle", { token, actual: a.amountUsd }) : b.manage("budget_release", { token }));
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  return { granted: out.ok === true, token, spent: num(out.spent), cap: num(out.cap), month: typeof out.month === "string" ? out.month : null };
}
