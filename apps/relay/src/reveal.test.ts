// Visitor reveal on the relay (reveal.ts, site.ts): no lookup without consent or with reveal off,
// ISPs, carriers, VPNs and hosts filtered, one paid lookup per range (cached under a salted hash),
// the daily cap, and nothing personal stored: no address, no range, only the company on events.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SiteQueueCore, parseRegistration, type SqlLike } from "./site";
import { RevealCache, classify, ipRange, ipapiIs, ipregistry, looksLikeNetwork, providerFromEnv, revealCompany, skipBeforeLookup, type Fetcher, type ProviderAnswer, type RevealProvider } from "./reveal";

function sqlite(): { sql: SqlLike; db: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  return {
    db,
    sql: {
      exec(query: string, ...bindings: unknown[]) {
        const st = db.prepare(query);
        const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
        return { toArray: () => rows as never[] };
      },
    },
  };
}

/** Every text stored anywhere in the site's SQLite. */
function everything(db: DatabaseSync): string {
  const tables = db.prepare("select name from sqlite_master where type = 'table'").all() as { name: string }[];
  return tables.map((t) => JSON.stringify(db.prepare(`select * from "${t.name}"`).all())).join("\n");
}

const answer = (o: Partial<ProviderAnswer> = {}): ProviderAnswer => ({
  company: { name: "Acme Widgets Ltd", domain: "acmewidgets.com", type: "business" },
  networkType: "business",
  networkOrg: "Acme Widgets Ltd",
  vpn: false,
  proxy: false,
  tor: false,
  hosting: false,
  mobile: false,
  crawler: false,
  bogon: false,
  ...o,
});

/** A provider that counts its lookups and remembers the addresses it was given. */
function fakeProvider(a: ProviderAnswer | ((ip: string) => ProviderAnswer) = answer()) {
  const seen: string[] = [];
  const p: RevealProvider = {
    id: "fake",
    async lookup(ip) {
      seen.push(ip);
      return typeof a === "function" ? a(ip) : a;
    },
  };
  return { p, seen };
}

const noFetch: Fetcher = () => Promise.reject(new Error("no network in tests"));
const TOKEN = "a".repeat(64);
const ORIGIN = "https://www.example.com";
const VISITOR = "abcdefghij0123456789";

