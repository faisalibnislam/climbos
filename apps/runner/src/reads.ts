// Reads websites for Marketing critics, business briefs, Copy desk and Search check, each in a process of its own (child.ts), as tests are played.
// Anyone can name any page here, a rival's too. One that breaks its process ends that read alone, and everybody's tests go on. How a page is read stands in look.ts.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { WALK_LONGEST, webAddress, type Brain, type WalkAsk, type Walked } from "@climbos/engine";
import { reportError } from "@climbos/errors/node";
import type { FromTest, Reading, ToTest } from "./apart.ts";
import { browserEnv } from "./browser.ts";
import { endLeft, heldBy, start } from "./crew.ts";
import type { Key } from "./badge.ts";
import { LONGEST, LookError, MOST_ALSO, MOST_WALKS, Places, TOO_LATE, walker, type Also, type Looks, type Pass, type Reader } from "./look.ts";
import type { Reach } from "./net.ts";
import { cutShort, GUIDE, inBounds } from "./walk.ts";

/** What the web server's requests need, whether pages are read here or in this process itself. */
export type PageReader = Pick<Looks, "count" | "site" | "check" | "page" | "pages" | "enters" | "prototype" | "walk">;
/** What a read gives, whichever way it goes. */
type Got<W extends Reading["way"]> = W extends "walk" ? Walked : Awaited<ReturnType<Looks[W]>>;
/** How much later than its own end a read is ended from here, in milliseconds. A page that keeps its process busy keeps its clock from ringing too. The web server waits 15 seconds longer than the read takes. */
const LINGERS = 5000;
/** A reader calls neither the cloud nor Claude (the guide of a walk asks by way of this process), so of the runner's secrets it knows only the one that signs its visits. The team's keys come with its order. */
export const readerEnv = (all: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => ({ ...browserEnv(all), ...(all.WEB_BOT_AUTH_KEY ? { WEB_BOT_AUTH_KEY: all.WEB_BOT_AUTH_KEY } : {}) });
const starts = (mark: string) => start(mark, process.execArgv, readerEnv());

export class Reads implements PageReader {
  private places: Places; private walks = new Places(MOST_WALKS);
  private children = new Set<ChildProcess>();
  private stopping = false;
  constructor(private o: { reach?: Reach; pass?: Pass; most?: number; longest?: number; start?: (mark: string) => ChildProcess; lingers?: number } = {}) { this.places = new Places(o.most); }
  get count() { return this.places.taken + this.walks.taken; }
  site = (address: string, most: number, of: Reader = {}) => this.read<"site">(address, { way: "site", of: [address, most, of] });
  check = (address: string, of: Reader = {}) => this.read<"check">(address, { way: "check", of: [address, of] });
  page = (address: string, of: Reader = {}) => this.read<"page">(address, { way: "page", of: [address, of] });
  enters = (address: string, of: Reader) => this.read<"enters">(address, { way: "enters", of: [address, of] });
  prototype = (address: string, device: "desktop" | "phone", of: Reader) => this.read<"prototype">(address, { way: "prototype", of: [address, device, of] });
  pages = (address: string | null, also: readonly Also[], of: Reader = {}) => this.read<"pages">(address, { way: "pages", of: [address, also, of] }, also);
  /** The guide's questions to Claude are asked here, so that its process has no key. It ends as soon as whoever asked for the walk has gone. */
  walk = (ask: WalkAsk, of: Reader, brain: Brain, gone?: AbortSignal) => this.read<"walk">(ask.url, { way: "walk", of: [ask, of] }, [], { places: this.walks, name: walker(ask, of), longest: this.o.longest ?? WALK_LONGEST, brain: inBounds(brain, ask.model ?? GUIDE), gone });
  /** Ends what is still being read. */
  stop() { this.stopping = true; for (const c of this.children) c.kill("SIGKILL"); }

  /** The team's keys for its own websites among these. One that can't be had is no reason not to try. */
  private async keys(team: string | undefined, addresses: (string | null)[]): Promise<[string, Key][]> {
    const { pass } = this.o, hosts = [...new Set(addresses.flatMap((a) => { const url = a === null ? null : webAddress(a); return url ? [new URL(url).host] : []; }))];
    return team && pass ? (await Promise.all(hosts.map(async (h) => [h, await pass(team, h).catch(() => null)] as const))).flatMap(([h, key]) => (key ? [[h, key] as [string, Key]] : [])) : [];
  }
  private async read<W extends Reading["way"]>(address: string | null, what: Pick<Extract<Reading, { way: W }>, "way" | "of">, also: readonly Also[] = [], walk?: { places: Places; name: string; longest: number; brain: Brain; gone?: AbortSignal }): Promise<Got<W>> {
    if (this.stopping) throw new LookError("busy", "climbOS is starting again. Try again in a minute.");
    const { gone: left, brain } = walk ?? {};
    left?.throwIfAborted();
    const { reach = {}, lingers = LINGERS } = this.o, longest = walk?.longest ?? this.o.longest ?? LONGEST, { team } = what.of.at(-1) as Reader, leave = (walk?.places ?? this.places).take(address, walk ? walk.name : team), began = Date.now(), mark = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined, leaves: (() => void) | undefined;
    /** Ends what is being asked of Claude once the process is gone, and says what went wrong there. */
    const over = new AbortController();
    let wrong: { e: unknown } | null = null;
    try {
      const child = (this.o.start ?? starts)(mark), { tell, lender, ended } = heldBy(child);
      this.children.add(child);
      // A rival never gets a key, whatever its address: it isn't the team's own. Neither does Search check, which reads as a stranger does, nor a design tool.
      const keys = what.way === "check" || what.way === "prototype" ? Promise.resolve([]) : this.keys(team, [address, ...also.slice(0, MOST_ALSO).filter((a) => !a.rival).map((a) => a.url)]);
      let late = false, said = false;
      leaves = () => { child.kill("SIGKILL"); };
      left?.addEventListener("abort", leaves, { once: true });
      const think = async (id: number, request: Parameters<Brain["send"]>[0]) => { const reply = brain ? await brain.send(request, over.signal).catch((e: unknown) => { wrong ??= { e }; return null; }) : null; tell({ thought: id, reply }); };
      timer = setTimeout(() => { late = true; child.kill("SIGKILL"); }, longest + lingers);
      const answer = new Promise<Extract<FromTest, { read: unknown } | { why: unknown }>>((go) => child.on("message", (m: FromTest) => {
        if ("ready" in m) void keys.then((keys) => tell({ read: { ...what, keys, reach, longest: Math.max(1, longest - (Date.now() - began)) } } as ToTest));
        else if ("read" in m || "why" in m) { said = true; go(m); }
        else if ("think" in m) void think(m.think, m.request);
        else lender.hear(m);
      }));
      const gone = ended.then(async (how) => { over.abort(new Error("The walk is over.")); lender.end(); this.children.delete(child); if (!said) await endLeft(mark); return how; });
      const got = await Promise.race([answer, gone]);
      if (typeof got === "string") {
        left?.throwIfAborted();
        if (!this.stopping) { const what = late ? "A read’s process didn’t stop by itself in time." : `A read’s process ended before it was done: ${got}.`; console.error(what); reportError(new Error(what)); }
        if (late) throw TOO_LATE();
        throw new Error("The process of this read is gone.");
      }
      // The process knows only that Claude couldn't be asked. Why, only this one does.
      if ("read" in got && what.way === "walk" && wrong) { const walked = got.read as Walked; return ((walked.error && cutShort(walked, (wrong as { e: unknown }).e)) || walked) as Got<W>; }
      if ("read" in got) return got.read as Got<W>;
      if (wrong && !got.why) throw (wrong as { e: unknown }).e;
      if (got.why) throw new LookError(got.why.code, got.why.message);
      throw new Error("The website couldn’t be read.");
    } finally { clearTimeout(timer); if (leaves) left?.removeEventListener("abort", leaves); leave(); }
  }
}
