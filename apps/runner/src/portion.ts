// How much the runner reads and holds for one browser: of a site that isn't the team's own, its pages, and of any site that is shown a badge (badge.ts), all that comes from its own addresses.
// The limit for one document isn't enough: a page can put sixty others inside itself, and each of them comes through the runner whole. The page itself always has its whole limit. What belongs to it shares the rest.

/** In bytes: one document or file, all that is held at once, what one page and the pages inside it may send, and what its files may. */
const BYTES = { document: 20_000_000, held: 30_000_000, page: 40_000_000, files: 150_000_000 };
/** How many pages inside a page are read at once, about as many as a browser asks one site for, and how many there may be. Files are small and many, so more of them come at once, or a page would take longer than it does for people. */
export const MOST = { ...BYTES, atOnce: 6, inside: 200, filesAtOnce: 24 };
/** The longest anything waits until enough of what came before it is gone, in milliseconds. */
const LINE = 45_000;
/** The page sends more in all than is read of it. */
export class PastPortion extends Error {}

/** The page itself, a page inside it, or a file: a picture, a script, or what a script asks for. */
export type What = "page" | "inside" | "file";
/** Leave to read one of them, until `over` is called: once the browser has it, or it was given up. */
export type Turn = { /** Ends the read when the visit goes on to another page or is over. */ signal: AbortSignal; /** Counts what came. False once it is too much. */ took: (bytes: number) => boolean; /** What came is thrown away and asked for once more. */ again: () => void; over: () => void };

export class Portion {
  private held = 0; private open = { page: 0, inside: 0, file: 0 };
  private now = { pages: 0, files: 0, inside: 0, coming: false, left: new AbortController() };
  private line: { what: What; go: () => void }[] = [];
  /** `end` is the end of the whole visit. */
  constructor(private end: AbortSignal, private most = MOST) {}

  /** What belongs to a page waits until the page itself is there, so it never takes the room of the next one. */
  private free(what: What): boolean {
    const { most, held, open } = this, room = held <= most.held - most.document;
    return what === "page" ? room : !this.now.coming && (what === "inside" ? open.inside < most.atOnce : room && open.file < most.filesAtOnce);
  }
  private next() { for (const w of [...this.line]) if (this.free(w.what)) { this.line.splice(this.line.indexOf(w), 1); this.open[w.what]++; w.go(); } }

  /** Comes back when its turn has come. The page itself gives up whatever was still read for the one before it. */
  async turn(what: What): Promise<Turn> {
    const { most } = this;
    if (what === "page") { this.now.left.abort(new Error("The visit went on to another page.")); this.now = { pages: 0, files: 0, inside: 0, coming: true, left: new AbortController() }; }
    else if (what === "inside" && ++this.now.inside > most.inside) throw new PastPortion();
    const now = this.now, spent = () => (what === "file" ? now.files >= most.files : what === "inside" && now.pages >= most.page), signal = AbortSignal.any([this.end, now.left.signal]);
    if (spent()) throw new PastPortion();
    let mine = 0, here = true;
    const arrived = () => { if (what === "page") now.coming = false; };
    await new Promise<void>((yes, no) => {
      const wait = AbortSignal.any([signal, AbortSignal.timeout(LINE)]), stop = () => { const at = this.line.indexOf(place); if (at >= 0) this.line.splice(at, 1); arrived(); no(wait.reason as Error); this.next(); };
      const place = { what, go: () => { wait.removeEventListener("abort", stop); yes(); } };
      if (wait.aborted) return stop();
      wait.addEventListener("abort", stop, { once: true });
      this.line.push(place); this.next();
    });
    const again = () => { this.held -= mine; mine = 0; }, over = () => { if (!here) return; here = false; again(); this.open[what]--; arrived(); this.next(); };
    // Those before it in the line may have used up what there was.
    if (spent()) { over(); throw new PastPortion(); }
    const took = (bytes: number) => { mine += bytes; this.held += bytes; if (what === "file") now.files += bytes; else now.pages += bytes; return this.held <= most.held && (what === "file" ? now.files <= most.files : now.pages <= most.page); };
    return { signal, took, again, over };
  }
}
