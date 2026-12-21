// Carries out one test: checks the site, sends the visitors, then writes the report.
import { Analyst, problemId } from "./analyst.ts";
import { kindOf } from "./kinds/index.ts";
import { type Brain, ClaudeError, type Waits, dollars, type Reply, type Request } from "./claude.ts";
import { ENGINE_VERSION, promptsMark } from "./prompts.ts";
import { settle } from "./settle.ts";
import { completed, isComplete, type Analysis, type Audit, type Leaning, type Run, type Setup, type Visit } from "./types.ts";
import { playVisit, type Browsers } from "./visitor.ts";

export type Pause = "owner" | Waits;
export type Progress = { stage: "checking" | "understanding" | "visiting" | "writing"; detail?: string };
export type Store = {
  /** Everything but the visits. */
  run(run: Run, pause: Pause | null, progress: Progress | null): Promise<void>;
  visit(visit: Visit): Promise<void>;
  image(name: string, jpeg: Uint8Array): Promise<void>;
  /** A stored picture, for the second look at the findings. Without it that step is left out. */
  picture?(name: string): Promise<Uint8Array | null>;
};
/** Checks what is tested before anyone sees it. A website auditor reads `setup.url`. */
export type Auditor = (setup: Setup, progress: (text: string) => void, signal: AbortSignal) => Promise<{ audit: Audit; homeDesktop: Uint8Array; homePhone: Uint8Array }>;
export class Stopped extends Error {}

export class RunEngine {
  pause: Pause | null = null;
  progress: Progress | null = null;
  private ending = false;
  private all = new AbortController();
  private visitors = new AbortController();
  private waiters: (() => void)[] = [];
  private saved = Promise.resolve();
  /** Set when the store stops taking writes, such as when another runner has the test. */
  private broken: unknown = null;

  constructor(readonly run: Run, private tools: { brain: Brain; browsers: Browsers; audit: Auditor; store: Store; previous?: Run; /** What the team found useful, by finding area. */ leanings?: Leaning[] }) {}

  // Control

  stopForOwner() { if (!this.pause) this.setPause("owner"); }
  resume() { this.setPause(null); for (const go of this.waiters.splice(0)) go(); }
  /** Stops the visitors who are still browsing and reports on the finished ones. */
  finishNow() { this.ending = true; this.visitors.abort(new Stopped()); this.resume(); }
  /** Ends everything without a report. Finished visits are kept. */
  cancel() { this.ending = true; this.all.abort(new Stopped()); this.visitors.abort(new Stopped()); this.resume(); }
  /** Ends everything and writes nothing more, because another runner will go on with this test. `play` then throws. */
  abandon() { this.broken = new Stopped("abandoned"); this.cancel(); }
  private setPause(p: Pause | null) { if (p !== this.pause) { this.pause = p; this.save(); } }

  /** Writes in order, one at a time. A failed write stops the test: work nobody can see shouldn't cost money. */
  private queue(work: () => Promise<void>) {
    this.saved = this.saved.then(async () => { if (!this.broken) await work(); }).catch((e: unknown) => { this.broken ??= e; this.cancel(); });
    return this.saved;
  }
  private save() { const copy = structuredClone({ ...this.run, visits: [] }), { pause, progress } = this; return this.queue(() => this.tools.store.run(copy, pause, progress)); }
  private at(progress: Progress) { this.progress = progress; return this.save(); }

