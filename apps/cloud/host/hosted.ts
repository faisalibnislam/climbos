// What whoever plays a test does around the engine: builds the test from its claim, saves it as it goes, passes its pictures and files,
// keeps its lease and obeys its owner. The runner, the Mac app's helper and a Convex action are such hosts.
import { campaignSetup, completed, everyVisit, gradeScale, HAND_OVER, isComplete, kindOf, landingSetup, RunEngine, scorecard, shownPictures, Stopped, type Brain, type EngineTools, type Leaning, type Progress, type Run, type Store, type Visit } from "@climbos/engine";
import { CloudError, type Result } from "../client";
import { bodyOf, memoriesOf, signalsOf } from "./body";
import { send, type Cloud, type Gateway } from "./send";

/** A test as the cloud hands it to a host. */
export type Claimed = NonNullable<Result<"runner", "runs.claim">>;
export type Hosting = {
  cloud: Cloud; /** Answers for the visitors and the analyst instead of the gateway. */ brain?: Brain; /** Pays for and sends requests to Claude. */ gateway?: Gateway; /** The most visitors at once. */ parallel: number;
  /** How long a paused test stays here before it goes back to the cloud to wait. */ pauseLimit?: number; /** Then, how long the answers on their way are waited for. Without it they are given up at once. */ handOver?: number; beat?: number; /** At least this long between two saves of what the second group is doing. */ second?: number; /** The most bytes of pictures kept in memory. */ kept?: number;
  /** Pictures go to Claude as addresses it fetches itself, for a host without room for them. */ links?: boolean; /** The most bytes of pictures handed to the second look at the findings, which goes on without the rest. */ shown?: number;
  /** Told when the test's results couldn't be stored. */ failed?: (e: unknown) => void;
  /** Puts away what the host opened for the test, before `done` and before a paused test is given back. */ over?: () => Promise<void>;
};
/** Everything in the engine's tools that depends on where a test is played. The rest is the same for every host. */
export type Playing = Omit<EngineTools, "brain" | "store" | "previous" | "leanings" | "busy">;
/** What a host can build those from. `engine` is only there once the test plays. */
export type At = { run: Run; /** One of the test's files, or nothing when it can't be had. */ download(asset: string, signal: AbortSignal): Promise<Uint8Array | null>; engine(): RunEngine };

const DOLLAR = 1_000_000, words: Record<Progress["stage"], string> = { checking: "Checking the site", understanding: "Reading the site", visiting: "Visitors are browsing", writing: "Writing the report" };

/** Ten seconds without the cloud is a hiccup. Try again before giving a test up. */
export async function steady<T>(work: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    try { return await work(); }
    catch (e) { if (n === 5 || (e instanceof CloudError && !["offline", "server"].includes(e.code))) throw e; await new Promise((go) => setTimeout(go, 500 * 2 ** n)); }
  }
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

