// Takes waiting tests from the cloud and plays them.
import { tools as readTools, type Hear } from "@climbos/cloud/host/here";
import { host, steady, type At, type Claimed, type Playing } from "@climbos/cloud/host/hosted";
import { chatApp, kindOf, Stopped, type Brain, type Run, type RunEngine } from "@climbos/engine";
import { nodeDns, type Dns } from "@climbos/email/node";
import { reportError } from "@climbos/errors/node";
import type { Scene } from "@climbos/scenes";
import { auditor, stillWelcome } from "./audit.ts";
import { battleAuditor, BattleBrowser, stillOpen } from "./battle.ts";
import { badgeFor } from "./badge.ts";
import { calm } from "./calm.ts";
import { doors, turns } from "./doors.ts";
import { copied, copyAuditor, sealed, type Copied } from "./copied.ts";
import { heaviness, seats } from "./room.ts";
import { CannotOpen, CloudBrowser, launch, Shared } from "./browser.ts";
import type { Cloud, Gateway } from "./gateway.ts";
import { liveAuditor, openLive } from "./live.ts";
import type { Proxy, Reach } from "./net.ts";
import { Manners } from "./polite.ts";
import type { Signer } from "./sign.ts";
import { dayOfTest, emailFrom, emailsFrom, scenes, subjectAuditor, subjectFiles } from "./subject.ts";

// What isn't about browsers is the same for every host of a test, and lives with the cloud.
export { Kept, type Claimed } from "@climbos/cloud/host/hosted";
/** The kinds of test this runner plays, "website" for one without a type. The cloud keeps any other in line for a runner that can. */
export const PLAYS = ["website", "page", "newsletter", "coldEmail", "searchAd", "socialAd", "socialPost", "banner", "profile", "prototype", "deck", "proposal", "onePager", "pressRelease", "jobPost",
  "sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support", "application", "cv", "portfolio", "message", "fundraiser", "invitation"];
/** The checks of a website never take this long, whatever its pages do to the browser. One that hangs would keep a place that other teams wait for. */
const AUDIT_MINUTES = 25;
/** Gives work so long and then ends it, its browsers included. */
export async function inTime<T>(signal: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const late = new AbortController(), timer = setTimeout(() => late.abort(), ms), doing = work(AbortSignal.any([signal, late.signal]));
  doing.catch(() => {});
  try { return await Promise.race([doing, new Promise<never>((_, no) => late.signal.addEventListener("abort", () => no(new CannotOpen("Its pages kept the browser busy for so long that the checks were stopped.")), { once: true }))]); }
  finally { clearTimeout(timer); }
}
/** "copy" says that visitors can go through a saved copy of a website. */
const CAN = ["panel", "polite", "translated", "battle", "copy"];
/** "panel" says that the people of a panel are told what they remember here, and leave a memory. "polite" says that a site that isn't the team's own is visited as its robots.txt asks, and gets no form. "translated" says that a translated page is checked for its language, and "battle" that a buyer can go from website to website, each by its own rules. */
export const claim = (c: Cloud) => c("runs.claim", { kinds: [...PLAYS, ...CAN] });

/** Opens a page when the machine has room for it, and gives the room back when it is closed. */
async function throughDoors<B extends CloudBrowser | BattleBrowser>(signal: AbortSignal | undefined, open: () => Promise<B>): Promise<B> {
  await calm.enter(signal);
  const place = await doors.enter(signal);
  try {
    const b = await open(), close = b.close.bind(b), picture = b.picture.bind(b);
    // A buyer's list is nothing to draw. What takes the memory is the first website.
    b.picture = async () => { try { return await picture(); } finally { if (!(b instanceof BattleBrowser) || b.visiting) place.drawn(); } };
    b.close = async () => { try { await close(); } finally { place.leave(); } };
    return b;
  } catch (e) { place.leave(); throw e; }
}
/** A browser that holds its room until it is closed. */
async function seated(scene: Scene, signal: AbortSignal | undefined, open: (scene: Scene) => Promise<CloudBrowser>, heavy = heaviness(scene)): Promise<CloudBrowser> {
  const free = await seats.take(heavy, signal);
  try {
    const browser = await open(scene), close = browser.close.bind(browser);
    browser.close = async () => { try { await close(); } finally { free(); } };
    return browser;
  } catch (e) { free(); throw e; }
}

