// Measures the site itself, without Claude: the home page on desktop and phone, and pages linked from it.
// Five pages unless the test asks for more; a longer crawl stays on the same site and respects robots.txt.
import { REFUSES } from "@climbos/cloud/robots";
import { accessOf, craftChecks, cutUnits, deadLinks, extraChecks, judge, judgeLinks, linksToCheck, pagesOf, pagesToVisit, robotsRules, sameSite, speedScript, text, translatedChecks, trustSigns, USUAL_PAGES, type Auditor, type Check, type Link, type Measured, type PageSpeed, type Refusal, type Setup } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import type { Badge } from "./badge.ts";
import { CannotOpen, CloudBrowser } from "./browser.ts";
import { CraftGather } from "./craft.ts";
import { Gather } from "./extra.ts";
import { onlyACheck, robotCheck } from "./live.ts";
import { fetchText, linkStatus, type Proxy, type Reach } from "./net.ts";
import { UNSURE, type Manners, type Said } from "./polite.ts";

/** Pages past this many are checked on desktop only. Pages past the usual few keep less of their text. */
const PHONE_PAGES = 10, TEXT_PAST_USUAL = 3000;
/** A long crawl stops here even if pages are left. */
const CRAWL_MINUTES = 6;
/** The longest one page of the crawl may take; never past the crawl's end. */
const PAGE_SECONDS = 60;
class PageTimeout extends Error {}
/** Waits for one page's work, but no longer than `ms`. A page that runs late is left behind and the crawl ends. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  work.catch(() => {}); // a page left behind may still fail later
  try { return await Promise.race([work, new Promise<never>((_, no) => { timer = setTimeout(() => no(new PageTimeout()), ms); })]); }
  finally { clearTimeout(timer); }
}

type Speed = { load: number | null; fcp: number | null; lcp: number | null; cls: number | null };

/** Checks a website at an address. The engine hands it the whole setup; pass it `setup.url`. */
export type SiteAuditor = (url: string, progress: (text: string) => void, signal: AbortSignal) => ReturnType<Auditor>;

/** Ends the test before anyone is played when the site turns visits away, or when nobody can tell. */
const refused = (said: Said) => { if (said !== "yes") throw new Error(said === "no" ? REFUSES : UNSURE); };
/** The same for the page a browser has just opened: closed by robots.txt after a redirect, refused by the server, or a check for robots. */
export async function turnedAway(b: CloudBrowser) {
  refused(b.said);
  if ([401, 403, 429].includes(b.status) || robotCheck(`${(await b.state()).title}\n${await b.text()}`, b.tab.frames().map((f) => f.url()))) refused("no");
}
/** What is wrong and what helps, when a check or a firewall keeps climbOS out of the team's own site. `saw` is what it showed. */
export async function turnedOut(b: CloudBrowser, saw: "check" | number): Promise<CannotOpen> {
  const at = b.tab.url(), host = URL.canParse(at) ? new URL(at).host : "the site", key = b.badge?.keyFor ?? null;
  const shop = b.shop || (await b.run<boolean>("return Boolean(window.Shopify) || /(^|[/.])cdn\\.shopify\\.com\\//.test(document.documentElement.outerHTML.slice(0, 300000))")) === true;
  const refused: Refusal = { host, ...(shop ? { shop: true } : {}), ...(key ? { key } : {}) }, seen = saw === "check" ? "It showed a check for robots instead of the page." : `The server refused the visit (error ${saw}). It may block automated browsers.`;
  if (!key) return new CannotOpen(`${seen} Whoever runs ${host} can give climbOS access in the website’s project. Then try again.`, refused);
  if (key !== host) return new CannotOpen(`${seen} The visit ended up on ${host}, and the access set up is for ${key}. Make one for ${host}, then try again.`, refused);
  return new CannotOpen(`${saw === "check" ? "It still showed a check for robots" : `The server still refused the visit (error ${saw})`}, although climbOS sent the access set up for ${key}. That access may have ended or not match. Make a new one, then try again.`, refused);
}
/** Waits for a check for robots on the team's own site to clear by itself. When it stays, everyone would see it instead of the site, so the test ends here. */
export async function pastCheck(b: CloudBrowser, signal: AbortSignal) {
  const asks = async () => onlyACheck(`${(await b.state()).title}\n${await b.text()}`);
  for (let n = 0; await asks(); n++) {
    if (n === 5) throw await turnedOut(b, "check");
    signal.throwIfAborted(); await new Promise((done) => setTimeout(done, 2000));
  }
}
/** Asks a site that isn't the team's own again, for a test that goes on after a restart. A page that only doesn't open is left to the visits, as it always is. */
export async function stillWelcome(engine: Engine, proxy: Proxy, manners: Manners, url: string, signal: AbortSignal, badge?: Badge): Promise<void> {
  refused(await manners.may(url, signal));
  try {
    const b = await CloudBrowser.open(engine, "desktop", "none", proxy, signal, null, undefined, undefined, undefined, manners, { badge });
    try { await b.open(url); await turnedAway(b); } finally { await b.close(); }
  } catch (e) { signal.throwIfAborted(); if (!(e instanceof CannotOpen)) throw e; }
}

