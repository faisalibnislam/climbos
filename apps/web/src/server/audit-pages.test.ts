// The pages behind the links in a team's emails about audits: on climbOS's address and on the team's own, in its look, and with nothing else of climbOS on that address.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { NextRequest } from "next/server";
import { cleanLook, usualLook } from "@climbos/engine";

vi.mock("server-only", () => ({}));
type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const calls: [string, Any][] = [], db: { brand: Any | null; gone: boolean } = { brand: null, gone: false };
const begun = vi.hoisted(() => [] as unknown[]);
vi.mock("./cloud", async (original) => ({ ...(await original<object>()), cloud: async (fn: string, args: Any) => { calls.push([fn, args]); if (db.gone) return null; const mine = { company: "Airly & Co", color: "#243c8f", brand: db.brand, about: "larkmoor.example" }; return fn === "intake.confirm" ? { state: "checking", go: { pass: "p" } } : mine; } }));
vi.mock("./intake", () => ({ begin: (go: unknown) => begun.push(go) }));
const { proxy } = await import("@/proxy"), start = await import("@/app/audit/[secret]/route"), news = await import("@/app/audit/news/[key]/route"), font = await import("@/app/fonts/[file]/route");
beforeEach(() => { calls.length = begun.length = 0; db.brand = null; db.gone = false; });
const OWN = "reports.agency.example", KEY = "k".repeat(32), through = (path: string, host = OWN, more: Record<string, string> = {}, method = "GET") => proxy(new NextRequest(`https://${host}${path}`, { method, headers: { host, ...more } }));
const plain = { company: "Airly & Co", color: "#243c8f", website: "", footer: "", logo: null, look: null, pictures: {}, drawn: {}, fonts: {} }, dressed = { ...plain, footer: "Airly, since 2019", look: cleanLook({ heading: "georgia", corners: 0, color: { button: "#ffe066" } }, usualLook("#243c8f")) };
/** Each page as the web server gives it, on climbOS's address or on a team's. */
const pages = (host: string | null) => {
  const request = (method: string) => new Request(`https://climbos.test/audit/${KEY}`, { method, headers: host ? { "x-report-host": host } : {} }), secret = { params: Promise.resolve({ secret: KEY }) }, key = { params: Promise.resolve({ key: KEY }) };
  return { look: () => start.GET(request("GET"), secret), go: () => start.POST(request("POST"), secret), ask: () => news.GET(request("GET"), key), yes: () => news.POST(request("POST"), key) };
};