/** Loads the files of the test this lease plays. */
export const filesOf = (cloud: Cloud, uuid: string, lease: string): At["download"] => async (asset, signal) => {
  // A file the cloud won't hand out is missing and the test goes on. Only a lost lease ends it.
  const url = await steady(() => cloud("runs.asset", { uuid, lease, asset })).catch((e: unknown) => { if (e instanceof CloudError && e.code === "lost_lease") throw e; return null; });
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
/** How long after its last answers a test that is handed over may take to be stored. */
const STORED = 10_000;
/** Builds the run a claim describes, plays it with `tools`, saves as it goes, beats, and obeys commands. */
export function host(c: Claimed, o: Hosting, tools: (at: At) => Playing): { engine: RunEngine; done: Promise<void>; /** Stops without writing anything more, for another host to go on. Giving the test back is up to the caller. */ abandon(): Promise<void>; /** The same, but what Claude is answering now is paid for, so it is waited for and stored, for at most `most` milliseconds and ten seconds more. Says whether the test waits for its owner. */ handOver(most?: number): Promise<boolean> } {
  const { cloud } = o, by = { lease: c.lease }, uuid = c.uuid;
  const run = { ...(JSON.parse(c.body) as Run) };
  // The page an ad opens is visited by the people who clicked it, worked out from the ad test on every claim.
  if (c.ad) run.setup = landingSetup(run.setup, { ...(JSON.parse(c.ad.body) as Run), visits: c.ad.visits.map((v) => JSON.parse(v) as Visit) });
  // A later step of a campaign is met by the people who went on from the one before it.
  if (c.before) run.setup = campaignSetup(run.setup, { ...(JSON.parse(c.before.body) as Run), visits: c.before.visits.map((v) => JSON.parse(v) as Visit) });
  run.visits = everyVisit(run.setup, c.visits.map((v) => JSON.parse(v.body) as Visit));
  if (c.situations) run.setup = { ...run.setup, situations: c.situations };
  run.setup.parallelVisitors = Math.min(run.setup.parallelVisitors, o.parallel);

  const brain: Brain = o.brain ?? {
    send: async (r, signal) => {
      const { reader, charge } = await send(o.gateway!, r, by, uuid, signal);
      return { ...reader.reply, ...(charge ? { cost: charge.charged / DOLLAR } : {}) };
    },
  };
  const download = filesOf(cloud, uuid, c.lease);
  // The second look at the findings needs the screens again. The cloud gives out the ones from before a restart.
  const kept = new Kept(run.setup.quick ? 0 : (o.kept ?? KEPT));
  /**
   * The second group while it browses, saved in the test's body with each picture. The cloud takes no visit of its own from them, and the first group's
   * counts never look there. The body can be big, so not every step sends it: each visitor's end does.
   */
  let toldAt = 0;
  const tellSecond = async () => {
    if (engine.run.status !== "running" || engine.run.analysis || Date.now() - toldAt < (o.second ?? 10_000)) return;
    toldAt = Date.now();
    await steady(() => cloud("runs.save", { uuid, by, body: bodyOf(engine.run), done: doneIn(engine.run), visits: [] }));
  };
  /** An address is asked for once: Claude keeps what it has read by its exact words, so it has to stay the same. */
  const links = new Map<string, Promise<string | null>>();
  const linkTo = (name: string) => { let l = links.get(name); if (!l) links.set(name, (l = steady(() => cloud("runs.picture", { uuid, lease: c.lease, name })).catch((e: unknown) => { links.delete(name); throw e; }))); return l; };
  let shown = 0;
  const store: Store = {
    picture: async (name) => {
      const here = kept.get(name);
      if (here) return here;
      const url = await steady(() => cloud("runs.picture", { uuid, lease: c.lease, name })), r = url ? await fetch(url, { signal: AbortSignal.timeout(30_000) }) : null;
      const picture = r?.ok ? new Uint8Array(await r.arrayBuffer()) : null;
      return picture && (shown += picture.length) <= (o.shown ?? Infinity) ? picture : null;
    },
    // Claude can't reach a developer's own computer, so there the picture itself goes.
    ...(o.links ? { link: async (name: string) => { const url = await linkTo(name); return url?.startsWith("https://") ? url : null; } } : {}),
    // Not tried again when it fails: the report is fine without it and shouldn't wait.
    known: async () => await cloud("problems.known", { uuid, lease: c.lease }),
    run: async (r, pause, progress) => {
      const full = engine.run, card = r.analysis ? scorecard(full) : null, counts = r.analysis ? { ...signalsOf(full), model: full.setup.visitorModel } : {};
      await steady(() => cloud("runs.save", {
        uuid, by, body: bodyOf(r), status: r.status === "running" && pause ? "paused" : r.status, pause,
        stage: progress ? (progress.detail ?? words[progress.stage]) : "", done: doneIn(full), visits: [],
        ...(card ? { score: card.overall, scale: gradeScale(full) } : {}), ...counts, ...(r.analysis ? { headline: r.analysis.headline } : r.failure ? { headline: r.failure } : {}), ...(r.failure && engine.ownFault ? { ours: true } : {}),
        // What was sent for such a test is deleted 30 days later, but for the pictures its report shows.
        ...(["finished", "interrupted", "failed"].includes(r.status) && kindOf(r.setup).reads ? { shown: shownPictures(full) } : {}),
        ...memoriesOf({ ...r, visits: full.visits }),
      }));
    },
    words: async (key, said) => { await steady(() => cloud("runs.keepWords", { uuid, by, key, body: JSON.stringify(said) })); },
    visit: async (v) => { await steady(() => cloud("runs.save", { uuid, by, done: doneIn(engine.run), visits: [{ visit: v.id, body: JSON.stringify(v) }] })); },
    image: async (name, jpeg) => {
      kept.set(name, jpeg);
      await steady(async () => {
        const url = await cloud("runs.uploadUrl", { uuid, by });
        const sent = await fetch(url, { method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg as Uint8Array<ArrayBuffer>, signal: AbortSignal.timeout(30_000) }).catch(() => null);
        if (!sent?.ok) throw new CloudError("offline", "A picture couldn’t be stored.");
        await cloud("runs.addImage", { uuid, by, name, file: ((await sent.json()) as { storageId: string }).storageId as never });
      });
      if (name.startsWith("C")) await tellSecond();
    },
  };
  const engine: RunEngine = new RunEngine(run, { ...tools({ run, download, engine: () => engine }), brain, store, previous: c.previous ? (JSON.parse(c.previous.body) as Run) : undefined, leanings: c.leanings as Leaning[] });

  /** Whether the test waits for its owner, for whoever gives it back: handing it over ends the engine's own pause. */
  let waits = false;
  const abandon = () => { engine.abandon(); return done; };
  const handOver = async (most = HAND_OVER) => {
    waits = engine.pause !== null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A cloud that is away would keep the last save waiting far longer than a host has.
    await Promise.race([engine.handOver(most), new Promise<void>((go) => { timer = setTimeout(go, most + STORED); })]);
    clearTimeout(timer);
    await abandon();
    return waits;
  };
  const obey = (command: string | null | undefined) => {
    if (command === "pause") engine.stopForOwner();
    else if (command === "resume") engine.resume();
    // A failed save ends the test by itself.
    else if (command === "finish") void engine.finishNow().catch(() => {});
    else if (command === "cancel") engine.cancel();
    if (command) waits = engine.pause !== null;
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
      if (pausedAt && Date.now() - pausedAt > (o.pauseLimit ?? 30 * 60_000)) {
        // Nobody has answered for a while. The test waits in the cloud instead of taking a place here.
        await (o.handOver === undefined ? abandon() : handOver(o.handOver));
        await cloud("runs.letGo", { uuid, lease: c.lease, paused: true });
      }
    }).catch((e: unknown) => {
      // Another runner has it, or this one has been cut off long enough that another will.
      if ((e instanceof CloudError && e.code === "lost_lease") || ++lost >= 10) engine.abandon();
    }).finally(() => { beating = false; });
  }, o.beat ?? 5000);

  const done: Promise<void> = engine.play().then(() => {}, (e: unknown) => {
    if (e instanceof Stopped) return;
    console.error("run", uuid, e instanceof Error ? e.message : e);
    o.failed?.(e);
  }).finally(async () => {
    clearInterval(beat);
    await o.over?.();
  });
  return { engine, done, abandon, handOver };
}
