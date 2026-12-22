// What readers did with a deck, a proposal, a one-pager or a job post, read from the pages they stood on. No extra question is asked of them.
import { judged, neverReached } from "./ad.ts";
import { BOARD, BOARD_OTHERS, boardPlace, DECK, isLarger, jobRowKey, PAPER, sheetOf } from "./doc.ts";
import { block, escapeHtml as e, mark, plural, portrait, type FaceSource } from "./figures.ts";
import { scenePath, stepBefore, underPath } from "./inbox.ts";
import { byLimit, kindOf } from "./kinds/index.ts";
import { figureNote as note, figureRow as row, isFinding, leftNote } from "./social.ts";
import { completed, ids, title, type Intent, type Mood, type Persona, type Run, type Setup, type Step, type Visit } from "./types.ts";

const pathsOf = (v: Visit) => v.steps.map((s) => scenePath(s.url));

/** `seen` holds the slides or pages someone stood on, in the order they came to them. `leftAt` is the step taken while the last of them was on screen. */
export type SheetActs = { seen: number[]; reached: number; of: number | null; finished: boolean; list: boolean; leftOn: number | null; leftAt: number | null };
/** What a scene calls a slide or a page in its title: which one, of how many, and its own title. */
const titleOf = (s: Step) => { const t = isLarger(scenePath(s.url)) ? s.pageTitle.replace(/, larger$/, "") : s.pageTitle; const m = /^(?:Slide|Page) (\d+) of (\d+)(?::\s*([\s\S]*))?$/.exec(t.trim()); return m && { n: Number(m[1]), of: Number(m[2]), title: (m[3] ?? "").trim() }; };
export function sheetActs(v: Visit): SheetActs {
  const paths = pathsOf(v), on = paths.map(sheetOf), seen = [...new Set(on.flatMap((n) => n ?? []))], reached = Math.max(0, ...seen), last = on.findLastIndex((n) => n !== null);
  const of = v.steps.reduce<number | null>((found, s) => found ?? titleOf(s)?.of ?? null, null);
  return { seen, reached, of, finished: paths.includes(DECK.end) || (of !== null && reached >= of), list: paths.includes(DECK.all) || paths.includes(PAPER.contents), leftOn: last < 0 ? null : on[last]!, leftAt: last < 0 ? null : v.steps[last]!.index };
}

/** Whether climbOS's own limit on steps ended a visit to a document or a job site: the visit records that its time was up, and these have no clock of their own. */
export const stoppedByLimit = (setup: Setup, v: Visit): boolean => byLimit(kindOf(setup)) && v.leaveReason === "time_up";
/** What the checks say when only the first pages of a file were shown. Null when all of it was, or nobody knows. */
export const cutNote = (run: Run): string | null => run.audit?.checks.find((c) => c.id === "cut" && c.result === "warning")?.detail ?? null;

/** `leftHere` doesn't count someone who went on to the page after the last slide, or whose visit the step limit ended: `stopped` is where those were. `bad` is who was confused, frustrated or bored there. `step` opens the replay where the first person who left was last on it. */
export type SheetSummary = { readers: number; finished: number; list: number; stopped: number[]; sheets: { n: number; title: string; saw: number; leftHere: number; bad: number; step: { visitor: string; step: number } | null }[] };
const BAD: Mood[] = ["confused", "frustrated", "bored"];
function sheetSummary(run: Run): SheetSummary {
  const done = completed(run).map((v) => { const acts = sheetActs(v), paths = pathsOf(v); return { v, acts, on: paths.map(sheetOf), stopped: stoppedByLimit(run.setup, v), left: paths.at(-1) === DECK.end || stoppedByLimit(run.setup, v) ? null : acts.leftOn }; });
  const total = Math.max(0, ...done.map((d) => d.acts.of ?? 0));
  const sheets = Array.from({ length: Math.max(0, ...done.map((d) => d.acts.reached)) }, (_, i) => {
    const n = i + 1, leaver = done.find((d) => d.left === n), steps = done.flatMap((d) => d.v.steps.filter((_s, at) => d.on[at] === n));
    return {
      n, title: steps.map(titleOf).find((t) => t?.n === n && t.title)?.title ?? "", saw: done.filter((d) => d.acts.seen.includes(n)).length, leftHere: done.filter((d) => d.left === n).length,
      bad: done.filter((d) => d.v.steps.some((s, at) => d.on[at] === n && BAD.includes(s.act.mood))).length, step: leaver ? { visitor: leaver.v.id, step: leaver.v.steps[leaver.on.lastIndexOf(n)]!.index } : null,
    };
  });
  return { readers: done.length, finished: done.filter((d) => d.acts.finished || (total > 0 && d.acts.reached >= total)).length, list: done.filter((d) => d.acts.list).length, stopped: done.flatMap((d) => (d.stopped && d.acts.leftOn ? [d.acts.leftOn] : [])).sort((a, b) => a - b), sheets };
}
/** One row per slide, up to the furthest anyone reached. Null for anything but a deck. */
export const deckSummary = (run: Run): SheetSummary | null => (kindOf(run.setup).scene === "slides" ? sheetSummary(run) : null);
/** The same for a proposal's pages. Null for a one-pager, where what stuck matters and not how far someone got. */
export const paperSummary = (run: Run): SheetSummary | null => { const k = kindOf(run.setup); return k.scene === "paper" && !k.timeUp ? sheetSummary(run) : null; };

