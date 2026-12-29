// Search check's look at a website: robots.txt first, then up to five pages, each as the server sends it and as a browser draws it. What it means is judged in the engine (searchCheck.ts); here it is only seen.
// Like a visit to a site that isn't the team's own: robots.txt is asked before every page, no form is sent and nothing is pressed. A site that turns the visit away gives a reason, and never a fault.
import { cutUnits, deadLinks, extraScripts, judgeLinks, type Link, linksToCheck, MOST_PAGE_WORDS, type PageFacts, pagesToVisit, robotsDigest, robotsSitemaps, sameSite, SEARCH_PAGES, searchScripts, type SeenPage, type SiteSeen, text } from "@climbos/engine";
import type { Browser as Engine, Page as Tab } from "playwright";
import { pastCheck } from "./audit.ts";
import { CannotOpen, CloudBrowser, NO_ANSWER, PRIVATE } from "./browser.ts";
import type { Doors } from "./doors.ts";
import { type Fetched, fetchText, linkStatus, type Proxy, type Reach } from "./net.ts";
import { Manners } from "./polite.ts";
import { TimeUp, within } from "./within.ts";

/** Pages that say the most about a business. */
const TELLING = /about|our-?story|who-?we|pricing|prices|plans|faq|help|how-?it|why|reviews|testimonials|customers|shipping|returns/i;
/** The menu's links first, and before those whatever is about the business. */
export const tellingFirst = (links: Link[]) => { const telling = (l: Link) => { try { return TELLING.test(`${new URL(l.href).pathname} ${l.text}`); } catch { return false; } }; return [...links.filter(telling).map((l) => ({ ...l, nav: true })), ...links.filter((l) => !telling(l))]; };

const AWAY = "Its robots.txt asks programs such as climbOS to stay away from this page. Let climbOS in there, then check again.", CHECKS = "It showed a check for robots instead of the page. Let climbOS through in your firewall or bot settings, then check again.";
/** What of the whole time new pages, one page and the links may take, how many links are tested, and what is read of a page, a robots.txt and a sitemap, in bytes. */
const PAGES_END = 0.75, LINKS_END = 0.9, ONE_PAGE = 25, FETCH = 12, MOST_LINKS = 40, MOST_HTML = 2_000_000, MOST_FOLDED = 8000, MOST_MAP = 200_000;
/** Answers that turn a visit away and say nothing about the page. */
const REFUSED = [401, 403, 429];

