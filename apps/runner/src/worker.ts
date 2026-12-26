// Takes waiting tests from the cloud and plays them.
import { CloudError } from "@climbos/cloud/client";
import { campaignSetup, completed, everyVisit, isComplete, kindOf, landingSetup, RunEngine, gradeScale, scorecard, Stopped, type Brain, type Device, type Leaning, type Progress, type Run, type Store, type Visit } from "@climbos/engine";
import { nodeDns, type Dns } from "@climbos/email/node";
import { reportError } from "@climbos/errors/node";
import type { Scene } from "@climbos/scenes";
import { auditor, stillWelcome } from "./audit.ts";
import { calm } from "./calm.ts";
import { doors } from "./doors.ts";
import { heaviness, room, ROOM } from "./room.ts";
import { CannotOpen, CloudBrowser, launch, Shared } from "./browser.ts";
import { send, type Cloud, type Gateway } from "./gateway.ts";
import { liveAuditor, openLive } from "./live.ts";
import type { Proxy, Reach } from "./net.ts";
import { Manners } from "./polite.ts";
import { dayOfTest, emailFrom, emailsFrom, scenes, subjectAuditor, subjectFiles } from "./subject.ts";
import { bodyOf, memoriesOf, signalsOf } from "./body.ts";

export type Claimed = NonNullable<Awaited<ReturnType<typeof claim>>>;
/** The kinds of test this runner plays, "website" for one without a type. The cloud keeps any other in line for a runner that can. */
export const PLAYS = ["website", "page", "newsletter", "coldEmail", "searchAd", "socialAd", "socialPost", "banner", "profile", "prototype", "deck", "proposal", "onePager", "pressRelease", "jobPost",
  "sequence", "productEmail", "appListing", "youtube", "aiAnswer", "brandVoice", "support"];
/** "panel" says that the people of a panel are told what they remember here, and leave a memory. "polite" says that a site that isn't the team's own is visited as its robots.txt asks, and gets no form. "translated" says that a translated page is checked for its language. */
const claim = (c: Cloud) => c("runs.claim", { kinds: [...PLAYS, "panel", "polite", "translated"] });
const DOLLAR = 1_000_000, words: Record<Progress["stage"], string> = { checking: "Checking the site", understanding: "Reading the site", visiting: "Visitors are browsing", writing: "Writing the report" };

/** Ten seconds without the cloud is a hiccup. Try again before giving a test up. */
async function steady<T>(work: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await work(); }
    catch (e) { if (n === 5 || (e instanceof CloudError && !["offline", "server"].includes(e.code))) throw e; await new Promise((go) => setTimeout(go, 500 * 2 ** n)); }
  }
}

/** Room for huge pictures, shared by every test on this machine. */
const seat = room(ROOM);
/** Opens a page when the machine has room for it, and gives the room back when it is closed. */
async function throughDoors(signal: AbortSignal | undefined, open: () => Promise<CloudBrowser>): Promise<CloudBrowser> {
  await calm.enter(signal);
  const place = await doors.enter(signal);
  try {
    const b = await open(), close = b.close.bind(b), picture = b.picture.bind(b);
    b.picture = async () => { try { return await picture(); } finally { place.drawn(); } };
    b.close = async () => { try { await close(); } finally { place.leave(); } };
    return b;
  } catch (e) { place.leave(); throw e; }
}
/** A browser that holds its room until it is closed. */
async function seated(scene: Scene, signal: AbortSignal | undefined, open: (scene: Scene) => Promise<CloudBrowser>): Promise<CloudBrowser> {
  const free = await seat(heaviness(scene), signal);
  try {
    const browser = await open(scene), close = browser.close.bind(browser);
    browser.close = async () => { try { await close(); } finally { free(); } };
    return browser;
  } catch (e) { free(); throw e; }
}

/** Visitors who finished, the second group that confirms the findings included, as the cloud counts them against `visitors`. */
const doneIn = (r: Run) => completed(r).length + (r.confirm?.visits.filter(isComplete).length ?? 0);

