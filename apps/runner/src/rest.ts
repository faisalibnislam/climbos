// When the runner may switch itself off. It costs money for every minute it is on, and Fly starts it again when a request comes in.

/** Counts the time since the last real work. `after` is in milliseconds; 0 means it never sleeps. */
export class Rest {
  private last: number;
  private open = 0;
  constructor(private after: number, private now: () => number = Date.now) { this.last = now(); }
  /** Something asked for work, so the wait starts again. */
  touch() { this.last = this.now(); }
  /** A request being answered. It never sleeps in the middle of one. Call the result once, saying whether it was real work. */
  begin(): (work: boolean) => void {
    this.open++;
    let ended = false;
    return (work) => { if (ended) return; ended = true; this.open--; if (work) this.touch(); };
  }
  /** Whether it is time to sleep. `busy` is a test being played, a sign-in window that is open, or a line it couldn't look at. */
  due(busy: boolean): boolean {
    if (busy || this.open > 0) this.touch();
    return this.after > 0 && this.now() - this.last >= this.after;
  }
}
/** SLEEP_AFTER, in minutes. Anything that isn't a number above 0 keeps the runner on. */
export const sleepAfter = (minutes: string | undefined) => { const n = Number(minutes); return Number.isFinite(n) && n > 0 ? n * 60_000 : 0; };
