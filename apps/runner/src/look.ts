// One look at one page, for the marketing critics: its words and a few screens, on a computer and then on a phone. It is opened once on each, like by anyone, and nothing on it is pressed.
// The same proxy, the same refusal of private addresses and the same line for memory as a visit.
import { cutUnits, webAddress } from "@climbos/engine";
import type { Browser as Engine } from "playwright";
import { pastCheck } from "./audit.ts";
import { CannotOpen, CloudBrowser, launch } from "./browser.ts";
import { doors, type Doors } from "./doors.ts";
import type { Proxy } from "./net.ts";

export type PageSeen = { url: string; title: string; text: string; shots: { id: string; device: "desktop" | "phone"; at: "top" | "down"; /** Base64. */ jpeg: string }[] };
export class LookError extends Error { constructor(readonly code: "busy" | "invalid" | "closed", message: string) { super(message); } }
/** How many screens of the page on each device, the most of its words, and the longest it may take. */
const SCREENS = { desktop: 3, phone: 2 } as const, MOST_TEXT = 60_000, LONGEST = 100_000;

export class Looks {
  private now = 0;
  constructor(private proxy: Proxy, private o: { most?: number; start?: () => Promise<Engine>; doors?: Doors; longest?: number } = {}) {}
  get count() { return this.now; }
  async page(address: string): Promise<PageSeen> {
    const url = webAddress(address);
    if (!url) throw new LookError("invalid", "That isn’t a web address.");
    if (this.now >= (this.o.most ?? 2)) throw new LookError("busy", "climbOS is reading other pages. Try again in a minute.");
    this.now++;
    const late = AbortSignal.timeout(this.o.longest ?? LONGEST);
    let engine: Engine | undefined;
    try {
      engine = await (this.o.start ?? (() => launch(this.proxy)))();
      const seen: PageSeen = { url, title: "", text: "", shots: [] };
      for (const device of ["desktop", "phone"] as const) {
        const place = await (this.o.doors ?? doors).enter(late);
        let b: CloudBrowser | undefined;
        try {
          b = await CloudBrowser.open(engine, device, "none", this.proxy, late);
          await b.open(url);
          await pastCheck(b, late);
          if (b.status >= 400) throw new CannotOpen(b.status === 403 || b.status === 429 ? `The server refused the visit (error ${b.status}). It may block automated browsers.` : `The server answered with error ${b.status}.`);
          const top = await b.state(), words = await b.text();
          if (device === "desktop") Object.assign(seen, { url: top.url, title: top.title });
          // A page of one full-screen scene hides most of its words on a wide screen.
          if (words.length > seen.text.length * 1.5) seen.text = cutUnits(words, MOST_TEXT);
          for (let n = 0, y = top.y; n < SCREENS[device]; n++) {
            if (n) { await b.scroll(0.9); const at = await b.state(); if (at.y <= y + 40) break; y = at.y; }
            seen.shots.push({ id: `S${seen.shots.length + 1}`, device, at: n ? "down" : "top", jpeg: Buffer.from((await b.picture()).jpeg).toString("base64") });
            if (!n) place.drawn();
          }
        } catch (e) {
          // The phone is a second opinion. A page that only opened on a computer can still be reviewed.
          if (device === "desktop" || late.aborted) throw e;
        } finally { await b?.close().catch(() => {}); place.leave(); }
      }
      if (!seen.text.trim() && !seen.shots.length) throw new CannotOpen("The page couldn’t be read.");
      return seen;
    } catch (e) {
      if (late.aborted) throw new LookError("closed", "The page took too long to open. Try again in a minute.");
      if (e instanceof CannotOpen) throw new LookError("closed", e.message.replace("The website didn’t open.", "The page didn’t open."));
      throw e;
    } finally { this.now--; await engine?.close().catch(() => {}); }
  }
}
