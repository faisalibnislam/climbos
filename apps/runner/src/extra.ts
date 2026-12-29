// Collects what the ungraded checks need. Each part may fail on its own: a check that couldn't be made is left out, and the test goes on.
import { cutOut, extraScripts, robotsSitemaps, ruledElsewhere, text, withoutElements, withoutTags, type Extra, type Facts } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import type { Badge } from "./badge.ts";
import { CloudBrowser } from "./browser.ts";
import { axe } from "./heard.ts";
import { fetchText, resolve, type Proxy, type Reach } from "./net.ts";
import type { Manners } from "./polite.ts";

type Rule = NonNullable<Extra["rules"]>[number];

/** One page after another, while the browser is there anyway. */
export class Gather {
  readonly extra: Extra = { facts: [] };
  private rules = new Map<string, Rule>();
  private passed = 0; private looked = 0;
  async page(b: CloudBrowser) {
    const facts = await b.run<Facts>(extraScripts.facts);
    if (facts) this.extra.facts.push(facts);
    const r = await b.rules(axe, ruledElsewhere);
    if (!r) return;
    this.looked++;
    this.passed = Math.max(this.passed, r.passed + r.broken.length);
    for (const x of r.broken) { const known = this.rules.get(x.id); this.rules.set(x.id, known ? { ...known, places: known.places + x.places, pages: known.pages + 1, examples: [...(known.examples ?? []), ...x.examples].slice(0, 3) } : { ...x, pages: 1 }); }
  }
  async finish(o: { url: string; desktop: CloudBrowser; engine: Engine; proxy: Proxy; reach: Reach; signal: AbortSignal; signedIn: boolean; speedKey?: string; /** The site isn't the team's own. */ manners?: Manners; badge?: Badge }): Promise<Extra> {
    const { extra } = this, { desktop: b } = o, part = async (work: () => Promise<void>) => { try { o.signal.throwIfAborted(); await work(); } catch (e) { o.signal.throwIfAborted(); console.error("check", e instanceof Error ? e.message.split("\n")[0] : e); } };
    if (this.looked) { const order = ["critical", "serious", "moderate", "minor"]; extra.rules = [...this.rules.values()].sort((x, y) => order.indexOf(x.impact) - order.indexOf(y.impact) || y.places - x.places); extra.rulesPassed = this.passed; }
    // That check presses a form's button, and no form of somebody else's site is sent.
    if (!o.manners) await part(async () => { extra.wrongEmail = await wrongEmail(b, extra.facts); });
    await part(async () => { await b.open(o.url); extra.keys = await walk(b); });
    await part(async () => { await b.resize(320, 256); const w = await b.run<number>(extraScripts.width); if (w !== null) extra.zoom = Math.max(0, Math.round(w)); await b.resize(1280, 800); });
    // A signed-in browser carries its own cookies, and its first page isn't what a newcomer gets.
    if (!o.signedIn) await part(async () => { extra.cookies = await cookies(o.engine, o.proxy, o.url, o.signal, o.manners, o.badge); });
    await part(async () => {
      const page = await fetchText(o.url, text.agents.desktop, o.reach), robots = await fetchText(new URL("/robots.txt", o.url).href, text.agents.desktop, o.reach, 500_000), map = await fetchText(new URL("/sitemap.xml", o.url).href, text.agents.desktop, o.reach, 100_000);
      if (!page || page.status >= 400) return;
      const words = robots?.status === 200 && !/^\s*</.test(robots.text) ? robots.text : null;
      extra.raw = { letters: plain(page.text).length, headers: page.headers, robots: words, sitemap: (map?.status === 200 && /<(urlset|sitemapindex)/.test(map.text)) || robotsSitemaps(words ?? "").length > 0 || (o.reach.may && (await o.reach.may(new URL("/sitemap.xml", o.url).href)) !== "yes" ? null : false) };
    });
    if (o.speedKey && !o.signedIn && !o.reach.allowPrivate && !o.reach.host) await part(async () => { extra.real = await realSpeed(o.url, o.speedKey!); });
    return extra;
  }
}
/** What someone reads in a page's own HTML. */
export const plain = (html: string) => withoutTags(cutOut(withoutElements(html, "script|style|noscript|template|svg|head", " "), /<!--/g, () => "-->", " "), " ").replace(/&[a-z#\d]+;/gi, "x").replace(/\s+/g, " ").trim();

async function wrongEmail(b: CloudBrowser, facts: Facts[]): Promise<Extra["wrongEmail"]> {
  const at = facts.find((f) => f.emailForms > 0);
  if (!at) return null;
  await b.open(at.url);
  const r = await b.run<{ answered: boolean; words: string }>(extraScripts.wrongEmail);
  return r && { page: at.title || at.url, ...r };
}

async function walk(b: CloudBrowser): Promise<Extra["keys"]> {
  await b.run<number>(extraScripts.beforeKeys);
  const seen = new Map<string, number>(), unseen: string[] = [], hidden: string[] = [];
  let trapped = false, stops = 0;
  for (let n = 0; n < 60; n++) {
    await b.press("tab");
    const at = await b.run<{ key: string; name: string; shows: boolean; hidden: boolean }>(extraScripts.atKey);
    if (!at) { if (stops) break; continue; }
    const before = seen.get(at.key);
    // Back at the first stop is the end of the page. Back at a later one means the focus is going in circles.
    if (before !== undefined) { trapped = before > 0 && n - before > 1; break; }
    seen.set(at.key, stops++);
    if (!at.shows) unseen.push(at.name);
    if (at.hidden) hidden.push(at.name);
  }
  return { stops, unseen, hidden, trapped };
}

type Banner = { banner: boolean; accept: string; reject: string; smaller: boolean };
async function cookies(engine: Engine, proxy: Proxy, url: string, signal: AbortSignal, manners?: Manners, badge?: Badge): Promise<Extra["cookies"]> {
  const b = await CloudBrowser.open(engine, "desktop", "none", proxy, signal, null, undefined, undefined, undefined, manners, { badge });
  try {
    await b.open(url);
    await new Promise((go) => setTimeout(go, 2500)); // banners and measuring scripts often come late
    const before = await b.cookies(), seen = await b.run<Banner>(extraScripts.banner, { press: false });
    if (!seen) return undefined;
    let after: string[] | null = null;
    if (seen.reject) { await b.run(extraScripts.banner, { press: true }); await b.settle(Date.now()); await b.open(url); await new Promise((go) => setTimeout(go, 1500)); after = await b.cookies(); }
    return { before, banner: seen.banner, accept: seen.accept, reject: seen.reject, rejectSteps: seen.smaller ? 1 : 0, after };
  } finally { await b.close(); }
}

/** Google's public figures from people who use Chrome. This sends the address to Google, so private and signed-in sites are left out. */
export async function realSpeed(url: string, key: string, at = "https://chromeuxreport.googleapis.com/v1/records:queryRecord"): Promise<Extra["real"]> {
  const u = new URL(url);
  await resolve(u.hostname); // refuses private addresses
  type Answer = { record?: { metrics?: Record<string, { percentiles?: { p75?: number | string } }> } };
  for (const body of [{ url: u.origin + u.pathname }, { origin: u.origin }]) {
    const r = await fetch(`${at}?key=${encodeURIComponent(key)}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (r.status === 404) continue;
    if (!r.ok) throw new Error(`Google's speed figures answered ${r.status}`);
    const m = ((await r.json()) as Answer).record?.metrics ?? {}, p = (k: string) => { const v = m[k]?.percentiles?.p75; return v == null ? null : Number(v); }, lcp = p("largest_contentful_paint"), inp = p("interaction_to_next_paint");
    return { lcp: lcp === null ? null : lcp / 1000, inp: inp === null ? null : inp / 1000, cls: p("cumulative_layout_shift"), whole: "origin" in body };
  }
  return null;
}