/** `manners` is for a site that isn't the team's own, `translated` for a page checked for its language, and `badge` for what the site is shown about who visits. */
export const auditor = (engine: Engine, proxy: Proxy, from: Reach = {}, signIn: string | null = null, maxPages = USUAL_PAGES, speedKey = process.env.CRUX_KEY, o: { manners?: Manners; translated?: Setup["translated"]; badge?: Badge; /** The longest one of the small checks may take, in milliseconds. */ patience?: number } = {}): SiteAuditor => async (url, progress, signal) => {
  const { manners, translated, badge } = o, reach: Reach = { ...from, signal, ...(badge ? { badge } : {}), ...(manners ? { may: (at: string) => manners.may(at, signal) } : {}) }, langs = new Map<string, string | null>();
  if (manners) refused(await manners.may(url, signal));
  const open = (device: "desktop" | "phone") => CloudBrowser.open(engine, device, "none", proxy, signal, signIn, undefined, undefined, undefined, manners, { badge });
  const desktop = await open("desktop"), phone = await open("phone").catch(async (e: unknown) => { await desktop.close().catch(() => {}); throw e; }), lang = async (at: string) => { if (translated) langs.set(at, await desktop.run<string>("return document.documentElement.lang")); };
  const small = new CraftGather(signal, o.patience); small.watch(desktop);
  let spare: CloudBrowser | undefined;
  const most = pagesOf(maxPages), speed: PageSpeed[] = [];
  const timed = async (b: CloudBrowser, at: string, device: PageSpeed["device"]) => { if (b.badge) return; /* see `measure` in browser.ts */ const s = await b.run<Speed>(speedScript); if (s) speed.push({ url: at, device, ...s }); };
  try {
    progress("Opening the home page");
    const seconds = await desktop.open(url);
    if (manners) await turnedAway(desktop);
    else await pastCheck(desktop, signal);
    if (desktop.status >= 400) throw manners || ![403, 429].includes(desktop.status) ? new CannotOpen(desktop.status === 403 || desktop.status === 429 ? `The server refused the visit (error ${desktop.status}). It may block automated browsers.` : `The server answered with error ${desktop.status}.`) : await turnedOut(desktop, desktop.status);
    const homeDesktop = (await desktop.picture()).jpeg, home = await desktop.measure<Measured>();
    if (!home) throw new CannotOpen("The page couldn’t be read.");
    await timed(desktop, home.url, "desktop");
    await lang(home.url);
    const links = await desktop.links<Link>(), measured = [home], onPhone: Measured[] = [], pages = [{ url: home.url, title: home.title, text: await desktop.text(), loadSeconds: seconds }];
    const more = new Gather();
    await more.page(desktop); await small.page(desktop);
    /** Measures the page on a phone too. Its words are the ones kept when a wide screen hides most of them, as a page of one full-screen scene does. */
    const look = async (address: string, kept: { text: string }) => {
      await phone.open(address);
      if (phone.said !== "yes") return;
      const m = await phone.measure<Measured>();
      if (!m) return;
      onPhone.push(m);
      await timed(phone, m.url, "phone");
      const words = await phone.text();
      if (words.length > kept.text.length * 1.5) kept.text = words;
    };
    await look(url, pages[0]!);
    const homePhone = (await phone.picture()).jpeg;
    await small.page(phone); await small.covers(phone);
    // A longer crawl asks robots.txt first. The usual few pages are what a visitor reaches from the menu anyway.
    // When robots.txt can't be read (a server error or no answer), nothing past those few is read.
    let allowed = (_: string) => true, crawl = most;
    if (most > USUAL_PAGES) {
      const rules = robotsRules(await fetchText(new URL("/robots.txt", home.url).href, text.agents.desktop, reach, 500_000).catch(() => null));
      allowed = rules.allowed;
      if (!rules.extra) crawl = USUAL_PAGES;
    }
    const tried = [home.url], until = Date.now() + CRAWL_MINUTES * 60_000;
    while (measured.length < crawl && Date.now() < until - 1000) {
      // The menu first, then whatever the pages checked so far link to.
      const next = pagesToVisit(links, home.url, 1, tried, allowed)[0];
      if (!next) break;
      tried.push(next);
      signal.throwIfAborted();
      if (manners && (await manners.may(next, signal)) !== "yes") continue;
      const path = new URL(next).pathname;
      progress(most > USUAL_PAGES ? `Checking ${path} (${measured.length + 1} of up to ${most})` : `Checking ${path}`);
      // Each page has its own time, so the crawl's end can't be passed by much.
      const budget = Math.min(PAGE_SECONDS * 1000, until - Date.now()), page = { late: false };
      try {
        await within(budget, (async () => {
          const loadSeconds = await desktop.open(next);
          // A page that sends the visit to another site isn't this site's: it isn't measured.
          if (page.late || desktop.said !== "yes" || desktop.status >= 400 || !sameSite((await desktop.state()).url, home.url)) return;
          const m = await desktop.measure<Measured>();
          if (page.late || !m || !sameSite(m.url, home.url)) return;
          const words = await desktop.text(), found = await desktop.links<Link>();
          if (page.late) return; // past its time: the crawl has moved on without it
          await timed(desktop, m.url, "desktop");
          await lang(m.url);
          measured.push(m);
          pages.push({ url: m.url, title: m.title, text: pages.length < USUAL_PAGES ? words : cutUnits(words, TEXT_PAST_USUAL), loadSeconds });
          links.push(...found);
          await more.page(desktop); await small.page(desktop);
          if (onPhone.length < PHONE_PAGES && !page.late) { await look(next, pages.at(-1)!); if (phone.said === "yes") await small.page(phone); }
        })());
      } catch (e) {
        signal.throwIfAborted();
        if (e instanceof PageTimeout) { page.late = true; break; }
        if (!(e instanceof CannotOpen)) throw e;
      }
    }
    progress("Testing links");
    const waiting = linksToCheck(links), answers: { url: string; status: number }[] = [];
    await Promise.all(Array.from({ length: 6 }, async () => { for (let l = waiting.shift(); l && !signal.aborted; l = waiting.shift()) { const status = await linkStatus(l, text.agents.desktop, reach); if (status >= 0) answers.push({ url: l, status }); } }));
    signal.throwIfAborted();
    const dead = deadLinks(links, answers, url);
    const errors = [...new Set([...desktop.errors, ...phone.errors])].sort();
    progress("Looking for small faults");
    const craft = await small.finish(desktop, url, reach, !!manners || signIn !== null);
    let faults: Check[] = [];
    // What a page says of itself can have any shape. The test goes on without these checks then.
    try { faults = craftChecks(craft); } catch (e) { console.error("craft", e instanceof Error ? e.message : e); }
    progress("Checking forms, cookies and the keyboard");
    // A page that hung its browser gets a new one for the rest.
    if (small.stuck) spare = await open("desktop");
    const extra = await more.finish({ url, desktop: spare ?? desktop, engine, proxy, reach, signal, signedIn: signIn !== null, speedKey, manners, badge }), trust = trustSigns(extra.facts);
    return { audit: { pages, checks: [...judge(measured, onPhone, judgeLinks(answers, url), errors, speed), ...extraChecks(extra), ...faults, ...(translated ? translatedChecks(translated, pages.map((p) => ({ url: p.url, text: p.text, lang: langs.get(p.url) ?? null }))) : [])], ...(dead.length ? { dead } : {}), ...(extra.rules ? { access: accessOf(extra) } : { accessMissed: true }), ...(trust ? { trust } : {}), ...(speed.length ? { speed } : {}) }, homeDesktop, homePhone };
  } finally { await Promise.allSettled([desktop.close(), phone.close(), spare?.close()]); }
};
