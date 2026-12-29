// How much the runner reads and holds for one browser on a site that isn't the team's own. The limit for one document isn't enough: a page can put sixty others inside itself, and each of them comes through the runner whole.
// The page itself always has its whole limit. What is inside it shares the rest, and is left out once that is used up.

/** In bytes: one document, all that is held at once, and all that one page and what is inside it may send. Then how many documents are read at once, about as many as a browser asks one site for, and how many there may be inside one page. */
export const MOST = { document: 20_000_000, held: 30_000_000, page: 40_000_000, atOnce: 6, inside: 200 };
/** The longest a page waits until enough of the one before it is gone, in milliseconds. */
const LINE = 45_000;
/** The page sends more in all than is read of it. */
export class PastPortion extends Error {}

/** Leave to read one document, until `over` is called: once the browser has it, or it was given up. */
export type Turn = { /** Ends the read when the visit goes on to another page or is over. */ signal: AbortSignal; /** Counts what came. False once it is too much. */ took: (bytes: number) => boolean; over: () => void };

export class Portion {
  private held = 0; private open = 0;
  private page = { all: 0, inside: 0, coming: false, left: new AbortController() };
  private line: { main: boolean; go: () => void }[] = [];
  /** `end` is the end of the whole visit. */
  constructor(private end: AbortSignal, private most = MOST) {}

  /** What is inside a page waits until the page itself is there, so it never takes the room of the next one. */
  private free = (main: boolean) => (main ? this.held <= this.most.held - this.most.document : !this.page.coming && this.open < this.most.atOnce);
  private next() { for (const w of [...this.line]) if (this.free(w.main)) { this.line.splice(this.line.indexOf(w), 1); this.open++; w.go(); } }

  /** Comes back when it is this document's turn. `main` is the page itself, and gives up whatever was still read for the one before it. */
  async turn(main: boolean): Promise<Turn> {
    if (main) { this.page.left.abort(new Error("The visit went on to another page.")); this.page = { all: 0, inside: 0, coming: true, left: new AbortController() }; }
    else if (++this.page.inside > this.most.inside || this.page.all >= this.most.page) throw new PastPortion();
    const { most, page } = this, signal = AbortSignal.any([this.end, page.left.signal]);
    let mine = 0, here = true;
    const arrived = () => { if (main) page.coming = false; };
    await new Promise<void>((yes, no) => {
      const wait = AbortSignal.any([signal, AbortSignal.timeout(LINE)]), stop = () => { const at = this.line.indexOf(mineIn); if (at >= 0) this.line.splice(at, 1); arrived(); no(wait.reason as Error); this.next(); };
      const mineIn = { main, go: () => { wait.removeEventListener("abort", stop); yes(); } };
      if (wait.aborted) return stop();
      wait.addEventListener("abort", stop, { once: true });
      this.line.push(mineIn); this.next();
    });
    const over = () => { if (!here) return; here = false; this.held -= mine; this.open--; arrived(); this.next(); };
    // Those before it in the line may have used up what there was.
    if (!main && page.all >= most.page) { over(); throw new PastPortion(); }
    return { signal, over, took: (bytes) => { mine += bytes; this.held += bytes; page.all += bytes; return this.held <= most.held && page.all <= most.page; } };
  }
}