/** The most bytes of pictures one test keeps in memory. */
const KEPT = 40_000_000;
/** Pictures kept at hand, the newest first when there is no room for all. The cloud has every one, so a missing one only takes longer. */
export class Kept {
  private all = new Map<string, Uint8Array>();
  bytes = 0;
  constructor(private most: number) {}
  get = (name: string) => this.all.get(name);
  set(name: string, picture: Uint8Array) {
    this.bytes += picture.length - (this.all.get(name)?.length ?? 0);
    this.all.delete(name);
    this.all.set(name, picture);
    for (const [old, p] of this.all) { if (this.bytes <= this.most) break; this.all.delete(old); this.bytes -= p.length; }
  }
}

export class Worker {
  private playing = new Map<string, { engine: RunEngine; lease: string; done: Promise<void> }>();
  private stopping = false;
  constructor(private o: { cloud: Cloud; /** Pays for and sends requests to Claude. The Mac app gives a brain with each test instead. */ gateway?: Gateway; proxy: Proxy; reach?: Reach; atOnce: number; parallel: number; pauseLimit?: number; beat?: number; /** At least this long between two saves of what the second group is doing. */ second?: number; /** Where an email's sender is looked up. Tests give a fake one. */ dns?: Dns; /** Tests watch the browser start here. */ launch?: () => ReturnType<typeof launch> }) {}

  get busy() { return this.playing.size; }
  /** Takes tests while there is room. Returns how many it took. */
  async look(): Promise<number> {
    let taken = 0;
    while (!this.stopping && this.playing.size < this.o.atOnce) {
      const next = await claim(this.o.cloud);
      if (!next) break;
      taken++;
      void this.play(next);
    }
    return taken;
  }
  idle = () => Promise.all([...this.playing.values()].map((p) => p.done));
  /** Gives every test back, so another runner goes on from the visitors who finished. */
  async stop() {
    this.stopping = true;
    await Promise.allSettled([...this.playing.entries()].map(async ([uuid, p]) => {
      const paused = p.engine.pause !== null;
      p.engine.abandon();
      await p.done;
      await steady(() => this.o.cloud("runs.letGo", { uuid, lease: p.lease, paused }));
    }));
  }