export type GlanceSummary = { readers: number; timeUp: number; said: { persona: Persona; purpose: string; items: string[] }[] };
/** What each person remembered of something they had half a minute for. Null for a kind without a clock of its own. */
export function glanceSummary(run: Run): GlanceSummary | null {
  if (!kindOf(run.setup).timeUp) return null;
  const done = completed(run);
  return { readers: done.length, timeUp: done.filter((v) => v.leaveReason === "time_up").length, said: done.map((v) => ({ persona: v.persona, purpose: v.interview!.purpose.trim(), items: v.interview!.could_do.map((x) => x.trim()).filter(Boolean) })) };
}

export const SEATS = { decides: "Decides", budget: "Holds the budget", uses: "Would use it", advises: "Advises" } as const;
export type Seat = keyof typeof SEATS;
// An account manager sells, and an air traffic controller holds no budget.
const BUDGET = /financ|accountan|accounting|accounts\b|bookkeep|(?<!(?:traffic|quality|document|stock) )controller|treasur|procure|purchas|\bCFO\b/i;
/** Someone's part in what their company buys. Null when nothing says they have one. */
export function seatOf(p: Persona): Seat | null {
  if (BUDGET.test(p.occupation)) return "budget";
  const buys = p.work?.buys;
  return buys === "influences" ? "advises" : buys === "decides" || buys === "uses" ? buys : null;
}
export type SeatRow = { seat: Seat; people: Persona[]; intents: Record<Intent, number>; worries: { persona: Persona; text: string }[] };
/** What each seat at the table answered and worried about. Null for anything but a proposal. */
export function committee(run: Run): SeatRow[] | null {
  if (!paperSummary(run)) return null;
  const done = completed(run);
  return (Object.keys(SEATS) as Seat[]).flatMap((seat) => {
    const here = done.filter((v) => seatOf(v.persona) === seat), n = (i: Intent) => here.filter((v) => v.interview!.intent === i).length;
    return here.length ? [{ seat, people: here.map((v) => v.persona), intents: { act_now: n("act_now"), maybe_later: n("maybe_later"), unlikely: n("unlikely"), no: n("no") }, worries: here.flatMap((v) => (v.interview!.worst.trim() ? [{ persona: v.persona, text: v.interview!.worst.trim() }] : [])) }] : [];
  });
}

