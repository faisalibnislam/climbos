// Reads websites for Marketing critics and for Search check (site-check.ts). A few pages in words alone, for a business brief. And one look at one page, for a review: its words and a few screens, on a computer and then on a phone. It is opened once on each, like by anyone, and nothing on it is pressed but the button of its menu, for the Design council. Beside it, further pages and rivals: words and one screen of each, on a computer.
// The same proxy, the same refusal of private addresses and the same line for memory as a visit.
import { BRIEF_PAGES, pagesToVisit, REVIEW_MOST, sameSite, webAddress, type Link, type PageRead, type SitePage, type SiteSeen, type Thing, WALK_LONGEST, type Brain, type WalkAsk, type Walked } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import type { LookCode } from "./apart.ts";
import { pastCheck, turnedOut } from "./audit.ts";
import { badgeFor, bareBadge, type Badge, type Key } from "./badge.ts";
import { CannotOpen, CloudBrowser, launch } from "./browser.ts";
import { doors, type Doors } from "./doors.ts";
import { robotCheck, WALLS, type Limits } from "./live.ts";
import { openMenu } from "./menu.ts";
import type { Proxy, Reach } from "./net.ts";
import { Manners, type Said } from "./polite.ts";
import { readSite, tellingFirst } from "./site-check.ts";
import { prototypeOf } from "./prototype.ts";
import type { Signer } from "./sign.ts";
import { pictureSizeOf, thingsOn } from "./things.ts";
import { GUIDE, outsideOf, walk } from "./walk.ts";

/** What the Design council gets with each picture: its size in the page’s own pixels, and what stands on it. */
type Measured = { width: number; height: number; things: Thing[] };
export type PageSeen = { url: string; title: string; text: string; shots: ({ id: string; device: "desktop" | "phone"; at: "top" | "down" | "menu"; /** Base64. */ jpeg: string } & Partial<Measured>)[] };
export class LookError extends Error { constructor(readonly code: LookCode, message: string) { super(message); } }
/** How many screens of the page on each device, the most of its words, and the longest it may take. */
const SCREENS = { desktop: 3, phone: 2 } as const, MOST_TEXT = 60_000;
export const LONGEST = 100_000;
/** How long a prototype's link may take to open and to be drawn, in seconds: a little less than in a test, so that there is time left for its other screens. */
const PATIENCE: Limits = { open: 40, draw: 25 };
/** One more page to read beside it. A rival isn't the team's own, so it is opened only as its robots.txt asks. */
export type Also = { url: string; rival?: boolean };
/**
 * The most of them, how many are open at once and how much of their words is sent on. `each` is how long one may take once it is its turn, and `all` how long they have together, the wait in the line for memory included: less than the
 * page itself may take, so that they never make a review later. Three at once leave the phone's look at the page a place in that line soon.
 */
export const MOST_ALSO = REVIEW_MOST.pages + REVIEW_MOST.rivals;
const ALSO = { most: MOST_ALSO, atOnce: 3, text: 10_000, each: 30_000, all: 60_000 };
const welcome = (said: Said) => { if (said !== "yes") throw new CannotOpen(said === "no" ? "This website asks automated visitors to stay away, so climbOS didn’t read it." : "climbOS couldn’t read this website’s robots.txt, so it didn’t open it."); };
/** Whose page it is, to send along the key they have for their website. Nobody's when it isn't known. `council`: the menu is opened too, and every picture comes with its size and what stands on it. */
export type Reader = { team?: string; council?: true };
/** The key a team has for its own website at this address. */
export type Pass = (team: string, host: string) => Promise<Key | null>;
/** What went wrong with a page, since only one was asked for and not a website. */
const ofPage = (e: CannotOpen) => e.message.replace("The website didn’t open.", "The page didn’t open.");

const answered = async (b: CloudBrowser, rival = false) => { if (b.status >= 400) throw b.status !== 403 && b.status !== 429 ? new CannotOpen(`The server answered with error ${b.status}.`) : rival ? new CannotOpen(`The server refused the visit (error ${b.status}). It may block automated browsers.`) : await turnedOut(b, b.status); };

/** A picture of the screen, and what the council wants to know of it. */
const shoot = async (b: CloudBrowser, of: Reader): Promise<{ jpeg: string } & Partial<Measured>> => { const jpeg = Buffer.from((await b.picture()).jpeg).toString("base64"); return of.council ? { jpeg, ...pictureSizeOf(b), things: await thingsOn(b) } : { jpeg }; };

