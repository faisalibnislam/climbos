// Plays one visitor from the first screen to the closing questions.
import { ClaudeError } from "./claude.ts";
import { takesBlanks, workplace } from "./blanks.ts";
import { busyNow, buyerNo, CHOICES, chooseNow, choiceOf, decided, FRESH, hadEnough, listed, meant, namesOf, namesOnly, neverOpened, nothingRead, notListed, onYourList, openedBy, placed, searchOver, SECOND_LOOK, siteAt, type Choice, type OpenSite } from "./battle.ts";
import { type Block, type Brain, type Message, declined, unreadable } from "./claude.ts";
import { localeOf } from "./locale.ts";
import { otherWay, sayWhat, type Around, heardAct, heardAway, heardStudy, MOST_HEARD_KEPT, Reader, type HeardDone } from "./heard.ts";
import { byLimit, kindOf, MOST_STEPS } from "./kinds/index.ts";
import { prefersDark } from "./inbox.ts";
import { closingAsks, tidied } from "./objections.ts";
import { recall } from "./panel.ts";
import { cutText, cutUnits } from "./post.ts";
import { aCopy, goesOn, missedInCopy, NO_ANSWER_HERE, NOT_IN_COPY } from "./saved.ts";
import { expected } from "./promises.ts";
import { CALLED_AWAY_AFTER, calledAway, circumstance, over, stoppedByRobots, stoppedByStudy, person, SLOWER, thinking } from "./prompts.ts";
import { problem, type Json, type Schema } from "./schema.ts";
import { OwnFault, type Act, type Device, type Interview, type Mood, type Need, type Persona, type Setup, type Step, type Topic, type Visit, imageScale, speaksOwn, text, viewport } from "./types.ts";

/** How long a visitor lasts. climbOS counts this itself, because language models keep going long after people would stop. */
export class Patience {
  left: number;
  /** How much of it went on things that went wrong, rather than on looking around. */
  private annoyed = 0;
  private perStep: number; private annoyance: number;
  /** `pace` is what one step costs in this kind, as a share of the usual price. What annoys someone costs the same everywhere. `start` is what they begin with: less than all of it on a website they compare with earlier ones. */
  constructor(p: Persona, pace = 1, private start = 100) {
    this.left = start;
    // From about 5 screens for the least patient to about 22 for the most.
    const stamina = (p.patience * 0.5 + p.attention * 0.3 + p.curiosity * 0.2) / 100;
    this.perStep = (100 / (5 + 17 * stamina)) * pace;
    this.annoyance = 22 - (16 * p.frustrationTolerance) / 100;
  }
  spend(mood: Mood, nothingHappened: boolean, loadSeconds: number) {
    let cost = this.perStep;
    if (nothingHappened) cost += this.annoyance;
    cost += this.waited(loadSeconds);
    if (mood === "frustrated") cost += this.annoyance * 0.6;
    else if (mood === "confused" || mood === "suspicious" || mood === "bored") cost += this.annoyance * 0.35;
    else if (mood === "interested") cost *= 0.85;
    else if (mood === "delighted") cost *= 0.65;
    this.annoyed += Math.max(0, cost - this.perStep);
    this.left = Math.max(0, this.left - cost);
  }
  private waited(loadSeconds: number) { return loadSeconds > 3 ? Math.min((this.annoyance * (loadSeconds - 3)) / 4, this.annoyance * 2) : 0; }
  /** Only a wait, for a website that was opened from somewhere else: what they did there was paid for there. */
  wait(loadSeconds: number) { const cost = this.waited(loadSeconds); this.annoyed += cost; this.left = Math.max(0, this.left - cost); }
  /** Someone who comes back for a second look has some patience for it, however they left. */
  again(least: number) { if (this.left < least) { this.left = this.start = least; this.annoyed = 0; } }
  get isGone() { return this.left <= 0; }
  /** Problems took a quarter of it or more. Someone who only looked around for as long as they do wasn't driven away. */
  get wornOut() { return this.isGone && this.annoyed >= this.start / 4; }
  get words() {
    return this.left >= 65 ? "You have plenty of patience left." : this.left >= 35 ? "Your patience is starting to fade." : "You are nearly out of patience and would leave unless something holds you.";
  }
}

