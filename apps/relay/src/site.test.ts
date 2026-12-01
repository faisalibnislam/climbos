// The relay's website-event queue (site.ts) on node:sqlite in place of a
// Durable Object's storage: registration and its token, origin checks,
// validation and the size limit, consent rules, rate limits, pulls, acks
// (deletion once pulled), status and 30-day expiry.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { LIMITS, RateLimiter, SiteQueueCore, originAllowed, parseCollect, parseRegistration, renderScript, type SiteConfig, type SqlLike } from "./site";

function sqlite(): SqlLike {
  const db = new DatabaseSync(":memory:");
  return {
    exec(query: string, ...bindings: unknown[]) {
      const st = db.prepare(query);
      const rows = /^\s*select/i.test(query) ? (st.all(...(bindings as never[])) as Record<string, unknown>[]) : (st.run(...(bindings as never[])), []);
      return { toArray: () => rows as never[] };
    },
  };
}

const TOKEN = "a".repeat(64);
const OTHER = "b".repeat(64);
const ORIGIN = "https://www.example.com";
const visitor = "abcdefghij0123456789";
const reg = (o: Partial<SiteConfig> = {}) => JSON.stringify({ domains: ["example.com"], consent: "banner", strict: true, ...o });
const body = (events: unknown[], a: string | null = visitor) => JSON.stringify(a ? { a, e: events } : { e: events });

function queue(now = { t: Date.parse("2026-12-03T10:00:00Z") }) {
  const q = new SiteQueueCore(sqlite(), () => now.t);
  return { q, now };
}
const read = async (r: Response) => (r.status === 204 ? null : ((await r.json()) as Record<string, unknown>));

describe("registration", () => {
  it("records the first team token and refuses any other afterwards", async () => {
    const { q } = queue();
    expect(q.manage("status", TOKEN, "").status).toBe(404);
    expect(q.manage("register", TOKEN, reg()).status).toBe(200);
    expect(q.manage("register", OTHER, reg({ domains: ["evil.test"] })).status).toBe(403);
    expect(q.manage("pull", OTHER, "{}").status).toBe(403);
    expect(q.config()!.domains).toEqual(["example.com"]);
  });

  it("checks the settings", () => {
    expect(parseRegistration(reg({ domains: ["not a domain"] }))).toBeNull();
    expect(parseRegistration(reg({ domains: [] }))).toBeNull();
    expect(parseRegistration(JSON.stringify({ domains: ["example.com"], consent: "sometimes" }))).toBeNull();
    expect(parseRegistration(reg({ strict: false }))!.strict).toBe(false);
    expect(parseRegistration(JSON.stringify({ domains: ["example.com"], consent: "external" }))!.strict).toBe(true);
    expect(parseRegistration(reg({ policyUrl: "javascript:alert(1)" } as never))!.policyUrl).toBeNull();
  });
});

describe("origins", () => {
  it("allows the site's domains and their subdomains only", () => {
    expect(originAllowed("https://example.com", ["example.com"])).toBe(true);
    expect(originAllowed("https://www.example.com", ["example.com"])).toBe(true);
    expect(originAllowed("https://docs.example.com", ["example.com"])).toBe(true);
    expect(originAllowed("https://notexample.com", ["example.com"])).toBe(false);
    expect(originAllowed("https://example.com.evil.test", ["example.com"])).toBe(false);
    expect(originAllowed("null", ["example.com"])).toBe(false);
    expect(originAllowed(null, ["example.com"])).toBe(false);
    expect(originAllowed("file:///x", ["example.com"])).toBe(false);
  });

  it("refuses unregistered sites, other origins and missing origins, and notes the host", async () => {
    const { q } = queue();
    expect(q.collect(ORIGIN, body([{ t: "pv", p: "/" }]), null).status).toBe(404);
    q.manage("register", TOKEN, reg());
    expect(q.collect("https://evil.test", body([{ t: "pv", p: "/" }]), null).status).toBe(403);
    expect(q.collect(null, body([{ t: "pv", p: "/" }]), null).status).toBe(403);
    const status = await read(q.manage("status", TOKEN, ""));
    expect(status).toMatchObject({ queued: 0, lastRejectedOrigin: "evil.test" });
    expect((status!.rejected as Record<string, number>).origin).toBe(2);
  });
});