describe("a team's own address", () => {
  test("answers for the audit links and the fonts, and passes on whose address it is", () => {
    for (const path of [`/audit/${KEY}`, `/audit/news/${KEY}`]) for (const method of ["GET", "POST"]) {
      const r = through(path, OWN, { "x-report-host": "evil.example" }, method); expect(r.headers.get("x-middleware-next"), path).toBe("1"); expect(r.headers.get("x-middleware-rewrite")).toBeNull(); expect(r.headers.get("x-middleware-request-x-report-host")).toBe(OWN);
    }
    expect(through("/fonts/lora.woff2").headers.get("x-middleware-next")).toBe("1");
  });
  test("and for nothing else of climbOS", () => {
    for (const path of ["/audit", "/audit/", "/audit/short", `/audit/${KEY}/x`, `/audit/news/${KEY}/x`, "/audit/news", "/fonts", "/fonts/", "/fonts/lora.ttf", "/fonts/reckless/RecklessNeue-Regular.woff2", "/fonts/..%2Fapp.woff2", "/app", "/sign-in", "/api/v1/tests", "/docs", "/favicon.ico", "/audit-requests", "/oauth/register"])
      expect(new URL(through(path).headers.get("x-middleware-rewrite")!).pathname, path).toMatch(/^\/r\//);
  });
  test("nobody can say on climbOS's address that they came to a team's", () => { const r = through(`/audit/${KEY}`, "localhost:3000", { "x-report-host": OWN }); expect(r.headers.get("x-middleware-request-x-report-host")).toBeNull(); });
});

describe("the fonts of emails", () => {
  test("may be loaded from any page, wherever they are asked for", () => { for (const host of [OWN, "localhost:3000"]) expect(through("/fonts/lora.woff2", host).headers.get("access-control-allow-origin")).toBe("*"); expect(through(`/audit/${KEY}`).headers.get("access-control-allow-origin")).toBeNull(); });
  test("one that isn't there says so without a page of climbOS", async () => { const r = font.GET(); expect(r.status).toBe(404); expect(await r.text()).toBe(""); });
});

describe("the pages", () => {
  test("are asked for with the address they are opened at", async () => {
    for (const host of [OWN, null]) { calls.length = 0; for (const page of Object.values(pages(host))) await page(); expect(calls).toEqual([["intake.look", { secret: KEY, host }], ["intake.look", { secret: KEY, host }], ["intake.confirm", { secret: KEY, host }], ["intake.hears", { key: KEY, host }], ["intake.hear", { key: KEY, host }]]); }
  });
  test("looking starts nothing, and pressing the button does", async () => { const p = pages(OWN); await p.look(); await p.ask(); expect(begun).toEqual([]); await p.go(); expect(begun).toHaveLength(1); });
  test("carry the team's look, name nobody else and send their form to where they stand", async () => {
    db.brand = dressed;
    for (const [name, page] of Object.entries(pages(OWN))) {
      const r = await page(), html = await r.text(), rule = r.headers.get("content-security-policy")!; expect(r.status, name).toBe(200); expect(html).not.toMatch(/climbos|claude/i);
      expect(html).toContain("Airly &amp; Co"); expect(html).toMatch(/h1[^{}]*\{font-family:Georgia/); expect(html).toContain("Airly, since 2019"); expect(html).not.toMatch(/https?:\/\//); expect(html).not.toMatch(/border-radius:(?!0[;}])/);
      expect(rule).toContain("default-src 'none'"); expect(rule).toContain("form-action 'self'"); expect(rule).toContain("frame-ancestors 'none'"); expect(rule).not.toContain("script"); expect(r.headers.get("set-cookie")).toBeNull();
      if (name === "look" || name === "ask") { expect(html).toContain("<form method=post>"); expect(html).toContain("background:#ffe066;color:#161815"); }
    }
  });
  test("may load a font only when they carry one", async () => {
    vi.stubGlobal("fetch", async () => new Response(Buffer.from("wOF2 a font"), { headers: { "content-type": "font/woff2" } })); db.brand = { ...dressed, look: cleanLook({ heading: "own" }, usualLook("#243c8f")), fonts: { heading: { url: "https://store.invalid/own", name: "Acme" } } };
    const r = await pages(OWN).look(); expect(await r.text()).toContain("@font-face{font-family:'Acme'"); expect(r.headers.get("content-security-policy")).toContain("font-src data:"); vi.unstubAllGlobals();
  });
  test("are what they were for a team without a look, with its name and color", async () => {
    for (const brand of [null, plain]) { db.brand = brand; for (const page of Object.values(pages(null))) { const html = await (await page()).text(); expect(html).toContain("--c:#243c8f"); expect(html).toContain("<p class=f>Airly &amp; Co</p>"); expect(html).not.toMatch(/climbos|claude/i); } }
  });
  test("move only once the audit has started, with and without a look, and stand still when asked to", async () => {
    for (const brand of [null, dressed]) { db.brand = brand; for (const [name, page] of Object.entries(pages(OWN))) { const html = await (await page()).text(), moves = name === "go"; expect(html.includes("<div class=w aria-hidden=true>"), name).toBe(moves); expect(html.includes("@keyframes"), name).toBe(moves); expect(html.includes("main{--c:var(--accent)}"), name).toBe(moves && brand !== null); if (moves) expect(html).toMatch(/@media\(prefers-reduced-motion:reduce\)\{[^}]*animation:none/); expect(html).not.toContain("<script"); } }
  });
  test("a link that has ended says so and names nobody", async () => { db.gone = true; for (const page of Object.values(pages(OWN))) { const r = await page(), html = await r.text(); expect(r.status).toBe(404); expect(html).toContain("This link was used already"); expect(html).not.toMatch(/climbos/i); } });
});
