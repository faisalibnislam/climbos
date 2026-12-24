// What people did in a sequence, on a shelf, with an AI answer, with pieces of writing and with a support reply. Read from the pages they stood on and their closing answers. No extra question is asked of them.
import { neverReached, noticedAd } from "./ad.ts";
import { BOARD_OTHERS, boardPlace } from "./doc.ts";
import { figureQuote as quote, figureWho as who, spokenNumbers as spoken, FINDING, stoppedByLimit } from "./docActs.ts";
import { block, escapeHtml as e, plural, type FaceSource } from "./figures.ts";
import { INBOX, inboxActs, scenePath, stepBefore, underPath } from "./inbox.ts";
import { kindOf } from "./kinds/index.ts";
import { dayOf, dayPath, exchangeFor, exchangesOf, firstNamed, inDay, mentions, ordinaryName, piecesOf, readAsk, readSeries, SHELF } from "./more.ts";
import { figureNote as note, figureRow as row, isFinding, leftNote } from "./social.ts";
import { cutText } from "./post.ts";
import { completed, madeSince, title, type Asked, type Intent, type Persona, type Run, type Setup, type Visit } from "./types.ts";

const pathsOf = (v: Visit) => v.steps.map((s) => scenePath(s.url));
const typeOf = (setup: Setup) => kindOf(setup).type;