/** `openedAt` is the step the post was opened from. `others` is how many other posts were opened. */
export type BoardActs = { opened: boolean; openedAt: number | null; applied: boolean; saved: boolean; company: boolean; others: number; first: "own" | "other" | null };
export function boardActs(v: Visit): BoardActs {
  const paths = pathsOf(v), own = (p: string) => underPath(p, BOARD.own), other = (p: string) => /^\/job\/([1-9]\d*)(?:\/|$)/.exec(p)?.[1], at = paths.findIndex(own), first = paths.find((p) => own(p) || other(p));
  return {
    opened: at >= 0, openedAt: at < 0 ? null : stepBefore(v, at), applied: paths.some((p) => underPath(p, BOARD.apply)), saved: paths.includes(BOARD.save), company: paths.includes(BOARD.company),
    others: new Set(paths.flatMap((p) => other(p) ?? [])).size, first: first === undefined ? null : own(first) ? "own" : "other",
  };
}
/** `others` is how many people opened another post, and `nothing` how many opened none at all. */
export type BoardSummary = { seekers: number; opened: number; applied: number; saved: number; others: number; nothing: number };
export function boardSummary(run: Run): BoardSummary | null {
  if (kindOf(run.setup).scene !== "board") return null;
  const acts = completed(run).map(boardActs), n = (f: (a: BoardActs) => boolean) => acts.filter(f).length;
  return { seekers: acts.length, opened: n((a) => a.opened), applied: n((a) => a.applied), saved: n((a) => a.saved), others: n((a) => a.others > 0), nothing: n((a) => a.first === null) };
}
export type BoardVersus = { sides: { opened: number; applied: number }[]; people: { persona: Persona; opened: boolean[] }[]; dropped: number; /** How many of those finished every side but left one before reaching it. */ gone: number };
/** Versions of a job post on the same people: those who finished every side and reached the post on each. The rest are left out, and counted. */
export function boardVersus(runs: Run[]): BoardVersus | null {
  if (runs.length < 2 || runs.some((r) => kindOf(r.setup).scene !== "board")) return null;
  const finished = runs.map((r) => new Map(completed(r).map((v) => [v.persona.id, v]))), everyone = new Map(runs.flatMap((r) => r.visits.map((v) => [v.persona.id, v.persona] as const)));
  const all = [...everyone.keys()].filter((id) => finished.every((m) => m.has(id))), keep = all.filter((id) => !finished.some((m) => neverReached(m.get(id)!)));
  const acts = finished.map((m) => keep.map((id) => boardActs(m.get(id)!)));
  return {
    sides: acts.map((a) => ({ opened: a.filter((x) => x.opened).length, applied: a.filter((x) => x.applied).length })),
    people: keep.map((id, i) => ({ persona: everyone.get(id)!, opened: acts.map((a) => a[i]!.opened) })), dropped: everyone.size - keep.length, gone: all.length - keep.length,
  };
}
/** The sides whose row in the list looked just like this one's, itself included, when there is another. Whoever opened one of them could have opened the other. */
export function alikeInList(runs: Run[], side: number): number[] {
  const keys = runs.map((r) => (kindOf(r.setup).scene === "board" ? jobRowKey(r.setup.subject!) : null)), same = keys.flatMap((k, i) => (k !== null && k === keys[side] ? [i] : []));
  return same.length > 1 ? same : [];
}
/** Who would apply, on each side: what the same people said, for versions that opening can't tell apart. */
function appliedVersus(runs: Run[], names: string[], people: Persona[], from?: FaceSource): string {
  const asked = runs.map((r) => new Map(judged(r).map((v) => [v.persona.id, v.interview!.intent]))), sure = asked.map((m) => people.filter((p) => m.get(p.id) === "act_now").length);
  const rows = people.map((p) => `<tr><th>${who(p, from)}</th>${asked.map((m) => { const said = m.get(p.id); return `<td>${said ? e(title("intent", said)) : "Didn’t notice it"}</td>`; }).join("")}</tr>`).join("");
  return `<h3>Who would apply</h3><div class=rf-wide><table class="rf-table rf-many"><tr><th></th>${names.map((x) => `<th>${e(x)}</th>`).join("")}</tr><tr><th>${e(title("intent", "act_now"))}</th>${sure.map((x) => `<td><b>${x}</b> of ${people.length}</td>`).join("")}</tr>${rows}</table></div>`;
}
/** The sides side by side, on the people `boardVersus` counts. */
export function boardVersusFigures(runs: Run[], names: string[], from?: FaceSource): string {
  const v = boardVersus(runs);
  if (!v) return "";
  const n = v.people.length, heading = "What job seekers did on the job site", caveat = note(kindOf(runs[0]!.setup).caveat);
  if (!n) return block(heading, `Nobody ${v.gone ? "reached it on" : "finished"} every side, so there is nothing to compare.`, caveat);
  const same = new Set(v.people.map((p) => p.persona.id)), line = (name: string, all: number[]) => `<tr><th>${name}</th>${all.map((x) => `<td><b>${x}</b> of ${n}</td>`).join("")}</tr>`;
  const sums = line("Noticed it", runs.map((r) => judged(r).filter((x) => same.has(x.persona.id)).length)) + line("Opened it", v.sides.map((s) => s.opened)) + line("Started to apply", v.sides.map((s) => s.applied));
  // A mark under each side the person opened.
  const people = v.people.map((p) => `<tr><th>${who(p.persona, from)}</th>${p.opened.map((s) => `<td>${s ? `${mark("good")}<span class=rf-sr>Opened it</span>` : "<span class=rf-sr>Didn’t open it</span>"}</td>`).join("")}</tr>`).join("");
  return block(heading, v.dropped ? `${plural(v.dropped, "job seeker")} left out, because they didn’t finish every side${v.gone ? " or left before reaching it" : ""}.` : "The same job seekers saw every side.", `<div class=rf-wide><table class="rf-table rf-many"><tr><th></th>${names.map((x) => `<th>${e(x)}</th>`).join("")}</tr>${sums}${people}</table></div>${runs.some((_, i) => alikeInList(runs, i).length) ? appliedVersus(runs, names, v.people.map((p) => p.persona), from) : ""}${caveat}`);
}
/** Who would apply, the likeliest first. Only people who noticed the post: the others' answers aren't about it. */
export function applicants(run: Run): { persona: Persona; intent: Intent; opened: boolean }[] {
  const order = ids<Intent>("intent");
  return kindOf(run.setup).scene !== "board" ? [] : judged(run).map((v) => ({ persona: v.persona, intent: v.interview!.intent, opened: boardActs(v).opened })).sort((a, b) => order.indexOf(a.intent) - order.indexOf(b.intent));
}