/** The places of those who read: two on the whole machine, and one for each team, so that a team that asks for slow addresses again and again keeps nobody else out. A web server from before teams were named knows only the first limit. */
export class Places {
  private teams: string[] = [];
  constructor(private most = 2) {}
  get taken() { return this.teams.length; }
  /** Takes a place, or says why not. Comes back with the way to give it back. */
  take(address: string | null, team = ""): () => void {
    if (address !== null && !webAddress(address)) throw new LookError("invalid", "That isn’t a web address.");
    if (team && this.teams.includes(team)) throw new LookError("busy", "climbOS is still reading a website for your team. Try again in a minute.");
    if (this.teams.length >= this.most) throw new LookError("busy", "climbOS is reading other pages. Try again in a minute.");
    this.teams.push(team);
    let held = true;
    return () => { if (held) { held = false; this.teams.splice(this.teams.indexOf(team), 1); } };
  }
}
/** Walks have places of their own, since each may take four minutes and would keep every read out: two teams at once, each on a computer and a phone. */
export const MOST_WALKS = 4;
/** Whose place it is: a team may walk on both devices at once. */
export const walker = (ask: WalkAsk, { team }: Reader) => (team ? `${team} ${ask.device}` : "");
/** How long a walk waits in the line for memory before it says so, in milliseconds. What it waits there is lost for the walk. */
const IN_LINE = 60_000;
/** Every read ends in one of these sentences, wherever it was made. */
export const TOO_LATE = () => new LookError("late", "The page took too long to open. Try again in a minute.");

