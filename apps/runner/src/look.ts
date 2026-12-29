// Reads websites for Marketing critics and for Search check (site-check.ts). A few pages in words alone, for a business brief. And one look at one page, for a review: its words and a few screens, on a computer and then on a phone. It is opened once on each, like by anyone, and nothing on it is pressed. Beside it, further pages and rivals: words and one screen of each, on a computer.
// The same proxy, the same refusal of private addresses and the same line for memory as a visit.
import { BRIEF_PAGES, pagesToVisit, REVIEW_MOST, sameSite, webAddress, type Link, type PageRead, type SitePage, type SiteSeen } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import { pastCheck } from "./audit.ts";
import { CannotOpen, CloudBrowser, launch } from "./browser.ts";
import { doors, type Doors } from "./doors.ts";
import { robotCheck } from "./live.ts";
import type { Proxy, Reach } from "./net.ts";
import { Manners, type Said } from "./polite.ts";
import { readSite, tellingFirst } from "./site-check.ts";

export type PageSeen = { url: string; title: string; text: string; shots: { id: string; device: "desktop" | "phone"; at: "top" | "down"; /** Base64. */ jpeg: string }[] };
export class LookError extends Error { constructor(readonly code: "busy" | "invalid" | "closed" | "late", message: string) { super(message); } }
/** How many screens of the page on each device, the most of its words, and the longest it may take. */
const SCREENS = { desktop: 3, phone: 2 } as const, MOST_TEXT = 60_000, LONGEST = 100_000;
/** One more page to read beside it. A rival isn't the team's own, so it is opened only as its robots.txt asks. */
export type Also = { url: string; rival?: boolean };
/**
 * The most of them, how many are open at once and how much of their words is sent on. `each` is how long one may take once it is its turn, and `all` how long they have together, the wait in the line for memory included: less than the
 * page itself may take, so that they never make a review later. Three at once leave the phone's look at the page a place in that line soon.
 */
const ALSO = { most: REVIEW_MOST.pages + REVIEW_MOST.rivals, atOnce: 3, text: 10_000, each: 30_000, all: 60_000 };
const welcome = (said: Said) => { if (said !== "yes") throw new CannotOpen(said === "no" ? "This website asks automated visitors to stay away, so climbOS didn’t read it." : "climbOS couldn’t read this website’s robots.txt, so it didn’t open it."); };
/** What went wrong with a page, since only one was asked for and not a website. */
const ofPage = (e: CannotOpen) => e.message.replace("The website didn’t open.", "The page didn’t open.");

const answered = (b: CloudBrowser) => { if (b.status >= 400) throw new CannotOpen(b.status === 403 || b.status === 429 ? `The server refused the visit (error ${b.status}). It may block automated browsers.` : `The server answered with error ${b.status}.`); };