  /** Plays one test to its end. `other` answers for the visitors and the analyst instead of the gateway. */
  play(c: Claimed, other?: Brain): Promise<void> {
    const { cloud, gateway, proxy, reach, parallel } = this.o, by = { lease: c.lease }, uuid = c.uuid;
    // A browser that broke is replaced, so only the visitors who were in it fail.
    const browser = new Shared(this.o.launch ?? (() => launch(proxy)));
    let over = false;
    const engineOf = async () => { if (over) throw new Stopped(); return await browser.get(); };
    const run = { ...(JSON.parse(c.body) as Run) };
    // The page an ad opens is visited by the people who clicked it, worked out from the ad test on every claim.
    if (c.ad) run.setup = landingSetup(run.setup, { ...(JSON.parse(c.ad.body) as Run), visits: c.ad.visits.map((v) => JSON.parse(v) as Visit) });
    // A later step of a campaign is met by the people who went on from the one before it.
    if (c.before) run.setup = campaignSetup(run.setup, { ...(JSON.parse(c.before.body) as Run), visits: c.before.visits.map((v) => JSON.parse(v) as Visit) });
    run.visits = everyVisit(run.setup, c.visits.map((v) => JSON.parse(v.body) as Visit));
    if (c.situations) run.setup = { ...run.setup, situations: c.situations };
    run.setup.parallelVisitors = Math.min(run.setup.parallelVisitors, parallel);

    const brain: Brain = other ?? {
      send: async (r, signal) => {
        const { reader, charge } = await send(gateway!, r, by, uuid, signal);
        return { ...reader.reply, ...(charge ? { cost: charge.charged / DOLLAR } : {}) };
      },
    };
    // A test of something other than a website: its files come from the cloud once, and are drawn as a scene. A searcher gets their own version of it.
    const subject = run.setup.subject;
    const download = async (asset: string, signal: AbortSignal) => {
      // A file the cloud won't hand out is missing and the test goes on. Only a lost lease ends it.
      const url = await steady(() => cloud("runs.asset", { uuid, lease: c.lease, asset })).catch((e: unknown) => { if (e instanceof CloudError && e.code === "lost_lease") throw e; return null; });
      if (!url) return null;
      return await steady(async () => {
        signal.throwIfAborted();
        try {
          const r = await fetch(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
          if (r.ok) return new Uint8Array(await r.arrayBuffer());
        } catch { signal.throwIfAborted(); }
        throw new CloudError("offline", "A file couldn’t be read.");
      }).catch(() => null);
    };
    let drawn: Promise<ReturnType<typeof scenes>> | null = null;
    /** Drawn once. A drawing that was stopped or failed is tried again by the next caller. An email test reads its email from the files first. */
    const sceneOf = (signal: AbortSignal): Promise<ReturnType<typeof scenes>> => (drawn ??= (async () => {
      const files = await subjectFiles(subject!, download, { engine: await engineOf(), signal });
      const emails = kindOf(run.setup).daySteps ? await emailsFrom(subject!, files) : undefined;
      // The answers are on the run the engine plays, and come after the audit.
      const drawing = scenes(run.setup, files, kindOf(run.setup).inbox && !emails ? await emailFrom(subject!, files) : undefined, { emails, day: dayOfTest(run.date), answers: (): Run["answers"] => engine.run.answers });
      // Readers are told where they work when the text names it, and the report that blanks were filled in.
      if (drawing.blanks.length) run.setup.fills = { ...run.setup.fills, found: drawing.blanks };
      return drawing;
    })().catch((e: unknown) => { drawn = null; throw e; }));

    // The second look at the findings needs the screens again. The cloud gives out the ones from before a restart.
    const kept = new Kept(run.setup.quick ? 0 : KEPT);
    /**
     * The second group while it browses, saved in the test's body with each picture. The cloud takes no visit of its own from them, and the first group's
     * counts never look there. The body can be big, so not every step sends it: each visitor's end does.
     */
    let toldAt = 0;
    const tellSecond = async () => {
      if (engine.run.status !== "running" || engine.run.analysis || Date.now() - toldAt < (this.o.second ?? 10_000)) return;
      toldAt = Date.now();
      await steady(() => cloud("runs.save", { uuid, by, body: bodyOf(engine.run), done: doneIn(engine.run), visits: [] }));
    };
    const store: Store = {
      picture: async (name) => {
        const here = kept.get(name);
        if (here) return here;
        const url = await steady(() => cloud("runs.picture", { uuid, lease: c.lease, name })), r = url ? await fetch(url, { signal: AbortSignal.timeout(30_000) }) : null;
        return r?.ok ? new Uint8Array(await r.arrayBuffer()) : null;
      },
      // Not tried again when it fails: the report is fine without it and shouldn't wait.
      known: async () => await cloud("problems.known", { uuid, lease: c.lease }),
      run: async (r, pause, progress) => {
        const full = engine.run, card = r.analysis ? scorecard(full) : null, counts = r.analysis ? { ...signalsOf(full), model: full.setup.visitorModel } : {};
        await steady(() => cloud("runs.save", {
          uuid, by, body: bodyOf(r), status: r.status === "running" && pause ? "paused" : r.status, pause,
          stage: progress ? (progress.detail ?? words[progress.stage]) : "", done: doneIn(full), visits: [],
          ...(card ? { score: card.overall, scale: gradeScale(full) } : {}), ...counts, ...(r.analysis ? { headline: r.analysis.headline } : r.failure ? { headline: r.failure } : {}),
          ...memoriesOf({ ...r, visits: full.visits }),
        }));
      },
      visit: async (v) => { await steady(() => cloud("runs.save", { uuid, by, done: doneIn(engine.run), visits: [{ visit: v.id, body: JSON.stringify(v) }] })); },
      image: async (name, jpeg) => {
        kept.set(name, jpeg);
        await steady(async () => {
          const url = await cloud("runs.uploadUrl", { uuid, by });
          const sent = await fetch(url, { method: "POST", headers: { "content-type": "image/jpeg" }, body: Buffer.from(jpeg), signal: AbortSignal.timeout(30_000) }).catch(() => null);
          if (!sent?.ok) throw new CloudError("offline", "A picture couldn’t be stored.");
          await cloud("runs.addImage", { uuid, by, name, file: ((await sent.json()) as { storageId: string }).storageId as never });
        });
        if (name.startsWith("C")) await tellSecond();
      },
    };
    // One for the whole test, so each robots.txt is read once.
    const manners = run.setup.polite ? new Manners(reach) : undefined;
    // A prototype's share link is played where it is, on the open web, and never with a saved sign-in.
    const live = subject !== undefined && kindOf(run.setup).live?.(subject) === true;
    const engine: RunEngine = new RunEngine(run, {
      brain, store, previous: c.previous ? (JSON.parse(c.previous.body) as Run) : undefined, leanings: c.leanings as Leaning[],
      ours: (e) => reportError(e, { run: uuid }),
      audit: async (setup, progress, signal) => {
        if (subject && live) return await liveAuditor(await engineOf(), proxy, kindOf(setup), subject)(setup, progress, signal);
        if (subject) {
          progress("Getting the files");
          const scene = await sceneOf(signal);
          // It looks at the page on a computer and on a phone, both open at once.
          const free = await seat(heaviness(scene("desktop")) + heaviness(scene("phone")), signal);
          try { return await subjectAuditor(await engineOf(), scene, kindOf(setup), subject, { dns: this.o.dns ?? nodeDns() })(setup, progress, signal); } finally { free(); }
        }
        if (run.setup.signedIn && !c.signIn) throw new CannotOpen("The saved sign-in is gone. Sign in to the website again, then start a new test.");
        return await auditor(await engineOf(), proxy, reach, c.signIn, run.setup.pages, undefined, { manners, translated: run.setup.translated })(setup.url, progress, signal);
      },
      // Written once the files are read and before anyone sees them. A page is drawn when it is first asked for, so it has them.
      blanks: subject && !live ? async (signal) => { const s = await sceneOf(signal); return { blanks: s.open(), text: s.words }; } : undefined,
      again: manners ? async (setup, signal) => await stillWelcome(await engineOf(), proxy, manners, setup.url, signal) : undefined,
      // `look` says whether an email reader's screen is dark, and which searcher this is.
      browsers: async (device, need, signal, locale, look) => await throughDoors(signal, async () => live
        ? await openLive(await engineOf(), device, need, proxy, signal, locale)
        : subject
        ? await seated((await sceneOf(signal))(device, look?.reader), signal, async (scene) => CloudBrowser.open(await engineOf(), device, need, proxy, signal, null, locale, scene, look?.dark === undefined ? undefined : look.dark ? "dark" : "light"))
        : await CloudBrowser.open(await engineOf(), device, need, proxy, signal, run.setup.signedIn ? c.signIn : null, locale, undefined, undefined, manners)),
    });

    const obey = (command: string | null | undefined) => {
      if (command === "pause") engine.stopForOwner();
      else if (command === "resume") engine.resume();
      // A failed save ends the test by itself.
      else if (command === "finish") void engine.finishNow().catch(() => {});
      else if (command === "cancel") engine.cancel();
    };
    obey(c.command);
    let pausedAt: number | null = null, lost = 0, beating = false;
    const beat = setInterval(() => {
      if (beating) return;
      beating = true;
      void cloud("runs.beat", { uuid, lease: c.lease }).then(async (b) => {
        lost = 0;
        obey(b.command);
        pausedAt = engine.pause ? (pausedAt ?? Date.now()) : null;
        if (pausedAt && Date.now() - pausedAt > (this.o.pauseLimit ?? 30 * 60_000)) {
          // Nobody has answered for a while. The test waits in the cloud instead of taking a place here.
          engine.abandon();
          await this.playing.get(uuid)?.done;
          await cloud("runs.letGo", { uuid, lease: c.lease, paused: true });
        }
      }).catch((e: unknown) => {
        // Another runner has it, or this one has been cut off long enough that another will.
        if ((e instanceof CloudError && e.code === "lost_lease") || ++lost >= 10) engine.abandon();
      }).finally(() => { beating = false; });
    }, this.o.beat ?? 5000);

    const done = engine.play().then(() => {}, (e: unknown) => {
      if (e instanceof Stopped) return;
      console.error("run", uuid, e instanceof Error ? e.message : e);
      reportError(e, { run: uuid });
    }).finally(async () => {
      clearInterval(beat);
      this.playing.delete(uuid);
      over = true;
      await browser.close();
    });
    this.playing.set(uuid, { engine, lease: c.lease, done });
    return done;
  }
  /** The engine of a test being played here. */
  engine = (uuid: string) => this.playing.get(uuid)?.engine ?? null;
}