export class Worker {
  private playing = new Map<string, ReturnType<typeof host> & { lease: string }>();
  private stopping = false;
  /** The last look for tests, which may still wait for the cloud. */
  private looking: Promise<unknown> = Promise.resolve();
  constructor(private o: { cloud: Cloud; /** Pays for and sends requests to Claude. The Mac app gives a brain with each test instead. */ gateway?: Gateway; proxy: Proxy; reach?: Reach; atOnce: number; parallel: number; pauseLimit?: number; /** How long a test that is given back waits for the answers on their way. Without it they are given up at once, as on a Mac, where the app is about to close. */ handOver?: number; beat?: number; /** At least this long between two saves of what the second group is doing. */ second?: number; /** Signs the visits. Only climbOS's own servers have one. */ signer?: Signer | null; /** On a Mac: how the film or the recording of a test is listened to. */ hear?: (c: Claimed) => Hear; /** Where an email's sender is looked up. Tests give a fake one. */ dns?: Dns; /** The pauses before a battle asks again for a robots.txt it couldn't read. Tests wait less. */ askAgain?: readonly number[]; /** Tests watch the browser start here. */ launch?: () => ReturnType<typeof launch> }) {}

  get busy() { return this.playing.size; }
  /** Takes tests while there is room. Returns how many it took. */
  async look(): Promise<number> { const work = this.take(); this.looking = work.catch(() => {}); return await work; }
  private async take(): Promise<number> {
    let taken = 0;
    while (!this.stopping && this.playing.size < this.o.atOnce) {
      const next = await claim(this.o.cloud);
      if (!next) break;
      // As in the crew: a test that comes once the machine was told to stop goes straight back.
      if (this.stopping) { await steady(() => this.o.cloud("runs.letGo", { uuid: next.uuid, lease: next.lease, paused: false })); break; }
      taken++;
      void this.play(next);
    }
    return taken;
  }
  idle = () => Promise.all([...this.playing.values()].map((p) => p.done));
  /** Gives every test back, so another runner goes on from the visitors who finished. */
  async stop() {
    this.stopping = true;
    await Promise.allSettled([this.looking, ...[...this.playing.entries()].map(async ([uuid, p]) => {
      let paused = p.engine.pause !== null;
      if (this.o.handOver === undefined) await p.abandon(); else paused = await p.handOver(this.o.handOver);
      await steady(() => this.o.cloud("runs.letGo", { uuid, lease: p.lease, paused }));
    })]);
  }