export type Page = { url: string; title: string; y: number; height: number; view: number; textLength: number;
  /** A short mark of the page's words and of what is ticked, pressed, opened or typed. It tells a small change, such as a basket going from 0 to 1, that the grey picture is too coarse for. */
  mark?: string;
  /** Of a saved copy: the note that a page isn't in it. `url` is then that page's. */
  absent?: true;
  /** In a battle, the website the page belongs to, when the browser keeps track of it. Null on the list. */
  site?: string | null };
export function position(p: Pick<Page, "y" | "height" | "view">) {
  if (p.height <= p.view + 20) return "The whole page fits on your screen.";
  const percent = Math.min(100, Math.trunc(((p.y + p.view) / p.height) * 100));
  return percent >= 98 ? "You are at the bottom of the page." : `You have seen down to about ${percent}% of this page.`;
}
/** `grey`: a 64 by 64 grey copy, to tell whether a click changed anything. */
export type Picture = { jpeg: Uint8Array; grey: Uint8Array };
export function differs(a: Picture, b: Picture) {
  if (a.grey.length !== b.grey.length) return true;
  let changed = 0;
  for (let n = 0; n < a.grey.length; n++) if (Math.abs(a.grey[n]! - b.grey[n]!) > 10) changed++;
  return changed > 4;
}
export type Point = { x: number; y: number };

/** One visitor's private browser. Points are in points of the visitor's screen. */
export interface Browser {
  device: Device;
  /** Opens the site and returns how long it took, in seconds. */
  open(url: string): Promise<number>;
  /** Waits for loading to end and the page to be still, and returns the loading time since `since` (a Date.now()). */
  settle(since: number): Promise<number>;
  picture(): Promise<Picture>;
  state(): Promise<Page>;
  options(p: Point): Promise<string[]>;
  click(p: Point): Promise<void>;
  hover(p: Point): Promise<void>;
  type(text: string): Promise<boolean>;
  choose(text: string, p: Point): Promise<boolean>;
  scroll(pages: number): Promise<void>;
  press(key: "tab" | "enter" | "escape" | "space"): Promise<void>;
  back(): Promise<boolean>;
  /** What happened since the last call. */
  takeEvents(): { stopped: string | null; dialog: string | null; loadError: string | null; /** Whether the page started or stopped playing sound since the last time. */ sound?: "on" | "off" | null; /** In a battle, the website whose turn didn't come in time, because another buyer is on it. The list is shown again. */ busy?: string | null };
  /** Whether the page shows these words, anywhere on it. */
  shows?(words: string): Promise<boolean>;
  /** Whether any part of what a selector finds is on the screen now. Null when it couldn't be told. */
  sees?(part: string): Promise<boolean | null>;
  /** What a screen reader would read out: an accessibility snapshot, see heardOf. Null when it can't be taken. `own` marks what a selector finds. */
  heard?(own?: string): Promise<string | null>;
  /** Moves the keyboard's focus to an item of the snapshot. False when it is gone, null when the keyboard can't get to it. */
  focusOn?(ref: string): Promise<boolean | null>;
  /** Where the keyboard gets to in the card an item belongs to and on the whole page. Null when that couldn't be told. */
  around?(ref: string): Promise<Around | null>;
  /** Presses an item as a screen reader does: the key when it is a control that has the focus, else a click sent to it. */
  pressOn?(ref: string, key: "enter" | "space"): Promise<void>;
  /** Brings an item of the snapshot on screen, as a screen reader does with what it reads. */
  reveal?(ref: string): Promise<void>;
  /** Makes the text larger and leaves the rest alone. */
  enlarge?(): Promise<void>;
  crashed: boolean;
  /** The whole browser ended by itself, as when the machine ran out of memory. Never the page's doing. */
  died?: boolean;
  close(): Promise<void>;
}
export type Browsers = (device: Device, need: Need, signal: AbortSignal, /** The language it asks websites for, such as es-MX. */ locale?: string, /** Whether the screen is dark, which reader this is, and a buyer's list in their own order. Only kinds that some read in dark mode, or that show each reader their own version, pass it. */ look?: { dark?: boolean; reader?: string; sites?: OpenSite[] }) => Promise<Browser>;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const base64 = (b: Uint8Array) => (typeof Buffer === "undefined" ? btoa(Array.from(b, (c) => String.fromCharCode(c)).join("")) : Buffer.from(b).toString("base64"));
export const imageBlock = (jpeg: Uint8Array): Block => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: base64(jpeg) } });
export const textBlock = (t: string): Block => ({ type: "text", text: t });

