// One buyer's browser in a battle: a list of our own, and one website at a time beside it. Every website gets the same careful rules, the team's own too: no form and no script's
// post is sent, so nothing favours one or hints at whose it is. Only robots.txt is asked of the others alone. Each website takes one buyer at a time, or the team's own would get everybody who finds a competitor taken. Each is opened in a browser context of its own. Whatever leads from one website to another (a link, a redirect, a popup) ends the
// one context and begins the other, so no rule can follow someone to the wrong place. A page of nobody's, such as a checkout elsewhere, stays in the context that opened it.
import { CHOICES, CHOICE_PATH, cutUnits, namesOf, openSites, sameTwice, siteAt, type Around, type Auditor, type Browser, type Device, type Need, type NotVisited, type OpenSite, type Page, type Point, type Run } from "@climbos/engine";
import { REFUSES } from "@climbos/cloud/robots";
import { choicesScene } from "@climbos/scenes";
import type { Browser as Engine } from "playwright";
import { pastCheck, turnedAway } from "./audit.ts";
import type { Badge } from "./badge.ts";
import { CannotOpen, CloudBrowser, NO_ANSWER, PRIVATE, type Border } from "./browser.ts";
import { MOST_WAIT, type Turns } from "./doors.ts";
import { until, type Proxy } from "./net.ts";
import { UNSURE, type Manners } from "./polite.ts";

/** How often in a row opening a website may lead on to another one. */
const MOST_HOPS = 4;
/** How long a battle is paused before the buyers on a website give their turn back, and how often that is looked at, in milliseconds. */
const REST_AFTER = 60_000, LOOKS = 500;
/** The team's own website may be opened wherever its owner sends people. */
const OWN = { may: async () => "yes" as const };
type Way = { site: OpenSite; url: string; /** Where the way back from there leads, when that isn't the page they come from now. Null for the list. */ from?: Way | null };
type On = { site: OpenSite; b: CloudBrowser; free: () => void; /** The page of another website that led here. */ from: Way | null };
export type BattleTools = { engine: () => Promise<Engine>; device: Device; need: Need; proxy: Proxy; /** In this buyer's order. */ sites: OpenSite[]; manners: Manners; /** What a website is shown about who visits. */ badge?: (site: OpenSite) => Badge | undefined; turns: Turns; signal?: AbortSignal; locale?: string; /** The longest wait for a turn, in milliseconds. */ most?: number; /** Whether the test is paused now. */ paused?: () => boolean; restAfter?: number };
/** Whose turn it is goes by the host a website really lives on, which another battle may have under another address. */
const hostOf = (s: OpenSite) => new URL(s.landed ?? s.url).host.replace(/^www\./, "");

export class BattleBrowser implements Browser {
  readonly device: Device;
  private on: On | null = null;
  /** Where a page wants to go, until `settle` takes them there. */
  private way: Way | null = null;
  /** What each website left with them, and what they typed there: their made-up details may be in its storage, and still may not leave in an address. */
  private kept = new Map<string, { had: string | null; typed: string[] }>();
  private busy: string | null = null; private failed: string | null = null;
  /** What had just happened on a page that is closed by now. */
  private last: ReturnType<CloudBrowser["takeEvents"]> | null = null;
  private lost = false; private closed = false;
  /** Where a buyer was when a pause took their turn, until they are back or were sent to the list. `ready` ends when the page is closed. */
  private resting: { way: Way; y: number; ready: Promise<void> } | null = null;
  private waking: Promise<void> | null = null;
  /** Their page couldn't be had again after a pause. What they do next was meant for it, so it isn't done on the list that is shown instead. */
  private missed = false;
  private pausedAt: number | null = null; private wokeAt = 0;
  /** What they are doing now. Nobody is put to rest in the middle of it. */
  private doing = 0;
  private stop = new AbortController();
  private signal: AbortSignal;
  private watch: ReturnType<typeof setInterval>;
  private constructor(private o: BattleTools, private list: CloudBrowser) {
    this.device = o.device;
    this.signal = AbortSignal.any([...(o.signal ? [o.signal] : []), this.stop.signal]);
    this.watch = setInterval(() => this.look(), LOOKS);
    this.watch.unref();
  }