/** Numbers as someone would say them: "1 to 4 and 9". */
function spoken(all: number[]): string {
  const runs: number[][] = [];
  for (const n of all.toSorted((a, b) => a - b)) if (runs.at(-1)?.at(-1) === n - 1) runs.at(-1)!.push(n); else runs.push([n]);
  const parts = runs.flatMap((r) => (r.length > 2 ? [`${r[0]} to ${r.at(-1)}`] : r.map(String)));
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] ?? "";
}
/** What one person did, in a line for the analyst. Only what happened is said. `cut` is a file shown only in part. Null for every other kind. */
export function docLine(setup: Setup, v: Visit, cut = false): string | null {
  const kind = kindOf(setup), stopped = stoppedByLimit(setup, v), limit = "the study's step limit ended the visit", said = (parts: (string | false)[]) => parts.filter(Boolean).join(", ");
  if (kind.scene === "board") {
    const a = boardActs(v);
    return `  on the job site: ${said([
      `the post was at place ${boardPlace(setup, v.persona.id)} of ${BOARD_OTHERS + 1}`, a.opened ? `opened it at step ${a.openedAt}` : neverReached(v) ? "left before it was on their screen" : "didn't open it",
      a.saved && "saved it", a.applied && "started to apply", a.company && "opened the company's page", a.others > 0 && `opened ${plural(a.others, "other post")}`, stopped && limit,
    ])}`;
  }
  if (kind.scene !== "slides" && kind.scene !== "paper") return null;
  const a = sheetActs(v), slides = kind.scene === "slides", one = slides ? "slide" : "page", last = a.of !== null && a.of > 1 && a.leftOn === a.of, here = `${one} ${a.leftOn}${last ? `, the last ${one}${cut ? " shown" : ""}` : ""}`;
  return `  in the ${kind.noun}: ${said([
    a.seen.length > 0 && `${slides ? "saw" : "read"} ${one}${a.seen.length === 1 ? "" : "s"} ${spoken(a.seen)}`, a.list && `opened the ${slides ? "slide" : "contents"} list`,
    pathsOf(v).at(-1) === DECK.end ? "got to the end" : a.leftOn !== null && (stopped ? `${limit} on ${here}` : `left on ${here}${last ? "," : ""} at step ${a.leftAt}`), Boolean(kind.timeUp) && v.leaveReason === "time_up" && "the half-minute ran out",
  ])}`;
}

const who = (p: Persona, from?: FaceSource, more = "") => `<span class="rf-who muted">${portrait(p, from, "rf-small-face")}<span>${e(p.name)}${more && `, ${e(more)}`}</span></span>`;
const quote = (words: string, p: Persona, from?: FaceSource) => `<blockquote><bdi>${words}</bdi> ${who(p, from)}</blockquote>`;
const several = "One person can be in several rows.";

