// Reads websites for Marketing critics, business briefs, Copy desk and Search check, each in a process of its own (child.ts), as tests are played.
// Anyone can name any page here, a rival's too. One that breaks its process ends that read alone, and everybody's tests go on. How a page is read stands in look.ts.
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { reportError } from "@climbos/errors/node";
import type { FromTest, Reading, ToTest } from "./apart.ts";
import { browserEnv } from "./browser.ts";
import { endLeft, heldBy, start } from "./crew.ts";
import { LONGEST, LookError, Places, TOO_LATE, type Also, type Looks } from "./look.ts";
import type { Reach } from "./net.ts";

/** What the web server's requests need, whether pages are read here or in this process itself. */
export type Reader = Pick<Looks, "count" | "site" | "check" | "page" | "pages">;
/** How much later than its own end a read is ended from here, in milliseconds. A page that keeps its process busy keeps its clock from ringing too. The web server waits 15 seconds longer than the read takes. */
const LINGERS = 5000;
/** A reader calls neither the cloud nor Claude, so it knows none of the runner's secrets. */
const starts = (mark: string) => start(mark, process.execArgv, browserEnv());

export class Reads implements Reader {
  private places: Places;
  private children = new Set<ChildProcess>();
  private stopping = false;
  constructor(private o: { reach?: Reach; most?: number; longest?: number; start?: (mark: string) => ChildProcess; lingers?: number } = {}) { this.places = new Places(o.most); }
  get count() { return this.places.taken; }
  site = (address: string, most: number, team?: string) => this.read<"site">(address, team, { way: "site", of: [address, most] });
  check = (address: string, team?: string) => this.read<"check">(address, team, { way: "check", of: [address] });
  page = (address: string, team?: string) => this.read<"page">(address, team, { way: "page", of: [address] });
  pages = (address: string | null, also: readonly Also[], team?: string) => this.read<"pages">(address, team, { way: "pages", of: [address, also] });
  /** Ends what is still being read. */
  stop() { this.stopping = true; for (const c of this.children) c.kill("SIGKILL"); }

  private async read<W extends Reading["way"]>(address: string | null, team: string | undefined, what: Pick<Extract<Reading, { way: W }>, "way" | "of">): Promise<Awaited<ReturnType<Looks[W]>>> {
    if (this.stopping) throw new LookError("busy", "climbOS is starting again. Try again in a minute.");
    const { reach = {}, longest = LONGEST, lingers = LINGERS } = this.o, leave = this.places.take(address, team), began = Date.now(), mark = randomUUID();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const child = (this.o.start ?? starts)(mark), { tell, lender, ended } = heldBy(child);
      this.children.add(child);
      let late = false, said = false;
      timer = setTimeout(() => { late = true; child.kill("SIGKILL"); }, longest + lingers);
      const answer = new Promise<Extract<FromTest, { read: unknown } | { why: unknown }>>((go) => child.on("message", (m: FromTest) => {
        if ("ready" in m) tell({ read: { ...what, reach, longest: Math.max(1, longest - (Date.now() - began)) } } as ToTest);
        else if ("read" in m || "why" in m) { said = true; go(m); }
        else lender.hear(m);
      }));
      const gone = ended.then(async (how) => { lender.end(); this.children.delete(child); if (!said) await endLeft(mark); return how; });
      const got = await Promise.race([answer, gone]);
      if (typeof got === "string") {
        if (!this.stopping) { const what = late ? "A read’s process didn’t stop by itself in time." : `A read’s process ended before it was done: ${got}.`; console.error(what); reportError(new Error(what)); }
        if (late) throw TOO_LATE();
        throw new Error("The process of this read is gone.");
      }
      if ("read" in got) return got.read as Awaited<ReturnType<Looks[W]>>;
      if (got.why) throw new LookError(got.why.code, got.why.message);
      throw new Error("The website couldn’t be read.");
    } finally { clearTimeout(timer); leave(); }
  }
}