  static async open(o: BattleTools): Promise<BattleBrowser> {
    const { signal } = o;
    let b: BattleBrowser | null = null;
    // A name on the list says only its place on it, so the address tells a buyer's browser nothing either.
    const border: Border = (url) => { const n = url.startsWith(`${CHOICES.slice(0, -1)}${CHOICE_PATH}`) ? Number(url.split(CHOICE_PATH)[1]) : 0, site = o.sites[n - 1]; if (!b || !site) return false; b.way = { site, url: site.url }; return true; };
    const list = await CloudBrowser.open(await o.engine(), o.device, o.need, o.proxy, signal, null, o.locale, choicesScene(o.sites), undefined, undefined, { border });
    return (b = new BattleBrowser(o, list));
  }
  /** The browser of the page on screen: a website's, or the list's. */
  get now(): CloudBrowser { return this.on?.b ?? this.list; }
  /** Whether they are on a website, and not at their list. */
  get visiting() { return this.on !== null; }
  get crashed() { return this.now.crashed; }
  get died() { return this.lost || this.list.died || this.now.died; }

  /** Notes that a page leads to another website. Its own pages and those of nobody's don't. */
  private border(from: OpenSite): Border {
    return (url) => { const id = siteAt(url, this.o.sites, from.id), site = id === from.id ? undefined : this.o.sites.find((s) => s.id === id); if (!site) return false; this.way = { site, url }; return true; };
  }
  /** A battle that waits for its owner gives its turns back, so that others can go on, also when the page has crashed meanwhile. The buyer waits for a new one when the test does. */
  private look() {
    if (this.closed) return;
    if (!this.o.paused?.()) { this.pausedAt = null; if (this.resting && !this.waking) this.wake(); return; }
    this.pausedAt ??= Date.now();
    const { on } = this;
    if (!on || this.doing || this.resting || this.waking || Date.now() - this.pausedAt < (this.o.restAfter ?? REST_AFTER)) return;
    const rest = { way: { site: on.site, url: on.b.tab.url(), from: on.from } as Way, y: 0, ready: Promise.resolve() };
    this.resting = rest;
    rest.ready = (async () => { if (!on.b.crashed && !on.b.died) rest.y = (await on.b.state().catch(() => ({ y: 0 }))).y; await this.leave(); })();
    rest.ready.catch(() => {});
  }
  private wake() {
    const rest = this.resting!;
    this.waking = (async () => {
      await rest.ready;
      this.way = rest.way;
      this.missed = true;
      await this.follow();
      const { on } = this;
      this.missed = !on;
      // A place on the page is all a buyer gave before the pause, so it has to be the same place again. Whoever hears the page has its items by number.
      if (on) { await on.b.downTo(rest.y); if (this.o.need === "screenReader") await on.b.heard(); }
    })().finally(() => { this.wokeAt = Date.now(); this.resting = this.waking = null; });
    this.waking.catch(() => {});
  }
  /** Does something on the page, once it is there again after a pause. `otherwise` is what an action answers when the page it was meant for is gone. */
  private async use<T>(work: (b: CloudBrowser) => Promise<T>, otherwise?: { is: T }): Promise<T> {
    this.doing++;
    try {
      while (this.resting) { if (this.waking) await this.waking; else await new Promise((go) => setTimeout(go, 100)); this.signal.throwIfAborted(); }
      return this.missed && otherwise ? otherwise.is : await work(this.now);
    } finally { this.doing--; }
  }