/** What came from a page, with every part of the kind and the length it should have: a page can change what its scripts say. */
function tidy(v: unknown): PageFacts | null {
  if (!v || typeof v !== "object") return null;
  const f = v as Record<string, unknown>, word = (x: unknown, most: number) => (typeof x === "string" ? cutUnits(x, most) : ""), many = (x: unknown, n: number, most: number) => (Array.isArray(x) ? x.slice(0, n).map((i) => word(i, most)).filter(Boolean) : []), count = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.round(x)) : 0), data = (f.data ?? {}) as Record<string, unknown>;
  return { title: word(f.title, 300), lang: word(f.lang, 40), description: word(f.description, 600), robots: (Array.isArray(f.robots) ? f.robots.slice(0, 10) : []).map((r: { for?: unknown; says?: unknown } | null) => ({ for: word(r?.for, 20), says: word(r?.says, 100) })), canonicals: many(f.canonicals, 4, 300), h1: many(f.h1, 6, 200), letters: count(f.letters), images: count(f.images), noAlt: count(f.noAlt), noAltExamples: many(f.noAltExamples, 6, 160), data: { types: many(data.types, 30, 60), broken: many(data.broken, 5, 160) } };
}
const isPage = (a: Fetched) => /html/i.test(a.headers["content-type"] ?? "text/html");
/** The most that is read of a Link header, in letters. */
const MOST_LINK = 8000;
/** The canonical address in a Link header, or nothing. Taken apart link by link and part by part: a pattern over all of it tries every way to split a hostile one. */
export function linked(header = ""): string {
  const all = header.slice(0, MOST_LINK);
  for (let at = all.indexOf("<"); at >= 0;) {
    const end = all.indexOf(">", at), next = end < 0 ? -1 : all.indexOf("<", end);
    if (end < 0) break;
    const says = all.slice(end + 1, next < 0 ? undefined : next).split(";").slice(1).some((part) => { const is = part.indexOf("="); return is > 0 && part.slice(0, is).trim().toLowerCase() === "rel" && part.slice(is + 1).toLowerCase().split(/[\s"',]/).includes("canonical"); });
    if (says) return all.slice(at + 1, end).slice(0, 500);
    at = next;
  }
  return "";
}

export async function readSite(o: { url: string; engine: Engine; proxy: Proxy; reach: Reach; doors: Doors; late: AbortSignal; /** In milliseconds. */ longest: number }): Promise<SiteSeen> {
  const { url, engine, late } = o, began = Date.now(), reach: Reach = { ...o.reach, signal: late }, manners = new Manners(reach, FETCH), agent = text.agents.desktop, left = (part: number) => (o.longest * part - (Date.now() - began)) / 1000;
  const polite: Reach = { ...reach, may: (at) => manners.may(at, late) };
  const out: SiteSeen = { start: url, closed: null, robots: null, sitemap: null, plain: null, pages: [], links: null };
  /** What the robots.txt of the site at this address said. Only the groups that matter are kept. */
  const rules = async (at: string) => { const file = await manners.file(at), said = file && file.status >= 200 && file.status < 300; out.robots = file && { status: file.status, text: said ? robotsDigest(file.text) : null }; return said ? robotsSitemaps(file.text) : []; };
  const host = new URL(url).hostname;
  await o.proxy.check(host);
  if (o.proxy.refused.has(host)) throw new CannotOpen(PRIVATE);
  const said = await manners.may(url, late);
  if (said !== "yes") {
    if (await manners.silent(url)) throw new CannotOpen(NO_ANSWER);
    await rules(url);
    return { ...out, closed: said === "no" ? AWAY : `Its robots.txt couldn’t be read${out.robots ? ` (error ${out.robots.status})` : ""}, so climbOS left its pages alone.` };
  }

  let links: Link[] = [], home = url, waiting: Promise<unknown> = Promise.resolve();
  const place = await o.doors.enter(late);
  let b: CloudBrowser | undefined, blank: Tab | undefined;
  try {
    b = await CloudBrowser.open(engine, "desktop", "none", o.proxy, late, null, undefined, undefined, undefined, manners);
    // Reads HTML that no script runs in, and that loads nothing. The page itself never comes near it.
    blank = await (await engine.newContext({ offline: true })).newPage();
    const browser = b, reader = blank, sentAs = async (html: string) => tidy(await reader.evaluate(([script, words]) => new Function("html", script!)(words) as unknown, [searchScripts.facts, html] as const).catch(() => null));
    const draw = async (raw: Fetched | null, at: string): Promise<SeenPage> => {
      place.drawn();
      const { url: here, title } = await browser.state(), drawn = tidy(await browser.run(searchScripts.facts, { html: null })), shown = await browser.words(MOST_PAGE_WORDS + 1), hidden = (await browser.run<string>(searchScripts.folded, { most: MOST_FOLDED + 1 })) ?? "", banner = await browser.run<{ banner: boolean }>(extraScripts.banner, { press: false });
      // What is folded away, such as the answers of a FAQ, keeps its place: a long page is cut before it.
      const folded = cutUnits(hidden, MOST_FOLDED), words = cutUnits(shown, MOST_PAGE_WORDS - folded.length - 1), more = words.length < shown.length || folded.length < hidden.length;
      const own = raw && raw.status < 400 && isPage(raw) ? raw : null;
      return { url: here || at, status: 200, hops: own?.hops.slice(0, 12) ?? [], tags: own?.tags.slice(0, 10).map((t) => t.slice(0, 300)) ?? [], link: linked(own?.headers.link), whole: own?.whole ?? true, sent: own ? await sentAs(own.text) : null, drawn, title: cutUnits(title, 300), text: [words, folded].filter((t) => t.trim()).join("\n"), ...(more ? { more: true as const } : {}), cookies: banner?.banner === true };
    };

    const raw = await fetchText(url, agent, polite, MOST_HTML, FETCH);
    late.throwIfAborted();
    if (raw && raw.status < 400 && !isPage(raw)) throw new CannotOpen("That address isn’t a web page.");
    await b.open(url);
    // The study's own page stands there now in place of the site's.
    if (b.said !== "yes") { const at = b.tab.url(), asked = await manners.may(at, late); await rules(at); return { ...out, closed: asked === "no" ? AWAY : asked === "yes" ? CHECKS : "The robots.txt of the site it leads to couldn’t be read, so climbOS left its pages alone." }; }
    if (REFUSED.includes(b.status)) { await rules(url); return { ...out, closed: `The server turned climbOS away (error ${b.status}). It may block automated visits. Let climbOS through in your firewall or bot settings, then check again.` }; }
    if (b.status >= 400) throw new CannotOpen(`The server answered with error ${b.status}.`);
    try { await pastCheck(b, late); } catch (e) { if (!(e instanceof CannotOpen)) throw e; await rules(url); return { ...out, closed: CHECKS }; }
    out.pages.push(await draw(raw, url));
    home = out.pages[0]!.url;
    links = await b.links<Link>();

    const origin = new URL(home).origin, maps = (await manners.may(home, late), await rules(home));
    waiting = Promise.allSettled([
      (async () => {
        const named = maps.find((m) => URL.canParse(m, origin)), at = named ? new URL(named, origin).href : `${origin}/sitemap.xml`, map = await fetchText(at, agent, polite, MOST_MAP, FETCH);
        // A packed sitemap isn't unpacked, and a list of addresses is one too.
        out.sitemap = map ? { at, named: Boolean(named), status: map.status, good: map.status < 300 && (/<(urlset|sitemapindex)\b/i.test(map.text) || /\.gz$/i.test(new URL(at).pathname) || /^\s*https?:\/\/\S+\s*$/im.test(map.text.slice(0, 2000))) } : named ? { at, named: true, status: 0, good: false } : null;
      })(),
      (async () => { if (home.startsWith("https:")) { const loose = await fetchText(home.replace(/^https:/, "http:"), agent, polite, 1000, FETCH); if (loose) out.plain = { url: loose.url, status: loose.status }; } })(),
    ]);

    const ordered = tellingFirst(links), tried = [url, home];
    while (out.pages.length < SEARCH_PAGES && tried.length <= 3 * SEARCH_PAGES && left(PAGES_END) > 2) {
      const next = pagesToVisit(ordered, home, 1, tried)[0];
      if (!next) break;
      tried.push(next);
      try {
        const seen = await within(Math.min(ONE_PAGE, left(PAGES_END)), (async () => {
          if ((await manners.may(next, late)) !== "yes") return null;
          const got = await fetchText(next, agent, polite, MOST_HTML, FETCH);
          if (!got || !sameSite(got.url, home) || out.pages.some((p) => p.url === got.url)) return null;
          // A page that is gone is a dead link, which is told below.
          if (got.status >= 400) return [...REFUSED, 404, 410, 503].includes(got.status) ? null : ({ url: got.url, status: got.status, hops: got.hops.slice(0, 12), tags: [], link: "", whole: true, sent: null, drawn: null, title: "", text: "", cookies: false } satisfies SeenPage);
          if (!isPage(got)) return null;
          await browser.open(next);
          if (browser.said !== "yes" || browser.status >= 400) return null;
          return await draw(got, next);
        })(), late);
        if (seen && sameSite(seen.url, home) && !out.pages.some((p) => p.url === seen.url)) out.pages.push(seen);
      } catch (e) { if (late.aborted) throw e; if (e instanceof TimeUp) break; if (!(e instanceof CannotOpen)) throw e; }
    }
  } finally { await Promise.allSettled([b?.close(), blank?.context().close()]); place.leave(); }

  // The site's own links first: those are the ones its owner can put right.
  const all = linksToCheck(links.filter((l) => /^https?:/.test(l.href))), line = [...all.filter((l) => sameSite(l, home)), ...all.filter((l) => !sameSite(l, home))].slice(0, MOST_LINKS), answers: { url: string; status: number }[] = [], until = AbortSignal.any([late, AbortSignal.timeout(Math.max(1, Math.round(left(LINKS_END) * 1000)))]);
  const asks: Reach = { ...reach, signal: until, may: async (at) => (sameSite(at, home) ? await manners.may(at, late) : "yes") };
  await Promise.all([waiting, ...Array.from({ length: 6 }, async () => { for (let l = line.shift(); l && !until.aborted; l = line.shift()) { const status = await linkStatus(l, agent, asks); if (status >= 0) answers.push({ url: l, status }); } })]);
  late.throwIfAborted();
  const { tested, unclear } = judgeLinks(answers, home);
  return { ...out, links: { tested, unclear, dead: deadLinks(links, answers, home).slice(0, 10) } };
}