export class Looks {
  private now = 0;
  constructor(private proxy: Proxy, private o: { most?: number; start?: () => Promise<Engine>; doors?: Doors; longest?: number; each?: number; /** What may be fetched without a browser. */ reach?: Reach } = {}) {}
  get count() { return this.now; }
  /** Up to `most` pages of a website, in words. One that doesn't open is passed over, except the first. */
  site(address: string, most: number): Promise<SitePage[]> {
    return this.inside(address, async (url, engine, late) => {
      const place = await (this.o.doors ?? doors).enter(late);
      let b: CloudBrowser | undefined;
      try {
        b = await CloudBrowser.open(engine, "desktop", "none", this.proxy, late);
        await b.open(url); await pastCheck(b, late); answered(b);
        const read = async () => { place.drawn(); const { url: at, title } = await b!.state(); return { url: at, title, text: await b!.words(MOST_TEXT) }; };
        const pages = [await read()], links = tellingFirst(await b.links<Link>()), tried: string[] = [pages[0]!.url];
        while (pages.length < Math.min(most, BRIEF_PAGES) && !late.aborted) {
          const next = pagesToVisit(links, pages[0]!.url, 1, tried)[0];
          if (!next || tried.length > 2 * BRIEF_PAGES) break;
          tried.push(next);
          try { await b.open(next); answered(b); const p = await read(); if (sameSite(p.url, pages[0]!.url) && p.text.trim() && !pages.some((x) => x.url === p.url)) pages.push(p); } catch (e) { if (late.aborted) break; if (!(e instanceof CannotOpen)) throw e; }
        }
        if (pages.every((p) => !p.text.trim())) throw new CannotOpen("The page has no words that can be read.");
        return pages;
      } finally { await b?.close().catch(() => {}); place.leave(); }
    });
  }
  /** What search engines and AI assistants meet on a website: its robots.txt, and up to five pages as they are sent and as they are drawn. */
  check(address: string): Promise<SiteSeen> {
    return this.inside(address, (url, engine, late) => readSite({ url, engine, late, proxy: this.proxy, reach: this.o.reach ?? {}, doors: this.o.doors ?? doors, longest: this.o.longest ?? LONGEST }));
  }
  page(address: string): Promise<PageSeen> {
    return this.inside(address, (url, engine, late) => this.look(url, engine, late));
  }
  /** The page with others beside it, or only the others. One of those that can't be read, or is late, says why and stops nothing. */
  pages(address: string | null, also: readonly Also[]): Promise<Partial<PageSeen> & { also: PageRead[] }> {
    return this.inside(address, async (url, engine, late) => {
      // The page itself goes into the line first.
      const over = new AbortController(), page = url === null ? {} : this.look(url, engine, late), others = this.others(also.slice(0, ALSO.most), engine, AbortSignal.any([late, over.signal, AbortSignal.timeout(ALSO.all)]));
      try { return { ...(await page), also: await others }; }
      catch (e) { over.abort(); await others; throw e; }
    });
  }
  private async others(also: readonly Also[], engine: Engine, late: AbortSignal): Promise<PageRead[]> {
    const manners = new Manners(this.o.reach), out: PageRead[] = [], line = [...also.entries()];
    await Promise.all(Array.from({ length: ALSO.atOnce }, async () => { for (let next = line.shift(); next; next = line.shift()) out[next[0]] = await this.other(next[1], engine, late, manners); }));
    return out;
  }
  private async other({ url: asked, rival }: Also, engine: Engine, late: AbortSignal, manners: Manners): Promise<PageRead> {
    let place: Awaited<ReturnType<Doors["enter"]>> | undefined, b: CloudBrowser | undefined, own = late;
    try {
      const url = webAddress(asked);
      if (!url) throw new CannotOpen("That isn’t a web address.");
      if (rival) welcome(await manners.may(url, late));
      place = await (this.o.doors ?? doors).enter(late);
      own = AbortSignal.any([late, AbortSignal.timeout(this.o.each ?? ALSO.each)]);
      b = rival ? await CloudBrowser.open(engine, "desktop", "none", this.proxy, own, null, undefined, undefined, undefined, manners) : await CloudBrowser.open(engine, "desktop", "none", this.proxy, own);
      await b.open(url);
      if (rival) welcome(b.said); else await pastCheck(b, own);
      answered(b);
      const at = await b.state(), text = await b.words(ALSO.text);
      if (rival && robotCheck(`${at.title}\n${text}`, b.tab.frames().map((f) => f.url()))) throw new CannotOpen("It showed a check for robots instead of the page.");
      if (rival && !text.trim()) throw new CannotOpen("The page has no words that can be read.");
      const jpeg = Buffer.from((await b.picture()).jpeg).toString("base64");
      return { asked, url: at.url, title: at.title, text, jpeg };
    } catch (e) {
      if (!own.aborted && !(e instanceof CannotOpen)) console.error("look", e instanceof Error ? e.message : e);
      return { asked, error: own.aborted ? "The page took too long to open." : e instanceof CannotOpen ? e.why : "It opened, but it couldn’t be read." };
    } finally { await b?.close().catch(() => {}); place?.leave(); }
  }
  /** One place among those who read, one browser, and one end for how long it may take. */
  private async inside<A extends string | null, T>(address: A, work: (url: A, engine: Engine, late: AbortSignal) => Promise<T>): Promise<T> {
    const url = (address === null ? null : webAddress(address)) as A;
    if (address !== null && !url) throw new LookError("invalid", "That isn’t a web address.");
    if (this.now >= (this.o.most ?? 2)) throw new LookError("busy", "climbOS is reading other pages. Try again in a minute.");
    this.now++;
    const late = AbortSignal.timeout(this.o.longest ?? LONGEST);
    let engine: Engine | undefined;
    try {
      engine = await (this.o.start ?? (() => launch(this.proxy)))();
      return await work(url, engine, late);
    } catch (e) {
      if (late.aborted) throw new LookError("late", "The page took too long to open. Try again in a minute.");
      if (e instanceof CannotOpen) throw new LookError("closed", ofPage(e));
      throw e;
    } finally { this.now--; await engine?.close().catch(() => {}); }
  }
  private async look(url: string, engine: Engine, late: AbortSignal): Promise<PageSeen> {
    const seen: PageSeen = { url, title: "", text: "", shots: [] };
    for (const device of ["desktop", "phone"] as const) {
      const place = await (this.o.doors ?? doors).enter(late);
      let b: CloudBrowser | undefined;
      try {
        b = await CloudBrowser.open(engine, device, "none", this.proxy, late);
        await b.open(url);
        await pastCheck(b, late);
        answered(b);
        const top = await b.state(), words = await b.words(MOST_TEXT);
        if (device === "desktop") Object.assign(seen, { url: top.url, title: top.title });
        // A page of one full-screen scene hides most of its words on a wide screen.
        if (words.length > seen.text.length * 1.5) seen.text = words;
        for (let n = 0, y = top.y; n < SCREENS[device]; n++) {
          if (n) { await b.scroll(0.9); const at = await b.state(); if (at.y <= y + 40) break; y = at.y; }
          seen.shots.push({ id: `S${seen.shots.length + 1}`, device, at: n ? "down" : "top", jpeg: Buffer.from((await b.picture()).jpeg).toString("base64") });
          if (!n) place.drawn();
        }
      } catch (e) {
        // The phone is a second opinion. A page that only opened on a computer can still be reviewed.
        if (device === "desktop") throw e;
        if (late.aborted) break;
      } finally { await b?.close().catch(() => {}); place.leave(); }
    }
    if (!seen.text.trim() && !seen.shots.length) throw new CannotOpen("The page couldn’t be read.");
    return seen;
  }
}