  /** Closes the website they are on, keeps what it left with them, and gives its turn back. */
  private async leave() {
    const was = this.on;
    if (!was) return;
    this.on = null;
    this.last = was.b.takeEvents();
    try {
      this.kept.set(was.site.id, { had: await was.b.keeps(), typed: was.b.details });
    } finally { try { await was.b.close().catch(() => {}); } finally { was.free(); } }
  }
  /** Goes where a page wanted to go. The website they leave is given back before anyone waits for the next, so two buyers can never wait for each other. Returns how long the page took, without the wait for a turn. */
  private async follow(): Promise<number> {
    const { signal, o } = this;
    let seconds = 0;
    for (let hops = 0; this.way; hops++) {
      const { site, url, from } = this.way, came: Way | null = from !== undefined ? from : this.on ? { site: this.on.site, url: this.on.b.stood || this.on.site.url } : null;
      this.way = null;
      await this.leave();
      this.list.away = false;
      if (hops > MOST_HOPS) { this.failed = "The site kept sending the visit elsewhere."; break; }
      const free = await o.turns.take(hostOf(site), o.most ?? MOST_WAIT, signal);
      if (!free) { this.busy = site.id; break; }
      let b: CloudBrowser | null = null, engine: Engine | null = null;
      try {
        signal.throwIfAborted();
        engine = await o.engine();
        b = await CloudBrowser.open(engine, o.device, o.need, o.proxy, signal, null, o.locale, undefined, undefined, site.own ? OWN : o.manners, { border: this.border(site), had: this.kept.get(site.id)?.had, badge: o.badge?.(site) });
        await b.remember(this.kept.get(site.id)?.typed ?? []);
        seconds = await b.open(url);
        // Its robots.txt closed it since it was looked at, or can't be read any more. A page of the study's own would only make them wonder.
        if (b.said !== "yes" && url === site.url) throw new CannotOpen("The study couldn’t open it. That says nothing about the website.");
        this.on = { site, b, free, from: came };
      } catch (e) {
        try { await b?.close().catch(() => {}); } finally { free(); }
        signal.throwIfAborted();
        // It led on to another website before it showed anything.
        if (this.way) continue;
        if (!(e instanceof CannotOpen)) { this.lost = Boolean(b?.died || (engine && !engine.isConnected())); throw e; }
        this.failed = e.why;
      }
    }
    return this.on ? seconds : 0;
  }

