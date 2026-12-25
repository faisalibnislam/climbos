// The ungraded checks, on one careless website and one careful one.
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { auditor } from "../src/audit.ts";
import { launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { server, type Answer } from "./site.ts";

const page = (head: string, body: string, headers: Record<string, string> = {}): Answer => ({ headers, body: `<!DOCTYPE html><html lang="en"><head><title>Pots</title><meta name="viewport" content="width=device-width, initial-scale=1">${head}</head><body>${body}</body></html>` });
const careless = () => page("<style>a:focus,button:focus,input:focus{outline:none}</style>", `<h1>Pots</h1><div id=b style="position:fixed;bottom:0;left:0;right:0;background:#eee;padding:20px">We use cookies to measure visits. <button style="font-size:24px;padding:20px 60px" onclick="document.getElementById('b').remove()">Accept all</button><button style="font-size:9px;border:0;background:none" onclick="document.getElementById('b').remove()">Reject all</button></div>
<div style="width:900px;height:40px;background:#dde">Wide</div><a href="/a">One</a> <a href="/b">Two</a> <a href="/c">Three</a><form novalidate action="/sent" method="post"><label>Email <input name="email"></label><label>Phone number <input name="phone"></label><button>Send</button></form>
<script>document.cookie="_ga=GA1.1.1;path=/;max-age=99999";document.cookie="_fbp=fb.1;path=/;max-age=99999";document.body.insertAdjacentHTML("beforeend","<p>"+"These words come from a script. ".repeat(80)+"</p>")</script>`);
const careful = () => page(`<script type="application/ld+json">{"@context":"https://schema.org","@type":"Store","name":"Pots"}</script>`, `<main><h1>Pots</h1><p>${"We make clay pots for balconies and ship them in two days. ".repeat(30)}</p><a href="/a">One</a> <a href="/b">Two</a>
<form action="/sent" method="post"><p><label>Email <input name="email" type="email" autocomplete="email"></label></p><button>Send</button></form></main>`, { "content-security-policy": "default-src 'self' 'unsafe-inline'", "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "no-referrer", "strict-transport-security": "max-age=1" });

let proxy: Proxy, engine: Browser;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });
async function look(home: () => Answer, robots: string | null) {
  const web = await server((r) => {
    const path = r.path.split("?")[0]!;
    if (path === "/robots.txt") return robots === null ? { status: 404, body: "No" } : { type: "text/plain", body: robots };
    if (path === "/sitemap.xml") return robots?.includes("Disallow: /\n") || robots === null ? { status: 404, body: "No" } : { type: "application/xml", body: "<urlset></urlset>" };
    return home();
  });
  try {
    const { audit } = await auditor(engine, proxy, { allowPrivate: true })(web.base, () => {}, new AbortController().signal);
    return { audit, of: Object.fromEntries(audit.checks.map((c) => [c.id, c])), sent: web.to("/sent").length, checks: audit.checks };
  } finally { web.close(); }
}

test("a careless site", async () => {
  const { of, sent } = await look(careless, "User-agent: *\nDisallow: /\n"), is = (id: string) => of[id]?.result;
  expect({ keys: is("keys"), zoom: is("zoom"), keyboards: is("keyboards"), autofill: is("autofill"), email: is("email"), cookies: is("cookies"), reject: is("reject"), rejected: is("rejected"), scripts: is("scripts"), robots: is("robots"), sitemap: is("sitemap"), data: is("data"), headers: is("headers") })
    .toEqual({ keys: "fail", zoom: "warning", keyboards: "warning", autofill: "warning", email: "warning", cookies: "warning", reject: "warning", rejected: "warning", scripts: expect.stringMatching(/fail|warning/), robots: "fail", sitemap: "warning", data: "warning", headers: "warning" });
  expect(of.cookies!.detail).toMatch(/2 cookies set before anyone chose/);
  expect(sent).toBe(0); // trying a wrong address never sends the form
}, 90_000);

test("a careful site", async () => {
  const { of, sent, checks } = await look(careful, "User-agent: *\nAllow: /\n"), is = (id: string) => of[id]?.result;
  expect({ keys: is("keys"), zoom: is("zoom"), keyboards: is("keyboards"), autofill: is("autofill"), email: is("email"), cookies: is("cookies"), reject: is("reject"), scripts: is("scripts"), robots: is("robots"), sitemap: is("sitemap"), data: is("data"), headers: is("headers") })
    .toEqual({ keys: "pass", zoom: "pass", keyboards: "pass", autofill: "pass", email: "pass", cookies: "pass", reject: undefined, scripts: "pass", robots: "pass", sitemap: "pass", data: "pass", headers: "pass" });
  expect(sent).toBe(0);
  const added = new Set(["axe", "keys", "zoom", "keyboards", "autofill", "email", "cookies", "reject", "rejected", "scripts", "robots", "sitemap", "data", "headers", "real"]);
  expect(checks.filter((c) => added.has(c.id)).every((c) => c.weight === 0)).toBe(true);
}, 90_000);

test("a site where the rules couldn't be tried says so", async () => {
  // The page takes the library's name for itself and never lets go.
  const { audit } = await look(() => page("", `<main><h1>Pots</h1><p>${"Clay pots. ".repeat(20)}</p></main><script>Object.defineProperty(window,"axe",{get(){return null},set(){},configurable:false})</script>`), null);
  expect([audit.access, audit.accessMissed]).toEqual([undefined, true]);
}, 90_000);

test("a broken rule keeps its WCAG criteria and up to three places", async () => {
  const { audit } = await look(() => page("", `<main><h1>Pots</h1>${'<div role="checkbox" tabindex="0" style="width:40px;height:40px"></div>'.repeat(5)}<p lang="zz-nope">${"Clay pots. ".repeat(20)}</p></main>`), null);
  const box = audit.access!.find((r) => r.id === "aria-toggle-field-name")!;
  expect(audit).not.toHaveProperty("accessMissed");
  expect(box).toMatchObject({ criteria: ["4.1.2"], places: 5, pages: 1 });
  expect(box.examples).toHaveLength(3);
  expect(box.examples[0]!.page).toMatch(/^http/);
  expect(box.examples[0]!.selector).toContain("div");
  expect(box.examples[0]!.snippet).toContain('role="checkbox"');
}, 90_000);

// Words that type themselves, on the page and inside the form, are no answer to a wrong address. The form's own words are, wherever it puts them.
const typing = `<p id=t>Increase re</p><script>setInterval(()=>{t.textContent=["Increase re","Redesign ch","Forecast sales"][Math.floor(performance.now()/200)%3]},50)</script>`;
const form = (inside: string, after = "") => page("", `<main><h1>Pots</h1><p>${"Clay pots. ".repeat(20)}</p>${typing}<form novalidate><label>Email <input name="email"></label><small id=s>Tip 1</small><script>setInterval(()=>{s.textContent="Tip "+["one","two","three"][Math.floor(performance.now()/200)%3]},50)</script>${inside}<button>Send</button></form>${after}</main>`);
test.each([
  ["says nothing", form(""), "warning", /says nothing about it/],
  ["shows a line that was hidden", form(`<em id=e hidden>That address looks wrong</em><script>document.querySelector("input").addEventListener("blur",(x)=>{e.hidden=x.target.value.includes("@")||!x.target.value})</script>`), "pass", /notices it: “That address looks wrong”/],
  ["says it in an alert elsewhere", form(`<script>document.querySelector("input").addEventListener("blur",(x)=>{if(x.target.value)document.getElementById("a").textContent="Check your email"})</script>`, "<div id=a role=alert></div>"), "pass", /notices it: “Check your email”/],
])("a form that %s", async (_, home, result, words) => {
  const { of } = await look(() => home, null);
  expect(of.email).toMatchObject({ result, detail: expect.stringMatching(words) });
}, 90_000);
