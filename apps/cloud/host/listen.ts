// Has a film or a recording listened to, once: its clips go to Google a few at a time, and what comes back becomes the parts visitors meet. Every clip's
// description is kept as soon as it is paid for, so a test that changes hosts, another group or a retest never pays again. Nothing in it is paid for when the test can't go on.
import { ClaudeError, LISTEN_PAUSE, OwnFault, StoppedByOwner, type Material, type Run } from "@climbos/engine";
import { isSoundless, mediaMaterial, readPrepared, stepsFor, youtubeOf, type MediaKind, type Moment, type PreparedFile } from "@climbos/engine/media";
import { charge, CLIP, heldFor, likelyHeard, looksAt, type Usage } from "../convex/money";
import { PREPARED } from "../convex/uploads";
import { Away, Cut, describeClip, failed, Silent, Unreached, type Clip } from "./gemini";
import type { At } from "./hosted";
import type { Cloud } from "./send";

/** What is kept of one clip. Its times count from its own start. `wordless` when its words aren't in it: they were refused, or a Mac had them already. */
type Kept = { moments: Moment[]; language: string; wordless: boolean };
/** Why a clip can't be listened to, in the customer's words, and for how long that is so. */
type No = { why: string; ms: number };
type Ended = { no?: No; google?: "reached" | "missed" | "key" | "quota"; free?: boolean };
/** What a request cost that brought nothing: `lost` is known, and `guessed` a guess. climbOS pays for both, but for a guess when the team broke the request off itself (`cut` below). */
type Spent = { lost?: Usage | null; guessed?: Usage | null };
/** Listening's own calls to the cloud (convex/listen.ts). They are made inside Convex only: no runner and no Mac can reach them. */
export type Books = {
  /** Google's key, unsealed, and what the platform owner chose. */ settings(): Promise<{ key: string | null; model: string; links: boolean }>;
  /** Frees what a host that died had set aside for this test's listening, and books what it had asked. */ fresh(a: { uuid: string; lease: string }): Promise<unknown>;
  /** What is kept of a clip, why it can't be had, or whether this test may listen to it now. It may not while another test does. */ take(a: { uuid: string; lease: string; key: string; needs: number }): Promise<{ kept: string } | { no: string } | { mine: boolean }>;
  /** Counts a try before it is made. "never" when this test has had all of its tries at this clip, "wait" while Google is out of reach, and "soon" while another clip of this test finds out. */ begin(a: { uuid: string; lease: string; key: string; ref: string; model: string; guess: Usage }): Promise<"go" | "never" | "soon" | "wait">;
  /** Keeps a description and charges for it in one step, and lets go of the clip's file. */ keep(a: { uuid: string; key: string; body: string; ref: string; model: string; usage: Usage; lost?: Usage }): Promise<unknown>;
  /** Settles a request that the team itself broke off. The cloud knows whether Google was to blame all the same. */ cut(a: { uuid: string; key: string; ref: string; model: string; guess: Usage; lost?: Usage }): Promise<unknown>;
  /** Lets others listen to it, or says why nobody can, whether Google answered at all, and that a try that never got there doesn't count. */ drop(a: { uuid: string; key: string } & Ended): Promise<unknown>;
  /** Gives back what this test paid for listening, and says what it has paid for other things. */ unheard(a: { uuid: string; lease: string }): Promise<{ charged: number }>;
};
export type Hearing = { cloud: Cloud; books: Books; turn: Turn; uuid: string; lease: string; /** For climbOS's own tests. */ base?: string; pause?: (ms: number) => Promise<void> };

/** Clips listened to at once. */
const AT_ONCE = 3;
/** How often a test asks whether another one is done with the clip both need. */
const ASKS = 5000;
/** How long a clip rests after a try that brought no answer, the first time and from then on. */
const RESTS = [5000, 20_000];
const HOUR = 60 * 60_000;
const sleep = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); });
const MONTH = "climbOS can’t listen to more videos and recordings this month. Other tests go on as usual.", NOTHING_YET = "climbOS can’t listen to anything yet.", GONE = "The file of this test isn’t kept any more. Add it again to test it.";
const NO_LINKS = "YouTube links can’t be tested right now. Add the video as a file.", NO_LINK = "This YouTube link can’t be read.", TOO_SLOW = "Listening took too long, three times in a row. Try another file, or this one again later.";
/** climbOS's own fault, in the words the cloud knows it by: it gives back all the test has cost, and says so (`climbosFault` in convex/ready.ts). */
const OURS = "The work of this test couldn’t be loaded.";
/** It ends the test, in words for whoever started it. */
class Ends extends Error {}