  /** Waits while the test is paused, and turns "out of credit" and "limit reached" into a pause instead of a failure. */
  private brain: Brain = {
    send: async (request: Request, signal: AbortSignal): Promise<Reply> => {
      for (;;) {
        while (this.pause) await new Promise<void>((go) => this.waiters.push(go));
        signal.throwIfAborted();
        try {
          const reply = await this.tools.brain.send(request, signal);
          this.run.spent += reply.cost ?? dollars(reply.model, reply.usage);
          return reply;
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ClaudeError) || !e.needs) throw e;
          if (!this.pause) this.setPause(e.needs);
        }
      }
    },
  };

  // Work

  /** Plays the test to its end. Throws only when results couldn't be stored. */
  async play(): Promise<Run> {
    const { run } = this;
    try {
      run.status = "running";
      run.engine = { version: ENGINE_VERSION, prompts: promptsMark(run.setup), models: { visitors: run.setup.visitorModel, report: run.setup.reportModel, prepare: run.setup.prepareModel ?? run.setup.reportModel } };
      if (!this.ending) await this.visit();
      await this.report();
      run.status = "finished";
      delete run.failure;
    } catch (e) {
      run.status = completed(run).length ? "interrupted" : "failed";
      if (!(e instanceof Stopped)) run.failure = e instanceof Error ? e.message : String(e);
    }
    if (this.broken) throw this.broken;
    for (const v of run.visits) if (!("finished" in v.status) && !("failed" in v.status)) { v.status = { stopped: {} }; this.keep(v); }
    this.pause = null;
    this.progress = null;
    await this.save();
    if (this.broken) throw this.broken;
    return run;
  }
  private keep(v: Visit) { const copy = structuredClone(v); void this.queue(() => this.tools.store.visit(copy)); }

  private async visit() {
    const { run } = this, { signal } = this.all;
    if (!run.audit || !run.site) {
      const kind = kindOf(run.setup);
      await this.at({ stage: "checking", detail: kind.type === "website" ? "Opening the site" : `Opening the ${kind.noun}` });
      const found = await this.tools.audit(run.setup, (detail) => void this.at({ stage: "checking", detail }), signal);
      run.audit = found.audit;
      void this.queue(() => this.tools.store.image("home-desktop.jpg", found.homeDesktop));
      void this.queue(() => this.tools.store.image("home-phone.jpg", found.homePhone));
      await this.at({ stage: "understanding" });
      const prepares = run.setup.prepareModel ?? run.setup.reportModel, site = await new Analyst(this.brain, prepares, signal).profile(found.audit, found.homeDesktop, found.homePhone, kind);
      if (run.setup.mode === "motivation") {
        const ready = run.setup.situations, reasons = ready && run.visits.every((v) => ready[v.id]) ? new Map(Object.entries(ready)) : await new Analyst(this.brain, run.setup.situationModel ?? prepares, signal).situations(run.visits, site, kind);
        for (const v of run.visits) { v.situation = reasons.get(v.id) ?? `A link to this ${kind.noun} caught your eye while you were online.`; this.keep(v); }
      }
      run.site = site;
    }
    await this.at({ stage: "visiting" });
    signal.throwIfAborted();
    try { await this.sendVisitors(); } catch (e) { if (!(e instanceof Stopped) || signal.aborted) throw e; }
  }

  private async sendVisitors() {
    const { run } = this, { signal } = this.visitors;
    // After a restart, visitors who finished or failed stay as they are.
    const waiting = run.visits.filter((v) => !isComplete(v) && !("failed" in v.status));
    const put = (v: Visit) => { const n = run.visits.findIndex((x) => x.id === v.id); run.visits[n] = v; this.keep(v); };
    let fatal: unknown = null;
    const worker = async () => {
      for (let v = waiting.shift(); v && !fatal; v = waiting.shift()) {
        const visit = v;
        try {
          signal.throwIfAborted();
          const done = await playVisit(visit, { setup: run.setup, brain: this.brain, browsers: this.tools.browsers, signal, save: (jpeg, name) => this.queue(() => this.tools.store.image(name, jpeg)), update: put, purpose: run.site?.purpose });
          run.visits[run.visits.findIndex((x) => x.id === done.id)] = done;
          await this.save();
        } catch (e) {
          // One visitor's failure doesn't end the test, unless it would hit every visitor, such as a rejected key.
          if (signal.aborted || (e instanceof ClaudeError && e.stopsRun)) { fatal ??= signal.aborted ? signal.reason : e; this.visitors.abort(fatal); return; }
          put({ ...run.visits.find((x) => x.id === visit.id)!, status: { failed: { _0: e instanceof Error ? e.message : String(e) } } });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(run.setup.parallelVisitors, waiting.length)) }, worker));
    if (fatal) throw fatal;
  }

  private async report() {
    const { run } = this;
    if (!run.site || !run.audit || !completed(run).length) {
      if (this.ending && !run.site) throw new Stopped();
      const why = run.visits.map((v) => ("failed" in v.status ? v.status.failed._0 : null)).find(Boolean);
      if (this.ending && !why) throw new Stopped();
      throw new Error(`No visitor finished, so there is nothing to report.${why ? ` The first problem was: ${why}` : ""}`);
    }
    await this.at({ stage: "writing" });
    run.analysis = await new Analyst(this.brain, run.setup.reportModel, this.all.signal, true).analyse(run, run.site, run.audit, this.tools.previous?.analysis as Analysis | undefined, this.tools.leanings);
    const { previous, store } = this.tools;
    if (previous) run.previousRun = previous.id;
    if (store.picture && !run.setup.quick) {
      await this.at({ stage: "writing", detail: "Checking the findings against the screens" });
      // The report is already there. A second look that fails takes nothing away from it.
      try { run.analysis = await new Analyst(this.brain, run.setup.checkModel ?? run.setup.reportModel, this.all.signal, true).secondLook(run, run.analysis, (name) => store.picture!(name), previous); }
      catch (e) { this.all.signal.throwIfAborted(); console.error("second look", e instanceof Error ? e.message : e); }
    }
    // Findings backed by neither a quote with a screen nor a failed check move to "Check with people". The rest get their severity from what happened.
    run.analysis = settle(run, run.analysis);
    for (const f of run.analysis.findings) f.problem ??= problemId(run, f);
  }
}
