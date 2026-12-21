// Measures the site itself, without Claude: the home page on desktop and phone, and pages linked from it.
// Five pages unless the test asks for more; a longer crawl stays on the same site and respects robots.txt.
import { extraChecks, judge, judgeLinks, linksToCheck, pagesOf, pagesToVisit, robotsAllow, speedScript, text, trustSigns, USUAL_PAGES, type Auditor, type Link, type Measured, type PageSpeed } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import { CannotOpen, CloudBrowser } from "./browser.ts";
import { Gather } from "./extra.ts";
import { fetchText, linkStatus, type Proxy, type Reach } from "./net.ts";

/** Pages past this many are checked on desktop only. Pages past the usual few keep less of their text. */
const PHONE_PAGES = 10, TEXT_PAST_USUAL = 3000;
/** A long crawl stops here even if pages are left. */
const CRAWL_MINUTES = 6;

type Speed = { load: number | null; fcp: number | null; lcp: number | null; cls: number | null };

export const auditor = (engine: Engine, proxy: Proxy, reach: Reach = {}, signIn: string | null = null, maxPages = USUAL_PAGES, speedKey = process.env.CRUX_KEY): Auditor => async (url, progress, signal) => {
  const desktop = await CloudBrowser.open(engine, "desktop", "none", proxy, signal, signIn), phone = await CloudBrowser.open(engine, "phone", "none", proxy, signal, signIn);
  const most = pagesOf(maxPages), speed: PageSpeed[] = [];
  const timed = async (b: CloudBrowser, at: string, device: PageSpeed["device"]) => { const s = await b.run<Speed>(speedScript); if (s) speed.push({ url: at, device, ...s }); };
  try {
    progress("Opening the home page");
    const seconds = await desktop.open(url);
    if (desktop.status >= 400) throw new CannotOpen(desktop.status === 403 || desktop.status === 429 ? `The server refused the visit (error ${desktop.status}). It may block automated browsers.` : `The server answered with error ${desktop.status}.`);
    const homeDesktop = (await desktop.picture()).jpeg, home = await desktop.measure<Measured>();
    if (!home) throw new CannotOpen("The page couldn’t be read.");
    await timed(desktop, home.url, "desktop");
    const links = await desktop.links<Link>(), measured = [home], onPhone: Measured[] = [], pages = [{ url: home.url, title: home.title, text: await desktop.text(), loadSeconds: seconds }];
    const more = new Gather();
    await more.page(desktop);
    const look = async (address: string) => { await phone.open(address); const m = await phone.measure<Measured>(); if (m) { onPhone.push(m); await timed(phone, m.url, "phone"); } };
    await look(url);
    const homePhone = (await phone.picture()).jpeg;
    // A longer crawl asks robots.txt first. The usual few pages are what a visitor reaches from the menu anyway.
    let allowed = (_: string) => true;
    if (most > USUAL_PAGES) {
      const r = await fetchText(new URL("/robots.txt", home.url).href, text.agents.desktop, reach, 500_000).catch(() => null), words = r?.status === 200 && !/^\s*</.test(r.text) ? r.text : null;
      allowed = (path) => robotsAllow(words, path);
    }
    const tried = [home.url], until = Date.now() + CRAWL_MINUTES * 60_000;
    while (measured.length < most && Date.now() < until) {
      // The menu first, then whatever the pages checked so far link to.
      const next = pagesToVisit(links, home.url, 1, tried, allowed)[0];
      if (!next) break;
      tried.push(next);
      signal.throwIfAborted();
      const path = new URL(next).pathname;
      progress(most > USUAL_PAGES ? `Checking ${path} (${measured.length + 1} of up to ${most})` : `Checking ${path}`);
      try {
        const loadSeconds = await desktop.open(next), m = desktop.status < 400 ? await desktop.measure<Measured>() : null;
        if (!m) continue;
        await timed(desktop, m.url, "desktop");
        measured.push(m);
        const words = await desktop.text();
        pages.push({ url: m.url, title: m.title, text: pages.length < USUAL_PAGES ? words : words.slice(0, TEXT_PAST_USUAL), loadSeconds });
        links.push(...(await desktop.links<Link>()));
        await more.page(desktop);
        if (onPhone.length < PHONE_PAGES) await look(next);
      } catch (e) { signal.throwIfAborted(); if (!(e instanceof CannotOpen)) throw e; }
    }
    progress("Testing links");
    const waiting = linksToCheck(links), answers: { url: string; status: number }[] = [];
    await Promise.all(Array.from({ length: 6 }, async () => { for (let l = waiting.shift(); l && !signal.aborted; l = waiting.shift()) answers.push({ url: l, status: await linkStatus(l, text.agents.desktop, reach) }); }));
    signal.throwIfAborted();
    const errors = [...new Set([...desktop.errors, ...phone.errors])].sort();
    progress("Checking forms, cookies and the keyboard");
    const extra = await more.finish({ url, desktop, engine, proxy, reach, signal, signedIn: signIn !== null, speedKey }), trust = trustSigns(extra.facts);
    return { audit: { pages, checks: [...judge(measured, onPhone, judgeLinks(answers), errors, speed), ...extraChecks(extra)], ...(trust ? { trust } : {}), ...(speed.length ? { speed } : {}) }, homeDesktop, homePhone };
  } finally { await Promise.allSettled([desktop.close(), phone.close()]); }
};
