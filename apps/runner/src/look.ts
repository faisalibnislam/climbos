// Reads websites for Marketing critics. A few pages in words alone, for a business brief. And one look at one page, for a review: its words and a few screens, on a computer and then on a phone. It is opened once on each, like by anyone, and nothing on it is pressed.
// The same proxy, the same refusal of private addresses and the same line for memory as a visit.
import { BRIEF_PAGES, cutUnits, pagesToVisit, sameSite, webAddress, type Link, type SitePage } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import { pastCheck } from "./audit.ts";
import { CannotOpen, CloudBrowser, launch } from "./browser.ts";
import { doors, type Doors } from "./doors.ts";
import type { Proxy } from "./net.ts";

export type PageSeen = { url: string; title: string; text: string; shots: { id: string; device: "desktop" | "phone"; at: "top" | "down"; /** Base64. */ jpeg: string }[] };
export class LookError extends Error { constructor(readonly code: "busy" | "invalid" | "closed" | "late", message: string) { super(message); } }
/** How many screens of the page on each device, the most of its words, and the longest it may take. */
const SCREENS = { desktop: 3, phone: 2 } as const, MOST_TEXT = 60_000, LONGEST = 100_000;

const answered = (b: CloudBrowser) => { if (b.status >= 400) throw new CannotOpen(b.status === 403 || b.status === 429 ? `The server refused the visit (error ${b.status}). It may block automated browsers.` : `The server answered with error ${b.status}.`); };
/** Pages that say the most about a business. */
const TELLING = /about|our-?story|who-?we|pricing|prices|plans|faq|help|how-?it|why|reviews|testimonials|customers|shipping|returns/i;
/** The menu's links first, and before those whatever is about the business. */
const tellingFirst = (links: Link[]) => { const telling = (l: Link) => { try { return TELLING.test(`${new URL(l.href).pathname} ${l.text}`); } catch { return false; } }; return [...links.filter(telling).map((l) => ({ ...l, nav: true })), ...links.filter((l) => !telling(l))]; };

export class Looks {
  private now = 0;
  constructor(private proxy: Proxy, private o: { most?: number; start?: () => Promise<Engine>; doors?: Doors; longest?: number } = {}) {}
  get count() { return this.now; }
  /** Up to `most` pages of a website, in words. One that doesn't open is passed over, except the first. */
  site(address: string, most: number): Promise<SitePage[]> {
    return this.inside(address, async (url, engine, late) => {
      const place = await (this.o.doors ?? doors).enter(late);
      let b: CloudBrowser | undefined;
      try {
        b = await CloudBrowser.open(engine, "desktop", "none", this.proxy, late);
        await b.open(url); await pastCheck(b, late); answered(b);
        const read = async () => { place.drawn(); const { url: at, title } = await b!.state(); return { url: at, title, text: cutUnits(await b!.text(), MOST_TEXT) }; };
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
  page(address: string): Promise<PageSeen> {
    return this.inside(address, (url, engine, late) => this.look(url, engine, late));
  }
  /** One place among those who read, one browser, and one end for how long it may take. */
  private async inside<T>(address: string, work: (url: string, engine: Engine, late: AbortSignal) => Promise<T>): Promise<T> {
    const url = webAddress(address);
    if (!url) throw new LookError("invalid", "That isn’t a web address.");
    if (this.now >= (this.o.most ?? 2)) throw new LookError("busy", "climbOS is reading other pages. Try again in a minute.");
    this.now++;
    const late = AbortSignal.timeout(this.o.longest ?? LONGEST);
    let engine: Engine | undefined;
    try {
      engine = await (this.o.start ?? (() => launch(this.proxy)))();
      return await work(url, engine, late);
    } catch (e) {
      if (late.aborted) throw new LookError("late", "The page took too long to open. Try again in a minute.");
      if (e instanceof CannotOpen) throw new LookError("closed", e.message.replace("The website didn’t open.", "The page didn’t open."));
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
        const top = await b.state(), words = await b.text();
        if (device === "desktop") Object.assign(seen, { url: top.url, title: top.title });
        // A page of one full-screen scene hides most of its words on a wide screen.
        if (words.length > seen.text.length * 1.5) seen.text = cutUnits(words, MOST_TEXT);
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