// A sequence.
/** A visit cut to one day, with the day taken off each address, so it reads as a test of a single email does. */
export const dayVisit = (v: Visit, day: number): Visit => ({
  ...v, steps: v.steps.filter((s) => dayOf(scenePath(s.url)) === day).map((s) => ({ ...s, url: s.url.replace(/^([a-z]+:\/\/[^/?#]*)\/d\/\d+(?=[/?#]|$)/i, (_all, site: string) => site) })),
});
/** `openedAt` is the step an email was opened from. `clicked` is how many of its links were followed. */
export type SeriesActs = { days: { day: number; shown: boolean; opened: boolean; openedAt: number | null; clicked: number; replied: boolean }[]; stopped: { day: number; how: "unsubscribed" | "spam" } | null; lastOpened: number | null };
/** Where someone left the list: the first page that says so. */
const leftList = (v: Visit) => {
  const paths = pathsOf(v), at = paths.findIndex((p) => inDay(p).startsWith(INBOX.unsubscribe) || underPath(inDay(p), INBOX.spam));
  return at < 0 ? null : { at, day: dayOf(paths[at]!), how: underPath(inDay(paths[at]!), INBOX.spam) ? ("spam" as const) : ("unsubscribed" as const) };
};
export function seriesActs(v: Visit, emails: number): SeriesActs {
  const paths = pathsOf(v), left = leftList(v);
  const days = Array.from({ length: emails }, (_, i) => {
    const day = i + 1, acts = inboxActs(dayVisit(v, day)), at = paths.findIndex((p) => dayOf(p) === day && underPath(inDay(p), INBOX.email));
    return { day, shown: paths.some((p) => dayOf(p) === day), opened: acts.opened, openedAt: at < 0 ? null : stepBefore(v, at), clicked: acts.clicks, replied: acts.replied };
  });
  return { days, stopped: left && { day: left.day, how: left.how }, lastOpened: days.findLast((d) => d.opened)?.day ?? null };
}

/** Where a reader who closed the inbox goes next, and what they are told there. Null when no day is left for them, or they left the list that day. */
export function seriesNext(setup: Setup, visit: Visit): { path: string; told: string } | null {
  const last = visit.steps.at(-1);
  if (!setup.subject || !last) return null;
  const { gaps, inbox } = readSeries(setup.subject), day = dayOf(scenePath(last.url));
  if (day >= gaps.length || leftList(dayVisit(visit, day))) return null;
  // Sending tools stop a sequence to a stranger when they answer. A newsletter's goes on.
  if (inbox === "work" && inboxActs(visit).replied) return null;
  const wait = gaps[day]! - gaps[day - 1]!;
  return { path: `${dayPath(day + 1)}/`, told: `It is ${wait === 0 ? "later the same day" : wait === 1 ? "the next day" : `${wait} days later`}. This is your inbox again.` };
}

/** Whether someone answered a sequence to strangers, so the rest was never sent to them. */
export const answeredIt = (setup: Setup, v: Visit) => setup.subject?.type === "sequence" && readSeries(setup.subject).inbox === "work" && inboxActs(v).replied;
/** Whether someone's patience ran out before the last email reached them. They stay on the list and stop opening, which is their choice and no lack of steps. */
export const outOfPatience = (v: Visit, emails: number) => (v.leaveReason === "ran_out_of_patience" || v.leaveReason === "seen_enough") && !leftList(v) && !seriesActs(v, emails).days.at(-1)?.shown;

/** `stoppedOpening` ran out of patience before the last email, and `cutShort` met the study's step limit before it. `subject` is empty for an email nobody opened. `shown` leaves out who had stopped before that day. `step` opens the replay where the first person who left the list there did so. `stillThere` was shown the last email and didn't leave the list. */
export type SeriesSummary = { readers: number; emails: { n: number; subject: string; shown: number; opened: number; clicked: number; replied: number; stoppedHere: number; step: { visitor: string; step: number } | null }[]; stillThere: number; stoppedOpening: number; cutShort: number };
export function seriesSummary(run: Run): SeriesSummary | null {
  if (typeOf(run.setup) !== "sequence") return null;
  const count = readSeries(run.setup.subject!).gaps.length, done = completed(run).map((v) => ({ v, acts: seriesActs(v, count), left: leftList(v) }));
  const emails = Array.from({ length: count }, (_, i) => {
    const n = i + 1, on = done.map((d) => d.acts.days[i]!), leavers = done.filter((d) => d.left?.day === n), first = leavers[0];
    const named = done.flatMap((d) => d.v.steps.filter((s) => { const p = scenePath(s.url); return dayOf(p) === n && inDay(p) === INBOX.email && s.pageTitle.trim(); }))[0]?.pageTitle.trim() ?? "";
    return {
      n, subject: named.replace(/^Email \d+ of \d+:\s*/, ""), shown: on.filter((d) => d.shown).length, opened: on.filter((d) => d.opened).length, clicked: on.filter((d) => d.clicked > 0).length, replied: on.filter((d) => d.replied).length,
      stoppedHere: leavers.length, step: first ? { visitor: first.v.id, step: stepBefore(first.v, first.left!.at) } : null,
    };
  });
  return { readers: done.length, emails, stillThere: count ? done.filter((d) => (d.acts.days.at(-1)!.shown || answeredIt(run.setup, d.v)) && !d.left).length : 0, stoppedOpening: done.filter((d) => outOfPatience(d.v, count) && !answeredIt(run.setup, d.v)).length, cutShort: done.filter((d) => !d.left && !d.acts.days.at(-1)?.shown && stoppedByLimit(run.setup, d.v)).length };
}

// An app store's results and a video app's suggestions.
/** `openedAt` is the step the tested one was opened from. `others` is how many other apps or videos were opened, and `shots` how many of its pictures. */
export type ShelfActs = { opened: boolean; openedAt: number | null; got: boolean; watched: boolean; sound: boolean; saved: boolean; shots: number; others: number; first: "own" | "other" | null };
export function shelfActs(v: Visit): ShelfActs {
  const paths = pathsOf(v), on = (page: string) => paths.some((p) => underPath(p, page)), other = (p: string) => /^\/item\/([1-9]\d*)(?:\/|$)/.exec(p)?.[1], at = paths.findIndex((p) => underPath(p, SHELF.own));
  const first = paths.find((p) => underPath(p, SHELF.own) || other(p));
  return {
    opened: at >= 0, openedAt: at < 0 ? null : stepBefore(v, at), got: on(SHELF.get), watched: on(SHELF.watch), sound: on(SHELF.sound), saved: on(SHELF.save),
    shots: new Set(paths.filter((p) => p.startsWith(SHELF.shot))).size, others: new Set(paths.flatMap((p) => other(p) ?? [])).size, first: first === undefined ? null : underPath(first, SHELF.own) ? "own" : "other",
  };
}
/** `nothing` opened neither the tested one nor another. */
export type ShelfSummary = { people: number; opened: number; got: number; watched: number; others: number; nothing: number };
export function shelfSummary(run: Run): ShelfSummary | null {
  if (kindOf(run.setup).scene !== "shelf") return null;
  const done = completed(run).map(shelfActs), n = (f: (a: ShelfActs) => boolean) => done.filter(f).length;
  return { people: done.length, opened: n((a) => a.opened), got: n((a) => a.got), watched: n((a) => a.watched), others: n((a) => a.others > 0), nothing: n((a) => !a.opened && !a.others) };
}

// An AI assistant's answers.
/** `at` is when the first was asked. `mayMiscount` is a brand that is also an everyday word, so a sentence starting with it counts as naming it. */
export type AnswerSummary = { asked: number; named: number; first: number; searched: number; rivals: { name: string; answers: number; first: number }[]; at: string; model: string; mayMiscount: boolean; people: { persona: Persona; question: string; named: boolean; intent: Intent | null }[]; /** Those the assistant gave no answer, who are in no count. */ leftOut: { persona: Persona; question: string; why: string }[] };
export function answerSummary(run: Run): AnswerSummary | null {
  if (typeOf(run.setup) !== "aiAnswer") return null;
  const { brand, rivals } = readAsk(run.setup.subject!), got = run.visits.flatMap((v) => { const a = run.answers?.[v.id]; return a ? [{ v, a }] : []; });
  if (!got.length) return null;
  const firsts = got.map(({ a }) => firstNamed(a.answer, [brand, ...rivals])), named = ({ a }: (typeof got)[number]) => mentions(a.answer, brand) > 0;
  return {
    asked: got.length, named: got.filter(named).length, first: firsts.filter((f) => f === brand).length, searched: got.filter(({ a }) => a.searches > 0).length,
    rivals: rivals.map((name) => ({ name, answers: got.filter(({ a }) => mentions(a.answer, name) > 0).length, first: firsts.filter((f) => f === name).length })),
    at: got.map(({ a }) => a.at).sort()[0]!, model: got[0]!.a.model, mayMiscount: ordinaryName(brand, got.map(({ a }) => a.answer)),
    people: got.map((g) => ({ persona: g.v.persona, question: g.a.question, named: named(g), intent: g.v.interview?.intent ?? null })),
    leftOut: run.visits.flatMap((v) => ("failed" in v.status && !run.answers?.[v.id] ? [{ persona: v.persona, question: v.situation, why: v.status.failed._0 }] : [])),
  };
}

// Pieces of a company's writing.
type Said = { persona: Persona; text: string };
/** `heard` said something sounded different. `unplaced` are those of them whose words fit no piece, and `words` is everything said that fits none. */
export type VoiceSummary = { readers: number; heard: number; unplaced: number; words: Said[]; pieces: { title: string; flagged: number; quotes: Said[] }[] };
/** Words without what a quote may change: spaces, case and the shape of quotation marks. */
const bare = (s: string) => s.toLowerCase().replace(/[“”„«»]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const wordsIn = (s: string) => (bare(s).match(/[\p{L}\p{N}\p{M}]+/gu) ?? []).map((w) => (w.length > 3 ? w.replace(/s$/, "") : w));
/** What a title can be called without, and what says nothing about which piece is meant. */
const LOOSE = new Set(wordsIn("the a an one ones page pages piece pieces text texts part section copy email mail post message our your their this that it its of on for in"));
const ALIKE = /^(?:they|the pieces|these|those|it)?\s*(?:were |was |are )?(?:all|everything|both)\b.*\b(?:alike|same|similar|consistent|one (?:person|voice|writer))\b/;
/** Whether an answer says that nothing sounded different. "None except the second" doesn't. */
/** "I didn't notice any difference", and "no sentence stood out". Whole answers only, so a sentence that goes on to name a change is still heard. */
const UNNOTICED = /^(?:i|we) (?:really |honestly )?(?:didn't|did not|couldn't|could not|don't|do not|can't|cannot) (?:really )?(?:notice|hear|see|find|spot|feel|sense|detect|tell)(?: (?:any|a|the|much|of|real|big|clear)){0,3} (?:differences?|changes?|shifts?|one)(?: (?:in|of) (?:the )?(?:voice|tone|style|writing))?(?: (?:at all|anywhere|between (?:them|the pieces)))?$/;
const UNMARKED = /^(?:no|not a|not one)(?: (?:one|single|particular))? (?:sentence|line|word|phrase|part|page|piece|text|email|section)s? (?:really )?(?:stood out|stands out|stuck out|sounded (?:different|off|odd|wrong|strange|out of place))(?: (?:to me|at all|as different))*$/;
const silent = (s: string) => {
  const t = bare(s).replace(/[^\p{L}\p{N}\p{M}']+/gu, " ").trim().replace(/^no (?=they |these |those |it |all |everything |both |the pieces |nothing|none|i |we )/, "");
  return !t || (!/\b(?:except|but|apart|aside|besides|other than|though|although|however)\b/.test(t) && (/^(?:none|nothing|nope|neither|na|n a|not any)\b|^no(?: (?:pieces?|changes?|differences?))?$|^no one piece\b/.test(t) || ALIKE.test(t) || UNNOTICED.test(t) || UNMARKED.test(t)));
};
/** Up to where an answer turns to the other pieces: "Only Terms sounded off, the rest sounded normal". */
const upToRest = (t: string) => t.split(/[,;.:]|\s[-–—]\s|\b(?:while|whereas|but)\b|\band (?=(?:the (?:others?|rest)|all|every|everything|everyone)\b)/)[0]!;
/** "Only Home sounded normal" names the one piece that was right, so it says nothing against it. "Only Home didn't sound normal" does. */
const praised = (said: string, t = upToRest(said)) => /\bonly\b/.test(t) && /\b(?:normal|natural|right|fine|ok|okay|good|human|consistent|like (?:you|us|them|the (?:company|brand|others|rest)))\b/.test(t) && !/n't\b|\bnot\b|\b(?:less|never)\b/.test(t);
/** The pieces an answer names, by their places: by title, or by words only that piece's title has when it says nothing else. None when it isn't clear which is meant. */
function placed(item: string, titles: string[]): number[] {
  const text = bare(item);
  // A title can hold a comma or an “and” of its own.
  if (praised(titles.reduce((s, t) => (t ? s.replaceAll(t, " it ") : s), text))) return [];
  const named = titles.filter((t) => mentions(text, t)), longest = named.filter((t) => !named.some((o) => o !== t && mentions(o, t)));
  if (longest.length) {
    if (longest.length > 1 && /\b(?:or|either)\b/.test(longest.reduce((s, t) => s.replaceAll(t, " "), text))) return [];
    // "Everything except the careers page" names it and means the others.
    const spared = (t: string) => /(?:\b(?:not|except|excluding|but|besides|unlike|nor|neither|without)|\b(?:apart|aside) from|\bother than|n't)(?: for)?(?: (?:the|our|your|their))?["' ]*$/.test(text.slice(0, text.indexOf(t)));
    return longest.flatMap((t) => { const at = titles.indexOf(t); return at !== titles.lastIndexOf(t) || spared(t) ? [] : [at]; });
  }
  const said = wordsIn(item).filter((w) => !LOOSE.has(w)), fits = titles.flatMap((t, i) => { const own = wordsIn(t); return said.length && said.every((w) => own.includes(w)) ? [i] : []; });
  return fits.length === 1 ? fits : [];
}
export function voiceSummary(run: Run): VoiceSummary | null {
  if (typeOf(run.setup) !== "brandVoice") return null;
  const pieces = piecesOf(run.setup.subject!.text ?? "").map((p) => ({ ...p, bare: bare(p.text) })), titles = pieces.map((p) => bare(p.title));
  const all = completed(run).map((v) => {
    const at = new Set<number>(), words: string[] = [], text = v.interview!.worst.trim().replace(/^["“'‘]+|["”'’]+$/g, "").trim();
    for (const item of v.interview!.could_do) { if (silent(item)) continue; const found = placed(item, titles); for (const i of found) at.add(i); if (!found.length) words.push(item.trim()); }
    // A few letters are in every piece.
    const quoted = silent(text) || bare(text).length < 8 ? -1 : pieces.findIndex((p) => p.bare.includes(bare(text)));
    if (quoted < 0 && !silent(text)) words.push(text);
    return { persona: v.persona, at, words, text, quoted };
  });
  const heard = all.filter((r) => r.at.size || r.quoted >= 0 || r.words.length);
  return {
    readers: all.length, heard: heard.length, unplaced: heard.filter((r) => !r.at.size && r.quoted < 0).length, words: all.flatMap(({ persona, words }) => words.map((text) => ({ persona, text }))),
    pieces: pieces.map((p, i) => ({ title: p.title, flagged: all.filter((r) => r.at.has(i)).length, quotes: all.filter((r) => r.quoted === i).map(({ persona, text }) => ({ persona, text })) })),
  };
}

// Support replies.
/** Said where a support text still holds the marks the scrub put in. */
export const SCRUBBED = "Personal details were taken out before the test. Marks such as [name] stand for them.";
export const scrubbedMarks = (run: Run) => typeOf(run.setup) === "support" && /\[(?:email|phone|card|number|address|link|name)\]/.test(run.setup.subject!.text ?? "");
/** How many must have read a reply before its figure says anything. */
const ENOUGH = 3;
export type SupportSummary = { exchanges: { n: number; readers: number; solved: number; partly: number; not: number; /** Their trust, on average. */ tone: number | null; worries: { persona: Persona; text: string }[] }[] };
export function supportSummary(run: Run): SupportSummary | null {
  if (typeOf(run.setup) !== "support") return null;
  const done = completed(run);
  return { exchanges: exchangesOf(run.setup.subject!.text ?? "").map((_, i) => {
    const here = done.filter((v) => exchangeFor(run.setup, v.persona.id) === i), n = (how: string) => here.filter((v) => v.interview!.task_outcome === how).length;
    return {
      n: i + 1, readers: here.length, solved: n("completed"), partly: n("partly"), not: n("gave_up"), tone: here.length < ENOUGH ? null : here.reduce((sum, v) => sum + v.interview!.trust, 0) / here.length,
      worries: here.flatMap((v) => { const text = v.interview!.worst.trim(); return text && !/^nothing\b/i.test(text) ? [{ persona: v.persona, text }] : []; }),
    };
  }) };
}

/** How a reply's customers answered whether it solved their problem. It is what they thought on reading it: nobody tried it. Reports from before engine 4 called it solved. */
export function solvedRows(run: Pick<Run, "engine">, x: SupportSummary["exchanges"][number]): [name: string, n: number][] {
  const silent = x.readers - x.solved - x.partly - x.not, [all, part, not] = madeSince(run, 4) ? ["Thought this would solve it", "Thought it would solve part of it", "Thought it wouldn’t solve it"] as const : ["Solved their problem", "Solved part of it", "Didn’t solve it"] as const;
  return [[all, x.solved], [part, x.partly], [not, x.not], ...(silent ? [["Couldn’t say", silent] as [string, number]] : [])];
}

/** What one person did, in a line for the report's writer. Only what happened is said. `run` holds the answers. Null for every other kind. */
export function moreLine(setup: Setup, v: Visit, run?: Run): string | null {
  const kind = kindOf(setup), { subject } = setup, said = (parts: (string | false | null)[]) => parts.filter(Boolean).join(", "), limit = stoppedByLimit(setup, v) && "the study's step limit ended the visit";
  if (!subject) return null;
  const which = (n: number[]) => `email${n.length === 1 ? "" : "s"} ${spoken(n)}`;
  if (kind.type === "sequence") {
    const count = readSeries(subject).gaps.length, { days, stopped } = seriesActs(v, count), of = (f: (d: SeriesActs["days"][number]) => boolean) => days.filter(f).map((d) => d.day), opened = of((d) => d.opened), clicked = of((d) => d.clicked > 0), replied = of((d) => d.replied), shown = of((d) => d.shown), left = leftList(v), tired = outOfPatience(v, count);
    return `  in the inbox: ${said([
      opened.length ? `opened ${which(opened)}` : "opened no email", clicked.length > 0 && `clicked a link in ${which(clicked)}`, replied.length > 0 && `replied to ${which(replied)}`,
      stopped && `${stopped.how === "spam" ? "reported" : "unsubscribed on"} email ${stopped.day}${stopped.how === "spam" ? " as spam" : ""} at step ${stepBefore(v, left!.at)}`, tired && `ran out of patience on the day of email ${shown.at(-1) ?? 1} of ${count} and stopped opening the rest`, !stopped && !tired && shown.length > 0 && shown.length < count && `saw the inbox for ${which(shown)} of ${count}`, limit,
    ])}`;
  }
  if (kind.scene === "shelf") {
    const a = shelfActs(v), app = kind.type === "appListing", met = a.opened || (v.onScreen !== false && noticedAd(v) && v.interview?.noticed === true);
    return `  in the ${app ? "store" : "video app"}: ${said([
      `${met ? "saw it" : "it was"} at place ${boardPlace(setup, v.persona.id)} of ${BOARD_OTHERS + 1}`, a.opened ? `opened it at step ${a.openedAt}` : neverReached(v) ? "left before it was on their screen" : "didn't open it",
      a.shots > 0 && `looked at ${plural(a.shots, "picture")}`, a.got && "pressed Get", a.watched && "kept watching", a.watched && (a.sound ? "turned the sound on" : "never turned the sound on"), a.saved && "saved it", a.others > 0 && `opened ${plural(a.others, `other ${app ? "app" : "video"}`)}`, limit,
    ])}`;
  }
  if (kind.type === "aiAnswer") { const a = run?.answers?.[v.id]; return a ? `  asked: “${a.question.replace(/\s+/g, " ").trim()}” · the answer named it: ${mentions(a.answer, readAsk(subject).brand) ? "yes" : "no"}` : null; }
  if (kind.type === "support") { const n = exchangesOf(subject.text ?? "").length; return n ? `  read reply ${exchangeFor(setup, v.persona.id) + 1} of ${n}` : null; }
  return null;
}

const finding = (words: string) => `<p><b>${e(words)}</b> ${FINDING}</p>`, units = (rows: string[], long = false) => `<div class="rf-units${long ? " rf-long" : ""}">${rows.join("")}</div>`, notes = (all: (string | null | false)[]) => all.map((t) => (t ? note(t) : "")).join("");
/** How much of an answer a report holds. */
export const ANSWER_SHOWN = 1500;
/** Where an answer says it read, as words. */
export const sourcesText = (a: Asked) => (a.sources.length ? `Sources: ${a.sources.map((x) => (x.title && x.title !== x.host ? `${x.title} (${x.host})` : x.host)).join(", ")}` : null);
/** `still` is for paper, where nothing opens. */
function answerText(a: Asked, still: boolean): string {
  const shown = cutText(a.answer, ANSWER_SHOWN), sources = sourcesText(a);
  const body = `${note("The assistant’s words")}<div class=rf-answer dir=auto>${e(shown)}</div>${notes([shown.length < a.answer.length && "The answer goes on. This is its start.", sources])}`;
  return still ? `<div class=rf-given>${body}</div>` : `<details class=rf-given><summary>Read the answer</summary>${body}</details>`;
}
/** Only for a report that holds one of these parts: long words break, and a long figure gets a line of its own on a phone. */
export const moreCss = ".rf{overflow-wrap:anywhere}.rf-given{margin:8px 0 0 16px}.rf-answer{white-space:pre-wrap;background:var(--tint);border-radius:8px;padding:10px 14px;margin:6px 0}@media(max-width:720px){.rf-acts .rf-long>div{grid-template-columns:minmax(0,1fr);gap:5px}.rf-acts .rf-long b{text-align:left}}";
type Part = { heading: string; note: string; body: string };
function part(run: Run, from?: FaceSource, assistant?: string, still = false): Part | null {
  const kind = kindOf(run.setup), of = completed(run).length;
  if (!of) return null;
  const shown = `Shown to ${plural(of, kind.reader)}.`, series = seriesSummary(run), shelf = shelfSummary(run), answer = answerSummary(run), voice = voiceSummary(run), support = supportSummary(run);
  if (series?.emails.length) {
    const rows = series.emails.map((m) => row(`Email ${m.n}${m.subject ? `: ${m.subject}` : ""}`, m.opened, of, `${m.shown} of ${of} were shown it, ${m.opened} opened it, ${m.stoppedHere} left the list here`));
    return { heading: "Email by email", note: `${shown} Each day brought the next email.`, body: `${series.emails[0]!.opened ? "" : finding("Nobody opened the first email.")}${units([...rows, row("Still on the list at the end", series.stillThere, of), ...(series.stoppedOpening ? [row("Stopped opening, out of patience", series.stoppedOpening, of)] : [])], true)}${notes([series.cutShort > 0 && `The study’s step limit ended ${plural(series.cutShort, "visit")} before the last email. That isn’t giving up, and they didn’t unsubscribe.`])}` };
  }
  if (shelf) {
    const app = kind.type === "appListing", done = completed(run), known = done.every((v) => v.onScreen !== undefined || shelfActs(v).opened), passed = done.filter((v) => !shelfActs(v).opened && !neverReached(v)).length;
    const halted = done.filter((v) => !shelfActs(v).opened && stoppedByLimit(run.setup, v)).length;
    return {
      heading: `What ${kind.readers} did`, note: `${shown} One person can be in several rows.`,
      body: `${shelf.opened ? "" : isFinding(run) ? finding("Nobody opened it.") : "<p><b>Nobody opened it.</b></p>"}${units([row("Opened it", shelf.opened, of), ...(known ? [row("Passed over it", passed, of)] : []), app ? row("Pressed Get", shelf.got, of) : row("Kept watching", shelf.watched, of), row("Opened others", shelf.others, of)])}${notes([shelf.opened > 0 && `Its ${app ? "icon" : "thumbnail"} is the only real one: the other ${app ? "apps" : "videos"} have drawings. It catches the eye more than it would in a real ${kind.place}, so the share who opened it is likely too high.`, leftNote(run), halted > 0 && `The study’s step limit ended ${plural(halted, "visit")} before it was opened. That isn’t giving up.`, "Its place varied from person to person."])}`,
    };
  }
  if (answer) {
    const { brand } = readAsk(run.setup.subject!), n = answer.asked, lost = answer.leftOut.length, day = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(new Date(answer.at));
    const given = run.visits.flatMap((v) => run.answers?.[v.id] ?? []);
    const people = answer.people.map((p, i) => quote(`“${e(p.question)}”<br>${p.named ? "The answer named it" : "The answer didn’t name it"}${p.named && p.intent ? `. Would they look it up? ${e(title("intent", p.intent))}` : ""}`, p.persona, from) + answerText(given[i]!, still)).join("");
    return {
      heading: "What the assistant said", note: `${plural(n + lost, "question")}, ${n === 1 ? "one answer" : `${n} answers`}.${n === of ? "" : ` ${of} ${of === 1 ? "person" : "people"} finished.`}`,
      body: `${answer.named ? "" : finding("The assistant never named it.")}${units([row(`Named ${brand}`, answer.named, n), row("Named it first", answer.first, n), ...answer.rivals.map((r) => row(`Named ${r.name}`, r.answers, n, `${r.answers} of ${n}, first in ${r.first}`)), row("Searched the web", answer.searched, n)], true)}<h3>What each person asked</h3>${people}${answer.leftOut.map((p) => quote(`“${e(p.question)}”<br>${e(p.why)}`, p.persona, from)).join("")}${notes([lost > 0 && `${lost} ${lost === 1 ? "person" : "people"} ${lost === 1 ? "was" : "were"} left out, because the assistant gave them no answer. They aren’t counted above.`, answer.mayMiscount && `“${brand}” is also an everyday word, so these counts may be off. Read the answers to be sure.`, `Asked on ${day}. The answers came from ${assistant ?? answer.model}.`])}`,
    };
  }
  if (voice?.pieces.length) {
    const quotes = voice.pieces.map((p) => (p.quotes.length ? `<h4>${e(p.title)}</h4>${p.quotes.map((q) => quote(`“${e(q.text)}”`, q.persona, from)).join("")}` : "")).join("");
    return { heading: "Where the voice changed", note: `${shown} Counted is who said a piece sounded as if someone else wrote it.`, body: `${voice.heard ? "" : finding("Nobody heard a change of voice.")}${units([...voice.pieces.map((p) => row(p.title, p.flagged, of)), ...(voice.unplaced ? [row("Heard a change, but not in a piece we could place", voice.unplaced, of)] : [])])}${quotes && `<h3>What sounded least like the rest</h3>${quotes}`}${voice.words.length ? `<h3>What they said that fits no piece</h3>${voice.words.map((q) => quote(`“${e(q.text)}”`, q.persona, from)).join("")}` : ""}` };
  }
  if (support?.exchanges.length) {
    const body = support.exchanges.map((x) => {
      const head = `<h3>Reply ${x.n}</h3>`, worries = x.worries.map((w) => quote(`“${e(w.text)}”`, w.persona, from)).join("");
      return `${head}${x.readers < ENOUGH ? `<p>Too few read it to say.</p>` : units(solvedRows(run, x).map(([name, n]) => row(name, n, x.readers))) + note(`Trust in who wrote it: ${Math.round(x.tone! * 10) / 10} of 5.`)}${worries}`;
    }).join("");
    return { heading: "Reply by reply", note: `${shown} Each read one reply.`, body: `${scrubbedMarks(run) ? note(SCRUBBED) : ""}${body}` };
  }
  return null;
}
/** A shelf's caveat without its line on the open share, which stands right under that figure. Null for other kinds. */
const shelfCaveat = (run: Run) => (kindOf(run.setup).scene === "shelf" ? (kindOf(run.setup).caveat ?? "").replace(/ The \w+ under test .*$/, "") : null);
/** The caveat for the top of a report that holds the part, so the line is there once. Null when the kind's own can stay. */
export const moreCaveat = (run: Run) => (shelfSummary(run)?.opened ? shelfCaveat(run) : null);
/** The same for the overview in the app, whose card says it under "Opened it". */
export const overviewCaution = (run: Run) => moreCaveat(run) ?? undefined;
/** What people did in a test of one of these kinds, ending with what it can't tell. Null for every other kind, and when nobody finished. `assistant` is what a branded report calls the AI assistant, in place of its model's name. */
export function morePart(run: Run, from?: FaceSource, assistant?: string, still = false): Part | null {
  const p = part(run, from, assistant, still);
  return p && { ...p, body: p.body + note(shelfCaveat(run) ?? kindOf(run.setup).caveat) };
}
/** The same as a figure of its own. */
export function moreFigures(run: Run, from?: FaceSource): string {
  const p = morePart(run, from);
  return p ? block(p.heading, p.note, p.body) : "";
}
