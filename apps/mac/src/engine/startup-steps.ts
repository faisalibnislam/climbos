// The engine's start-up, one named step at a time (main.ts start()): each
// step's time goes to stderr as `[engine] step <name> <ms> ms`, and a step
// that doesn't finish within its limit fails start-up with an error the
// launch screen shows, instead of leaving the window on "Starting" forever.

export class StartupStepTimeout extends Error {
  constructor(
    readonly step: string,
    readonly limitMs: number,
  ) {
    super(`climbOS got stuck while ${step.replace(/_/g, " ")} (no answer in ${Math.round(limitMs / 1000)} s).`);
    this.name = "StartupStepTimeout";
  }
}

export type StepLog = (line: string) => void;

const stderrLog: StepLog = (line) => process.stderr.write(`${line}\n`);

/** Steps running now (name → start time) and the last ones finished, for the window's startup view. */
const running = new Map<string, number>();
const finished: { name: string; ms: number }[] = [];

export type StartupStepEvent = { name: string; state: "start" | "end"; ms?: number };
let observer: ((e: StartupStepEvent) => void) | null = null;

/** Tells `fn` when each step starts and ends (the background window passes them to the shell's startup view, src-tauri/src/api/startup.rs). */
export function observeStartupSteps(fn: ((e: StartupStepEvent) => void) | null): void {
  observer = fn;
}

export type StartupReport = { running: { name: string; ms: number }[]; finished: { name: string; ms: number }[] };

/** What start-up is doing right now (GET /__climbos/startup, the desktop bundle's startup view). */
export function startupReport(now = Date.now()): StartupReport {
  return { running: [...running].map(([name, t]) => ({ name, ms: now - t })), finished: finished.slice(-40) };
}

/** Runs one start-up step: logged with its time, and rejected with StartupStepTimeout after `limitMs`. */
export async function startupStep<T>(name: string, limitMs: number, run: () => Promise<T> | T, log: StepLog = stderrLog): Promise<T> {
  const t0 = Date.now();
  running.set(name, t0);
  observer?.({ name, state: "start" });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let outcome = "";
  try {
    // Ref'd on purpose: a step waiting on something with no live handle (an unanswered request) still times out.
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new StartupStepTimeout(name, limitMs)), limitMs);
    });
    return await Promise.race([Promise.resolve().then(run), limit]);
  } catch (e) {
    outcome = e instanceof StartupStepTimeout ? " timed out" : ` failed: ${e instanceof Error ? e.message : String(e)}`;
    throw e;
  } finally {
    clearTimeout(timer);
    running.delete(name);
    finished.push({ name, ms: Date.now() - t0 });
    observer?.({ name, state: "end", ms: Date.now() - t0 });
    if (finished.length > 80) finished.splice(0, finished.length - 40);
    log(`[engine] step ${name} ${Date.now() - t0} ms${outcome}`);
  }
}
