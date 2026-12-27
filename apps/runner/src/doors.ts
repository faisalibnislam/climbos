// Who may open a page. On the server's 4 GB a heavy website takes 700 MB for each page (measured on folevi.com, 2026-12-26: 3.1 GB free, 1.05 GB with three open, 0.4 GB with four).
// With six open the machine stood still for eleven minutes. So the visitors of every test wait in one line, and the next goes in when there is memory for one more page like that.
import { readFileSync } from "node:fs";

/** What a heavy page takes, and what is always left over, in MB. */
const PAGE = 700, SPARE = 500;
/** Until a page has been drawn once, a heavy one is assumed: its memory comes with it, and on a busy machine that took 40 seconds. One that is never drawn is assumed no longer than this. */
const DRAWN_BY = 90_000;
/** The memory programs can still have, in MB. Null where it can't be read this way, as on a Mac, which makes room by itself. */
export function memoryLeft(): number | null {
  try { const kb = /MemAvailable:\s+(\d+)/.exec(readFileSync("/proc/meminfo", "utf8"))?.[1]; return kb ? Number(kb) / 1024 : null; } catch { return null; }
}

export class Doors {
  inside = 0;
  private coming = new Map<object, number>();
  private line: { go: () => void }[] = [];
  private looking = false;
  private free: () => number | null;
  private clock: () => number;
  private wait: (ms: number) => Promise<void>;
  constructor(o: { free?: () => number | null; clock?: () => number; wait?: (ms: number) => Promise<void> } = {}) {
    this.free = o.free ?? memoryLeft; this.clock = o.clock ?? Date.now; this.wait = o.wait ?? ((ms) => new Promise((go) => setTimeout(go, ms)));
  }
  /** One always goes in: with nobody inside, waiting would change nothing. */
  private get room() {
    if (!this.inside) return true;
    const free = this.free();
    for (const [who, at] of this.coming) if (this.clock() - at >= DRAWN_BY) this.coming.delete(who);
    return free === null || free - this.coming.size * PAGE >= PAGE + SPARE;
  }
  private async look() {
    if (this.looking) return;
    this.looking = true;
    while (this.line.length) if (this.room) { const next = this.line.shift()!; this.inside++; this.coming.set(next, this.clock()); next.go(); } else await this.wait(1000);
    this.looking = false;
  }
  /** Comes back when it is someone's turn. They say when their page was drawn for the first time, and when it is closed. Saying it again does nothing. */
  async enter(signal?: AbortSignal): Promise<{ drawn: () => void; leave: () => void }> {
    signal?.throwIfAborted();
    let who: object = {};
    await new Promise<void>((yes, no) => {
      const stop = () => { this.line = this.line.filter((x) => x !== mine); no(signal!.reason as Error); };
      const mine = { go: () => { signal?.removeEventListener("abort", stop); yes(); } };
      who = mine;
      signal?.addEventListener("abort", stop, { once: true });
      this.line.push(mine); void this.look();
    });
    let here = true;
    const drawn = () => { this.coming.delete(who); };
    return { drawn, leave: () => { drawn(); if (here) { here = false; this.inside--; } } };
  }
}
/** One for the whole machine, over every test it plays. */
export const doors = new Doors();

/** How long a buyer waits for a website that another buyer is on, before they get their list back instead: as long as a usual visit to one takes, so whoever is there has mostly left by then. */
export const MOST_WAIT = 180_000;
/**
 * One buyer at a time on each website, the team's own too, over every battle this machine plays. Two shops on one marketplace share a host, and so a turn. Nobody asks for a turn while they hold one: a buyer gives back the
 * website they leave before they wait for the next (see battle.ts). So whoever holds a turn waits for nobody, and nothing can lock up.
 */
export class Turns {
  /** Who waits for each website that somebody is on. One without an entry is free. */
  private taken = new Map<string, (() => void)[]>();
  /** Comes back with the way to give the turn back, or with null when it didn't come within `most` milliseconds. */
  async take(host: string, most: number, signal?: AbortSignal): Promise<(() => void) | null> {
    signal?.throwIfAborted();
    const line = this.taken.get(host);
    if (!line) this.taken.set(host, []);
    else if (!(await new Promise<boolean>((yes, no) => {
      const over = () => { clearTimeout(timer); signal?.removeEventListener("abort", stop); if (line.includes(mine)) line.splice(line.indexOf(mine), 1); };
      const mine = () => { over(); yes(true); }, stop = () => { over(); no(signal!.reason as Error); }, timer = setTimeout(() => { over(); yes(false); }, most);
      signal?.addEventListener("abort", stop, { once: true });
      line.push(mine);
    }))) return null;
    let held = true;
    return () => { if (!held) return; held = false; const next = this.taken.get(host)!.shift(); if (next) next(); else this.taken.delete(host); };
  }
}
/** One for the whole machine, like the doors. */
export const turns = new Turns();

/** How often the machine looks at its own clock, and how late it may be, in milliseconds. */
export const LOOKS = 5000;
const LATE = 30_000;
/** Call it every LOOKS milliseconds: when it is called far too late, the machine stood still, and that is told. */
export function stoodStill(tell: (what: string) => void, free = memoryLeft) {
  let last: number | null = null;
  return (now: number, pages: number) => {
    const late = last === null ? 0 : now - last - LOOKS, left = free();
    last = now;
    if (late >= LATE) tell(`climbOS’s server stood still for ${Math.round(late / 1000)} seconds with ${pages} ${pages === 1 ? "page" : "pages"} open.${left === null ? "" : ` ${Math.round(left)} MB of memory were left.`}`);
  };
}
