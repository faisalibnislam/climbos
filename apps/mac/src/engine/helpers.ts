import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

// Helper processes (Python tools, headless Chromium, DuckDB, ffmpeg, local AI)
// start on demand, each in its own process group, and all of them stop when
// climbOS quits, so nothing is left using memory (docs/Plan.md 10.4a).

type Helper = { name: string; child: ChildProcess; startedAt: number };

export class HelperRegistry {
  private helpers = new Map<number, Helper>();

  /** `pidFile` records running helpers, so a crash's leftovers can be stopped on next launch. */
  constructor(private readonly pidFile?: string) {}

  /** Stops helper process groups a crashed engine left behind. Returns how many it found. */
  static stopLeftovers(pidFile: string): number {
    let pids: number[] = [];
    try {
      pids = (JSON.parse(readFileSync(pidFile, "utf8")) as number[]).filter((n) => Number.isInteger(n) && n > 1);
    } catch {
      return 0;
    }
    for (const pid of pids) signalGroup(pid, "SIGKILL");
    rmSync(pidFile, { force: true });
    return pids.length;
  }

  start(name: string, command: string, args: string[], options: SpawnOptions = {}): ChildProcess {
    // detached: the child leads a new process group, so stopping the group
    // also stops anything the helper itself starts.
    const child = spawn(command, args, { stdio: "ignore", ...options, detached: true });
    if (child.pid === undefined) throw new Error(`Couldn't start ${name}`);
    const pid = child.pid;
    this.helpers.set(pid, { name, child, startedAt: Date.now() });
    this.save();
    child.once("exit", () => {
      this.helpers.delete(pid);
      this.save();
    });
    return child;
  }

  list(): { name: string; pid: number; startedAt: number }[] {
    return [...this.helpers.entries()].map(([pid, h]) => ({ name: h.name, pid, startedAt: h.startedAt }));
  }

  /** Stops every helper's process group: SIGTERM, then SIGKILL after `graceMs`. */
  async stopAll(graceMs = 2000): Promise<void> {
    const running = [...this.helpers.keys()];
    if (running.length === 0) return;
    for (const pid of running) signalGroup(pid, "SIGTERM");
    const deadline = Date.now() + graceMs;
    while (this.helpers.size > 0 && Date.now() < deadline) await sleep(50);
    for (const pid of this.helpers.keys()) signalGroup(pid, "SIGKILL");
    this.helpers.clear();
    this.save();
  }

  private save(): void {
    if (!this.pidFile) return;
    if (this.helpers.size === 0) rmSync(this.pidFile, { force: true });
    else writeFileSync(this.pidFile, JSON.stringify([...this.helpers.keys()]));
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  if (process.platform === "win32") {
    // Windows (later): no process groups by signal; taskkill /T stops the tree.
    spawn("taskkill", ["/PID", String(pid), "/T", ...(signal === "SIGKILL" ? ["/F"] : [])], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
