// The desktop window's startup view (owner rule: any wait over 0.5 s shows a
// progress bar, what is happening and what is slow). The view itself is plain
// HTML in index.html, so it shows while the app's code is still loading
// ("Loading climbOS"); this module takes it over once the code runs: the
// current step ("Opening your data", "Opening this page", or what the engine
// is still starting, such as "Starting background work"), a bar, a note when
// a step is slow, and it goes once the first page is on screen. Each step is
// timed, and the times go to the engine's log in one line.

export type StartupStepId = "code" | "data" | "page";

/** The window's own steps, in order, with how full the bar is during each and when to call it slow. */
export const STARTUP_STEPS: Record<StartupStepId, { label: string; bar: number; slowAfterMs: number; slow: string }> = {
  code: { label: "Loading climbOS", bar: 15, slowAfterMs: 3_000, slow: "Loading the app is slow. This Mac may be busy." },
  data: { label: "Opening your data", bar: 45, slowAfterMs: 3_000, slow: "Opening your data is slow. Big workspaces take a few seconds." },
  page: { label: "Opening this page", bar: 80, slowAfterMs: 3_000, slow: "This page is slow to open. Pages with a lot of data take a few seconds." },
};

/** The engine's start-up steps (apps/mac/src/engine/startup-steps.ts), in words; any other name reads as "Starting climbOS". */
const ENGINE_STEPS: [RegExp, string, string][] = [
  [/^(opening_database|local_tables|loading_schema|opening_directory|opening_data_admin|updating_database)/, "Opening your data", "Opening the database is slow. A big directory takes a few seconds."],
  [/^checking_sign_in/, "Checking your sign-in", "Checking your sign-in is slow. climbOS carries on offline after 5 seconds."],
  [/^(installing_sync|installing_cloud_sync|installing_sync_center|finding_teammates)/, "Starting sync", "Starting sync is slow. Your work is saved on this Mac meanwhile."],
  [/^(starting_jobs|starting_web|starting_local_server)/, "Starting background work", "Background work is slow to start. Pages open meanwhile."],
];

export function engineStepWords(name: string): { label: string; slow: string } {
  for (const [re, label, slow] of ENGINE_STEPS) if (re.test(name)) return { label, slow };
  return { label: "Starting climbOS", slow: "Starting climbOS is slow. This Mac may be busy." };
}

export type StartupView = {
  /** Shows a step (and restarts its slow timer). `engine` is the engine's own step name, shown in its words. */
  step: (id: StartupStepId, engine?: { name: string; ms: number } | null) => void;
  /** The first page is on screen: the view fades out; returns the step times. */
  finish: () => Record<string, number> | null;
  timings: () => Record<string, number>;
};

type Clock = { now: () => number; setTimeout: (fn: () => void, ms: number) => unknown; clearTimeout: (h: unknown) => void };
const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/**
 * Drives the startup view in `root` (index.html's #startup). The code step started with the page (performance.now()
 * is time since the window began loading); `startedAt` is when this module ran, the end of that step.
 */
export function bindStartupView(root: HTMLElement | null, clock: Clock = realClock): StartupView {
  const times: Record<string, number> = {};
  let current: { id: string; at: number } = { id: "code", at: 0 };
  let slowTimer: unknown = null;
  let done = false;
  const q = <T extends Element>(sel: string) => root?.querySelector<T>(sel) ?? null;

  const mark = (next: string) => {
    const t = clock.now();
    times[current.id] = Math.round((times[current.id] ?? 0) + (t - current.at));
    current = { id: next, at: t };
  };

  const show = (label: string, bar: number, slow: string, slowAfterMs: number) => {
    if (!root) return;
    const step = q<HTMLElement>("[data-startup-step]");
    const fill = q<HTMLElement>("[data-startup-bar]");
    const meter = q<HTMLElement>("[role=progressbar]");
    const note = q<HTMLElement>("[data-startup-slow]");
    if (step) step.textContent = label;
    if (fill) fill.style.width = `${bar}%`;
    if (meter) meter.setAttribute("aria-valuenow", String(bar));
    if (note) {
      note.textContent = slow;
      // The note shows when this step has run longer than usual (index.html's CSS timer is for the code step only).
      note.classList.remove("startup-slow");
      note.hidden = true;
      clock.clearTimeout(slowTimer);
      slowTimer = clock.setTimeout(() => {
        if (!done) note.hidden = false;
      }, slowAfterMs);
    }
  };

  return {
    step(id, engine) {
      if (done) return;
      const s = STARTUP_STEPS[id];
      const key = engine ? `engine:${engine.name}` : id;
      if (current.id !== key) mark(key);
      if (engine) {
        const words = engineStepWords(engine.name);
        // An engine step already running a while is slow sooner.
        show(words.label, s.bar, words.slow, Math.max(0, 3_000 - engine.ms));
      } else {
        show(s.label, s.bar, s.slow, s.slowAfterMs);
      }
    },
    finish() {
      if (done) return null;
      mark("done");
      done = true;
      clock.clearTimeout(slowTimer);
      if (root) {
        const fill = q<HTMLElement>("[data-startup-bar]");
        if (fill) fill.style.width = "100%";
        root.setAttribute("data-done", "");
        root.setAttribute("aria-hidden", "true");
        clock.setTimeout(() => root.remove(), 200);
      }
      return { ...times };
    },
    timings: () => ({ ...times }),
  };
}

/** One log line for the engine: "startup 812 ms: code 400 ms, data 310 ms, page 102 ms". */
export function startupLine(times: Record<string, number>): string {
  const total = Object.values(times).reduce((a, b) => a + b, 0);
  return `startup ${total} ms: ${Object.entries(times)
    .map(([k, v]) => `${k} ${v} ms`)
    .join(", ")}`;
}

/** A page is on screen: nothing in the window is still a page-level skeleton (they mark themselves aria-busy). */
export function pageSettled(doc: Document): boolean {
  const app = doc.getElementById("root");
  if (!app || !app.firstElementChild) return false;
  return !app.querySelector('[aria-busy="true"]');
}
