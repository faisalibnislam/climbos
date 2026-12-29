// Takes waiting tests from the cloud and gives each a process of its own (child.ts). A crash there ends that test alone: its credit goes back, the owner's error log hears of it,
// and what it held of the machine is free again. The Mac app plays one test at a time in one process instead, with the Worker itself.
import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { steady, type Claimed } from "@climbos/cloud/host/hosted";
import { reportError } from "@climbos/errors/node";
import { Lender, type FromTest, type ToTest } from "./apart.ts";
import { browserEnv } from "./browser.ts";
import type { Cloud } from "./gateway.ts";
import type { Reach } from "./net.ts";
import { claim } from "./worker.ts";

const MARK = "CLIMBOS_TEST";
/**
 * A process for one test, started the way this one was. It knows what the runner knows, but for the secret only the web server needs, and nothing stands on its command line.
 * Secrets reach it in a message: what a process starts with can be read by others on the machine, and is handed on to all it starts before its own first line runs.
 * `mark` is in its environment and so in that of everything it starts, its browsers included. A small space for new values keeps it at 205 MB in place of 254, measured before it plays.
 */
export function start(mark: string, execArgv = process.execArgv, own: NodeJS.ProcessEnv = process.env): ChildProcess {
  const { RENDER_SECRET: _, ...env } = own, open = browserEnv(env), know = Object.fromEntries(Object.entries(env).filter((x): x is [string, string] => x[1] !== undefined && !(x[0] in open)));
  const child = fork(fileURLToPath(new URL("./child.ts", import.meta.url)), [], { execArgv: [...execArgv, "--max-semi-space-size=2"], env: { ...open, [MARK]: mark }, stdio: ["ignore", "inherit", "inherit", "ipc"] });
  child.send({ know } satisfies ToTest, () => {});
  return child;
}
/** Ends what a test that died left running. A browser ends by itself when nobody holds its line any more, but one that hangs wouldn't. Only Linux says what is in a process's environment. */
export async function endLeft(mark: string, proc = "/proc") {
  const marked = (pid: string) => { try { return readFileSync(`${proc}/${pid}/environ`, "latin1").split("\0").includes(`${MARK}=${mark}`); } catch { return false; } };
  for (let n = 0; n < 5; n++) {
    let left: string[] = [];
    try { left = readdirSync(proc).filter((f) => /^\d+$/.test(f) && marked(f)); } catch { return; }
    if (!left.length) return;
    for (const pid of left) try { process.kill(Number(pid), "SIGKILL"); } catch { /* gone already */ }
    await new Promise((go) => setTimeout(go, 100));
  }
}

/** The runner's end of such a process: the way to tell it something, what it borrows of the machine, and how it ended, once it has. */
export function heldBy(child: ChildProcess) {
  const tell = (m: ToTest) => { if (child.connected) child.send(m, () => {}); }, lender = new Lender(tell);
  const ended = new Promise<string>((go) => {
    child.once("exit", (code, signal) => go(signal ?? `code ${code}`));
    child.on("error", (e: NodeJS.ErrnoException) => { if (child.pid === undefined) go(e.code ?? "it couldn’t be started"); });
  });
  return { tell, lender, ended };
}

/** How often each test is looked at, in milliseconds. It says that it is alive this often too. */
const LOOKS = 10_000;
/** Looks in a row without a word before a process counts as dead, and looks one may take to end after its test. Counted in looks and not in time, so a machine that stood still itself ends nobody. */
const SILENT = 18, LINGERS = 6;
/** What comes on top of the time for handing over: the last save and giving the test back. With the 25 seconds before it, still under the 60 after which Fly ends the machine. */
const LAST = 25_000;
type Hand = { uuid: string; lease: string; child: ChildProcess; tell: (m: ToTest) => void; /** Its process has the test. */ begun: boolean; /** The test has ended there, or was given back. */ over: boolean; gone: Promise<void> };