  /** Only the list is opened by its address. Websites are opened from it. */
  async open(url: string): Promise<number> {
    if (url !== CHOICES) throw new Error("A battle’s websites are opened from its list.");
    return await this.use(async () => { this.way = null; this.missed = false; await this.leave(); return await this.list.open(url); });
  }
  /** What a pause took isn't the page's to answer for. */
  settle = (since: number): Promise<number> => this.use(async (b) => {
    this.missed = false;
    const seconds = await b.settle(Math.max(since, this.wokeAt));
    return this.way ? await this.follow() : seconds;
  });
  state = (): Promise<Page> => this.use(async (b) => ({ ...(await b.state()), site: this.on?.site.id ?? null }));
  /** From the first page of a website the way back is to the website that led there, or to the list. */
  back = (): Promise<boolean> => this.use(async () => {
    const { on } = this;
    if (!on) return false;
    if (await on.b.back(true) || this.way) return true;
    if (on.from) { this.way = { ...on.from, from: null }; return true; }
    await this.leave();
    await this.list.open(CHOICES);
    return true;
  }, { is: true });
  takeEvents() {
    const now = this.now.takeEvents(), { last, busy, failed } = this, error = failed ?? now.loadError;
    this.last = this.busy = this.failed = null;
    // Only the team has a website on a private network, so a buyer isn't told that it is on one.
    return { stopped: last?.stopped ?? now.stopped, dialog: last?.dialog ?? now.dialog, loadError: error === PRIVATE ? NO_ANSWER : error, sound: now.sound, busy };
  }
  // Looking works on whatever is on screen. Acting is only for the page it was meant for.
  picture() { return this.use((b) => b.picture()); }
  shows = (words: string) => this.use((b) => b.shows(words));
  enlarge = () => this.use((b) => b.enlarge());
  heard = (own?: string): Promise<string | null> => this.use((b) => b.heard(own));
  around = (ref: string): Promise<Around | null> => this.use((b) => b.around(ref));
  options = (p: Point) => this.use((b) => b.options(p), { is: [] });
  click = (p: Point) => this.use((b) => b.click(p), NOTHING);
  hover = (p: Point) => this.use((b) => b.hover(p), NOTHING);
  type = (words: string) => this.use((b) => b.type(words), { is: true });
  choose = (words: string, p: Point) => this.use((b) => b.choose(words, p), { is: true });
  scroll = (pages: number) => this.use((b) => b.scroll(pages), NOTHING);
  press = (key: "tab" | "enter" | "escape" | "space") => this.use((b) => b.press(key), NOTHING);
  focusOn = (ref: string): Promise<boolean | null> => this.use((b) => b.focusOn(ref), { is: true });
  pressOn = (ref: string, key: "enter" | "space") => this.use((b) => b.pressOn(ref, key), NOTHING);
  reveal = (ref: string) => this.use((b) => b.reveal(ref), NOTHING);
  async close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.watch);
    // Ends a wait for a turn and closes a page that is being opened.
    this.stop.abort(new Error("The visit is over."));
    await Promise.allSettled([this.resting?.ready, this.waking]);
    const { on } = this;
    this.on = null;
    try { await Promise.allSettled([on?.b.close(), this.list.close()]); } finally { on?.free(); }
  }
}
/** An action that is left out has nothing to say. */
const NOTHING = { is: undefined };

/** How long the look at a website waits for its turn. After that it goes ahead: one page is no visit, and a test shouldn't stand still for another one. */
const LOOK_WAIT = 120_000;
/** The most letters kept of a website's first page. The report's writer gets the start of it. */
const MOST_TEXT = 6000;
const SILENT = "silent";
/** Why nobody gets a website, in a sentence, from what looking at it ended with. */
const whyNot = (e: unknown) => (e instanceof CannotOpen ? `It didn’t open. ${e.why}` : (e as Error).message === REFUSES ? "It refuses automated visits." : (e as Error).message === UNSURE ? ((e as Error).cause === SILENT ? "It didn’t answer." : "Its rules for automated visits (robots.txt) couldn’t be read, so climbOS left it alone.") : null);
type Look = { engine: Engine; proxy: Proxy; manners: Manners; turns: Turns } & Pick<BattleTools, "badge">;
/** Opens a website once, as a buyer would get it, and ends with an error when it can't be visited. */
async function look<T>(s: OpenSite, { engine, proxy, manners, turns, badge }: Look, signal: AbortSignal, seen: (b: CloudBrowser, seconds: number) => Promise<T>): Promise<T> {
  const careful = s.own ? undefined : manners, rules = careful ?? OWN;
  if (careful) { const said = await careful.may(s.url, signal); if (said !== "yes") throw said === "no" ? new Error(REFUSES) : new Error(UNSURE, { cause: (await careful.silent(s.url)) ? SILENT : undefined }); }
  const free = await turns.take(hostOf(s), LOOK_WAIT, signal);
  try {
    const b = await CloudBrowser.open(engine, "desktop", "none", proxy, signal, null, undefined, undefined, undefined, rules, { badge: badge?.(s) });
    try {
      const seconds = await b.open(s.url);
      await (careful ? turnedAway(b) : pastCheck(b, signal));
      if (b.status >= 400) throw new CannotOpen(`The server answered with error ${b.status}.`);
      return await seen(b, seconds);
    } finally { await b.close(); }
  } finally { free?.(); }
}