/** A host's turn. When it ends, what Google is at is waited for, as it is paid for, and nothing new is begun: the next host does that. */
export class Turn {
  leaving = false;
  private going = 0;
  private landed: (() => void)[] = [];
  /** Something that has to be done before the test changes hosts. */
  async at<T>(work: () => Promise<T>): Promise<T> { this.going++; try { return await work(); } finally { if (!--this.going) for (const go of this.landed.splice(0)) go(); } }
  /** Waits for it, for at most `most` ms. */
  async land(most: number): Promise<void> {
    this.leaving = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([sleepUntil((t) => { timer = t; }, most), (async () => {
      // What failed last may still have credits to give back, so it is asked once more after everybody had a turn.
      do { while (this.going) await new Promise<void>((go) => this.landed.push(go)); await new Promise<void>((go) => { setTimeout(go); }); } while (this.going);
    })()]);
    clearTimeout(timer);
  }
}
const sleepUntil = (keep: (t: ReturnType<typeof setTimeout>) => void, ms: number) => new Promise<void>((go) => keep(setTimeout(go, ms)));

/** Tries a call to the cloud again: an answer that is paid for mustn't be lost to a hiccup, nor a test that was listened to end by one. */
async function surely<T>(work: () => Promise<T>, pause: (ms: number) => Promise<void>): Promise<T> {
  for (let n = 0; ; n++) try { return await work(); } catch (e) { if (n === 3) throw e; await pause(500 * 2 ** n); }
}
/** The steps that fall in a stretch, counted from its start. A sliver at its edge isn't one. */
function stepsIn(steps: [number, number][], from: number, to: number): [number, number][] {
  const cut = steps.map(([a, b]): [number, number] => [Math.max(a, from) - from, Math.min(b, to) - from]).filter(([a, b]) => b - a >= 0.5);
  return cut.length ? cut : [[0, to - from]];
}