  /** Plays one test to its end. `other` answers for the visitors and the analyst instead of the gateway. */
  play(c: Claimed, other?: Brain): Promise<void> {
    const { cloud, gateway, proxy, parallel, pauseLimit, handOver, beat, second } = this.o, uuid = c.uuid;
    // A browser that broke is replaced, so only the visitors who were in it fail.
    const browser = new Shared(this.o.launch ?? (() => launch(proxy)));
    let over = false;
    const engineOf = async () => { if (over) throw new Stopped(); return await browser.get(); };
    // What is met part by part needs no browser: a Mac plays it with the very code of the cloud, and no runner is ever handed one. Claude fetches its pictures itself. A chat app can't.
    const { setup } = JSON.parse(c.body) as Run, reads = kindOf(setup).reads !== undefined;
    const played = host(c, {
      cloud, gateway, brain: other, parallel, pauseLimit, handOver, beat, second, ...(reads && !chatApp(setup.visitorModel) ? { links: true } : {}),
      failed: (e) => reportError(e, { run: uuid }),
      over: async () => { this.playing.delete(uuid); over = true; await browser.close(); },
    }, (at) => (reads ? readTools(at, this.o.hear?.(c)) : this.tools(c, at, engineOf)));
    this.playing.set(uuid, { ...played, lease: c.lease });
    return played.done;
  }
  /** The part of a test that needs a browser: looking at its pages, and opening them for the visitors. */
  private tools(c: Claimed, { run, download, engine }: At, engineOf: () => ReturnType<Shared["get"]>): Playing {
    const { proxy, reach } = this.o;
    // A test of something other than a website: its files come from the cloud once, and are drawn as a scene. A searcher gets their own version of it.
    const subject = run.setup.subject;
    let drawn: Promise<ReturnType<typeof scenes>> | null = null;
    /** Drawn once. A drawing that was stopped or failed is tried again by the next caller. An email test reads its email from the files first. */
    const sceneOf = (signal: AbortSignal): Promise<ReturnType<typeof scenes>> => (drawn ??= (async () => {
      const files = await subjectFiles(subject!, download, { engine: await engineOf(), signal });
      const emails = kindOf(run.setup).daySteps ? await emailsFrom(subject!, files) : undefined;
      // The answers are on the run the engine plays, and come after the audit.
      const drawing = scenes(run.setup, files, kindOf(run.setup).inbox && !emails ? await emailFrom(subject!, files) : undefined, { emails, day: dayOfTest(run.date), begun: run.audit !== undefined, answers: (): Run["answers"] => engine().run.answers });
      // Readers are told where they work when the text names it, and the report that blanks were filled in.
      if (drawing.blanks.length) run.setup.fills = { ...run.setup.fills, found: drawing.blanks };
      return drawing;
    })().catch((e: unknown) => { drawn = null; throw e; }));

    // A saved copy is fetched once too, and then nothing of the website is asked for, robots.txt and a name server included.
    let had: Promise<Copied> | null = null;
    const copyOf = (signal: AbortSignal) => (had ??= this.o.cloud("runs.copy", { uuid: c.uuid, lease: c.lease }).then((at) => copied(at, signal)).catch((e: unknown) => { had = null; throw e; }));
    const saved = run.setup.copy !== undefined && !subject && !run.setup.battle;
    // One for the whole test, so each robots.txt is read once.
    const { battle } = run.setup, readers = badgeFor(battle ? battle.sites.map((x) => x.url) : [run.setup.url], null, this.o.signer), manners = (run.setup.polite && !saved) || battle ? new Manners({ ...reach, ...(readers ? { badge: readers } : {}) }) : undefined;
    // The key of the team's own website, which the cloud hands out for that one only.
    const badge = subject || battle ? undefined : badgeFor([run.setup.url], c.pass, this.o.signer), ofSite = (s: { own?: boolean; url: string }) => badgeFor([s.url], s.own ? c.pass : null, this.o.signer);
    const looking = async () => ({ engine: await engineOf(), proxy, manners: manners!, turns, badge: ofSite });
    // A prototype's share link is played where it is, on the open web, and never with a saved sign-in.
    const live = subject !== undefined && kindOf(run.setup).live?.(subject) === true;
    return {
      ours: (e) => reportError(e, { run: c.uuid }),
      audit: async (setup, progress, signal) => {
        // Nobody is signed in to the team's own website in a battle: buyers would see whose it is.
        if (battle) return await battleAuditor(looking, this.o.askAgain)(setup, progress, signal);
        if (subject && live) return await liveAuditor(await engineOf(), proxy, kindOf(setup), subject)(setup, progress, signal);
        if (subject) {
          progress("Getting the files");
          const scene = await sceneOf(signal);
          // It looks at the page on a computer and on a phone, both open at once.
          const free = await seats.take(heaviness(scene("desktop")) + heaviness(scene("phone")), signal);
          try { return await subjectAuditor(await engineOf(), scene, kindOf(setup), subject, { dns: this.o.dns ?? nodeDns() })(setup, progress, signal); } finally { free(); }
        }
        if (saved) { progress("Getting the saved copy"); return await copyAuditor(await engineOf(), await copyOf(signal))(setup, progress, signal); }
        if (run.setup.signedIn && !c.signIn) throw new CannotOpen("The saved sign-in is gone. Sign in to the website again, then start a new test.");
        return await inTime(signal, AUDIT_MINUTES * 60_000, async (s) => await auditor(await engineOf(), proxy, reach, c.signIn, run.setup.pages, undefined, { manners, translated: run.setup.translated, badge })(setup.url, progress, s));
      },
      // Written once the files are read and before anyone sees them. A page is drawn when it is first asked for, so it has them.
      blanks: subject && !live ? async (signal) => { const s = await sceneOf(signal); return { blanks: s.open(), text: s.words }; } : undefined,
      again: battle ? async (_, signal) => await stillOpen(engine().run, looking, signal, this.o.askAgain) : manners ? async (setup, signal) => await stillWelcome(await engineOf(), proxy, manners, setup.url, signal, badge) : undefined,
      // `look` says whether an email reader's screen is dark, and which searcher this is.
      browsers: async (device, need, signal, locale, look) => battle
        ? await throughDoors(signal, async () => await BattleBrowser.open({ engine: engineOf, device, need, proxy, signal, locale, sites: look!.sites!, manners: manners!, turns, badge: ofSite, paused: () => engine().pause !== null }))
        : await throughDoors(signal, async () => saved
        ? await copyOf(signal).then(async (of) => await seated(of(device), signal, async (scene) => CloudBrowser.open(await engineOf(), device, need, sealed, signal, null, locale, scene), of.heavy))
        : live
        ? await openLive(await engineOf(), device, need, proxy, signal, locale)
        : subject
        ? await seated((await sceneOf(signal))(device, look?.reader), signal, async (scene) => CloudBrowser.open(await engineOf(), device, need, proxy, signal, null, locale, scene, look?.dark === undefined ? undefined : look.dark ? "dark" : "light"))
        : await CloudBrowser.open(await engineOf(), device, need, proxy, signal, run.setup.signedIn ? c.signIn : null, locale, undefined, undefined, manners, { badge })),
    };
  }
  /** The engine of a test being played here. */
  engine = (uuid: string) => this.playing.get(uuid)?.engine ?? null;
}