describe("addresses", () => {
  it("caches IPv4 per /24 and IPv6 per /48, and skips private and documentation addresses", () => {
    expect(ipRange("81.2.69.142")).toBe("81.2.69.0/24");
    expect(ipRange("81.2.69.7")).toBe("81.2.69.0/24");
    expect(ipRange("2a02:c7c:1234:5678::1")).toBe("2a02:c7c:1234::/48");
    expect(ipRange("2a02:c7c:1234:9999:1:2:3:4")).toBe("2a02:c7c:1234::/48");
    for (const ip of ["10.1.2.3", "192.168.0.4", "172.20.1.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "::1", "fe80::1", "fd00::1", "2001:db8::1", "999.1.1.1", "nope", "", null]) {
      expect(ipRange(ip)).toBeNull();
    }
  });
});

describe("what isn't a company", () => {
  it("drops VPNs, proxies, Tor, hosts, mobile networks, crawlers and ISPs", () => {
    expect(classify(answer({ vpn: true }))).toEqual({ skip: "vpn" });
    expect(classify(answer({ proxy: true }))).toEqual({ skip: "proxy" });
    expect(classify(answer({ tor: true }))).toEqual({ skip: "tor" });
    expect(classify(answer({ hosting: true }))).toEqual({ skip: "hosting" });
    expect(classify(answer({ mobile: true }))).toEqual({ skip: "mobile" });
    expect(classify(answer({ crawler: true }))).toEqual({ skip: "crawler" });
    expect(classify(answer({ company: { name: "Comcast Cable Communications", domain: "comcast.net", type: "isp" } }))).toEqual({ skip: "isp" });
    expect(classify(answer({ company: { name: "DigitalOcean, LLC", domain: "digitalocean.com", type: "hosting" } }))).toEqual({ skip: "hosting" });
    expect(classify(answer({ company: null, networkType: "isp" }))).toEqual({ skip: "isp" });
    expect(classify(answer({ company: { name: "Acme", domain: null, type: "business" } }))).toEqual({ skip: "no_company" });
  });

  it("drops operators the provider calls a business, by name or domain", () => {
    expect(classify(answer({ company: { name: "Vodafone Limited", domain: "vodafone.co.uk", type: "business" } }))).toEqual({ skip: "network_name" });
    expect(classify(answer({ company: { name: "Example Broadband Ltd", domain: "examplebb.co.uk", type: "business" } }))).toEqual({ skip: "network_name" });
    expect(classify(answer({ company: { name: "Widgets", domain: "fast-fiber.com", type: "business" } }))).toEqual({ skip: "network_name" });
    expect(looksLikeNetwork("Amazon.com, Inc.", "amazon.com")).toBe(true);
    expect(looksLikeNetwork("NordVPN")).toBe(true);
    expect(skipBeforeLookup("Deutsche Telekom AG")).toBe(true);
    expect(skipBeforeLookup("T-Mobile USA, Inc.")).toBe(true);
    expect(skipBeforeLookup("Acme Widgets Ltd")).toBe(false);
    expect(skipBeforeLookup(null)).toBe(false);
  });

  it("keeps real companies, schools and public bodies, .net and .cloud domains included", () => {
    expect(classify(answer())).toEqual({ company: { domain: "acmewidgets.com", name: "Acme Widgets Ltd", kind: "business" } });
    expect(classify(answer({ company: { name: "University of Example", domain: "www.example.ac.uk", type: "education" } }))).toEqual({ company: { domain: "example.ac.uk", name: "University of Example", kind: "education" } });
    expect(classify(answer({ company: { name: "Acme", domain: "acme.net", type: "business" } }))).toEqual({ company: { domain: "acme.net", name: "Acme", kind: "business" } });
    expect(classify(answer({ company: { name: "Carrier Global", domain: "carrier.com", type: "business" } }))).toEqual({ company: { domain: "carrier.com", name: "Carrier Global", kind: "business" } });
  });
});

describe("providers", () => {
  it("ipapi.is: the key in a header, never in the address; the answer mapped", async () => {
    let url = "";
    let auth = "";
    const f: Fetcher = async (u, i) => {
      url = u;
      auth = new Headers(i?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ is_vpn: false, is_datacenter: false, is_mobile: false, company: { name: "Acme", domain: "acme.com", type: "business" }, asn: { type: "business", org: "Acme" } }));
    };
    const a = await ipapiIs("k3y").lookup("81.2.69.142", f);
    expect(url).toBe("https://api.ipapi.is/?q=81.2.69.142");
    expect(auth).toBe("Bearer k3y");
    expect(a.company).toEqual({ name: "Acme", domain: "acme.com", type: "business" });
  });

  it("Ipregistry: carriers count as mobile, cloud providers as hosting", async () => {
    const f: Fetcher = async () => new Response(JSON.stringify({ company: { name: "EE", domain: "ee.co.uk", type: "isp" }, connection: { type: "isp", organization: "EE" }, carrier: { name: "EE" }, security: { is_cloud_provider: true } }));
    const a = await ipregistry("k").lookup("81.2.69.142", f);
    expect(a.mobile).toBe(true);
    expect(a.hosting).toBe(true);
  });

  it("no key, no provider", () => {
    expect(providerFromEnv({})).toBeNull();
    expect(providerFromEnv({ REVEAL_API_KEY: " " })).toBeNull();
    expect(providerFromEnv({ REVEAL_API_KEY: "k" })?.id).toBe("ipapi_is");
    expect(providerFromEnv({ REVEAL_API_KEY: "k", REVEAL_PROVIDER: "ipregistry" })?.id).toBe("ipregistry");
    expect(providerFromEnv({ REVEAL_API_KEY: "k", REVEAL_PROVIDER: "other" })).toBeNull();
  });
});

describe("the cache and the cap", () => {
  it("pays once per range, stores only a salted hash, and caches ranges with no company too", async () => {
    const { sql, db } = sqlite();
    const now = { t: Date.parse("2026-12-07T10:00:00Z") };
    const cache = new RevealCache(sql, () => now.t);
    const { p, seen } = fakeProvider();
    const go = (ip: string, asOrganization: string | null = null) => revealCompany({ ip, asOrganization, cache, provider: p, dailyMax: 100, fetcher: noFetch });
    expect((await go("81.2.69.142")).outcome).toBe("looked_up");
    const again = await go("81.2.69.7");
    expect(again).toEqual({ company: { domain: "acmewidgets.com", name: "Acme Widgets Ltd", kind: "business" }, outcome: "cached" });
    expect(seen).toEqual(["81.2.69.142"]);
    // An ISP by Cloudflare's own data: no paid lookup at all, and remembered.
    expect((await go("90.1.2.3", "Orange S.A.")).outcome).toBe("skipped");
    expect((await go("90.1.2.99")).outcome).toBe("cached");
    expect(seen).toHaveLength(1);
    const stored = everything(db);
    expect(stored).not.toContain("81.2.69");
    expect(stored).not.toContain("90.1.2");
    expect(cache.counts()).toMatchObject({ lookups: 1, cached: 2, matched: 2, skipped: 1, ranges: 2 });
    // A month later the company's range is looked up again.
    now.t += 31 * 86_400_000;
    expect((await go("81.2.69.142")).outcome).toBe("looked_up");
    expect(seen).toHaveLength(2);
  });

  it("stops at the daily cap and starts again the next day", async () => {
    const { sql } = sqlite();
    const now = { t: Date.parse("2026-12-07T10:00:00Z") };
    const cache = new RevealCache(sql, () => now.t);
    const { p, seen } = fakeProvider();
    const go = (ip: string) => revealCompany({ ip, asOrganization: null, cache, provider: p, dailyMax: 2, fetcher: noFetch });
    await go("81.2.1.1");
    await go("81.2.2.1");
    expect(await go("81.2.3.1")).toEqual({ company: null, outcome: "capped" });
    expect(seen).toHaveLength(2);
    now.t += 86_400_000;
    expect((await go("81.2.3.1")).outcome).toBe("looked_up");
  });

  it("a failed lookup is not retried for an hour, and nothing is looked up without a provider", async () => {
    const { sql } = sqlite();
    const cache = new RevealCache(sql);
    let calls = 0;
    const broken: RevealProvider = { id: "x", lookup: async () => (calls++, Promise.reject(new Error("429"))) };
    expect((await revealCompany({ ip: "81.2.69.1", asOrganization: null, cache, provider: broken, dailyMax: 10, fetcher: noFetch })).outcome).toBe("error");
    expect((await revealCompany({ ip: "81.2.69.2", asOrganization: null, cache, provider: broken, dailyMax: 10, fetcher: noFetch })).outcome).toBe("cached");
    expect(calls).toBe(1);
    expect(await revealCompany({ ip: "81.2.70.1", asOrganization: null, cache, provider: null, dailyMax: 10, fetcher: noFetch })).toEqual({ company: null, outcome: "off" });
  });
});

