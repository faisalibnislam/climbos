// When pictures of pages start to take long, the machine has more open pages than it can draw. New visitors then wait a little, so those inside can finish.
type Shape = { /** A picture slower than this says the machine is struggling, in milliseconds. */ slow: number; /** How long that is remembered. */ memory: number; /** The longest anyone waits. */ most: number; clock?: () => number; wait?: (ms: number) => Promise<void> };
/** This many quick pictures after a slow one say it has passed. */
const QUICK = 3;

export class Calm {
  private last: { at: number; slow: boolean }[] = [];
  private clock: () => number;
  private wait: (ms: number) => Promise<void>;
  constructor(private o: Shape) { this.clock = o.clock ?? Date.now; this.wait = o.wait ?? ((ms) => new Promise((go) => setTimeout(go, ms))); }
  /** Every picture says how long it took. */
  took(ms: number) { this.last = [...this.last, { at: this.clock(), slow: ms > this.o.slow }].slice(-20); }
  private get struggling() {
    const recent = this.last.filter((x) => this.clock() - x.at < this.o.memory), at = recent.findLastIndex((x) => x.slow);
    return at >= 0 && recent.length - 1 - at < QUICK;
  }
  /** Comes back when the machine is calm, or after the longest wait. */
  async enter(signal?: AbortSignal) {
    const since = this.clock();
    signal?.throwIfAborted();
    while (this.struggling && this.clock() - since < this.o.most) { await this.wait(1000); signal?.throwIfAborted(); }
  }
}
/** One for the whole machine, over every test it plays. */
export const calm = new Calm({ slow: 5000, memory: 20_000, most: 120_000 });