export class Crew {
  private hands = new Set<Hand>();
  private stopping = false;
  /** The last look for tests, which may still wait for the cloud. */
  private looking: Promise<unknown> = Promise.resolve();
  constructor(private o: { cloud: Cloud; reach?: Reach; atOnce: number; parallel: number; /** How long a test that is given back waits for the answers on their way. */ handOver: number; start?: (mark: string) => ChildProcess; looks?: number }) {}
  get busy() { return [...this.hands].filter((h) => !h.over).length; }
  /** Takes tests while there is room. Returns how many it took. */
  async look(): Promise<number> { const work = this.take(); this.looking = work.catch(() => {}); return await work; }
  private async take(): Promise<number> {
    let taken = 0;
    while (!this.stopping && this.busy < this.o.atOnce) {
      const next = await claim(this.o.cloud);
      if (!next) break;
      // Told to stop while the cloud’s answer was on its way. Untouched, so another runner can have it at once and not only when its lease has run out.
      if (this.stopping) { await steady(() => this.o.cloud("runs.letGo", { uuid: next.uuid, lease: next.lease, paused: false })); break; }
      taken++;
      this.play(next);
    }
    return taken;
  }
  idle = () => Promise.all([...this.hands].map((h) => h.gone));
  /** Has every test given back, so another runner goes on from the visitors who finished. */
  async stop() {
    this.stopping = true;
    for (const h of this.hands) if (h.begun) h.tell({ stop: true }); else h.child.kill("SIGKILL");
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([Promise.all([this.idle(), this.looking]), new Promise<void>((go) => { timer = setTimeout(go, this.o.handOver + LAST); })]);
    clearTimeout(timer);
    for (const h of this.hands) h.child.kill("SIGKILL");
  }

  private play(test: Claimed) {
    const { reach = {}, parallel, handOver, looks = LOOKS } = this.o, { uuid, lease } = test, mark = randomUUID(), child = (this.o.start ?? start)(mark);
    const { tell, lender, ended } = heldBy(child);
    let quiet = 0, lingers = 0;
    // Forgotten here once it is handed over: with its earlier report it can be several MB.
    let order: ToTest | null = { play: { test, parallel, handOver, reach } };
    child.on("message", (m: FromTest) => {
      quiet = 0;
      if ("ready" in m) { if (!this.stopping && order) { hand.begun = true; tell(order); order = null; } }
      else if ("over" in m) hand.over = true;
      else lender.hear(m);
    });
    const watch = setInterval(() => { if (++quiet > SILENT || (hand.over && ++lingers > LINGERS)) child.kill("SIGKILL"); }, looks);
    const gone = ended.then(async (how) => {
      clearInterval(watch);
      if (!hand.over) await endLeft(mark);
      lender.end();
      if (!hand.over) await this.died(hand, how);
    }).catch((e: unknown) => console.error("crew", uuid, e instanceof Error ? e.message : e)).finally(() => { this.hands.delete(hand); });
    const hand: Hand = { uuid, lease, child, tell, begun: false, over: false, gone };
    this.hands.add(hand);
  }
  /** A process that ended before its test did. */
  private async died({ uuid, lease, begun }: Hand, how: string) {
    const { cloud } = this.o;
    // This machine is being switched off. A test that hadn't begun goes back untouched, and one that couldn't hand itself over is taken up once its lease has run out.
    if (this.stopping) return begun ? undefined : void (await steady(() => cloud("runs.letGo", { uuid, lease, paused: false })));
    const what = begun ? `A test’s process ended before its test did: ${how}.` : `A test’s process couldn’t start: ${how}.`;
    console.error(what, uuid);
    reportError(new Error(what), { run: uuid });
    // Nothing of a test was touched by a process that never started. Its lease runs out, and it is tried again, four times at most.
    if (begun) await steady(() => cloud("runs.broke", { uuid, lease }));
  }
}