/** The pauses before a robots.txt that couldn't be read is asked for again, in milliseconds: three times over three minutes. One bad answer says nothing about a website, and it would cost it every buyer after it. */
export const ASK_AGAIN: readonly number[] = [30_000, 60_000, 90_000];
/** Goes through the websites, and then again through those whose robots.txt couldn't be read. Ends with who can't be visited and why. Without the team's own there is no battle, so nobody after it is asked. */
async function each(sites: OpenSite[], tools: () => Promise<Look>, signal: AbortSignal, pauses: readonly number[], visit: (s: OpenSite) => Promise<void>, waits: (left: OpenSite[]) => void = () => {}): Promise<NotVisited[]> {
  const out: NotVisited[] = [];
  for (let n = 0, left = sites; left.length; n++) {
    const later: OpenSite[] = [];
    for (const s of left) {
      try { await visit(s); }
      catch (e) {
        signal.throwIfAborted();
        const why = whyNot(e);
        if (!why) throw e;
        if ((e as Error).message === UNSURE && n < pauses.length) { later.push(s); continue; }
        out.push({ site: s.id, why });
        if (s.own) return out;
      }
    }
    left = later;
    if (!left.length) break;
    waits(left);
    await until(signal, new Promise<void>((go) => setTimeout(go, pauses[n])));
    await (await tools()).manners.forget();
  }
  return out;
}

/**
 * Looks at every website of a battle once, before anyone is paid for. One that refuses, blocks or doesn't open is left out and named, and so is one that is given twice or leads to
 * another of them. Nothing is measured and nothing graded: the first page's words are kept for the report's writer, and a picture of the team's own.
 */
export const battleAuditor = (tools: () => Promise<Look>, pauses = ASK_AGAIN): Auditor<{ homeDesktop?: Uint8Array }> => async ({ battle }, progress, signal) => {
  const { sites } = battle!, names = namesOf(sites), out = sameTwice(sites), twice = new Set(out.map((x) => x.site)), pages: Awaited<ReturnType<Auditor>>["audit"]["pages"] = [], landed: OpenSite[] = [];
  let homeDesktop: Uint8Array | undefined;
  // The team's own first: without it nobody has to be asked.
  const left = sites.filter((s) => !twice.has(s.id)).sort((a, b) => Number(b.own) - Number(a.own));
  out.push(...await each(left, tools, signal, pauses, async (s) => {
    progress(`Opening ${names.get(s.id)} (${left.indexOf(s) + 1} of ${left.length})`);
    const page = await look(s, await tools(), signal, async (b, loadSeconds) => {
      const { url, title } = await b.state(), text = cutUnits(await b.text(), MOST_TEXT);
      if (s.own) homeDesktop = (await b.picture()).jpeg;
      return { url, title, text, loadSeconds, site: s.id };
    });
    const at = { ...s, landed: page.url }, same = sameTwice([...landed, at]).find((x) => x.site === s.id);
    if (same) out.push(same); else { landed.push(at); pages.push(page); }
  }, (later) => progress(`Asking ${new Intl.ListFormat("en-US").format(later.map((s) => names.get(s.id)!))} again shortly, because climbOS couldn’t read ${later.length > 1 ? "their" : "its"} rules for automated visits`)));
  return { audit: { pages, checks: [], ...(out.length ? { notVisited: out } : {}) }, ...(homeDesktop ? { homeDesktop } : {}) };
};
/** Asks the competitors again, for a battle that goes on after a restart: who refuses by now. One that only doesn't open is left to the visits, as it always is. */
export const stillOpen = async (run: Run, tools: () => Promise<Look>, signal: AbortSignal, pauses = ASK_AGAIN): Promise<NotVisited[]> =>
  await each(openSites(run).filter((s) => !s.own), tools, signal, pauses, async (s) => { try { await look(s, await tools(), signal, async () => {}); } catch (e) { if (!(e instanceof CannotOpen)) throw e; } });