/** `heard`: they were read the page instead of seeing it, so how far down the screen is means nothing to them. */
function describe(page: Page, load: number | null, patience: Patience, heard = false) {
  const parts = heard ? [] : [position(page)];
  if (load !== null && load > 3) parts.push(`You waited ${Math.round(load)} seconds for this page.`);
  return [...parts, patience.words].join(" ");
}

/** Where a click lands for this visitor: inside the screen, and a little off for unsteady hands. */
export function landing(act: Act, device: Device, p: Pick<Persona, "need" | "age">, step: number): Point {
  const size = viewport(device), scale = imageScale(device);
  const keep = (v: number, most: number) => Math.min(Math.max(v, 1), most - 1);
  const point = { x: keep(act.x / scale, size.width), y: keep(act.y / scale, size.height) };
  if (p.need !== "limitedMobility") return point;
  const angle = (((step * 137 + p.age * 31) % 360) * Math.PI) / 180, distance = (step * 53 + p.age * 17) % 11;
  return { x: keep(point.x + distance * Math.cos(angle), size.width), y: keep(point.y + distance * Math.sin(angle), size.height) };
}

/** Whether an address is the page someone named: a path such as /thanks, or a whole address. Anything after ? or # is ignored. */
export function onPage(url: string, page: string) {
  const path = (u: string) => (/^[a-z]+:\/\/[^/?#]*([^?#]*)/i.exec(u)?.[1] ?? u.replace(/[?#].*$/, "")).replace(/(?<!\/)\/+$/, "").toLowerCase() || "/";
  const want = path(page.startsWith("/") || /^[a-z]+:\/\//i.test(page) ? page : `/${page}`);
  return want.endsWith("*") ? path(url).startsWith(want.slice(0, -1)) : path(url) === want;
}

/** A goal that comes after the final button: a page or words that thank or confirm. The study stops that button, so pressing it is as far as anyone can get. */
const AFTER = /thank|success|confirm|complete|receipt|received|placed|submitted|welcome/i;

/** Carries out the action. Returns a note when it couldn't be done, and where the click landed. The guide of a walk (walk.ts in the runner) acts through it too. */
export async function perform(act: Act, b: Browser, p: Pick<Persona, "need" | "age">, step: number): Promise<{ note: string | null; point?: Point }> {
  const keyboard = p.need === "keyboardOnly", pointing = ["click", "hover", "type", "choose"].includes(act.action);
  if (pointing && keyboard && act.action !== "type") return { note: "You don't use a mouse. Use tab, enter, escape or scrolling." };
  const point = landing(act, b.device, p, step);
  switch (act.action) {
    case "click": {
      const options = await b.options(point);
      if (options.length) return { note: `The list offers: ${options.join("; ")}. Use choose to pick one.`, point };
      await b.click(point);
      return { note: null, point };
    }
    case "hover": await b.hover(point); return { note: null, point };
    case "type":
      if (keyboard) return { note: (await b.type(act.text)) ? null : "No text field is selected, so nothing was typed." };
      await b.click(point);
      await wait(250);
      return { note: (await b.type(act.text)) ? null : "That isn't a text field, so nothing was typed.", point };
    case "choose": return { note: (await b.choose(act.text, point)) ? null : "That option isn't in a list there.", point };
    case "scroll_down": await b.scroll(0.85); break;
    case "scroll_up": await b.scroll(-0.85); break;
    case "back": return { note: (await b.back()) ? null : "There is no previous page." };
    case "tab": for (let n = 0; n < Math.min(Math.max(act.count, 1), 15); n++) await b.press("tab"); break;
    case "enter": case "escape": await b.press(act.action); break;
    case "list": await b.open(CHOICES); break;
    case "wait": await wait(2000);
  }
  return { note: null };
}

/** How often a visitor or the analyst is asked again after an answer that can't be read. */
export const MOST_AGAIN = 2;
/** After this many looks in a row with nothing to read, someone who hears the page has no way to go on. */
const SILENT_LOOKS = 3;

/** The act tool with one more field, which comes first so the thought is in the visitor's language before it is in English. */
const ownWords = (act: typeof text.act) => ({ ...act, input_schema: { ...act.input_schema, properties: { own_words: { type: "string", description: "What they mutter, in their own language" }, ...act.input_schema.properties }, required: ["own_words", ...act.input_schema.required] } });

export type VisitTools = {
  /** A page that crashes is played again, since the machine may have run out of memory. False on that second try: then it is the page. */ crashIsOurs?: boolean;
  setup: Setup; brain: Brain; browsers: Browsers; signal: AbortSignal;
  save(jpeg: Uint8Array, name: string): Promise<void>; update(v: Visit): void;
  /** What the site is for, told only to visitors who have been there before. */
  purpose?: string;
  /** What the test is about, for the habits people have. */
  topics?: readonly Topic[];
  /** In a battle, the websites that can be visited. Without them, all it has. */
  sites?: OpenSite[];
};

const ourCrash = () => new OwnFault("The page crashed in climbOS’s browser.");
export async function playVisit(start: Visit, t: VisitTools): Promise<Visit> {
  // A visit cut short by a restart begins again: its browser is gone.
  const visit: Visit = { ...start, steps: [], leaveReason: "not_leaving", interview: undefined, chose: undefined, reachedAt: undefined, onScreen: undefined, patienceLeft: 100, status: { browsing: {} } };
  const p = visit.persona, kind = kindOf(t.setup), place = kind.place ?? kind.noun, own = speaksOwn(t.setup, p), locale = own ? localeOf(p) : undefined;
  // Only a kind with a look or a version per reader says so, so a website's browser is opened exactly as before. One whose blanks are filled in has a version per reader too.
  const { battle } = t.setup, sites = battle && placed(t.sites ?? battle.sites, buyerNo(visit));
  // The list has no addresses then, and nobody is told of any.
  const bare = !!sites && namesOnly(sites), study = bare ? kind.study.replace("a name and an address for each", "a name for each") : kind.study;
  const told = kind.rotates || takesBlanks(kind.type), seenAs = { ...(kind.dark ? { dark: prefersDark(p) } : {}), ...(told ? { reader: p.id } : {}), ...(sites ? { sites } : {}) };
  const b = await (kind.dark || told || sites ? t.browsers(visit.device, p.need, t.signal, locale, seenAs) : t.browsers(visit.device, p.need, t.signal, locale));
  const show = () => t.update(structuredClone(visit));
  try {
    show();
    const { condition, goal } = t.setup, slower = condition === "slow" ? SLOWER : 0, reader = p.need === "screenReader" && b.heard && b.focusOn && b.pressOn ? new Reader(b, kind.own, async () => ({ picture: await b.picture(), y: (await b.state()).y })) : null, look = async () => { if (condition === "largeText" && !reader) await b.enlarge?.(); return await b.picture(); };
    // Whether someone got there is seen by climbOS, not asked. `step` counts the actions it took.
    const arrived = async (url: string, step: number) => {
      if (visit.reachedAt !== undefined || !(goal?.page || goal?.text) || (goal.page && !onPage(url, goal.page))) return;
      if (!goal.text || (await b.shows?.(goal.text))) visit.reachedAt = step;
    };
    // Whether a tested post was ever on the screen is looked at too. One screen that can't be read leaves it unknown, unless the post shows later.
    let unread = false;
    const passed = async () => {
      if (reader && kind.own) { visit.onScreen = visit.onScreen || reader.meets; return; }
      if (!kind.own || visit.onScreen || !b.sees) return;
      const there = await b.sees(kind.own);
      unread ||= there === null;
      visit.onScreen = there || (unread ? undefined : false);
    };
    let load = (await b.open(sites ? CHOICES : t.setup.url)) + slower, picture = await look().catch((e: unknown) => { throw b.crashed ? (t.crashIsOurs ? ourCrash() : new Error("The page crashed as it opened.")) : e; }), page = await b.state();
    await reader?.listen(page);
    await arrived(page.url, 0);
    await passed();
    let patience = new Patience(p, kind.pace);
    // In a battle each website has patience of its own: fresh, but less for each one after the first. The list wears nobody out. `here` is the website they are on, or null.
    const kept = new Map<string, Patience>();
    let here: string | null = null;
    const arriveAt = (at: Page) => {
      const site = at.site !== undefined ? at.site : siteAt(at.url, sites!, here);
      if (site === here) return;
      here = site;
      if (site === null) return;
      const had = kept.get(site);
      had?.again(SECOND_LOOK);
      patience = had ?? new Patience(p, kind.pace, FRESH[Math.min(kept.size, FRESH.length - 1)]);
      kept.set(site, patience);
      visit.patienceLeft = Math.trunc(patience.left);
    };
    /** The screen in words: their list, with how much of it is on screen when it goes on below, or how far down a page they are and how much patience they have for it. */
    const tell = (wait: number | null) => (sites && here === null ? [onYourList, ...(!reader && page.height > page.view + 20 ? [position(page)] : [])].join(" ") : describe(page, wait, patience, !!reader));
    // The first block is the same for every visitor, so they share its cached copy.
    const system: Block[] = [{ ...textBlock(reader ? heardStudy(study) : study), cache_control: { type: "ephemeral" } }, textBlock(person(p, visit.device, kind.wants, kind, t.topics) + workplace(t.setup, p) + (own ? thinking(p, kind) : "") + (visit.soundOff ? "\n\nYour sound is off, so you hear nothing a page plays." : ""))];
    const tool = !reader ? kind.act : sites ? listed(heardAct(text.act)) : heardAct(kind.act), acts = own ? ownWords(tool) : tool, tools = [acts, ...(kind.choose ? [kind.choose] : []), kind.interview] as unknown as Schema[];
    // The page as they get it: a picture, or what is read out and never both.
    const shown = (words: string): Json => (reader ? [textBlock(`${words}\n\n${reader.said}`)] : [textBlock(words), imageBlock(picture.jpeg)]) as Json;
    const setting = reader && condition === "largeText" ? "" : circumstance(t.setup, t.purpose);
    // This conversation is only ever added to: Claude's thinking blocks are valid only with their exact history.
    const start = kind.opening(t.setup, visit.situation) + (t.setup.copy ? aCopy(t.setup.copy) : ""), opening = reader ? heardStudy(start) : start;
    const messages: Message[] = [{ role: "user", content: shown(`${opening}${setting}${/* What they remember is the team's own website. */ sites ? "" : recall(t.setup, p)}\n\n${tell(load)}`) }];
    const answer = (id: string, content: Json, wrong = false) => messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: id, ...(wrong ? { is_error: true } : {}), content }] });

    // What would stop them and what they expected are extras: Claude always answers them, and an answer without them, from a chat app, is no reason to lose the visit.
    const closing = kind.expects ? { input_schema: { ...kind.interview.input_schema, required: text.interview.input_schema.required } } : kind.interview;
    const ask = async <T>(tool: "act" | "choose" | "interview", wrongly: (input: T) => string | null = () => null): Promise<{ id: string; input: T }> => {
      let limit = 6000, wrong = 0;
      for (let n = 0; n < 4 + wrong; n++) {
        const reply = await t.brain.send({ model: t.setup.visitorModel, job: "visitors", system, messages, tools, schema: null, effort: "low", maxTokens: limit }, t.signal);
        if (reply.stopReason === "refusal") throw declined();
        if (reply.stopReason === "max_tokens") { limit *= 2; continue; }
        if (!reply.content.length) continue;
        messages.push({ role: "assistant", content: reply.content as Json });
        const use = reply.content.find((c) => c.type === "tool_use");
        if (!use) { messages.push({ role: "user", content: `Use the ${tool} tool now.` }); continue; }
        if (use.name !== tool) { answer(String(use.id), `Use the ${tool} tool now.`, true); continue; }
        const why = problem(use.input, (tool === "act" ? acts : tool === "choose" ? kind.choose! : closing).input_schema as unknown as Schema, tool), said = why ? null : wrongly(use.input as T);
        // One bad answer isn't worth a visit that is paid for already.
        if (why) { if (++wrong > MOST_AGAIN) throw unreadable(); answer(String(use.id), `That can't be read: ${cutUnits(why, 300)} Use the ${tool} tool again.`, true); continue; }
        if (said) { if (++wrong > MOST_AGAIN) throw unreadable(); answer(String(use.id), said, true); continue; }
        return { id: String(use.id), input: use.input as T };
      }
      throw unreadable();
    };

    // A sequence is met over several days. Closing one day's inbox, or the day's last step, leads to the next one with fresh patience, in the same conversation.
    let today = 0;
    const moveOn = async (on: { path: string; told: string }, id: string, notes: string[]) => {
      load = (await b.open(new URL(on.path, visit.steps[0]!.url).href)) + slower;
      picture = await look();
      page = await b.state();
      b.takeEvents();
      patience = new Patience(p, kind.pace);
      visit.patienceLeft = 100;
      today = 0;
      await reader?.listen(page);
      await arrived(page.url, visit.steps.length);
      await passed();
      show();
      answer(id, shown([...notes, on.told, describe(page, load, patience, !!reader)].join(" ")));
    };

    /** Back to the list for a buyer who has had enough of a website, with what was still to be said about their last step. */
    const backToList = async (id: string, notes: string[], why: string) => {
      load = await b.open(CHOICES);
      picture = await look();
      page = await b.state();
      b.takeEvents();
      arriveAt(page);
      await reader?.listen(page);
      answer(id, shown([...notes, why, tell(null)].join(" ")));
    };

    let ending = "", pending = "", playing = false;
    while (!ending) {
      const { id, input: { expects, ...act } } = await ask<Act>("act");
      pending = id;
      const index = visit.steps.length, first = kind.expects && !index ? expected(expects) : undefined, file = `${visit.id}-${String(index).padStart(2, "0")}.jpg`;
      // It goes up while they act. The step is only told of once it is there.
      const kept = t.save(picture.jpeg, file);
      kept.catch(() => {});
      const step: Step = { index, url: page.url, pageTitle: page.title, act: first ? { ...act, expects: first } : act, screenshot: file, nothingHappened: false, ...(here !== null ? { site: here } : {}), ...(reader ? { heard: cutText(reader.said, MOST_HEARD_KEPT) } : page.height > 0 ? { scrolled: page.y, pageHeight: page.height, windowHeight: page.view } : {}) };
      if (act.action === "leave") {
        await kept;
        visit.steps.push(step);
        const on = kind.next?.(t.setup, visit);
        if (on) { await moveOn(on, id, []); continue; }
        visit.leaveReason = act.leave_reason === "not_leaving" ? "satisfied" : act.leave_reason;
        // Where the copy ends, their word that they were about to go on is all there can be. It counts from the last press that led out of it.
        const out = t.setup.copy?.ends && goal && visit.leaveReason === "task_done" ? visit.steps.findLastIndex((s) => s.copy === "control" || s.copy === "page") : -1;
        if (out >= 0) visit.reachedAt ??= out + 1;
        ending = sites ? "" : `You closed the ${place}.`;
        break;
      }
      const before = { picture, page }, started = Date.now();
      const done: HeardDone & { point?: Point } = (await reader?.perform(act)) ?? (await perform(act, b, p, index)), { note, point } = done;
      if (point) step.point = [point.x, point.y];
            load = await b.settle(started);
      // A page that crashed has no picture any more. They last saw the one before, and leave below.
      picture = await look().catch((e: unknown) => { if (b.crashed) return before.picture; throw e; });
      if (b.crashed && t.crashIsOurs) { await kept.catch(() => {}); throw ourCrash(); }
      page = await b.state();
      const heard = await reader?.listen(page);
      const events = b.takeEvents(), moved = page.url !== before.page.url;
      // A jump within the page changes only what follows the #. Nothing loads, so the time until the page went quiet is climbOS's own.
      const loaded = moved && page.url.split("#")[0] !== before.page.url.split("#")[0];
      // A copy's pages load as fast as climbOS serves them.
      if (loaded && t.setup.copy) load = 0; else if (loaded) step.loadSeconds = load += slower; else if (moved) load = 0;
      // A page takes its sound with it when it goes.
      if (loaded && events.sound !== "on") playing = false;
      const sound: "on" | "off" | null = events.sound && (events.sound === "on") !== playing ? events.sound : null;
      if (sound) { step.sound = sound; playing = sound === "on"; }
      const reach = done.unreached ? otherWay(done.around, moved ? page.url : null, before.page.url) : "same";
      if (reach !== "same") { step[reach === "none" ? "outOfReach" : "maybeOutOfReach"] = true; if (done.pressed) step.pressed = sayWhat(done.pressed); }
      await arrived(page.url, index + 1);
      await passed();
      if (events.stopped !== null) {
        step.stoppedAt = events.stopped;
        if (goal && visit.reachedAt === undefined && AFTER.test(`${goal.page ?? ""} ${goal.text ?? ""}`)) visit.reachedAt = index + 1;
      }
      if (events.busy) step.busy = events.busy;
      // A name on the list whose website didn't open was no dead click: they are told why.
      const told = !!sites && (!!events.busy || events.loadError !== null);
      const quiet = !b.crashed && !told && ["click", "choose", "enter", "back"].includes(act.action) && !moved && events.stopped === null && events.dialog === null && !sound && note === null
        && !differs(picture, (done.before ?? before).picture) && page.y === (done.before?.y ?? before.page.y) && page.mark === before.page.mark && !done.reading && !heard?.changed;
      // Nothing in a picture or a document can open. A press on it shows what they wanted, and is no fault of it.
      const still = !!(t.setup.subject && kind.still?.(t.setup.subject));
      step.nothingHappened = quiet && !still && !t.setup.copy;
      // What only changed on the screen is silence to someone who hears the page.
      const silent = !!heard && !b.crashed && !told && ["click", "choose", "enter", "back"].includes(act.action) && !moved && events.stopped === null && events.dialog === null && !sound && note === null && !done.reading && !heard.changed;
      // Nobody can tell whether what they pressed would have answered on the website itself.
      const { copy } = t.setup, missed = copy && (before.page.absent ? "nowhere" as const : page.absent ? "page" as const : (heard ? silent : quiet) ? "control" as const : undefined);
      if (missed) step.copy = missed;
      if (missed && copy?.ends && goal && visit.reachedAt === undefined && goesOn(act.target)) visit.reachedAt = index + 1;
      await kept;
      visit.steps.push(step);
      const failed = (heard ? silent && !still && !missed : step.nothingHappened) || events.loadError !== null;
      // What isn't there costs nobody anything. The limit on steps still ends a visit that never leaves it.
      if (!sites && !missed) patience.spend(act.mood, failed, loaded && !copy ? load : 0);
      else if (sites) {
        // What they did is paid for where they did it, and the wait for another website by the patience for that one.
        const from = here, spent = patience;
        arriveAt(page);
        const stayed = from === here;
        if (from !== null) spent.spend(act.mood, failed, stayed && loaded ? load : 0);
        if (!stayed && here !== null && loaded) patience.wait(load);
      }
      visit.patienceLeft = Math.trunc(patience.left);
      show();

      const notes: string[] = [];
      if (note) notes.push(note);
      if (still && (heard ? silent : quiet)) notes.push(`This ${kind.noun} is shown as a picture, so nothing opens. What you pressed is written down.`);
      else if (missed) notes.push(page.absent ? NOT_IN_COPY : missed === "control" ? NO_ANSWER_HERE : "You are back in the saved copy.");
      else if (heard ? silent : step.nothingHappened) notes.push(heard ? "The screen reader said nothing new." : "Nothing seems to have happened.");
      for (const words of heard?.announced ?? []) notes.push(`The screen reader says: “${words}”.`);
      // The label may be one that only shows, so someone who hears the page is told the name they heard.
      if (events.stopped !== null) notes.push(`You pressed ${!reader ? `“${events.stopped}”` : done.pressed?.name ? `“${done.pressed.name}”` : done.pressed ? "a button with no name" : "the final button"}. The study stops it here, so count that press as done.`);
      if (events.dialog !== null) notes.push(`A message popped up and was closed: “${cutUnits(events.dialog, 200)}”`);
      if (sound && !visit.soundOff) notes.push(sound === "on" ? "The page has started playing sound." : "The sound has stopped.");
      if (events.loadError) notes.push(`The page didn't load: ${events.loadError}`);
      if (events.busy) notes.push(busyNow);
      if (b.crashed) notes.push("The page crashed.");
      if (condition === "interrupted" && visit.steps.length === CALLED_AWAY_AFTER) notes.push(reader ? heardAway : calledAway);
      const mute = reader !== null && reader.empty >= SILENT_LOOKS;
      const most = visit.steps.length >= (kind.steps ?? MOST_STEPS);
      if (sites && !b.crashed && !most && here !== null && (mute || patience.isGone)) await backToList(id, notes, mute ? nothingRead : hadEnough(patience.wornOut));
      else if (sites && (b.crashed || most)) {
        visit.leaveReason = b.crashed ? "broken" : "time_up";
        ending = [...notes, searchOver].join(" ");
      } else if (mute && !b.crashed) {
        visit.leaveReason = "broken";
        ending = [...notes, `The screen reader found nothing to read, so there was no way to go on. You closed the ${place}.`].join(" ");
      } else if ((patience.isGone && !sites) || b.crashed || most) {
        // A kind with a clock of its own says that time was up, unless the person had enough first. A document or a job site says the study stopped it.
        const timeUp = patience.isGone || b.crashed ? undefined : kind.timeUp ?? (byLimit(kind) ? `You have to stop here, and you closed the ${place}.` : undefined);
        visit.leaveReason = b.crashed ? "broken" : timeUp ? "time_up" : patience.wornOut ? "ran_out_of_patience" : "seen_enough";
        ending = [...notes, b.crashed ? `You closed the ${place}.` : timeUp ?? (patience.wornOut ? `You've had enough and closed the ${place}.` : `You've seen enough and closed the ${place}.`)].join(" ");
      } else if (kind.daySteps && ++today >= kind.daySteps) {
        // A page is on record only once someone acts on it, so what the day's last step opened is given one more. The page that says they left the list always is, and nobody who has just left gets the next email.
        const on = kind.next?.(t.setup, visit), stays = on && kind.next?.(t.setup, { ...visit, steps: [...visit.steps, { ...step, url: page.url }] });
        if (moved && (today === kind.daySteps || (on && !stays && today === kind.daySteps + 1))) answer(id, shown([...notes, describe(page, load, patience, !!reader)].join(" ")));
        else if (on && stays) await moveOn(on, id, notes);
        else { visit.leaveReason = "time_up"; ending = [...notes, `You have to stop here, and you closed the ${place}.`].join(" "); }
      } else {
        notes.push(tell(moved ? load : null));
        answer(id, shown(notes.join(" ")));
      }
    }
    visit.status = { interview: {} };
    show();
    await b.close(); // the questions need no browser
    const about = t.setup.subject && kind.closing?.(t.setup.subject);
    const byStudy = stoppedByStudy(visit.steps.flatMap((s) => (s.stoppedAt == null ? [] : [reader ? "the final button" : s.stoppedAt]))) + (visit.leaveReason === "bot_check" ? stoppedByRobots : "") + missedInCopy(visit);
    if (sites) {
      // The choice comes before the questions, so none of them can change it.
      const opened = openedBy(t.setup, visit), names = namesOf(sites);
      answer(pending, `${ending ? `${ending} ` : ""}${chooseNow}${byStudy}`);
      const choice = () => ask<Choice>("choose", (c) => (meant(sites, c.site) === undefined ? notListed(cutText(c.site.trim(), 80)) : null));
      let { id, input } = await choice();
      const unseen = meant(sites, input.site);
      // Once: it may be a slip, and it may be what they'd really do.
      if (unseen && !opened.has(unseen)) { answer(id, neverOpened(names.get(unseen)!, bare)); ({ id, input } = await choice()); }
      visit.chose = choiceOf(sites, opened, input);
      answer(id, over(decided));
    } else answer(pending, over(ending) + byStudy + (about ? `\n\n${about}` : "") + (kind.expects ? closingAsks(visit.steps[0]?.act.expects) : ""));
    visit.interview = tidied((await ask<Interview>("interview")).input);
    visit.status = { finished: {} };
    show();
    return visit;
  } catch (e) { throw b.died && !t.signal.aborted && !(e instanceof ClaudeError) ? new OwnFault("climbOS’s browser stopped.") : e;
  } finally { await b.close().catch(() => {}); }
}
