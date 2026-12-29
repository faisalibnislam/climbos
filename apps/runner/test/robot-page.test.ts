// A site that shows climbOS a check for robots says nothing about what its visitors see. The test ends before anyone is played, and nobody gets a bad grade for it.
import type { Browser } from "playwright";
import { afterAll, beforeAll, expect, test } from "vitest";
import { auditor, turnedAway } from "../src/audit.ts";
import { CloudBrowser, launch } from "../src/browser.ts";
import { startProxy, type Proxy } from "../src/net.ts";
import { Manners } from "../src/polite.ts";
import { server, type Answer } from "./site.ts";

let proxy: Proxy, engine: Browser;
beforeAll(async () => { proxy = await startProxy({ allowPrivate: true }); engine = await launch(proxy); });
afterAll(async () => { await engine.close(); await proxy.close(); });
const page = (title: string, body: string): Answer => ({ body: `<!DOCTYPE html><html lang="en"><head><title>${title}</title></head><body>${body}</body></html>` });
async function check(home: Answer) {
  const web = await server((r) => (r.path === "/" ? home : { status: 404, body: "No" }));
  try { return await auditor(engine, proxy, { allowPrivate: true })(web.base, () => {}, new AbortController().signal).then((r) => `read ${r.audit.pages.length}`, (e: Error) => e.message); } finally { web.close(); }
}

test("a check that stays ends the test and says what to change", async () => {
  expect(await check(page("Just a moment...", "<h1>shop.example</h1><p>Verify you are human by completing the action below.</p>"))).toMatch(/^The website didn’t open\. It showed a check for robots instead of the page\. Whoever runs 127\.0\.0\.1:\d+ can give climbOS access in the website’s project\. Then try again\.$/);
}, 60_000);
test("a check that clears by itself is waited for", async () => {
  expect(await check(page("Just a moment...", `<p>Checking your browser</p><script>setTimeout(() => { document.title = "Shop"; document.body.innerHTML = "<h1>Tea in tins</h1>"; }, 2500)</script>`))).toBe("read 1");
}, 60_000);
test("a short page with a check for its form, or that only writes about one, is the site itself", async () => {
  expect(await check(page("Studio", `<h1>We build shops</h1><iframe src="https://challenges.cloudflare.com/x" title="Check"></iframe><form><input aria-label="Email"><button>Ask</button></form>`))).toBe("read 1");
  expect(await check(page("Lockwell", "<h1>A security check for your office</h1><p>We test locks.</p>"))).toBe("read 1");
}, 90_000);

test("a rival's check is taken for a no at its first answer, and never run, even when it would clear by itself", async () => {
  // One real site's check cleared and loaded the page again, with half of its scripts missing: buyers saw no headline and held it against the site.
  for (const headers of [{ "x-vercel-mitigated": "challenge" }, { "cf-mitigated": "challenge" }, { "x-amzn-waf-action": "captcha" }] as Record<string, string>[]) {
    const asked: string[] = [], web = await server((r) => {
      asked.push(r.path);
      if (r.path === "/robots.txt") return { type: "text/plain", body: "User-agent: *\nAllow: /" };
      return r.path === "/" && asked.filter((p) => p === "/").length === 1 ? { status: 403, headers, body: `<!doctype html><title>Security Checkpoint</title><script>fetch("/solve").then(() => location.reload())</script>` } : page("Shop", "<h1>Tea in tins</h1>");
    });
    const b = await CloudBrowser.open(engine, "desktop", "none", proxy, undefined, null, "en-US", undefined, undefined, new Manners({ allowPrivate: true }));
    try {
      await b.open(web.base);
      expect(b.said).toBe("no");
      await expect(turnedAway(b)).rejects.toThrow();
      expect(asked).toEqual(["/robots.txt", "/"]);
    } finally { await b.close(); web.close(); }
  }
}, 60_000);
