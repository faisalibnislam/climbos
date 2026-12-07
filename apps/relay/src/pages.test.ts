// Published landing pages (pages.ts) on node:sqlite and a Map in place of a
// Durable Object's storage and R2: ownership by the team token, publishing
// with content-addressed files, renames and take-downs, serving with caching,
// the form queue's spam rules, view counts, pulls and acks, and own domains.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { SqlLike } from "./site";
import { PAGE_LIMITS, PAGE_SCRIPT, PagesCore, linkTarget, referrerHost, resolvePublic, serveFile, type BucketLike, type BucketObject } from "./pages";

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

class MapBucket implements BucketLike {
  files = new Map<string, { bytes: Uint8Array; type?: string; etag: string }>();
  puts = 0;
  async put(key: string, value: string | Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    this.puts++;
    this.files.set(key, { bytes, type: opts?.httpMetadata?.contentType, etag: `"${createHash("md5").update(bytes).digest("hex")}"` });
  }
  async get(key: string): Promise<BucketObject | null> {
    const f = this.files.get(key);
    if (!f) return null;
    return { httpEtag: f.etag, text: async () => new TextDecoder().decode(f.bytes), arrayBuffer: async () => f.bytes.slice().buffer };
  }
  async head(key: string) {
    const f = this.files.get(key);
    return f ? { httpEtag: f.etag } : null;
  }
  async delete(keys: string | string[]) {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.files.delete(k);
  }
}

const css = Buffer.from("body{color:#111}");
const cssName = `${createHash("sha256").update(css).digest("hex").slice(0, 20)}.css`;
const TOKEN = "a".repeat(64);
const OTHER = "b".repeat(64);
const FORM = { lead: { fields: ["name", "email", "message"], marketing: true, success: "Thanks, Ada will call you." } };

function setup(now = { t: 1_000_000 }, opts: { pagesHost?: string | null; cname?: (h: string) => Promise<string[] | null> } = {}) {
  const bucket = new MapBucket();
  const core = new PagesCore(sqlite(), bucket, "acme", { now: () => now.t, relayOrigin: "https://sync.example.test", pagesHost: "pagesHost" in opts ? opts.pagesHost : "pages.example.test", cname: opts.cname });
  return { bucket, core, now };
}

const publish = (core: PagesCore, body: Record<string, unknown>, token = TOKEN) =>
  core.manage("publish", token, JSON.stringify({ page: "spring", html: "<!doctype html><title>Spring</title>", assets: [{ name: cssName, data: css.toString("base64") }], forms: FORM, ...body }));

const read = async (r: Response) => (await r.json()) as Record<string, unknown>;

const formBody = (fields: Record<string, string>) => new URLSearchParams({ block: "lead", _t: String(1_000_000 - 10_000), email: "ada@example.com", consent: "on", ...fields }).toString();

