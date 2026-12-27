// Has a film or a recording listened to, once: its clips go to Google a few at a time, and what comes back becomes the parts visitors meet. Every clip's
// description is kept as soon as it is paid for, so a test that changes hosts, another group or a retest never pays again. Nothing in it is paid for when the test can't go on.
import type { Material, Run } from "@climbos/engine";
import { mediaMaterial, readPrepared, stepsFor, youtubeOf, type MediaKind, type Moment, type PreparedFile } from "@climbos/engine/media";
import { CLIP, heldFor, looksAt, type Usage } from "../convex/money";
import { PREPARED } from "../convex/uploads";
import { Away, describeClip, Refused, Unfit, type Clip } from "./gemini";
import type { At } from "./hosted";
import type { Cloud } from "./send";

/** What is kept of one clip. Its times count from its own start. */
type Kept = { moments: Moment[]; language: string; wordless: boolean };
/** Listening's own calls to the cloud (convex/listen.ts). They are made inside Convex only: no runner and no Mac can reach them. */
export type Books = {
  /** Google's key, unsealed, and what the platform owner chose. */ settings(): Promise<{ key: string | null; model: string; links: boolean }>;
  /** What is kept of a clip, or whether this test may listen to it now. It may not while another test does. */ take(a: { uuid: string; lease: string; key: string }): Promise<{ kept: string } | { mine: boolean }>;
  /** Keeps a description and charges for it in one step, and lets go of the clip's file. */ keep(a: { uuid: string; key: string; body: string; ref: string; model: string; usage: Usage; lost?: Usage }): Promise<unknown>;
  /** Lets others listen to it. */ drop(a: { uuid: string; key: string }): Promise<unknown>;
  /** Gives back everything this test paid for listening. */ unheard(a: { uuid: string; lease: string }): Promise<unknown>;
};
export type Hearing = { cloud: Cloud; books: Books; uuid: string; lease: string; /** For climbOS's own tests. */ base?: string; pause?: (ms: number) => Promise<void> };

/** Clips listened to at once. */
const AT_ONCE = 3;
/** How often a test asks whether another one is done with the clip both need. */
const ASKS = 5000;
const sleep = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); });
const NO: Record<string, string> = {
  credit: "There aren’t enough credits to listen to all of this. Add credits, then start it again.", limit: "The limit of this test is too low to listen to all of it. Start it again with a higher one.",
  month: "climbOS can’t listen to more videos and recordings this month. Other tests go on as usual.",
};
const NOTHING_YET = "climbOS can’t listen to anything yet.", GONE = "The file of this test isn’t kept any more. Add it again to test it.", NO_LINKS = "YouTube links can’t be tested right now. Add the video as a file.", NO_LINK = "This YouTube link can’t be read.", LOST = "Listening didn’t work. Try again in a few minutes.";
/** It ends the test, in words for whoever started it. */
class Ends extends Error {}

/** The answer is paid for by now, so a hiccup mustn't lose it. */
async function surely<T>(work: () => Promise<T>, pause: (ms: number) => Promise<void>): Promise<T> {
  for (let n = 0; ; n++) try { return await work(); } catch (e) { if (n === 3) throw e; await pause(500 * 2 ** n); }
}
/** The steps that fall in a stretch, counted from its start. A sliver at its edge isn't one. */
function stepsIn(steps: [number, number][], from: number, to: number): [number, number][] {
  const cut = steps.map(([a, b]): [number, number] => [Math.max(a, from) - from, Math.min(b, to) - from]).filter(([a, b]) => b - a >= 0.5);
  return cut.length ? cut : [[0, to - from]];
}

