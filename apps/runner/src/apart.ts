// A test plays in a process of its own, so that one that breaks takes no other with it (crew.ts starts them, child.ts is one). What the machine shares stays with the runner:
// the line for memory and the turns on a website (doors.ts), the room for huge pictures (room.ts), the pace when pages come out slowly (calm.ts) and the work that goes one at a time (within.ts).
// A test asks for them in messages, through the very names it uses in one process, and gives them back. When its process dies, everything it held is given back for it.
import { calm } from "./calm.ts";
import type { Claimed } from "@climbos/cloud/host/hosted";
import { doors, turns } from "./doors.ts";
import type { Key } from "./badge.ts";
import type { Reply, Request, WalkAsk } from "@climbos/engine";
import type { Looks, Reader } from "./look.ts";
import type { Reach } from "./net.ts";
import { room, seats } from "./room.ts";
import { alone, type Alone } from "./within.ts";

export type Want = { of: "door" } | { of: "calm" } | { of: "turn"; host: string; most: number } | { of: "seat"; size: number } | { of: "alone"; what: Alone };
/** `think` is a question of a walk's guide to Claude, which only the runner itself can ask. `ask` numbers each wish, and `back` gives it back, whether or not it was granted yet. `over`: the test has ended, or was given back to the cloud. */
export type FromTest = { ready: true } | { alive: true } | { over: true } | { ask: number; want: Want } | { drawn: number } | { back: number } | { took: number } | { think: number; request: Request }
  /** What was read, or why it wasn't: `why` is null when that is climbOS's own fault. */ | { read: unknown } | { why: { code: LookCode; message: string } | null };
/** Why nothing was read, for the web server. */
export type LookCode = "busy" | "invalid" | "closed" | "refused" | "late";
export type Order = { test: Claimed; parallel: number; handOver: number; reach: Reach };
/** The ways to read a website (look.ts). Each read has a process of its own too. */
export type Way = "site" | "check" | "page" | "pages" | "enters" | "prototype";
/** `longest` is how long it may take, in milliseconds. `keys` are the team's own for the websites it reads, by the address that was asked for: a reader can't ask the cloud for them itself. */
export type Reading = ({ [W in Way]: { way: W; of: Parameters<Looks[W]> } }[Way] | { way: "walk"; of: [WalkAsk, Reader] }) & { reach: Reach; longest: number; keys: [host: string, key: Key][] };
/** `how` is "late" for a turn that didn't come in time, and "no" when nothing is lent any more. */
export type ToTest = { /** The runner's secrets that this process may have. The first thing it hears. */ know: Record<string, string> } | { play: Order } | { read: Reading } | { stop: true } | { got: number; how: "yes" | "late" | "no" } | /** What Claude said to `think`, or null when it couldn't be asked. The runner knows why. */ { thought: number; reply: Reply | null };

type Lent = { give: () => void; drawn?: () => void };
/** The machine's own two lines for work that goes one at a time. */
const lines: Record<Alone, ReturnType<typeof room>> = { pictures: room(1), videos: room(1) };
/** Takes one thing from the machine. Null when a turn didn't come in time. */
async function take(w: Want, signal: AbortSignal): Promise<Lent | null> {
  if (w.of === "door") { const place = await doors.enter(signal); return { give: place.leave, drawn: place.drawn }; }
  if (w.of === "calm") { await calm.enter(signal); return { give: () => {} }; }
  const give = await (w.of === "turn" ? turns.take(w.host, w.most, signal) : w.of === "seat" ? seats.take(w.size, signal) : lines[w.what](1, signal));
  return give && { give };
}
/** What one test holds of the machine, on the runner's side. */
export class Lender {
  private held = new Map<number, { stop: AbortController; lent?: Lent }>();
  constructor(private say: (m: ToTest) => void) {}
  hear(m: FromTest) {
    if ("took" in m) calm.took(m.took);
    else if ("drawn" in m) this.held.get(m.drawn)?.lent?.drawn?.();
    else if ("back" in m) this.back(m.back);
    else if ("ask" in m) void this.lend(m.ask, m.want);
  }
  private back(id: number) { const h = this.held.get(id); this.held.delete(id); h?.stop.abort(new Error("No longer wanted")); h?.lent?.give(); }
  private async lend(id: number, want: Want) {
    const h: { stop: AbortController; lent?: Lent } = { stop: new AbortController() };
    this.held.set(id, h);
    const lent = await take(want, h.stop.signal).catch(() => undefined);
    // Given back while its turn came, or its process died: then nobody else would ever give it back.
    if (this.held.get(id) !== h) return lent?.give();
    if (lent) h.lent = lent; else this.held.delete(id);
    this.say({ got: id, how: lent ? "yes" : lent === null ? "late" : "no" });
  }
  /** Everything comes back, also what was still waited for. */
  end() { for (const id of [...this.held.keys()]) this.back(id); }
}

/** On the test's side: from here on, everything the machine shares is asked for in messages. Gives back what hears the answers. */
export function borrow(say: (m: FromTest) => void): (m: { got: number; how: "yes" | "late" | "no" }) => void {
  const waiting = new Map<number, (how: "yes" | "late" | "no") => void>();
  let last = 0;
  const ask = async (want: Want, signal?: AbortSignal): Promise<{ id: number; back: () => void } | null> => {
    signal?.throwIfAborted();
    const id = ++last, how = await new Promise<"yes" | "late" | "no">((yes, no) => {
      const stop = () => { waiting.delete(id); say({ back: id }); no(signal!.reason as Error); };
      waiting.set(id, (said) => { signal?.removeEventListener("abort", stop); yes(said); });
      signal?.addEventListener("abort", stop, { once: true });
      say({ ask: id, want });
    });
    if (how === "late") return null;
    if (how === "no") throw new Error("climbOS’s server is switching off.");
    let held = true;
    return { id, back: () => { if (held) { held = false; say({ back: id }); } } };
  };
  doors.enter = async (signal) => { const p = (await ask({ of: "door" }, signal))!; return { drawn: () => say({ drawn: p.id }), leave: p.back }; };
  turns.take = async (host, most, signal) => (await ask({ of: "turn", host, most }, signal))?.back ?? null;
  // An ordinary visit is counted nowhere, so it isn't asked for either.
  seats.take = async (size, signal) => (size > 0 ? (await ask({ of: "seat", size }, signal))!.back : () => {});
  alone.take = async (what, signal) => (await ask({ of: "alone", what }, signal))!.back;
  calm.enter = async (signal) => { (await ask({ of: "calm" }, signal))!.back(); };
  calm.took = (ms) => say({ took: ms });
  return ({ got, how }) => { const go = waiting.get(got); waiting.delete(got); go?.(how); };
}