export async function listenTo(o: Hearing, run: Pick<Run, "setup">, download: At["download"], signal: AbortSignal, say: (what: string) => void): Promise<Material> {
  const { books, uuid, lease, cloud, turn } = o, pause = o.pause ?? sleep, subject = run.setup.subject!, kind = subject.type as MediaKind, link = subject.fields.link, sent = subject.files.find((f) => f.mime === PREPARED), idOf = (name: string) => subject.files.find((f) => f.name === name)?.asset;
  type Part = { key: string; from: number; to: number; clip: () => Promise<Clip>; /** What is set aside for it. */ ref?: string; kept?: Kept; /** Tries here that brought no answer. */ silent?: number };
  const parts: Part[] = [];
  let set: Awaited<ReturnType<Books["settings"]>>, prepared: PreparedFile | null = null, seconds = 0, needs = 0, over: unknown = null;

  /** Once this host leaves, nothing goes on here. The hand-over ends it. */
  const stay = async () => { signal.throwIfAborted(); if (turn.leaving) await new Promise<never>((_, no) => signal.addEventListener("abort", () => no(signal.reason as Error), { once: true })); };
  /** Waits, or until the test ends or changes hosts. */
  const rest = (ms: number) => Promise.race([pause(ms), new Promise<void>((go) => { if (signal.aborted) go(); else signal.addEventListener("abort", () => go(), { once: true }); })]);
  const aside = (p: Part) => heldFor(p.to - p.from, kind, seconds, { model: set.model });
  /** Sets money aside for a part that is this test's to listen to. */
  const reserve = async (p: Part) => {
    const no = !set.key ? NOTHING_YET : link && !set.links ? NO_LINKS : null, ref = crypto.randomUUID();
    if (no) throw new Ends(no);
    const held = await cloud("credits.reserve", { by: { lease }, run: uuid, ref, model: set.model, estimate: aside(p), pastLimit: false, job: "listen" });
    if (held.ok) { p.ref = ref; return; }
    // Without credits, or at its own limit, the test waits for its owner as it does for Claude.
    throw held.reason === "month" ? new Ends(MONTH) : new ClaudeError(held.reason === "credit" ? "The team doesn’t have enough credits left." : "This test reached its limit.", { needs: held.reason });
  };
  /** Gives back what was set aside for a part, books what was spent on it for nothing, and lets others listen to it or says why nobody can. */
  const letGo = async (p: Part, spent: Spent = {}, ended: Ended = {}, own = false) => {
    if (!p.ref) return;
    const ref = p.ref; p.ref = undefined;
    const { lost, guessed } = spent;
    if (own && guessed) await surely(() => books.cut({ uuid, key: p.key, ref, model: set.model, guess: guessed, ...(lost ? { lost } : {}) }), pause);
    else await surely(() => cloud("credits.settle", { ref, model: set.model, usage: null, ...(lost ? { lost } : {}), ...(guessed ? { guessed } : {}) }), pause);
    await surely(() => books.drop({ uuid, key: p.key, ...ended }), pause);
  };
  const take = async (p: Part): Promise<boolean> => {
    const got = await surely(() => books.take({ uuid, lease, key: p.key, needs }), pause);
    if ("no" in got) throw new Ends(got.no);
    if ("kept" in got) p.kept = JSON.parse(got.kept) as Kept;
    return "kept" in got || got.mine;
  };
  let first: Promise<unknown> = Promise.resolve();
  /** One clip's bytes in memory at a time. */
  const one = <T>(work: () => Promise<T>): Promise<T> => { const mine = first.then(work); first = mine.catch(() => {}); return mine; };
  /** One try at a clip. False when it brought nothing and there may be another. */
  const tryOnce = async (p: Part): Promise<boolean> => {
    // Words that a Mac wrote down aren't paid for again.
    const ref = p.ref!, guess = likelyHeard(p.to - p.from, kind, seconds), needsWords = !prepared?.words;
    const may = await books.begin({ uuid, lease, key: p.key, ref, model: set.model, guess });
    if (may === "never") { await letGo(p, {}, { no: { why: TOO_SLOW, ms: HOUR } }); throw new Ends(TOO_SLOW); }
    // Nobody holds money while Google is out of reach. The test waits in a pause that ends by itself.
    if (may === "wait") { await letGo(p); throw new ClaudeError(LISTEN_PAUSE, { busy: true }); }
    if (may === "soon") return false;
    try {
      const { moments, language, wordless, usage, lost } = await describeClip({ key: set.key!, model: set.model, base: o.base, pause: o.pause, one, leaving: () => turn.leaving }, await p.clip(), { kind, needsWords, steps: stepsIn(stepsFor(seconds, (prepared?.stills ?? []).map((s) => s.at)), p.from, p.to), guess }, signal), kept = { moments, language, wordless: wordless || !needsWords };
      await surely(() => books.keep({ uuid, key: p.key, body: JSON.stringify(kept), ref, model: set.model, usage, ...(lost ? { lost } : {}) }), pause);
      p.kept = kept; p.ref = undefined;
      return true;
    } catch (e) {
      const denied = e instanceof Away ? e.denied : null, nothing = e instanceof Silent || e instanceof Unreached || denied !== null;
      await letGo(p, failed(e) ? { lost: e.lost, guessed: e.guess } : {}, nothing ? { google: denied ?? "missed", free: !(e instanceof Silent) } : failed(e) && !(e instanceof Cut) && !(e instanceof Away) ? { google: "reached", ...(e.lasts ? { no: { why: e.message, ms: 24 * HOUR } } : {}) } : {}, signal.reason instanceof StoppedByOwner);
      if (nothing) p.silent = (p.silent ?? 0) + 1;
      if (nothing || (e instanceof Cut && !signal.aborted)) return false;
      throw e;
    }
  };
  const hear = async (p: Part) => {
    while (!p.kept && !over) {
      await stay();
      if (!p.ref) { if (!(await take(p))) { await rest(ASKS); continue; } if (p.kept) return; await reserve(p); }
      const silent = p.silent ?? 0;
      if (await turn.at(() => tryOnce(p))) return;
      if (!over && !turn.leaving) await rest(p.silent && p.silent > silent ? RESTS[Math.min(p.silent, RESTS.length) - 1]! : ASKS);
    }
  };
  /** One of the test's own files, which every host needs again. */
  const load = async (asset: string): Promise<Uint8Array> => {
    for (let n = 0; ; n++) {
      const bytes = await download(asset, signal);
      signal.throwIfAborted();
      if (bytes) return bytes;
      if (n === 2) { if (await cloud("runs.asset", { uuid, lease, asset })) throw new OwnFault(OURS); throw new Ends(GONE); }
      await pause(1000 * 2 ** n);
    }
  };

  try {
    set = await surely(() => books.settings(), pause);
    await surely(() => books.fresh({ uuid, lease }), pause);
    if (sent) {
      const bytes = await load(sent.asset);
      let json: unknown;
      try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { json = null; }
      try { prepared = readPrepared(json); } catch (e) { throw new Ends((e as Error).message); }
    }
    if (link) {
      const id = youtubeOf(link);
      seconds = Math.min(3600, Number(subject.fields.seconds));
      if (!id || !(seconds >= 1)) throw new Ends(NO_LINK);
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
    // First what is kept, which needs neither the key nor the switch for links. Then money for all the rest is set aside before any of it is spent, so nobody pays for half a film.
    needs = parts.reduce((n, p) => n + charge(aside(p)), 0);
    const mine: Part[] = [];
    for (const p of parts) if ((await take(p)) && !p.kept) mine.push(p);
    for (const p of mine) await reserve(p);
    const doing = kind === "video" ? (isSoundless(prepared?.measured) ? "Watching it" : "Watching and listening to it") : "Listening to it", tell = () => { const n = parts.filter((p) => p.kept).length; if (n < parts.length) say(parts.length > 1 ? `${doing}: ${n} of ${parts.length} parts done` : doing); };
    tell();
    const line = [...parts];
    // After the first failure nothing new is begun. What Google is at already is paid for, so it is waited for and booked.
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, parts.length) }, async () => { for (let p; !over && (p = line.shift()); ) try { await hear(p); tell(); } catch (e) { over ??= e; } }));
    if (over) throw over;
  } catch (e) {
    return await turn.at(async () => {
      // What it had claimed and set aside is free for others at once.
      for (const p of parts) if (!p.kept) await (p.ref ? letGo(p) : books.drop({ uuid, key: p.key })).catch(() => {});
      // Stopped or handed over: whoever goes on needs what is kept, and it stays paid.
      signal.throwIfAborted();
      if (e instanceof ClaudeError) throw e;
      if (!(e instanceof Ends) && !failed(e)) { if (!(e instanceof OwnFault)) console.error("listen", uuid, e instanceof Error ? e.message : e); throw new OwnFault(OURS); }
      const { charged } = await surely(() => books.unheard({ uuid, lease }), pause);
      throw new Error(`${e.message}${charged ? "" : " It cost nothing."}`);
    });
  }

  const all = parts.map((p) => p.kept!), words = (k: Kept) => k.moments.reduce((n, m) => n + m.said.length, 0), language = [...all].sort((a, b) => words(b) - words(a)).find((k) => k.language)?.language, spoken = prepared?.words;
  const stills = (prepared?.stills ?? []).flatMap(({ name, at }) => { const id = idOf(name); return id ? [{ name: id, at }] : []; }), look = prepared?.first;
  const material = mediaMaterial(parts.flatMap((p, n) => all[n]!.moments.map((m) => ({ ...m, from: m.from + p.from, to: m.to + p.from }))), { seconds, stills, ...(prepared?.measured ? { measured: prepared.measured } : {}), ...(spoken ? { words: spoken } : {}) },
    look && { ...look, orders: look.orders.flatMap((x) => { const id = idOf(x.picture); return id ? [{ ...x, picture: id }] : []; }) });
  const tongue = (spoken && prepared?.language) || language;
  return { ...material, ...(tongue ? { language: tongue } : {}), ...(!spoken && all.some((k) => k.wordless) ? { wordless: true as const } : {}) };
}