describe("on the site queue", () => {
  function site(reveal: boolean) {
    const { sql, db } = sqlite();
    const q = new SiteQueueCore(sql, () => Date.parse("2026-12-07T10:00:00Z"));
    q.manage("register", TOKEN, JSON.stringify({ domains: ["example.com"], consent: "banner", strict: true, ...(reveal ? { reveal: true, revealDailyMax: 50 } : {}) }));
    return { q, db };
  }
  const consented = JSON.stringify({ a: VISITOR, e: [{ t: "pv", p: "/pricing" }] });
  const anonymous = JSON.stringify({ e: [{ t: "pv", p: "/pricing" }] });

  it("registration: reveal only when the Mac says so, with a bounded daily cap", () => {
    expect(parseRegistration(JSON.stringify({ domains: ["a.com"], consent: "banner" }))?.reveal).toBeUndefined();
    expect(parseRegistration(JSON.stringify({ domains: ["a.com"], consent: "banner", reveal: "yes" }))?.reveal).toBeUndefined();
    expect(parseRegistration(JSON.stringify({ domains: ["a.com"], consent: "banner", reveal: true, revealDailyMax: 1e9 }))).toMatchObject({ reveal: true, revealDailyMax: 10_000 });
    expect(parseRegistration(JSON.stringify({ domains: ["a.com"], consent: "banner", reveal: true }))).toMatchObject({ reveal: true, revealDailyMax: 500 });
  });

  it("wants a lookup only with consent, reveal on and the site's own origin", () => {
    expect(site(true).q.wantsReveal(ORIGIN, consented)).toBe(true);
    expect(site(true).q.wantsReveal(ORIGIN, anonymous)).toBe(false);
    expect(site(true).q.wantsReveal("https://evil.test", consented)).toBe(false);
    expect(site(true).q.wantsReveal(ORIGIN, "not json")).toBe(false);
    expect(site(false).q.wantsReveal(ORIGIN, consented)).toBe(false);
  });

  it("puts the company on the consenting visitor's events only, and stores no address", () => {
    const { q, db } = site(true);
    const company = { domain: "acmewidgets.com", name: "Acme Widgets Ltd", kind: "business" as const };
    expect(q.collect(ORIGIN, consented, "GB", company).status).toBe(204);
    const rows = db.prepare("select body from events").all() as { body: string }[];
    expect(rows.map((r) => JSON.parse(r.body))).toEqual([{ a: VISITOR, t: "pv", p: "/pricing", country: "GB", co: { d: "acmewidgets.com", n: "Acme Widgets Ltd", k: "business" } }]);
  });

  it("drops the company when reveal is off, and clears the cache when it is turned off", async () => {
    const { q, db } = site(false);
    q.collect(ORIGIN, consented, null, { domain: "acme.com", name: "Acme", kind: "business" });
    expect(JSON.parse((db.prepare("select body from events").get() as { body: string }).body).co).toBeUndefined();
    const on = site(true);
    await revealCompany({ ip: "81.2.69.1", asOrganization: null, cache: on.q.reveal, provider: fakeProvider().p, dailyMax: 5, fetcher: noFetch });
    expect(on.q.reveal.counts().ranges).toBe(1);
    on.q.manage("register", TOKEN, JSON.stringify({ domains: ["example.com"], consent: "banner", strict: true }));
    expect(on.q.reveal.counts().ranges).toBe(0);
    expect(everything(on.db)).not.toContain("reveal_salt");
  });

  it("status says whether reveal is on and whether the relay has a provider key", async () => {
    const { q } = site(true);
    const off = (await q.manage("status", TOKEN, "{}").json()) as { reveal: { on: boolean; ready: boolean } };
    expect(off.reveal).toMatchObject({ on: true, ready: false });
    const on = (await q.manage("status", TOKEN, "{}", "ipapi_is").json()) as { reveal: { on: boolean; ready: boolean; provider: string; dailyMax: number } };
    expect(on.reveal).toMatchObject({ on: true, ready: true, provider: "ipapi_is", dailyMax: 50 });
  });
});