describe("validation", () => {
  const cfg: SiteConfig = { domains: ["example.com"], consent: "banner", strict: true };

  it("keeps valid events, drops bad ones and strips queries", () => {
    const r = parseCollect(body([{ t: "pv", p: "/pricing?utm=x#a", r: "google.com", cid: "0123456789abcdef01234567" }, { t: "zz", p: "/" }, { t: "fm", p: "/demo", em: "not-an-email" }, { t: "lv", p: "/", ms: 5_000_000 }]), cfg);
    if ("error" in r) throw new Error(r.error);
    expect(r.events).toEqual([
      { a: visitor, t: "pv", p: "/pricing", r: "google.com", cid: "0123456789abcdef01234567" },
      { a: visitor, t: "lv", p: "/", ms: 30 * 60_000 },
    ]);
    expect(r.rejected).toBe(2);
  });

  it("lowercases form emails and keeps only the form's name", () => {
    const r = parseCollect(body([{ t: "fm", p: "/demo", em: " Jo@Example.COM ", l: "Book a demo", pw: "secret" }]), cfg);
    if ("error" in r) throw new Error(r.error);
    expect(r.events).toEqual([{ a: visitor, t: "fm", p: "/demo", em: "jo@example.com", l: "Book a demo" }]);
  });

  it("refuses big bodies, bad JSON, too many events and bad ids", () => {
    expect(parseCollect("x".repeat(LIMITS.bodyBytes + 1), cfg)).toMatchObject({ status: 413 });
    expect(parseCollect("{", cfg)).toMatchObject({ status: 400 });
    expect(parseCollect(body(Array.from({ length: 21 }, () => ({ t: "pv", p: "/" }))), cfg)).toMatchObject({ status: 400 });
    expect(parseCollect(JSON.stringify({ a: "UPPER-case!", e: [{ t: "pv", p: "/" }] }), cfg)).toMatchObject({ status: 400 });
  });

  it("takes nothing before consent under strict mode, and only an anonymous page view otherwise", () => {
    expect(parseCollect(body([{ t: "pv", p: "/" }], null), cfg)).toMatchObject({ status: 403 });
    const loose = parseCollect(body([{ t: "pv", p: "/pricing", cid: "0123456789abcdef01234567" }, { t: "fm", p: "/demo", em: "jo@example.com" }], null), { ...cfg, strict: false });
    if ("error" in loose) throw new Error(loose.error);
    expect(loose.events).toEqual([{ t: "pv", p: "/pricing" }]);
    expect(loose.beforeConsent).toBe(1);
  });
});

describe("queue", () => {
  it("stores events with the country only, pulls them in order and deletes them once acknowledged", async () => {
    const { q } = queue();
    q.manage("register", TOKEN, reg());
    const res = q.collect(ORIGIN, body([{ t: "pv", p: "/" }, { t: "pv", p: "/pricing" }]), "GB");
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    q.collect(ORIGIN, body([{ t: "pv", p: "/docs" }]), "T1");
    const pulled = (await read(q.manage("pull", TOKEN, JSON.stringify({ limit: 2 }))))!;
    const events = pulled.events as Record<string, unknown>[];
    expect(pulled.more).toBe(true);
    expect(events.map((e) => e.p)).toEqual(["/", "/pricing"]);
    expect(events[0]).toMatchObject({ id: 1, a: visitor, t: "pv", country: "GB" });
    expect(Object.keys(events[0]!).sort()).toEqual(["a", "at", "country", "id", "p", "t"]);
    expect(await read(q.manage("ack", TOKEN, JSON.stringify({ upTo: 2 })))).toMatchObject({ deleted: 2, queued: 1 });
    const rest = (await read(q.manage("pull", TOKEN, "{}")))!;
    expect((rest.events as Record<string, unknown>[]).map((e) => [e.p, e.country ?? null])).toEqual([["/docs", null]]);
    expect(rest.more).toBe(false);
  });

  it("rate limits per visitor and per site", async () => {
    const { q, now } = queue();
    q.manage("register", TOKEN, reg());
    const ten = Array.from({ length: 10 }, () => ({ t: "pv", p: "/" }));
    for (let i = 0; i < LIMITS.perVisitorPerMinute / 10; i++) expect(q.collect(ORIGIN, body(ten), null).status).toBe(204);
    expect(q.collect(ORIGIN, body(ten), null).status).toBe(429);
    // Another visitor is still fine; the next minute the first one is too.
    expect(q.collect(ORIGIN, body(ten, "zzzzzzzzzzzzzzzzzzzz"), null).status).toBe(204);
    now.t += 60_000;
    expect(q.collect(ORIGIN, body(ten), null).status).toBe(204);
    const limiter = new RateLimiter(5);
    expect(limiter.hit("s", 0, 5)).toBe(true);
    expect(limiter.hit("s", 1, 1)).toBe(false);
    expect(limiter.hit("s", 60_000, 1)).toBe(true);
    const status = (await read(q.manage("status", TOKEN, "")))!;
    expect((status.rejected as Record<string, number>).rate).toBe(10);
    expect(status.lastEventAt).toBe(now.t);
  });

  it("expires events after 30 days and forgets everything on removal", async () => {
    const { q, now } = queue();
    q.manage("register", TOKEN, reg());
    q.collect(ORIGIN, body([{ t: "pv", p: "/old" }]), null);
    now.t += 20 * 86_400_000;
    q.collect(ORIGIN, body([{ t: "pv", p: "/new" }]), null);
    now.t += 11 * 86_400_000;
    expect(q.expire()).toBe(1);
    q.manage("remove", TOKEN, "{}");
    expect(q.collect(ORIGIN, body([{ t: "pv", p: "/" }]), null).status).toBe(404);
    expect(await read(q.manage("status", TOKEN, ""))).toMatchObject({ registered: false, queued: 0 });
    // The same team may register it again.
    expect(q.manage("register", TOKEN, reg()).status).toBe(200);
  });
});

describe("script", () => {
  it("carries the site's settings, with < escaped", () => {
    const js = renderScript("cs_" + "0".repeat(32), { domains: ["example.com"], consent: "external", strict: false, bannerText: "</script><b>" }, "https://sync.climbos.app/");
    expect(js).toContain('"u":"https://sync.climbos.app/v1/sites/cs_00000000000000000000000000000000/collect"');
    expect(js).toContain('"m":"external","s":0');
    expect(js).not.toContain("</script>");
    expect(js).not.toContain("__CLIMBOS_CONFIG__");
  });
});