export class Looks {
  private places: Places; private walks = new Places(MOST_WALKS);
  constructor(private proxy: Proxy, private o: { most?: number; start?: () => Promise<Engine>; doors?: Doors; longest?: number; each?: number; /** What may be fetched without a browser. */ reach?: Reach; pass?: Pass; /** Signs the visits. */ signer?: Signer | null; /** How long a prototype's link may take, and in tests a stand-in for the design tools. */ live?: Limits } = {}) { this.places = new Places(o.most); }
  /** What a team's own website is shown. A key that can't be had is no reason not to try. */
  private async badge(url: string, { team }: Reader): Promise<Badge | undefined> { return badgeFor([url], team && this.o.pass ? await this.o.pass(team, new URL(url).host).catch(() => null) : null, this.o.signer); }
  get count() { return this.places.taken + this.walks.taken; }
  /** One guide walks a task through a website on one device (walk.ts). `brain` answers for the guide, and `gone` ends it when whoever asked has left. */
  walk(ask: WalkAsk, of: Reader, brain: Brain, gone?: AbortSignal): Promise<Walked> {
    const longest = this.o.longest ?? WALK_LONGEST;
    return this.inside(ask.url, { team: walker(ask, of) }, async (url, engine, late) => {
      const waited = AbortSignal.timeout(IN_LINE), place = await (this.o.doors ?? doors).enter(AbortSignal.any([late, waited])).catch((e: unknown) => { if (waited.aborted && !late.aborted) throw new LookError("busy", "climbOS is busy. Try again in a minute."); throw e; });
      const outside = outsideOf(url);
      let b: CloudBrowser | undefined, went = "";
      try {
        const border = (to: string) => { const out = outside(to); if (out) went = to; return out; };
        // The runner asks for the website's own addresses itself, so that it hears where a server sends the visit on before anything is asked there.
        b = await CloudBrowser.open(engine, ask.device, "none", this.proxy, late, undefined, undefined, undefined, undefined, undefined, { badge: (await this.badge(url, of)) ?? bareBadge(url), border, walk: true });
        const load = await b.open(url).catch((e: unknown) => { if (b!.away) return 0; throw e; });
        if (b.away) throw new CannotOpen(`${new URL(url).host} sends its visits on to ${new URL(went).host}. Start with that address.`);
        await pastCheck(b, late); await answered(b);
        return await walk(b, { url, task: ask.task, load, brain, model: ask.model ?? GUIDE, outside, went: () => went, signal: late, late: () => late.aborted && !gone?.aborted, drawn: place.drawn });
      } finally { await b?.close().catch(() => {}); place.leave(); }
    }, { places: this.walks, longest, gone });
  }
  /** Up to `most` pages of a website, in words. One that doesn't open is passed over, except the first. */
  site(address: string, most: number, of: Reader = {}): Promise<SitePage[]> {
    return this.inside(address, of, async (url, engine, late) => {
      const place = await (this.o.doors ?? doors).enter(late);
      let b: CloudBrowser | undefined;
      try {
        b = await CloudBrowser.open(engine, "desktop", "none", this.proxy, late, undefined, undefined, undefined, undefined, undefined, { badge: await this.badge(url, of) });
        await b.open(url); await pastCheck(b, late); await answered(b);
        const read = async () => { place.drawn(); const { url: at, title } = await b!.state(); return { url: at, title, text: await b!.words(MOST_TEXT) }; };
        const pages = [await read()], links = tellingFirst(await b.links<Link>()), tried: string[] = [pages[0]!.url];
        while (pages.length < Math.min(most, BRIEF_PAGES) && !late.aborted) {
          const next = pagesToVisit(links, pages[0]!.url, 1, tried)[0];
          if (!next || tried.length > 2 * BRIEF_PAGES) break;
          tried.push(next);
          try { await b.open(next); await answered(b); const p = await read(); if (sameSite(p.url, pages[0]!.url) && p.text.trim() && !pages.some((x) => x.url === p.url)) pages.push(p); } catch (e) { if (late.aborted) break; if (!(e instanceof CannotOpen)) throw e; }
        }
        if (pages.every((p) => !p.text.trim())) throw new CannotOpen("The page has no words that can be read.");
        return pages;
      } finally { await b?.close().catch(() => {}); place.leave(); }
    });
  }
  /** What search engines and AI assistants meet on a website: its robots.txt, and up to five pages as they are sent and as they are drawn. */
  check(address: string, of: Reader = {}): Promise<SiteSeen> {
    return this.inside(address, of, (url, engine, late) => readSite({ url, engine, late, proxy: this.proxy, reach: this.o.reach ?? {}, doors: this.o.doors ?? doors, longest: this.o.longest ?? LONGEST }));
  }
  page(address: string, of: Reader = {}): Promise<PageSeen> {
    return this.inside(address, of, (url, engine, late) => this.look(url, engine, late, of));
  }
  /** A prototype behind its share link, on one device (prototype.ts). No key and no signature goes along: the tool that shows it is somebody else's website. */
  prototype(address: string, device: "desktop" | "phone", of: Reader): Promise<PageSeen> {
    return this.inside(address, of, async (url, engine, late) => {
      const place = await (this.o.doors ?? doors).enter(late);
      try { return await prototypeOf(engine, url, device, this.proxy, late, this.o.live ?? PATIENCE, place.drawn); }
      // Each of these says what to change.
      catch (e) { if (e instanceof Error && WALLS.has(e.message)) throw new LookError("closed", e.message); throw e; } finally { place.leave(); }
    });
  }
  /** Opens a website's front page once, to say whether it lets climbOS in. Why not, when it doesn't. */
  enters(address: string, of: Reader): Promise<{ got: boolean; why?: string }> {
    return this.inside(address, of, async (url, engine, late) => {
      const place = await (this.o.doors ?? doors).enter(late);
      let b: CloudBrowser | undefined;
      try {
        b = await CloudBrowser.open(engine, "desktop", "none", this.proxy, late, undefined, undefined, undefined, undefined, undefined, { badge: await this.badge(url, of) });
        await b.open(url); await pastCheck(b, late); await answered(b);
        return { got: true };
      } catch (e) { if (e instanceof CannotOpen && e.refused) return { got: false, why: e.why }; throw e; } finally { await b?.close().catch(() => {}); place.leave(); }
    });
  }
  /** The page with others beside it, or only the others. One of those that can't be read, or is late, says why and stops nothing. */
  pages(address: string | null, also: readonly Also[], of: Reader = {}): Promise<Partial<PageSeen> & { also: PageRead[] }> {
    return this.inside(address, of, async (url, engine, late) => {
      // The page itself goes into the line first.
      const over = new AbortController(), page = url === null ? {} : this.look(url, engine, late, of), others = this.others(also.slice(0, ALSO.most), engine, AbortSignal.any([late, over.signal, AbortSignal.timeout(ALSO.all)]), of);
      try { return { ...(await page), also: await others }; }
      catch (e) { over.abort(); await others; throw e; }
    });
  }
  private async others(also: readonly Also[], engine: Engine, late: AbortSignal, of: Reader): Promise<PageRead[]> {
    const rivals = badgeFor(also.flatMap((a) => (a.rival ? [webAddress(a.url) ?? ""] : [])), null, this.o.signer), manners = new Manners({ ...this.o.reach, ...(rivals ? { badge: rivals } : {}) }), out: PageRead[] = [], line = [...also.entries()];
    await Promise.all(Array.from({ length: ALSO.atOnce }, async () => { for (let next = line.shift(); next; next = line.shift()) out[next[0]] = await this.other(next[1], engine, late, manners, of); }));
    return out;
  }
  private async other({ url: asked, rival }: Also, engine: Engine, late: AbortSignal, manners: Manners, of: Reader): Promise<PageRead> {
    let place: Awaited<ReturnType<Doors["enter"]>> | undefined, b: CloudBrowser | undefined, own = late;
    try {
      const url = webAddress(asked);
      if (!url) throw new CannotOpen("That isn’t a web address.");
      if (rival) welcome(await manners.may(url, late));
      place = await (this.o.doors ?? doors).enter(late);
      own = AbortSignal.any([late, AbortSignal.timeout(this.o.each ?? ALSO.each)]);
      // A rival never gets a key, whatever its address: it isn't the team's own.
      b = await CloudBrowser.open(engine, "desktop", "none", this.proxy, own, null, undefined, undefined, undefined, rival ? manners : undefined, { badge: await this.badge(url, rival ? {} : of) });
      await b.open(url);
      if (rival) welcome(b.said); else await pastCheck(b, own);
      await answered(b, rival);
      const at = await b.state(), text = await b.words(ALSO.text);
      if (rival && robotCheck(`${at.title}\n${text}`, b.tab.frames().map((f) => f.url()))) throw new CannotOpen("It showed a check for robots instead of the page.");
      if (rival && !text.trim()) throw new CannotOpen("The page has no words that can be read.");
      return { asked, url: at.url, title: at.title, text, ...(await shoot(b, of)) };
    } catch (e) {
      if (!own.aborted && !(e instanceof CannotOpen)) console.error("look", e instanceof Error ? e.message : e);
      return { asked, error: own.aborted ? "The page took too long to open." : e instanceof CannotOpen ? e.why : "It opened, but it couldn’t be read." };
    } finally { await b?.close().catch(() => {}); place?.leave(); }
  }
  /** One place among those who read, one browser, and one end for how long it may take. */
  private async inside<A extends string | null, T>(address: A, { team }: Reader, work: (url: A, engine: Engine, late: AbortSignal) => Promise<T>, { places = this.places, longest = this.o.longest ?? LONGEST, gone }: { places?: Places; longest?: number; gone?: AbortSignal } = {}): Promise<T> {
    gone?.throwIfAborted();
    const leave = places.take(address, team), url = (address === null ? null : webAddress(address)) as A;
    const late = AbortSignal.any([AbortSignal.timeout(longest), ...(gone ? [gone] : [])]);
    let engine: Engine | undefined;
    try {
      engine = await (this.o.start ?? (() => launch(this.proxy)))();
      return await work(url, engine, late);
    } catch (e) {
      if (late.aborted) throw TOO_LATE();
      if (e instanceof CannotOpen) throw new LookError(e.refused ? "refused" : "closed", ofPage(e));
      throw e;
    } finally { leave(); await engine?.close().catch(() => {}); }
  }
  private async look(url: string, engine: Engine, late: AbortSignal, of: Reader): Promise<PageSeen> {
    const seen: PageSeen = { url, title: "", text: "", shots: [] };
    let badge: Badge | undefined;
    for (const device of ["desktop", "phone"] as const) {
      // The place in the line comes before anything else is asked, or the pages beside this one would be let in first.
      const place = await (this.o.doors ?? doors).enter(late);
      let b: CloudBrowser | undefined, shut = false;
      try {
        badge ??= await this.badge(url, of);
        // While the menu is pressed the page may go nowhere.
        b = await CloudBrowser.open(engine, device, "none", this.proxy, late, undefined, undefined, undefined, undefined, undefined, { badge, ...(of.council ? { border: () => shut } : {}) });
        await b.open(url);
        await pastCheck(b, late);
        await answered(b);
        const top = await b.state(), words = await b.words(MOST_TEXT);
        if (device === "desktop") Object.assign(seen, { url: top.url, title: top.title });
        // A page of one full-screen scene hides most of its words on a wide screen.
        if (words.length > seen.text.length * 1.5) seen.text = words;
        for (let n = 0, y = top.y; n < SCREENS[device]; n++) {
          if (n) { await b.scroll(0.9); const at = await b.state(); if (at.y <= y + 40) break; y = at.y; }
          seen.shots.push({ id: `S${seen.shots.length + 1}`, device, at: n ? "down" : "top", ...(await shoot(b, of)) });
          if (!n) place.drawn();
        }
        // A menu that can't be opened is no reason to lose the page.
        if (of.council && (await openMenu(b, () => { shut = true; }).catch(() => false))) seen.shots.push({ id: `S${seen.shots.length + 1}`, device, at: "menu", ...(await shoot(b, of)) });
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