/** `heading` names a report's section, `title` the same rows as a figure of their own. */
type Part = { heading: string; title: string; note: string; body: string };
function part(run: Run, from?: FaceSource): Part | null {
  const done = completed(run), kind = kindOf(run.setup), of = done.length, line = (name: string, n: number) => row(name, n, of);
  if (!of) return null;
  const deck = deckSummary(run), sheets = deck ?? paperSummary(run), glance = glanceSummary(run), board = boardSummary(run);
  if (sheets) {
    const one = deck ? "slide" : "page", One = deck ? "Slide" : "Page", all = Math.max(0, ...done.map((v) => sheetActs(v).of ?? 0)), cut = cutNote(run), where = [...new Set(sheets.stopped)];
    const limited = sheets.stopped.length ? note(`The study’s step limit ended ${plural(sheets.stopped.length, "visit")}, on ${one}${where.length > 1 ? "s" : ""} ${spoken(where)}. That isn’t giving up, so it isn’t counted as leaving there.`) : "";
    const stuck = sheets.sheets.length === 1 && all !== 1 && !sheets.finished ? `<p><b>Nobody got past the first ${one}.</b> That is the finding.</p>` : "";
    const table = sheets.sheets.map((s) => row(`${One} ${s.n}${s.title ? `: ${s.title}` : ""}`, s.saw, of, `${s.saw} of ${of} saw it, ${s.leftHere} left here`)).join("");
    const seats = committee(run) ?? [], unseated = of - seats.reduce((n, s) => n + s.people.length, 0);
    const table2 = !seats.length ? "" : `<h3>What each seat at the table worried about</h3>${seats.map((s) => `<h4>${e(SEATS[s.seat])}</h4>${s.worries.length ? s.worries.map((w) => quote(`“${e(w.text)}”`, w.persona, from)).join("") : `<p>${s.people.map((p) => who(p, from)).join(" ")} Named no worry.</p>`}`).join("")}${unseated ? note(`${unseated} of ${plural(of, "reader")} ${unseated === 1 ? "has" : "have"} no seat here, because nothing says they have a part in what their company buys.`) : ""}`;
    return { heading: deck ? "Slide by slide" : "How far readers got", title: deck ? "Slide by slide" : "How far readers got", note: `Shown to ${plural(of, kind.reader)}.${cut ? ` ${cut}` : all > 1 ? ` It has ${all} ${one}s.` : ""}`, body: `${stuck}<div class=rf-units>${table}${line(`Reached the last ${one}${cut ? " shown" : ""}`, sheets.finished)}${line(deck ? "Opened the slide list" : "Opened the contents list", sheets.list)}</div>${limited}${table2}` };
  }
  if (glance) {
    const said = glance.said.map((s) => quote([s.purpose && `“${e(s.purpose)}”`, ...(s.items.length ? [`Remembered: ${s.items.map((x) => `“${e(x)}”`).join(", ")}`] : [])].filter(Boolean).join("<br>") || "Nothing stuck", s.persona, from)).join("");
    return { heading: "What stuck after half a minute", title: "What stuck after half a minute", note: `Shown to ${plural(of, kind.reader)}. ${glance.timeUp} of ${of} ran out of time.`, body: said };
  }
  if (board) {
    const passed = done.filter((v) => !boardActs(v).opened && !neverReached(v)).length, able = applicants(run), missed = of - able.length, unsure = done.some((v) => !boardActs(v).opened && v.onScreen === undefined);
    const none = board.opened ? "" : `<p><b>Nobody opened it.</b>${isFinding(run) ? " That is the finding." : ""}</p>`;
    const list = able.map((a) => `<tr><th>${who(a.persona, from, a.persona.occupation)}</th><td>${e(title("intent", a.intent))}</td></tr>`).join("");
    return {
      heading: "On the job site", title: "What job seekers did", note: `Shown to ${plural(of, kind.reader)}, among made-up posts. ${several}`,
      body: `${none}<div class=rf-units>${line("Noticed it", able.length)}${line("Opened it", board.opened)}${unsure ? "" : line("Passed over it", passed)}${line("Started to apply", board.applied)}${line("Saved it", board.saved)}${line("Opened other posts", board.others)}</div>${note(leftNote(run) ?? "")}`
        + `${list && `<h3>Who would apply</h3><div class=rf-wide><table class=rf-table>${list}</table></div>${missed ? note(`Only the ${plural(able.length, kind.reader)} who noticed it ${able.length === 1 ? "is" : "are"} listed.`) : ""}`}${note("Its place in the list varied from person to person.")}`,
    };
  }
  return null;
}
/** What people did with a document or a job post, for a report's own section. The report's top says what it can't tell. Null for every other kind, and when nobody finished. */
export function docPart(run: Run, from?: FaceSource): { heading: string; note: string; body: string } | null {
  const p = part(run, from);
  return p && { heading: p.heading, note: p.note, body: p.body };
}
/** The same as a figure of its own, ending with what it can't tell. */
export function docFigures(run: Run, from?: FaceSource): string {
  const p = part(run, from);
  return p ? block(p.title, p.note, p.body + note(kindOf(run.setup).caveat)) : "";
}