export async function listenTo(o: Hearing, run: Pick<Run, "setup">, download: At["download"], signal: AbortSignal, say: (what: string) => void): Promise<Material> {
  const { books, uuid, lease, cloud } = o, pause = o.pause ?? sleep, subject = run.setup.subject!, kind = subject.type as MediaKind, link = subject.fields.link, sent = subject.files.find((f) => f.mime === PREPARED), idOf = (name: string) => subject.files.find((f) => f.name === name)?.asset;
  type Part = { key: string; from: number; to: number; clip: () => Promise<Clip>; /** What is set aside for it. */ ref?: string; kept?: Kept };
  const parts: Part[] = [];
  let set: Awaited<ReturnType<Books["settings"]>>, prepared: PreparedFile | null = null, seconds = 0, over: unknown = null;

  /** Sets money aside for a part that is this test's to listen to. */
  const reserve = async (p: Part) => {
    if (!set.key) { await books.drop({ uuid, key: p.key }); throw new Ends(NOTHING_YET); }
    const ref = crypto.randomUUID(), held = await cloud("credits.reserve", { by: { lease }, run: uuid, ref, model: set.model, estimate: heldFor(p.to - p.from, kind, seconds, { model: set.model }), pastLimit: false, job: "listen" });
    if (!held.ok) { await books.drop({ uuid, key: p.key }); throw new Ends(NO[held.reason] ?? LOST); }
    p.ref = ref;
  };
  /** Gives back what was set aside for a part, books what was spent on it for nothing, and lets others listen to it. */
  const letGo = async (p: Part, lost?: Usage | null) => {
    if (!p.ref) return;
    const ref = p.ref; p.ref = undefined;
    await surely(() => cloud("credits.settle", { ref, model: set.model, usage: null, ...(lost ? { lost } : {}) }), pause);
    await books.drop({ uuid, key: p.key });
  };
  const take = async (p: Part): Promise<boolean> => {
    const got = await books.take({ uuid, lease, key: p.key });
    if ("kept" in got) p.kept = JSON.parse(got.kept) as Kept; else if (got.mine) await reserve(p);
    return "kept" in got || got.mine;
  };
  let turn: Promise<unknown> = Promise.resolve();
  /** One clip's bytes in memory at a time. */
  const one = <T>(work: () => Promise<T>): Promise<T> => { const mine = turn.then(work); turn = mine.catch(() => {}); return mine; };
  const hear = async (p: Part) => {
    while (!p.kept && !p.ref && !(await take(p))) { await pause(ASKS); signal.throwIfAborted(); }
    if (p.kept) return;
    try {
      const { moments, language, wordless, usage, lost } = await describeClip({ key: set.key!, model: set.model, base: o.base, pause: o.pause, one }, await p.clip(), { kind, needsWords: true, steps: stepsIn(stepsFor(seconds, (prepared?.stills ?? []).map((s) => s.at)), p.from, p.to) }, signal);
      p.kept = { moments, language, wordless };
      const ref = p.ref!; p.ref = undefined;
      await surely(() => books.keep({ uuid, key: p.key, body: JSON.stringify(p.kept), ref, model: set.model, usage, ...(lost ? { lost } : {}) }), pause);
    } catch (e) { await letGo(p, e instanceof Refused || e instanceof Unfit || e instanceof Away ? e.lost : null); throw e; }
  };

  try {
    set = await books.settings();
    if (sent) {
      const bytes = await download(sent.asset, signal);
      signal.throwIfAborted();
      if (!bytes) throw new Ends(GONE);
      let json: unknown;
      try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { json = null; }
      try { prepared = readPrepared(json); } catch (e) { throw new Ends((e as Error).message); }
    }
    if (link) {
      const id = youtubeOf(link);
      seconds = Math.min(3600, Number(subject.fields.seconds));
      if (!id || !(seconds >= 1)) throw new Ends(NO_LINK);
      if (!set.links) throw new Ends(NO_LINKS);
      for (let from = 0; from < seconds && (!from || seconds - from >= 1); from += CLIP) { const to = Math.min(seconds, from + CLIP); parts.push({ key: `youtube:${id}:${from}-${to}`, from, to, clip: async () => ({ youtube: id, from, to, ...looksAt(seconds) }) }); }
    } else {
      if (!prepared) throw new Ends(GONE);
      seconds = prepared.seconds;
      for (const { name, from, to } of prepared.clips) {
        const file = subject.files.find((f) => f.name === name);
        if (!file) throw new Ends(GONE);
        parts.push({ key: file.asset, from, to, clip: async () => {
          const url = await cloud("runs.asset", { uuid, lease, asset: file.asset });
          if (!url) throw new Ends(GONE);
          return { url, mime: file.mime, seconds: to - from, ...looksAt(seconds) };
        } });
      }
    }
    // Money for all of it is set aside before any of it is spent, so nobody pays for half a film.
    for (const p of parts) await take(p);
    const doing = kind === "video" ? "Watching and listening to it" : "Listening to it", tell = () => { const n = parts.filter((p) => p.kept).length; if (n < parts.length) say(parts.length > 1 ? `${doing}: ${n} of ${parts.length} parts done` : doing); };
    tell();
    const line = [...parts];
    // After the first failure nothing new is begun. What Google is at already is paid for, so it is waited for and booked.
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, parts.length) }, async () => { for (let p; !over && (p = line.shift()); ) try { await hear(p); tell(); } catch (e) { over ??= e; } }));
    if (over) throw over;
  } catch (e) {
    for (const p of parts) await letGo(p).catch(() => {});
    // Stopped or handed over: whoever goes on needs what is kept, and it stays paid.
    signal.throwIfAborted();
    await surely(() => books.unheard({ uuid, lease }), pause);
    if (!(e instanceof Ends || e instanceof Refused || e instanceof Unfit || e instanceof Away)) console.error("listen", uuid, e instanceof Error ? e.message : e);
    throw new Error(`${e instanceof Ends || e instanceof Refused || e instanceof Unfit || e instanceof Away ? e.message : LOST} It cost nothing.`);
  }

  const all = parts.map((p) => p.kept!), words = (k: Kept) => k.moments.reduce((n, m) => n + m.said.length, 0), language = [...all].sort((a, b) => words(b) - words(a)).find((k) => k.language)?.language;
  const stills = (prepared?.stills ?? []).flatMap(({ name, at }) => { const id = idOf(name); return id ? [{ name: id, at }] : []; }), first = prepared?.first;
  const material = mediaMaterial(parts.flatMap((p, n) => all[n]!.moments.map((m) => ({ ...m, from: m.from + p.from, to: m.to + p.from }))), { seconds, stills, ...(prepared?.measured ? { measured: prepared.measured } : {}) },
    first && { ...first, orders: first.orders.flatMap((x) => { const id = idOf(x.picture); return id ? [{ ...x, picture: id }] : []; }) });
  return { ...material, ...(language ? { language } : {}), ...(all.some((k) => k.wordless) ? { wordless: true as const } : {}) };
}