describe("published pages", () => {
  it("publishes a page with its files, and only the first team's token may change it", async () => {
    const { bucket, core } = setup();
    const r = await publish(core, {});
    expect(r.status).toBe(200);
    expect(await read(r)).toEqual({ path: "acme/spring", url: "https://pages.example.test/acme/spring", publishedAt: 1_000_000 });
    expect(bucket.files.get("pages/acme/spring.html")?.type).toBe("text/html; charset=utf-8");
    expect(bucket.files.get(`pages/acme/_a/${cssName}`)?.type).toBe("text/css; charset=utf-8");
    expect((await publish(core, {}, OTHER)).status).toBe(403);
    expect((await core.manage("pull", OTHER, "{}")).status).toBe(403);
    // A file already there isn't written again.
    const puts = bucket.puts;
    await publish(core, { html: "<p>v2</p>" });
    expect(bucket.puts).toBe(puts + 1);
  });

  it("refuses files whose name isn't their content's hash, scripts and oversized pages", async () => {
    const { core } = setup();
    expect((await publish(core, { assets: [{ name: `${"0".repeat(20)}.css`, data: css.toString("base64") }] })).status).toBe(400);
    expect((await publish(core, { assets: [{ name: "climbos-page.js", data: "" }] })).status).toBe(400);
    expect((await publish(core, { assets: [{ name: `${"0".repeat(20)}.js`, data: "" }] })).status).toBe(400);
    expect((await publish(core, { html: "x".repeat(PAGE_LIMITS.htmlBytes + 1) })).status).toBe(413);
    expect((await publish(core, { page: "Not A Slug" })).status).toBe(400);
  });

  it("an unclaimed workspace has nothing to pull, and the relay's /p/ address is used without a pages address", async () => {
    const { core } = setup(undefined, { pagesHost: null });
    expect((await core.manage("pull", TOKEN, "{}")).status).toBe(404);
    expect((await read(await publish(core, {}))).url).toBe("https://sync.example.test/p/acme/spring");
  });

  it("renaming takes the old address down; taking a page down deletes its files no other page uses", async () => {
    const { bucket, core } = setup();
    await publish(core, {});
    await publish(core, { page: "summer", previous: "spring" });
    expect(bucket.files.has("pages/acme/spring.html")).toBe(false);
    expect(bucket.files.has("pages/acme/summer.html")).toBe(true);
    expect(bucket.files.has(`pages/acme/_a/${cssName}`)).toBe(true);
    expect((await core.manage("unpublish", TOKEN, JSON.stringify({ page: "summer" }))).status).toBe(200);
    expect([...bucket.files.keys()]).toEqual([]);
    expect(await read(await core.manage("status", TOKEN, "{}"))).toEqual({ pages: [], domain: null, queued: 0 });
  });

  it("serves pages with a short cache and ETag, files for a year, the page script, and a 404 for anything else", async () => {
    const { bucket, core } = setup();
    await publish(core, {});
    const page = await serveFile(bucket, "acme", "spring", new Request("https://pages.example.test/acme/spring"));
    expect(page.status).toBe(200);
    expect(page.headers.get("cache-control")).toBe("public, max-age=60, stale-while-revalidate=600");
    expect(page.headers.get("content-security-policy")).toMatch(/script-src 'self'/);
    expect(await page.text()).toBe("<!doctype html><title>Spring</title>");
    const etag = page.headers.get("etag")!;
    expect((await serveFile(bucket, "acme", "spring", new Request("https://x.test/", { headers: { "if-none-match": etag } }))).status).toBe(304);
    const file = await serveFile(bucket, "acme", `_a/${cssName}`, new Request("https://x.test/"));
    expect(file.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(file.headers.get("content-type")).toBe("text/css; charset=utf-8");
    const script = await serveFile(bucket, "acme", "_a/climbos-page.js", new Request("https://x.test/"));
    expect(await script.text()).toBe(PAGE_SCRIPT);
    expect((await serveFile(bucket, "acme", "missing", new Request("https://x.test/"))).status).toBe(404);
    expect((await serveFile(bucket, "acme", "_a/../../secret", new Request("https://x.test/"))).status).toBe(404);
  });

  it("resolves /p/ on the relay, /<workspace>/ on the pages address and a checked own domain", async () => {
    const { bucket } = setup();
    expect(await resolvePublic(new URL("https://sync.example.test/p/acme/spring"), bucket, "pages.example.test")).toEqual({ ws: "acme", rest: "spring" });
    expect(await resolvePublic(new URL("https://pages.example.test/acme/spring/form"), bucket, "pages.example.test")).toEqual({ ws: "acme", rest: "spring/form" });
    expect(await resolvePublic(new URL("https://go.acme.com/spring"), bucket, "pages.example.test")).toBeNull();
    await bucket.put("domains/go.acme.com", "acme");
    expect(await resolvePublic(new URL("https://go.acme.com/spring"), bucket, "pages.example.test")).toEqual({ ws: "acme", rest: "spring" });
    expect(await resolvePublic(new URL("https://go.acme.com/"), bucket, "pages.example.test")).toBeNull();
  });
});

describe("page forms", () => {
  it("queues a real response with its consent, and the Mac pulls and acknowledges it", async () => {
    const { core } = setup();
    await publish(core, {});
    const r = core.form("spring", formBody({ name: "Ada", message: "Call me", marketing: "on", phone: "+44 1" }), "v1");
    expect(r.status).toBe(200);
    expect(await read(r)).toEqual({ ok: "Thanks, Ada will call you." });
    const pulled = await read(await core.manage("pull", TOKEN, "{}"));
    // The phone isn't a field on this form, so it isn't kept.
    expect(pulled.items).toEqual([{ id: 1, page: "spring", block: "lead", fields: { name: "Ada", email: "ada@example.com", message: "Call me" }, enquiry: true, marketing: true, at: 1_000_000 }]);
    expect((await core.manage("ack", TOKEN, JSON.stringify({ upTo: 1 }))).status).toBe(200);
    expect((await read(await core.manage("pull", TOKEN, "{}"))).items).toEqual([]);
  });

  it("drops honeypot and too-fast posts quietly, and asks for JavaScript, a fresh page and a valid email", async () => {
    const now = { t: 1_000_000 };
    const { core } = setup(now);
    await publish(core, {});
    expect(await read(core.form("spring", formBody({ company_website: "spam.example" }), "v"))).toEqual({ ok: "Thanks, Ada will call you." });
    expect((await core.form("spring", formBody({ _t: String(now.t - 500) }), "v")).status).toBe(200);
    expect((await read(await core.manage("pull", TOKEN, "{}"))).items).toEqual([]);
    expect(await read(core.form("spring", formBody({ _t: "" }), "v"))).toEqual({ error: "Turn on JavaScript in your browser to send this form." });
    expect(core.form("spring", formBody({ _t: String(now.t - 2 * 86_400_000) }), "v").status).toBe(400);
    expect(await read(core.form("spring", formBody({ email: "not-an-email" }), "v"))).toEqual({ error: "Enter a valid email address." });
    expect(await read(core.form("spring", formBody({ email: "" }), "v"))).toEqual({ error: "Enter your email address." });
    expect(core.form("spring", formBody({ block: "gone" }), "v").status).toBe(400);
    expect(core.form("autumn", formBody({}), "v").status).toBe(404);
  });

  it("marketing consent counts only where the form asks for it", async () => {
    const { core } = setup();
    await publish(core, { forms: { lead: { fields: ["email"], marketing: false, success: "" } } });
    core.form("spring", formBody({ marketing: "on" }), "v");
    const items = (await read(await core.manage("pull", TOKEN, "{}"))).items as { marketing: boolean; enquiry: boolean }[];
    expect(items[0]).toMatchObject({ marketing: false, enquiry: true });
  });

  it("rate limits per visitor and per page", async () => {
    const { core } = setup();
    await publish(core, {});
    for (let i = 0; i < PAGE_LIMITS.perVisitorPerMinute; i++) expect(core.form("spring", formBody({}), "same").status).toBe(200);
    expect(core.form("spring", formBody({}), "same").status).toBe(429);
    for (let i = 0; i < PAGE_LIMITS.perPagePerMinute - PAGE_LIMITS.perVisitorPerMinute; i++) expect(core.form("spring", formBody({}), `v${i}`).status).toBe(200);
    expect(core.form("spring", formBody({}), "fresh").status).toBe(429);
  });

  it("counts views of live pages per day and subtracts what the Mac acknowledged", async () => {
    const { core } = setup();
    await publish(core, {});
    core.view("spring");
    core.view("spring");
    core.view("not-live");
    const views = (await read(await core.manage("pull", TOKEN, "{}"))).views;
    expect(views).toEqual([{ page: "spring", day: "1970-01-01", n: 2 }]);
    core.view("spring");
    await core.manage("ack", TOKEN, JSON.stringify({ views: [{ page: "spring", day: "1970-01-01", n: 2 }] }));
    expect((await read(await core.manage("pull", TOKEN, "{}"))).views).toEqual([{ page: "spring", day: "1970-01-01", n: 1 }]);
  });
});

describe("own domains", () => {
  it("sets a domain only when its CNAME points to the pages address, and pages then live there", async () => {
    let answer: string[] | null = ["elsewhere.example"];
    const { bucket, core } = setup(undefined, { cname: async () => answer });
    await publish(core, {});
    expect(await read(await core.manage("domain", TOKEN, JSON.stringify({ host: "go.acme.com" })))).toEqual({ error: "go.acme.com doesn't point to pages.example.test yet." });
    answer = null;
    expect((await core.manage("domain", TOKEN, JSON.stringify({ host: "go.acme.com" }))).status).toBe(502);
    answer = ["pages.example.test"];
    expect(await read(await core.manage("domain", TOKEN, JSON.stringify({ host: "Go.Acme.com." })))).toEqual({ host: "go.acme.com" });
    expect(await (await bucket.get("domains/go.acme.com"))!.text()).toBe("acme");
    expect(core.url("spring")).toBe("https://go.acme.com/spring");
    expect((await core.manage("domain", TOKEN, JSON.stringify({ host: "evil.climbos.app" }))).status).toBe(400);
    expect(await read(await core.manage("domain", TOKEN, JSON.stringify({ host: null })))).toEqual({ host: null });
    expect(bucket.files.has("domains/go.acme.com")).toBe(false);
  });

  it("refuses a domain another workspace uses", async () => {
    const { bucket, core } = setup(undefined, { cname: async () => ["pages.example.test"] });
    await bucket.put("domains/go.acme.com", "globex");
    expect(await read(await core.manage("domain", TOKEN, JSON.stringify({ host: "go.acme.com" })))).toEqual({ error: "Another team uses this domain." });
  });
});

describe("partner links", () => {
  it("saves links for the owning workspace, refuses codes another has, queues clicks and forgets removed links", async () => {
    const { bucket, core } = setup();
    await bucket.put("links/TAKEN1", JSON.stringify({ ws: "globex", to: "https://globex.example" }));
    const r = await read(await core.manage("links", TOKEN, JSON.stringify({ links: [{ code: "spring24", to: "https://acme.example/sale" }, { code: "TAKEN1", to: "https://acme.example" }] })));
    expect(r).toEqual({ saved: ["spring24"], taken: ["TAKEN1"] });
    expect(await linkTarget(bucket, "spring24")).toEqual({ ws: "acme", to: "https://acme.example/sale" });
    expect((await core.manage("links", TOKEN, JSON.stringify({ links: [{ code: "x", to: "javascript:alert(1)" }] }))).status).toBe(400);
    core.click("spring24", "GB", "News.Example.com");
    core.click("spring24", "not a country", null);
    const pulled = await read(await core.manage("pull", TOKEN, "{}"));
    expect(pulled.clicks).toEqual([
      { id: 1, code: "spring24", country: "GB", referrer: "news.example.com", at: 1_000_000 },
      { id: 2, code: "spring24", country: null, referrer: null, at: 1_000_000 },
    ]);
    await core.manage("ack", TOKEN, JSON.stringify({ clicksUpTo: 2 }));
    expect((await read(await core.manage("pull", TOKEN, "{}"))).clicks).toEqual([]);
    await core.manage("links", TOKEN, JSON.stringify({ remove: ["spring24", "TAKEN1"] }));
    expect(await linkTarget(bucket, "spring24")).toBeNull();
    expect(await linkTarget(bucket, "TAKEN1")).toEqual({ ws: "globex", to: "https://globex.example" });
    expect(referrerHost("https://news.example.com/a?b")).toBe("news.example.com");
    expect(referrerHost("nonsense")).toBeNull();
  });
});
