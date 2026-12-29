// Carries out one test: checks the site, sends the visitors, then writes the report.
import { Analyst, type Known, problemId } from "./analyst.ts";
import { kindOf, type Kind } from "./kinds/index.ts";
import { askAssistant, NoAnswer } from "./answer.ts";
import { battleSite, buyersAtOnce, choicesIn, namesMissing, openSites, tooFew } from "./battle.ts";
import { type Brain, BUSY_PAUSE, chatApp, ClaudeError, NOT_BY_CHAT, Waited, type Waits, type Reply, type Request } from "./claude.ts";
import { dollars } from "./prices.ts";
import { checkTexts, reportTexts, toldTexts } from "./abroad.ts";
import { batches, translate } from "./language.ts";
import { workOf } from "./staying.ts";
import { ENGINE_VERSION, promptsMark } from "./prompts.ts";
import { settleSound } from "./sound.ts";
import type { Blank } from "./blanks.ts";
import { cutText } from "./post.ts";
import { settle } from "./settle.ts";
import { countryCode } from "./traffic.ts";
import { completed, deviceFor, isComplete, newVisit, OwnFault, slimVisit, type Analysis, type Audit, type Leaning, type NotVisited, type Refusal, type Run, type Setup, type Subject, type Visit } from "./types.ts";
import { countedIn } from "./counted.ts";
import type { Material } from "./material.ts";
import { readTogether } from "./reading.ts";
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
  /** Where Claude can fetch a stored picture itself, for a host without room for the pictures of a whole video. Null sends the picture. */
  link?(name: string): Promise<string | null>;
  /** The problems other tests of this website found and that are still open, asked for when the report is written: other groups may have finished meanwhile. */
  known?(): Promise<Known[]>;
  /** Texts of the report in the language it was asked for in: "language:de" for all of it, "checks:de" for the technical checks, which are told of first. Without it nothing is translated. */
  words?(key: string, words: Record<string, string>): Promise<void>;
};
type HomePictures = { homeDesktop: Uint8Array; homePhone: Uint8Array };
/** Checks what is tested before anyone sees it. A website auditor reads `setup.url`. What is met part by part may have none of the pictures. */
export type Auditor<Pictures = HomePictures> = (setup: Setup, progress: (text: string) => void, signal: AbortSignal) => Promise<{ audit: Audit } & Pictures>;
export class Stopped extends Error {}
/** Its team ended it, by Stop or by deleting it, and not a host that broke or left. */
export class StoppedByOwner extends Stopped {}
/** Waits, or ends the moment `signal` does. */
const quiet = (ms: number, signal: AbortSignal) => new Promise<void>((go, no) => {
  const stop = () => { clearTimeout(timer); no(signal.reason as Error); }, timer = setTimeout(() => { signal.removeEventListener("abort", stop); go(); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});
const USUAL = { feed: "You have a few minutes to yourself.", article: "You are catching up on the news.", profile: "Someone you know mentioned this account.", screens: "You said you would try out a new design.", slides: "You said you would look at it when you had a moment.", paper: "It came up at work this week.", board: "You are thinking about a change of job.", shelf: "You have a few minutes to yourself." } as const;
/** The reason a visitor gets when none was written for them. Nobody who searched, scrolls or reads is told of a link, an ad or a post. */
export const usualReason = (kind: Kind, subject?: Subject) => kind.usual?.(subject) ?? (kind.scene ? USUAL[kind.scene] : kind.inbox && kind.reason ? "You have a few minutes for your email before your next deadline." : kind.arrives ? "You need an answer to this today." : `A link to this ${kind.noun} caught your eye while you were online.`);

/** How long a test that is handed over waits for the answers that are on their way. */
export const HAND_OVER = 60_000;
/** How long a test tries again while Claude can't answer, before it waits for its owner, and the pauses between the tries. */
export const BUSY = { most: 4 * 60_000, waits: [5000, 10_000, 20_000, 30_000] };

/** What a host gives the engine to work with. */
export type EngineTools = { brain: Brain; browsers: Browsers; audit: Auditor<Partial<HomePictures>>; /** Told when climbOS's own machine cut a visit short, so somebody hears of it. */ ours?: (e: OwnFault) => void; /** For a test that goes on after its page was checked: throws when nobody may be sent there any more. A battle says instead who can't be visited by now. */ again?: (setup: Setup, signal: AbortSignal) => Promise<NotVisited[] | void>; store: Store; /** The blanks only the sender could fill in, and the text they are in. */ blanks?: (signal: AbortSignal) => Promise<{ blanks: Blank[]; text: string }>; previous?: Run; /** What the team found useful, by finding area. */ leanings?: Leaning[]; /** The parts of a work that is met without a browser. */ material?: (signal: AbortSignal) => Promise<Material>; /** Shorter in climbOS's own tests. */ busy?: typeof BUSY };
export class RunEngine {
  pause: Pause | null = null;
  progress: Progress | null = null;
  private ending = false;
  /** What the test was doing when it paused because Claude was busy, to show again after. */
  private busyBefore: Progress | null | undefined;
  private all = new AbortController();
  private visitors = new AbortController();
  private waiters: (() => void)[] = [];
  private saved = Promise.resolve();
  /** Set when the store stops taking writes, such as when another runner has the test. */
  private broken: unknown = null;
  /** Set when the page was checked before a restart, until it is looked at again. */
  private asks = false;
  private material: Material | null = null;

  /** What ended the test was climbOS's own fault, for whoever stores it: the team then gets its credit back. */
  ownFault = false;
  /** The visitors climbOS's own machine let down for good. */
  private letDown = new Set<string>();

  private playing = false;
  /** Set when `play` has stored its last word. */
  private over = false;
  /** Set once the test is being handed over: nobody asks Claude anything new. */
  private leaving: Promise<void> | null = null;
  /** The requests Claude is answering now, and who waits for the last of them. */
  private flying = 0;
  private landed: (() => void)[] = [];

  constructor(readonly run: Run, private tools: EngineTools) { if (run.ending) { this.ending = true; this.visitors.abort(new Stopped()); } }

  // Control

  stopForOwner() { if (!this.pause) this.setPause("owner"); }
  resume() { if (this.busyBefore !== undefined) { this.progress = this.busyBefore; this.busyBefore = undefined; } this.setPause(null); for (const go of this.waiters.splice(0)) go(); }
  /** Stops the visitors who are still browsing and reports on the finished ones. */
  finishNow(): Promise<void> {
    this.ending = this.run.ending = true;
    this.visitors.abort(new Stopped());
    this.resume();
    // Before the test plays, its status is still the one it had. Its first save comes right after.
    return this.playing ? this.save() : this.saved;
  }
  /** Ends everything without a report. Finished visits are kept. */
  cancel() { this.ending = true; this.all.abort(this.broken ? new Stopped() : new StoppedByOwner()); this.visitors.abort(new Stopped()); this.resume(); }
  /** Ends everything and writes nothing more, because another runner will go on with this test. `play` then throws. */
  abandon() { this.broken = new Stopped("abandoned"); this.cancel(); }
  /**
   * For a host that has to stop while the test goes on elsewhere. What Claude is answering now is waited for and stored, since it is paid for, and nothing new is asked.
   * Then the test ends here as `abandon` ends it. An answer that hasn't come after `most` milliseconds is given up. A test that ends meanwhile just ends.
   */
  handOver(most = HAND_OVER): Promise<void> { return (this.leaving ??= this.settleUp(most)); }
  private async settleUp(most: number) {
    const tick = () => new Promise<void>((go) => setTimeout(go));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((go) => { timer = setTimeout(go, most); });
    await Promise.race([late, (async () => {
      for (let before: unknown = null; before !== this.saved || this.flying;) {
        while (this.flying) await new Promise<void>((go) => this.landed.push(go));
        // Whoever got an answer writes it down first, and that may take more than one save.
        await tick();
        before = this.saved;
        await this.saved;
        await tick();
      }
    })()]);
    clearTimeout(timer);
    if (this.over) return;
    // With the answers that only the test's own body holds, such as a drafted report.
    if (this.playing) await this.save();
    if (!this.over) this.abandon();
  }
  private setPause(p: Pause | null) { if (p !== this.pause) { this.pause = p; this.save(); } }

  /** Writes in order, one at a time. A failed write stops the test: work nobody can see shouldn't cost money. */
  private queue(work: () => Promise<void>) {
    this.saved = this.saved.then(async () => { if (!this.broken) await work(); }).catch((e: unknown) => { this.broken ??= e; this.cancel(); });
    return this.saved;
  }
  private save() { const copy = structuredClone({ ...this.run, visits: [] }), { pause, progress } = this; return this.queue(() => this.tools.store.run(copy, pause, progress)); }
  private at(progress: Progress) { this.progress = progress; this.busyBefore = undefined; return this.save(); }

  /** Waits while the test is paused, and turns "out of credit" and "limit reached" into a pause instead of a failure. */
  private brain: Brain = { send: (request, signal) => this.send(request, signal, true) };
  /** The same, but "out of credit" and "limit reached" are thrown instead: for optional work that isn't worth pausing the test for. */
  private once: Brain = { send: (request, signal) => this.send(request, signal, false) };
  private async send(request: Request, signal: AbortSignal, waits: boolean): Promise<Reply> {
    const { most, waits: pauses } = this.tools.busy ?? BUSY;
    for (let since = 0, tries = 0; ;) {
      const paused = Boolean(this.pause);
      if (paused) { while (this.pause) await new Promise<void>((go) => this.waiters.push(go)); since = tries = 0; }
      signal.throwIfAborted();
      // Ends with the hand-over, which stops everything.
      if (this.leaving) await new Promise<never>((_, no) => signal.addEventListener("abort", () => no(signal.reason as Error), { once: true }));
      if (request.shared && (paused || Date.now() >= (request.shared.until ?? Infinity))) throw new Waited("Claude may no longer hold what this request said it does.");
      // Finish is also how a test at its limit gets its report. So the closing questions may pass it, as the report does. Asked at each try: Finish may come while one waits.
      const pastLimit = request.pastLimit || (this.ending && request.job === "visitors");
      try {
        this.flying++;
        const reply = await this.tools.brain.send(pastLimit && !request.pastLimit ? { ...request, pastLimit } : request, signal).finally(() => { if (!--this.flying) for (const go of this.landed.splice(0)) go(); });
        this.run.spent += reply.cost ?? dollars(reply.model, reply.usage);
        return reply;
      } catch (e) {
        signal.throwIfAborted();
        if (e instanceof ClaudeError && e.busy) {
          since ||= Date.now();
          const wait = pauses[Math.min(tries++, pauses.length - 1)]!;
          if (Date.now() - since + wait <= most) { await quiet(wait, signal); continue; }
          if (!waits) throw e;
          // Nobody's fault and it may pass, so nothing is lost: the test waits as if its owner had paused it.
          if (!this.pause) { this.busyBefore = this.progress; this.progress = { stage: this.progress?.stage ?? "visiting", detail: BUSY_PAUSE }; this.setPause("owner"); }
          continue;
        }
        if (!(e instanceof ClaudeError) || !e.needs || !waits) throw e;
        // Finish was pressed while this one was out.
        if (e.needs === "limit" && !pastLimit && this.ending && request.job === "visitors") continue;
        if (!this.pause) this.setPause(e.needs);
      }
    }
  }

  /**
   * For what a host pays for by itself before anybody visits, such as listening to a film. Out of credit or at its limit, the test waits as it does for Claude,
   * and when whoever does it is away, it waits too. Then it is asked for again: the host keeps what it had by then.
   */
  private async paid<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
    for (;;) {
      if (this.pause) { while (this.pause) await new Promise<void>((go) => this.waiters.push(go)); signal.throwIfAborted(); }
      try { return await work(); } catch (e) {
        signal.throwIfAborted();
        // Finish with nobody through has nothing to report on, so it doesn't wait again.
        if (!(e instanceof ClaudeError) || !(e.needs || e.busy) || this.ending) throw e;
        if (this.pause) continue;
        // Nobody's fault: it says what it waits for, as when Claude is busy.
        if (e.busy) { this.busyBefore = this.progress; this.progress = { stage: this.progress?.stage ?? "checking", detail: e.message }; }
        this.setPause(e.needs ?? "owner");
      }
    }
  }

  // Work

  /** Plays the test to its end. Throws only when results couldn't be stored. */
  async play(): Promise<Run> {
    const { run } = this;
    try {
      this.playing = true;
      run.status = "running";
      // What an earlier runner stopped on isn't why this one may stop.
      delete run.failure; delete run.refused;
      run.engine = { version: ENGINE_VERSION, prompts: promptsMark(run.setup), models: { visitors: run.setup.visitorModel, report: run.setup.reportModel, prepare: run.setup.prepareModel ?? run.setup.reportModel } };
      // A report that was begun by another host has everyone it needs.
      if (!run.analysis) delete run.reached;
      if (!run.reached) {
        if (!this.ending) await this.visit();
        // Finished before a restart: whoever had read a part is still asked the closing questions.
        else if (kindOf(run.setup).reads && run.site && run.audit && run.visits.some((v) => v.steps.length && !isComplete(v))) await this.sendVisitors(run.visits, (v) => this.keep(v));
      }
      await this.report();
      // As it will be read: nobody is still on their way in a finished report.
      await this.translated("language", () => { const read: Run = { ...run, status: "finished", visits: run.visits.map((v) => ("finished" in v.status || "failed" in v.status ? v : { ...v, status: { stopped: {} } })) }; return [...reportTexts(read, { brand: run.setup.reportIn!.brand, previous: this.tools.previous }), ...toldTexts(read)]; });
      run.status = "finished";
      // Compared now, so the second group's steps are only counted from here on.
      if (run.confirm) run.confirm.visits = run.confirm.visits.map(slimVisit);
    } catch (e) {
      run.status = completed(run).length ? "interrupted" : "failed";
      if (!(e instanceof Stopped)) { run.failure = e instanceof Error ? e.message : String(e); this.ownFault = e instanceof OwnFault; const { refused } = (e ?? {}) as { refused?: Refusal }; if (refused?.host) run.refused = refused; }
    }
    if (this.broken) throw this.broken;
    for (const v of run.visits) if (!("finished" in v.status) && !("failed" in v.status)) { v.status = { stopped: {} }; this.keep(v); }
    for (const v of run.confirm?.visits ?? []) if (!("finished" in v.status) && !("failed" in v.status)) v.status = { stopped: {} };
    this.pause = null;
    this.progress = null;
    delete run.ending;
    delete run.reached;
    await this.save();
    if (this.broken) throw this.broken;
    this.over = true;
    return run;
  }
  private keep(v: Visit) { const copy = structuredClone(v); void this.queue(() => this.tools.store.visit(copy)); }

  /**
   * Asks the assistant each person's question, one after the other, and stores each answer before the next is paid for. Nobody who has an answer
   * is asked again, so a restart goes on where it stopped. Finish and stop both end it. Someone who got no answer is left out, their visit marked
   * as failed, and the rest go on while at least half of them can have one. Any other failure is the caller's.
   */
  private async askFor(list: Visit[]) {
    const { run } = this, { setup } = run, { signal } = this.visitors, kind = kindOf(setup);
    if (!kind.asks) return;
    for (const [n, v] of list.entries()) {
      if (run.answers?.[v.id] || "failed" in v.status) continue;
      await this.at({ stage: "understanding", detail: `Asking the assistant: ${n + 1} of ${list.length}` });
      const question = v.situation.trim() || usualReason(kind, setup.subject);
      try {
        const asked = await askAssistant(this.brain, setup.prepareModel ?? setup.reportModel, question, { country: countryCode(v.persona.country) ?? undefined, signal });
        run.answers = { ...run.answers, [v.id]: asked };
      } catch (e) {
        if (!(e instanceof NoAnswer)) throw e;
        Object.assign(v, { situation: question, status: { failed: { _0: e.message } } });
        if (list === run.visits) this.keep(v);
        const lost = list.filter((x) => "failed" in x.status && !run.answers?.[x.id]).length;
        if (lost * 2 > list.length) throw new Error(`The assistant left ${lost} of ${list.length} questions without an answer, so the test stopped. The last one was “${cutText(question.replace(/\s+/g, " "), 300)}” ${e.message}`);
      }
      await this.save();
    }
  }

  /** Writes what the sender would have put in their own blanks. Without it readers would judge the blank and not the email. A failure leaves them as they are, which the report's writer is told. */
  private async fillBlanks(signal: AbortSignal) {
    const { setup } = this.run;
    if (!setup.subject || setup.fills?.off || !this.tools.blanks) return;
    const { blanks, text } = await this.tools.blanks(signal);
    if (!blanks.length) return;
    await this.at({ stage: "checking", detail: "Filling in the blanks for each reader" });
    try {
      const got = await new Analyst(this.brain, setup.prepareModel ?? setup.reportModel, signal).lines(blanks, text, [...setup.personas, ...(setup.confirm?.personas ?? [])], kindOf(setup));
      setup.fills = { ...setup.fills, each: { ...got.each, ...setup.fills?.each }, all: { ...got.all, ...setup.fills?.all } };
    } catch (e) { if (signal.aborted || (e instanceof ClaudeError && e.stopsRun)) throw e; console.error("blanks", e instanceof Error ? e.message : e); }
    await this.save();
  }

  private async visit() {
    const { run } = this, { signal } = this.all, fresh = !run.audit || !run.site;
    if (kindOf(run.setup).asks && [run.setup.visitorModel, run.setup.reportModel, run.setup.prepareModel ?? ""].some(chatApp)) throw new ClaudeError(NOT_BY_CHAT);
    // A chat app answers with the two tools of a website test, and a buyer needs a third.
    if (run.setup.battle && chatApp(run.setup.visitorModel)) throw new ClaudeError("A chat app can’t play a battle. Run it on climbOS servers or on this Mac.");
    // The form asks for the names. Whatever comes past it is stopped before anyone sees an address that gives its website away.
    const unnamed = run.setup.battle && namesMissing(run.setup.battle.sites)[0];
    if (unnamed) throw new Error(unnamed.why);
    if (!run.audit || !run.site) {
      const kind = kindOf(run.setup);
      await this.at({ stage: "checking", detail: run.setup.battle ? "Opening the websites" : kind.type === "website" ? "Opening the site" : `Opening the ${kind.noun}` });
      await this.fillBlanks(signal);
      const found = await this.paid(() => this.tools.audit(run.setup, (detail) => void this.at({ stage: "checking", detail }), signal), signal);
      // Before the first save with the checks in it: whoever asked for the test is told of them then.
      await this.translated("checks", () => checkTexts(found.audit));
      run.audit = found.audit;
      for (const [name, jpeg] of [["home-desktop.jpg", found.homeDesktop], ["home-phone.jpg", found.homePhone]] as const) if (jpeg) void this.queue(() => this.tools.store.image(name, jpeg));
      if (run.setup.battle) { this.enough(); run.site = battleSite(run.setup.battle); }
      else {
        await this.at({ stage: "understanding" });
        const prepares = run.setup.prepareModel ?? run.setup.reportModel, site = await new Analyst(this.brain, prepares, signal).profile(found.audit, found.homeDesktop, found.homePhone, kind, run.setup.subject, [...run.setup.personas, ...(run.setup.confirm?.personas ?? [])].some((p) => p.life?.habits));
        run.site = site;
      }
    }
    else this.asks = true;
    // Asked apart from the site, so a test that changes hosts in between pays for neither again, and one that failed here asks for them when it is played again. Whoever has played already needs none.
    // Buyers in a battle have their goal instead. A reason written from the team's own website would lead them to it.
    const without = run.setup.mode === "motivation" && !run.setup.battle ? run.visits.filter((v) => !v.situation.trim() && (fresh || !(isComplete(v) || "failed" in v.status))) : [];
    if (without.length) {
      const { situationModel, prepareModel, reportModel, situations: ready } = run.setup, kind = kindOf(run.setup);
      const reasons = ready && without.every((v) => ready[v.id]) ? new Map(Object.entries(ready)) : /* Everyone is named, since their place in the group decides their frame of mind. */ await new Analyst(this.brain, situationModel ?? prepareModel ?? reportModel, signal).situations(run.visits, run.site, kind, run.setup.subject, run.setup.ready);
      for (const v of without) { v.situation = reasons.get(v.id) || usualReason(kind, run.setup.subject); this.keep(v); }
    }
    await this.askFor(run.visits);
    await this.at({ stage: "visiting" });
    signal.throwIfAborted();
    try { await this.sendVisitors(run.visits, (v) => this.keep(v)); } catch (e) { if (!(e instanceof Stopped) || signal.aborted) throw e; }
    // A second group would have a battle of its own, with nothing to compare finding by finding.
    if (run.setup.confirm && !run.setup.battle && !this.ending) await this.confirmPass();
  }

  /** Ends a battle that has too few websites left, before anyone is paid for. */
  private enough() { const why = this.short(); if (why) throw new Error(why); }
  private short() { const { setup: { battle }, audit } = this.run; return battle ? tooFew(battle, audit?.notVisited ?? []) : null; }

  /**
   * A second group of three plays the same test, so the report can say which findings came up again. Its visits stay in `run.confirm`, out of every count.
   * Their spending keeps to the test's limit. A failure here is noted and takes nothing away from the first group's report.
   */
  private async confirmPass() {
    const { run } = this, { setup } = run, { signal } = this.all, kind = kindOf(setup);
    const confirm = (run.confirm ??= { visits: setup.confirm!.personas.map((p, n) => newVisit(`C${String(n + 1).padStart(2, "0")}`, p, deviceFor(setup, p))), findings: [] });
    // A pass that failed before a restart gets another go.
    delete confirm.failed;
    await this.at({ stage: "visiting", detail: `A second group of ${confirm.visits.length} checks the findings` });
    try {
      // Finished already: nobody in the second group would play, so their reasons to read aren't paid for.
      if (this.ending) throw new Stopped();
      if (setup.mode === "motivation" && confirm.visits.some((v) => !v.situation)) {
        // On the visitors' signal, so Finish stops this call too.
        const reasons = await new Analyst(this.brain, setup.situationModel ?? setup.prepareModel ?? setup.reportModel, this.visitors.signal).situations(confirm.visits, run.site!, kind, run.setup.subject, run.setup.ready);
        for (const v of confirm.visits) v.situation ||= reasons.get(v.id) ?? usualReason(kind, run.setup.subject);
        await this.save();
      }
      await this.askFor(confirm.visits);
      // Stored with the rest of the run once each visit ends, rather than one visit at a time.
      await this.sendVisitors(confirm.visits, () => {});
    } catch (e) {
      signal.throwIfAborted();
      // Finish stopped it: the comparison says so in its own words.
      if (!(e instanceof Stopped) && !this.ending) confirm.failed = e instanceof Error ? e.message : String(e);
    }
    await this.save();
  }

  /** Plays the visits of `list` that haven't ended. `keep` stores one visit as it goes. */
  private async sendVisitors(list: Visit[], keep: (v: Visit) => void) {
    const { run } = this, { signal } = this.visitors;
    // After a restart, visitors who finished or failed stay as they are.
    settleSound(list, run.setup);
    const waiting = list.filter((v) => !isComplete(v) && !("failed" in v.status));
    const put = (v: Visit) => { const n = list.findIndex((x) => x.id === v.id); list[n] = v; keep(v); };
    if (kindOf(run.setup).reads) { if (waiting.length) await this.readers(list, put); return; }
    if (this.asks && waiting.length) {
      // Asking again for a robots.txt that can't be read takes minutes.
      if (run.setup.battle) await this.at({ stage: "visiting", detail: "Looking at the websites again" });
      const gone = await this.tools.again?.(run.setup, signal);
      const chosen = run.setup.battle ? choicesIn(run).length : 0;
      if (gone?.length) { run.audit!.notVisited = [...(run.audit!.notVisited ?? []), ...gone.map((x) => (chosen ? { ...x, after: chosen } : x))]; await this.save(); }
      this.asks = false;
      // With choices made already there is something to report, so nobody else is sent and the report says why.
      if (chosen && this.short()) return;
      this.enough();
      if (run.setup.battle) await this.at({ stage: "visiting" });
    }
    let fatal: unknown = null;
    const again = new Set<string>();
    const worker = async () => {
      for (let v = waiting.shift(); v && !fatal; v = waiting.shift()) {
        const visit = v;
        try {
          signal.throwIfAborted();
          const done = await playVisit(visit, { setup: run.setup, brain: this.brain, browsers: this.tools.browsers, signal, save: (jpeg, name) => this.queue(() => this.tools.store.image(name, jpeg)), update: put, topics: run.site?.topics, purpose: run.site?.purpose, crashIsOurs: !again.has(visit.id), ...(run.setup.battle ? { sites: openSites(run) } : {}) });
          list[list.findIndex((x) => x.id === done.id)] = done;
          await this.save();
        } catch (e) {
          // One visitor's failure doesn't end the test, unless it would hit every visitor, such as a rejected key.
          if (signal.aborted || (e instanceof ClaudeError && e.stopsRun)) { fatal ??= signal.aborted ? signal.reason : e; this.visitors.abort(fatal); return; }
          if (e instanceof OwnFault) this.tools.ours?.(e);
          // Once more, after the others, when the machine has had time to calm down.
          if (e instanceof OwnFault && !again.has(visit.id)) { again.add(visit.id); put(visit); waiting.push(visit); continue; }
          if (e instanceof OwnFault) this.letDown.add(visit.id);
          put({ ...list.find((x) => x.id === visit.id)!, status: { failed: { _0: e instanceof Error ? e.message : String(e) } } });
        }
      }
    };
    const { parallelVisitors: asked } = run.setup, atOnce = run.setup.battle ? buyersAtOnce(openSites(run).length, asked) : asked;
    await Promise.all(Array.from({ length: Math.max(1, Math.min(atOnce, waiting.length)) }, worker));
    if (fatal) throw fatal;
  }

  /** Sends everyone through a work part by part, without a browser. Finish only ends the reading, so those who had begun still answer the closing questions. */
  private async readers(list: Visit[], put: (v: Visit) => void) {
    const { run } = this, { setup } = run, { signal } = this.all, { store } = this.tools;
    const { material: get } = this.tools;
    if (!get) throw new Error("This test can’t be played here.");
    const material = (this.material ??= await this.paid(() => get(signal), signal).catch((e: unknown) => {
      // The files of a stopped test may be deleted by the time its report is asked for. Then it is written from those who got through.
      if (signal.aborted || !this.ending || !completed(run).length) throw e;
      console.error("the work", e instanceof Error ? e.message : e);
      return null;
    }));
    if (!material) return;
    run.work ??= workOf(material);
    const picture = async (name: string) => {
      const url = await store.link?.(name), jpeg = url ? null : await store.picture?.(name);
      if (url) return { url };
      if (!jpeg) throw new OwnFault("A picture of this test couldn’t be loaded.");
      return jpeg;
    };
    // A chat app plays everyone in one conversation, so it is asked one question at a time.
    // Finish ends the second group at once: a group that didn't get through is compared with nobody.
    const second = list !== run.visits, how = second ? { signal: this.visitors.signal } : { signal, finish: this.visitors.signal };
    const { fatal } = await readTogether(list, { setup, brain: this.brain, ...how, material, picture, atOnce: chatApp(setup.visitorModel) ? 1 : setup.parallelVisitors, oneChat: chatApp(setup.visitorModel) !== null, update: put, kept: async (v) => { put(v); await (second || isComplete(v) ? this.save() : this.saved); }, topics: run.site?.topics, purpose: run.site?.purpose });
    if (!fatal) return;
    if (fatal instanceof OwnFault) this.tools.ours?.(fatal);
    throw fatal;
  }

  private async report() {
    const { run } = this;
    if (!run.site || !run.audit || !completed(run).length) {
      if (this.ending && !run.site) throw new Stopped();
      const first = run.visits.find((v) => "failed" in v.status && v.status.failed._0), why = first && "failed" in first.status ? first.status.failed._0 : null;
      if (this.ending && !why) throw new Stopped();
      throw new (first && this.letDown.has(first.id) ? OwnFault : Error)(`No visitor finished, so there is nothing to report.${why ? ` The first problem was: ${why}` : ""}`);
    }
    await this.at({ stage: "writing" });
    const { previous, store } = this.tools, parts = kindOf(run.setup).reads !== undefined;
    // The report quotes the work and goes back to its parts. A test that goes on here after its reading ended elsewhere hasn't got it yet. Without it, the report rests on what people said.
    const work = parts ? (this.material ??= (await this.tools.material?.(this.all.signal).catch((e: unknown) => { this.all.signal.throwIfAborted(); console.error("the work", e instanceof Error ? e.message : e); return null; })) ?? null) ?? undefined : undefined;
    if (work) run.work ??= workOf(work);
    if (!run.reached) {
      // People are compared with all they could have read. What was written before they started rests on the opening.
      if (work && run.site && !run.site.whole && !countedIn(run)) try { run.site = { ...run.site, whole: await new Analyst(this.brain, run.setup.prepareModel ?? run.setup.reportModel, this.all.signal, true).wholeKey(run, work) }; await this.save(); }
        catch (e) { this.all.signal.throwIfAborted(); if (e instanceof ClaudeError && e.stopsRun) throw e; console.error("the work’s key", e instanceof Error ? e.message : e); }
      run.analysis = await new Analyst(this.brain, run.setup.reportModel, this.all.signal, true).analyse(run, run.site, run.audit, previous?.analysis as Analysis | undefined, this.tools.leanings, work);
      run.reached = "drafted";
    }
    if (previous) run.previousRun = previous.id;
    if (run.reached === "drafted") {
      let analysis = run.analysis!;
      if (store.picture && !run.setup.quick) {
        await this.at({ stage: "writing", detail: `Checking the findings against ${parts ? "the parts they name" : "the screens"}` });
        // The report is already there. A second look that fails takes nothing away from it.
        try { analysis = await new Analyst(this.brain, run.setup.checkModel ?? run.setup.reportModel, this.all.signal, true).secondLook(run, analysis, (name) => store.picture!(name), previous, (await store.known?.().catch(() => [])) ?? [], work); }
        catch (e) { this.all.signal.throwIfAborted(); console.error("second look", e instanceof Error ? e.message : e); }
      }
      // Findings backed by neither a quote with a screen nor a failed check move to "Check with people". The rest get their severity from what happened, once: it starts from what the writer said.
      run.analysis = settle(run, analysis);
      for (const f of run.analysis.findings) f.problem ??= problemId(run, f);
      run.reached = "checked";
    }
    if (run.confirm) await this.compare(run.confirm);
  }

  /** What was translated so far, so nothing is paid for twice. */
  private said: Record<string, string> = {};
  /**
   * Says these texts in the language the report was asked for in, four requests at a time. It may pass the limit, as writing the report may.
   * The report is there in English already: a translation that fails is noted and takes nothing away from it, and half of one is never kept.
   */
  private async translated(what: "checks" | "language", texts: () => string[]) {
    const { store } = this.tools, { reportIn } = this.run.setup, { signal } = this.all;
    if (!reportIn || !store.words) return;
    try {
      if (what === "language") await this.at({ stage: "writing", detail: "Translating the report" });
      const all = [...new Set(texts())], waiting = batches(all.filter((t) => !Object.hasOwn(this.said, t))), brain: Brain = { send: (r, s) => this.once.send({ ...r, pastLimit: true }, s) };
      // The first that fails ends it for all, and what is on its way is waited for: the test's books close with it.
      const done = await Promise.allSettled(Array.from({ length: 4 }, async () => { for (let b = waiting.shift(); b; b = waiting.shift()) Object.assign(this.said, await translate(brain, reportIn.model, b, reportIn.language, signal).catch((e: unknown) => { waiting.length = 0; throw e; })); })), failed = done.find((d) => d.status === "rejected");
      if (failed) throw failed.reason;
      await store.words(`${what}:${reportIn.language}`, Object.fromEntries(all.flatMap((t) => (Object.hasOwn(this.said, t) ? [[t, this.said[t]!]] : []))));
    } catch (e) { signal.throwIfAborted(); console.error("the translation", e instanceof Error ? e.message : e); }
  }

  /**
   * The second group's own quick report, then one call that says which of the first group's findings it saw too. A failure leaves them unmarked.
   * Both keep to the spending limit without pausing the test: reaching it only means the findings aren't marked.
   */
  private async compare(confirm: NonNullable<Run["confirm"]>) {
    const { run } = this, { signal } = this.all, a = run.analysis!;
    if (confirm.failed || !a.findings.length) return;
    if (this.ending) { confirm.failed = "The test was finished before the groups could be compared."; return; }
    await this.at({ stage: "writing", detail: "Comparing with the second group" });
    try {
      if (run.reached !== "second") {
        const second: Run = { ...run, visits: confirm.visits, setup: { ...run.setup, quick: true } };
        if (!completed(second).length) throw new Error("Nobody in the second group finished.");
        // Without the measured problems, so a failed check, which both groups share, can't confirm itself. Only what the second group's own steps show counts.
        const audit = { ...run.audit!, checks: run.audit!.checks.filter((c) => c.result !== "fail" && c.result !== "warning") }, finished = new Set(completed(second).map((v) => v.id));
        const theirs = (await new Analyst(this.once, run.setup.reportModel, signal).analyse(second, run.site!, audit)).findings;
        confirm.findings = theirs.filter((f) => f.evidence.some((e) => finished.has(e.visitor)));
        run.reached = "second";
      }
      const seen = await new Analyst(this.once, run.setup.checkModel ?? run.setup.reportModel, signal).sameProblems(a.findings, confirm.findings);
      run.analysis = { ...a, findings: a.findings.map((f) => ({ ...f, seen: seen.has(f.id) ? 2 : 1 })) };
    } catch (e) {
      signal.throwIfAborted();
      confirm.failed = e instanceof ClaudeError && e.needs === "limit" ? "The limit was reached before the groups could be compared." : e instanceof Error ? e.message : String(e);
    }
  }
}
