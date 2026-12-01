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

/** Runs one start-up step: logged with its time, and rejected with StartupStepTimeout after `limitMs`. */
export async function startupStep<T>(name: string, limitMs: number, run: () => Promise<T> | T, log: StepLog = stderrLog): Promise<T> {
  const t0 = Date.now();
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
    log(`[engine] step ${name} ${Date.now() - t0} ms${outcome}`);
  }
}
