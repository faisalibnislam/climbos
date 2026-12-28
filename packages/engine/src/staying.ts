// Who was still there at each part of a story, a script, a song or a film, how much they wanted to go on, and where people stopped.
// The first picture of such a report. Counted from the visits, never asked of Claude, and drawn the same for the app, a shared page and the PDF.
import { block, escapeHtml as e, leaveTone, mark, one, pct, plural, portrait, reportWords, describe, type FaceSource } from "./figures.ts";
import { countedIn } from "./counted.ts";
import { kindOf, leaveTitle } from "./kinds/index.ts";
import type { PictureSource } from "./insight.ts";
import type { Material } from "./material.ts";
import { clock } from "./media.ts";
import { groupKinds, groupOf, isSmall, groupRows, needsCaution, wish, wishToGoOn } from "./scoring.ts";
import { completed, overProblem, title, type Finding, type Mood, type Run, type Step, type Visit } from "./types.ts";

/** One part: how many reached it, the visits that stopped at it, and how those who were there felt, both from 1 to 5. 0 when nobody was asked or nobody was there. */
export type Stay = { part: number; title: string; here: number; left: string[]; want: number; mood: number };

/** Whether a test was read, watched or heard part by part, without a browser. */
export const byParts = (run: Pick<Run, "setup">): boolean => kindOf(run.setup).reads !== undefined;
/** What a report keeps of the work once its text is gone. */
export const workOf = (m: Material): NonNullable<Run["work"]> => ({ unit: m.unit, length: m.length, parts: m.pieces.map(({ title, from, to, stills, loud }) => ({ title, from, to, ...(stills ? { still: stills[0]! } : {}), ...(loud === undefined ? {} : { loud }) })), ...(m.wordless ? { wordless: true as const } : {}), ...(m.soundless ? { soundless: true as const } : {}) });

const last = (v: Pick<Visit, "steps">) => v.steps.reduce((most, s) => Math.max(most, s.part ?? 0), 0);
/** The study ended these, so nobody stopped of their own accord. */
const CUT = ["cut_short", "time_up", "not_leaving"];
/** How many parts there are, as far as anyone knows. Without the list, the end is only known when somebody got there with patience to spare: a visit that ends quietly before it has none left. */
function known(run: Run): { parts: number; end: boolean } {
  if (run.work) return { parts: run.work.parts.length, end: true };
  const all = completed(run), parts = Math.max(0, ...all.map(last));
  return { parts, end: all.some((v) => last(v) === parts && v.leaveReason === "seen_enough" && v.patienceLeft > 0) };
}
/** Who got to the end. Someone who gave up at the very last part didn't. */
export function toTheEnd(run: Run): Visit[] {
  const { parts, end } = known(run);
  return byParts(run) && !countedIn(run) && end && parts ? completed(run).filter((v) => last(v) === parts && v.leaveReason === "seen_enough" && v.steps.at(-1)!.act.action !== "leave") : [];
}
/** Why a visit ended, in a few words. Whoever got to the end of a work did just that, which "had seen enough" would hide. */
export const endTitle = (run: Run, v: Visit): string => (v.leaveReason === "seen_enough" && toTheEnd(run).includes(v) ? "Got to the end" : leaveTitle(run.setup, v.leaveReason));
export const endTone = (run: Run, v: Visit) => (v.leaveReason === "seen_enough" && toTheEnd(run).includes(v) ? "good" : leaveTone(v.leaveReason));
/** What a part is called. */
export const partName = (s: Pick<Step, "part" | "pageTitle">): string => s.pageTitle.replace(/\s+/g, " ").trim() || `Part ${s.part ?? 1}`;
/** The parts a finding points to, by their titles, in the work's own order. */
export const partsOf = (run: Run, f: Finding): string[] => [...new Map(f.evidence.flatMap((x) => { const s = run.visits.find((v) => v.id === x.visitor)?.steps[x.step]; return s?.part ? [[s.part, partName(s)] as const] : []; }).sort((a, b) => a[0] - b[0])).values()];
/** “Chapter 3” and “Chapter 8”. */
export const inParts = (names: string[]): string => new Intl.ListFormat("en-US").format(names.map((n) => `“${n}”`));
/** A step in words. At a first look among others it is what they would have picked. */
export const stepDid = (v: Visit, s: Step, left?: string): string => (s.part === 0 ? (v.picked ? "Would have picked this one" : s.act.count ? "Would have picked another one" : "Would have picked none of them") : describe(s.act, left));

const FEELS: Record<Mood, number> = { delighted: 5, interested: 4, neutral: 3, bored: 2, confused: 2, suspicious: 2, frustrated: 1 };
const mean = (all: number[]) => (all.length ? all.reduce((a, b) => a + b, 0) / all.length : 0);

/** Who was still there at each part. Empty for a test on pages, and for one whose people only answer questions, which nobody can leave. */
export function staying(run: Run): Stay[] {
  if (!byParts(run) || countedIn(run)) return [];
  const done = completed(run), ended = new Set(toTheEnd(run));
  return Array.from({ length: known(run).parts }, (_, i): Stay => {
    const part = i + 1, at = done.flatMap((v) => { const s = v.steps.find((x) => x.part === part); return s ? [s] : []; });
    return {
      part, title: run.work?.parts[i]?.title.replace(/\s+/g, " ").trim() || (at[0] ? partName(at[0]) : `Part ${part}`), here: at.length,
      left: done.filter((v) => last(v) === part && !ended.has(v) && !CUT.includes(v.leaveReason)).map((v) => v.id),
      want: mean(at.flatMap((s) => (s.act.want ? [s.act.want] : []))), mood: mean(at.map((s) => FEELS[s.act.mood])),
    };
  });
}

// The picture

const HEADING = "Who stayed";
/** Which parts get a number under the line: all of a few, and about eight of many. */
function numbered(n: number): number[] {
  const every = n <= 12 ? 1 : [2, 5, 10, 20, 50].find((x) => n / x <= 9) ?? 100;
  return Array.from({ length: n }, (_, i) => i + 1).filter((p) => p === 1 || (every === 1 ? true : p % every === 0));
}
/** A line that keeps its level through a part and falls where people stop. `at` says where each part ends, in percent. */
const stairs = (levels: number[], at: number[], end: number) => levels.map((y, i) => `${one(i ? at[i - 1]! : 0)},${one(y)} ${one(at[i]!)},${one(y)}`).join(" ") + ` ${one(at.at(-1)!)},${one(end)}`;
const svg = (inside: string) => `<svg viewBox="0 0 100 100" preserveAspectRatio=none aria-hidden=true>${inside}</svg>`;
/** One to five, as a height from the top. */
const rated = (v: number) => (1 - (v - 1) / 4) * 100;
/** The parts of a line that has gaps where nobody was asked. */
function runsOf(values: number[], x: (i: number) => number): string[] {
  const out: string[][] = [[]];
  values.forEach((v, i) => { if (v) out.at(-1)!.push(`${one(x(i))},${one(rated(v))}`); else if (out.at(-1)!.length) out.push([]); });
  return out.filter((r) => r.length).map((r) => r.join(" "));
}

/** How many were at a part when the test was finished early or met its limit. They neither stopped there nor went on. */
const cutAt = (run: Run, part: number) => { const ended = new Set(toTheEnd(run)); return completed(run).filter((v) => last(v) === part && !ended.has(v) && CUT.includes(v.leaveReason)).length; };
/** Everyone who stopped at one part, with what they muttered there. */
function moment(run: Run, s: Stay, from: FaceSource | undefined, still: boolean): string {
  const w = reportWords(run), final = s.part === known(run).parts, cut = cutAt(run, s.part), on = s.here - s.left.length - cut, after = [on || !cut ? `${on} ${final ? "got to the end" : "went on"}` : "", cut ? `${cut} ${cut === 1 ? "was" : "were"} still ${w.doing}` : ""].filter(Boolean).join(", ");
  const FEW = 3, who = s.left.map((id) => run.visits.find((v) => v.id === id)!), rest = who.slice(FEW);
  const row = (v: Visit) => {
    const at = v.steps.findIndex((x) => x.part === s.part), act = v.steps[at]!.act, name = `${e(v.persona.name)}, ${v.persona.age}`;
    return `<li>${portrait(v.persona, from, "rf-small-face")}<div>${act.comment.trim() ? `<p>“${e(act.comment)}”</p>` : ""}<small>${still ? name : `<a href="#${v.id}-${at + 1}">${name}</a>`} · ${mark(endTone(run, v))} ${e(endTitle(run, v))}</small></div></li>`;
  };
  return `<li><p class=rf-at><b>${e(s.title)}</b><small>${plural(who.length, w.one)} stopped here, ${after}</small></p><ul>${who.slice(0, FEW).map(row).join("")}${rest.length ? `<li class=rf-also><small>And ${e(new Intl.ListFormat("en-US").format(rest.map((v) => v.persona.name)))}.</small></li>` : ""}</ul></li>`;
}

/**
 * The line of who is still there, with how much they wanted to go on and how they felt under it on the same axis, and the moments people stopped with their words.
 * `still` is for paper, where nothing can be opened or pointed at.
 */
export function stayingFigure(run: Run, from?: FaceSource, still = false, /** Only the line and its sentence, for a slide. */ short = false, /** Where a still of the work is. */ picture?: PictureSource): string {
  const all = staying(run), n = all[0]?.here ?? 0;
  if (!n) return "";
  const w = reportWords(run), ended = toTheEnd(run).length, stops = all.filter((s) => s.left.length), most = [...stops].sort((a, b) => b.left.length - a.left.length)[0], few = all.length, crowded = stops.length > 12;
  const cut = completed(run).filter((v) => v.leaveReason === "cut_short").length, limit = completed(run).filter((v) => v.leaveReason === "time_up").length;
  const clear = most && stops.every((s) => s === most || s.left.length < most.left.length), out = stops.reduce((sum, s) => sum + s.left.length, 0);
  const where = !most ? "" : out === 1 ? ` The one who stopped did so at “${most.title}”.` : clear ? ` ${most.left.length} stopped at “${most.title}”, ${stops.length === 1 ? "all in one place" : "more than anywhere else"}.` : stops.length > 1 ? " They stopped in different places." : "";
  const lead = `${ended === n ? `All ${plural(n, w.one)} got to the end.`.replace("All 1 ", "The one ") : `${ended || "None"} of ${plural(n, w.one)} got to the end.`}${where}${[[cut, "when the test was finished early"], [limit, "at the study’s limit"]].map(([k, how]) => (k ? ` ${plural(k as number, w.one)} ${k === 1 ? "was" : "were"} still ${w.doing} ${how}.` : "")).join("")}`;
  // Every part is as wide as the next, so a short opening is as easy to point at as a long chapter.
  const ends = all.map((_, i) => ((i + 1) / few) * 100), middle = (i: number) => ((i + 0.5) / few) * 100, level = (k: number) => (1 - k / n) * 100;
  const line = stairs(all.map((s) => level(s.here)), ends, level(all.at(-1)!.here - all.at(-1)!.left.length));
  const drops = stops.map((s) => { const at = `left:${pct(ends[s.part - 1]!)};top:${pct(level(s.here))}`, tones = s.left.map((id) => endTone(run, run.visits.find((v) => v.id === id)!)), inside = `${mark(tones.includes("bad") ? "bad" : tones.includes("mid") ? "mid" : "good")}${s.left.length > 1 && (!crowded || (clear && s === most)) ? `<b>${s.left.length}</b>` : ""}`; return `<span class=rf-drop-at style="${at}">${inside}</span>`; }).join("");
  const parts = run.work?.parts ?? [], timed = run.work?.unit === "seconds", louds = parts.map((p) => p.loud), measured = louds.some((x) => x !== undefined), loudness = (i: number) => (louds[i] === undefined ? "" : String(1 + Math.round(louds[i]! * 4)));
  const says = (s: Stay) => `${s.here ? `${s.here} of ${n} here${s.left.length ? `, ${s.left.length} stopped` : ""}.${s.want ? ` Wanted to go on: ${one(s.want)} of 5.` : ""} Mood: ${one(s.mood)} of 5.` : "Nobody got this far."}${loudness(s.part - 1) && ` Loudness, measured: ${loudness(s.part - 1)} of 5.`}`;
  // About eight stills fit side by side, so with more parts than that every one stands for a few.
  const FIT = 8, each = Math.ceil(few / FIT), shots = Array.from({ length: Math.ceil(few / each) }, (_, i) => { const name = parts.slice(i * each, (i + 1) * each).find((p) => p.still)?.still, src = name && picture?.(name); return src ? `<img loading=lazy alt="${e(`From “${parts[i * each]!.title}”`)}" src="${e(src)}" style="left:${pct(((i * each) / few) * 100)};width:${pct((Math.min(each, few - i * each) / few) * 100)}">` : ""; }).join("");
  const stills = shots && `<div class=rf-stills>${shots}</div>`, band = measured ? svg(`<polygon class=rf-loud points="0,100 ${stairs(louds.map((x) => (1 - (x ?? 0)) * 100), ends, 100)}"/>`) : "";
  const bands = still ? "" : all.map((s, i) => `<span class="rf-band${i >= few / 2 ? " rf-late" : ""}" style="left:${pct((i / few) * 100)};width:${pct(100 / few)}"><span class=rf-tip><b>${e(s.title)}</b>${e(says(s))}</span></span>`).join("");
  const lined = (values: number[], cls: string) => { const runs = runsOf(values, middle); return svg(runs.map((r) => `<polyline class="${cls}" points="${r}"/>`).join("")) + (few <= 16 ? values.map((v, i) => (v ? `<i class="rf-dot ${cls}" style="left:${pct(middle(i))};top:${pct(rated(v))}"></i>` : "")).join("") : ""); };
  const wants = all.some((s) => s.want), numbers = numbered(few), under = (all: [at: number, says: string | number][]) => `<div class="rf-under${timed ? " rf-time" : ""}" aria-hidden=true>${all.map(([at, says]) => `<span style="left:${pct(at)}">${says}</span>`).join("")}</div>`;
  // Seconds have a time where each part begins, and one at the end. A time is wider than a number, so on a phone eight of them fit. Whatever would run into the last one is left out.
  const axis = timed ? under([...Array.from({ length: few }, (_, i) => i + 1).filter((p) => (p - 1) % Math.ceil(few / 8) === 0 && (p === 1 || few - p + 1 >= few / 12)).map((p): [number, string] => [((p - 1) / few) * 100, clock(parts[p - 1]!.from)]), [100, clock(run.work!.length)]]) : under(numbers.map((p) => [middle(p - 1), p]));
  const plot = few < 2 ? "" : `<div class=rf-stay>${bands ? `<div class=rf-bands aria-hidden=true>${bands}</div>` : ""}
<p class=rf-what><i class=rf-swatch></i>Still there<small>out of ${n}</small></p><div class="rf-plot rf-tall${crowded ? " rf-crowded" : ""}"><span class=rf-y style="top:0">${n}</span><span class=rf-y style="top:100%">0</span>${svg(`<polygon points="0,100 ${line} 100,100"/><polyline class=rf-here points="${line}"/>`)}${drops}</div>${stills}${short ? "" : `
<p class=rf-what>${wants ? "<i class=\"rf-swatch rf-want\"></i>Want to go on" : ""}<i class="rf-swatch rf-mood"></i>Mood<small>average of those still there, 1 to 5</small>${measured ? "<span class=rf-louds><i class=\"rf-swatch rf-loud\"></i>Loudness, measured</span>" : ""}</p><div class=rf-plot><span class=rf-y style="top:0">5</span><span class=rf-y style="top:50%">3</span><span class=rf-y style="top:100%">1</span>${svg("<line x1=0 x2=100 y1=0 y2=0 /><line x1=0 x2=100 y1=50 y2=50 /><line x1=0 x2=100 y1=100 y2=100 />")}${band}${lined(all.map((s) => s.mood), "rf-mood")}${wants ? lined(all.map((s) => s.want), "rf-want") : ""}</div>`}${axis}<p class=rf-from>${timed ? "<span>The first seconds are drawn wider, because many people decide there.</span>" : `<span>${e(all[0]!.title)}</span><span>${e(all.at(-1)!.title)}</span>`}</p></div>`;
  const table = `<table class=rf-everypart><tr><th scope=col>Part</th><th scope=col>Still there</th><th scope=col>Stopped</th>${wants ? "<th scope=col>Want to go on</th>" : ""}<th scope=col>Mood</th>${measured ? "<th scope=col>Loudness</th>" : ""}</tr>${all.map((s) => `<tr><th scope=row><small>${s.part}</small> ${e(s.title)}</th><td>${s.here}</td><td>${s.left.length || "–"}</td>${wants ? `<td>${s.want ? one(s.want) : "–"}</td>` : ""}<td>${s.mood ? one(s.mood) : "–"}</td>${measured ? `<td>${loudness(s.part - 1) || "–"}</td>` : ""}</tr>`).join("")}</table>`;
  if (short) return `<style>${stayCss}${slideCss}</style><p class=lead>${e(lead)}</p>${plot}`;
  const shown = 6, first = new Set([...stops].sort((a, b) => b.left.length - a.left.length).slice(0, shown)), drawn = (all: Stay[]) => all.map((s) => moment(run, s, from, still)).join(""), more = stops.filter((s) => !first.has(s));
  const list = stops.length ? `<h3>Where they stopped</h3><ol class=rf-moments>${drawn(still ? stops : stops.filter((s) => first.has(s)))}</ol>${more.length && !still ? `<details class=rf-everywhere><summary>${plural(more.length, "more place")}</summary><ol class=rf-moments>${drawn(more)}</ol></details>` : ""}` : "";
  return `<style>${stayCss}</style>${block(HEADING, lead, `${plot}${few < 2 || still ? "" : `<details class=rf-everywhere><summary>Every part in numbers</summary><div class=rf-scroll tabindex=0 role=group aria-label=Table>${table}</div></details>`}${list}`)}`;
}

// Whom it is for

/** How much somebody liked it: how much they wanted to go on while it lasted, and whether they'd want more of it after. */
const liking = (v: Visit): number => mean([wish(v) || v.interview!.would_return, v.interview!.would_return]);
/** Marks closer than this are one mark: a single answer moves somebody by more. */
const SAME = 0.5;
/** Two groups closer than this differ by a person or two on another day. */
const APART = 0.7;
/** Traits that say nothing about a work: which screen somebody has, and how well they know computers. */
export const NOT_FOR_PARTS: readonly string[] = ["device", "skill"];

type Liked = { group: string; people: Visit[]; liking: number };
/** The groups a report has already, from the one that liked it most: never one or two people, nor everyone, nor a trait that the model's own assumptions could decide. */
export function likedBy(run: Run): Liked[] {
  const done = completed(run);
  return groupKinds.filter((k) => !needsCaution(k) && !NOT_FOR_PARTS.includes(k)).flatMap((k) => groupRows(k, run).filter((r) => !isSmall(r) && r.count < done.length).map((r) => { const people = done.filter((v) => groupOf(k, v) === r.name); return { group: `${title("group", k)}: ${r.name}`, people, liking: mean(people.map(liking)) }; }))
    .sort((a, b) => b.liking - a.liking);
}
export function whoFor(run: Run, from?: FaceSource): string {
  const done = completed(run), n = done.length, w = reportWords(run);
  if (!byParts(run) || countedIn(run) || n < 2) return "";
  const groups = likedBy(run), top = groups[0], low = groups.at(-1), apart = top && low && top.liking - low.liking >= APART, /* Somebody whom a problem drove away early never got to the parts that would have cost the work more. */ order = [...done].sort((a, b) => liking(b) - liking(a) || Number(overProblem(run, a)) - Number(overProblem(run, b))), each = Math.min(3, Math.floor(n / 2));
  const best = liking(order[0]!), alike = best - liking(order.at(-1)!) < SAME, cold = best < 3;
  const ended = new Set(toTheEnd(run)), taste = done.filter((v) => v.leaveReason === "not_for_me").length, looked = done.filter((v) => v.picked !== undefined), picked = looked.filter((v) => v.picked);
  const group = (g: Liked | undefined) => (apart && g ? `<p class=rf-group-of><b>${e(g.group)}</b><small>${plural(g.people.length, w.one)}, ${one(g.liking)} of 5, ${g.people.filter((v) => ended.has(v)).length || "none"} got to the end</small></p>` : "");
  const person = (v: Visit, said: string) => `<li>${portrait(v.persona, from, "rf-small-face")}<div><b>${e(v.persona.name)}</b> <small>${v.persona.age}, ${e(v.persona.occupation)}, ${one(liking(v))} of 5</small>${said.trim() ? `<p>“${e(said)}”</p>` : ""}</div></li>`;
  const side = (heading: string, g: Liked | undefined, all: Visit[], said: (v: Visit) => string) => `<div><h3>${heading}</h3>${group(g)}<ul class=rf-likes>${all.map((v) => person(v, said(v))).join("")}</ul></div>`;
  const notes = [
    looked.length ? `${picked.length} of ${looked.length} would have picked it among others${picked.length ? `, and ${picked.filter((v) => ended.has(v)).length} of those got to the end` : ""}.` : "",
    alike ? `They all liked it about as much, ${one(mean(done.map(liking)))} of 5, so nobody is ranked.` : cold ? `Nobody liked it: the best mark was ${one(best)} of 5.` : "",
    groups.length && !apart ? "No group liked it clearly more than another." : "",
    taste ? `${plural(taste, w.one)} stopped because it isn’t for them. That is no fault of the ${w.thing}.` : "",
  ].filter(Boolean).join(" ");
  return block("Who it is for", "How much each one wanted to go on, and whether they would want more, as one mark out of 5.", `<div class=rf-two>${side(alike ? "What spoke for it" : cold ? "Closest to liking it" : "Liked it most", top, order.slice(0, each), (v) => v.interview!.best)}${side(alike ? "What spoke against it" : "Liked it least", low, order.slice(-each).filter((v) => alike || cold || best - liking(v) >= SAME).reverse(), (v) => v.interview!.worst)}</div>${notes ? `<p class=rf-taste>${e(notes)}</p>` : ""}`);
}

// Versions of one work

const MARKS = ["rf-v1", "rf-v2", "rf-v3"];
/** Who was still there in each version, by how far through it they were, since versions rarely have the same parts. Only people who finished them all are counted. */
export function stayingVersus(runs: Run[], names: string[]): string {
  if (runs.length > MARKS.length || !runs.every(byParts)) return "";
  const lists = runs.map(completed), same = lists[0]!.filter((v) => lists.every((l) => l.some((x) => x.persona.id === v.persona.id))).map((v) => v.persona.id), n = same.length;
  if (!n) return "";
  const sides = runs.map((r) => {
    const cut = { ...r, visits: r.visits.filter((v) => same.includes(v.persona.id)) }, all = staying({ ...cut, ...(r.work ? {} : { work: { unit: "words" as const, length: known(r).parts, parts: staying(r).map((s, i) => ({ title: s.title, from: i, to: i + 1 })) } }) }), work = r.work;
    return { all, ended: toTheEnd(cut).length, ends: all.map((_, i) => (work && work.length ? (work.parts[i]!.to / work.length) * 100 : ((i + 1) / all.length) * 100)), want: wishToGoOn(completed(cut)) };
  });
  if (sides.some((s) => !s.all.length)) return "";
  const w = reportWords(runs[0]!), level = (k: number) => (1 - k / n) * 100;
  const lines = sides.map((s, i) => `<polyline class=${MARKS[i]} points="${stairs(s.all.map((x) => level(x.here)), s.ends, level(s.all.at(-1)!.here - s.all.at(-1)!.left.length))}"/>`).join("");
  // Each line ends in its own letter. Two that end at the same height share the place.
  const ends = [...Map.groupBy(sides.map((s, i) => ({ name: names[i]!.replace(/^(?:Version|Option) /, ""), y: level(s.all.at(-1)!.here - s.all.at(-1)!.left.length) })), (x) => x.y)].map(([y, all]) => `<span class=rf-ends style="top:${pct(y)}">${e(all.map((x) => x.name).join(", "))}</span>`).join("");
  const key = `<ul class=rf-tally>${sides.map((s, i) => `<li><i class="rf-stroke ${MARKS[i]}"></i><span>${e(names[i]!)}</span><b>${s.ended} of ${n}</b><small>got to the end${s.want ? `, wanted to go on ${one(s.want)} of 5` : ""}</small></li>`).join("")}</ul>`;
  return `<style>${stayCss}</style>${block("How long they stayed", `The same ${plural(n, w.one)} in every version, by how far through it they were.`, `${key}<div class="rf-stay rf-versions"><div class="rf-plot rf-tall"><span class=rf-y style="top:0">${n}</span><span class=rf-y style="top:100%">0</span>${svg(`<line x1=0 x2=100 y1=0 y2=0 /><line x1=0 x2=100 y1=100 y2=100 />${lines}`)}${ends}</div><p class=rf-from><span>Start</span><span>End</span></p></div>`)}`;
}

/** A slide has none of a report's look and is always light, and everything on it grows with it. */
const slideCss = `.slide .rf-stay{color-scheme:light;color:var(--text);margin-top:1.2em}.slide .rf-plot.rf-tall{height:11em}.slide .rf-what,.slide .rf-y,.slide .rf-under,.slide .rf-from,.slide .rf-drop-at b{font-size:.75em;line-height:1.4}.slide .rf-under span{font-size:1em}.slide .rf-stay p{max-width:none;margin:0}.slide .rf-stay .rf-under{height:1.4em;margin-top:-.6em}.rf-stay .rf-good{--c:var(--good)}.rf-stay .rf-mid{--c:var(--mid)}.rf-stay .rf-bad{--c:var(--bad)}.rf-stay .rf-mark{display:inline-block;border-radius:50%;background:var(--c)}.rf-stay .rf-mark.rf-mid{background:var(--bg);border:2px solid var(--mid)}.rf-stay .rf-mark.rf-bad{border-radius:2px;transform:rotate(45deg) scale(.86)}`;
/** Drawn with the figures themselves, so the reports of tests on pages stay as they were. The app draws the figures in pieces, each with its own copy of their usual look, so what changes that look says `.rf` first. */
const stayCss = `.rf-stay{position:relative;border:1px solid var(--line);border-radius:12px;background:var(--bg);padding:16px 22px 14px 46px}.rf-what{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:13px;font-weight:600;margin-left:-24px!important}.rf-what small{font-weight:400}.rf-what .rf-mood{margin-left:10px}.rf-what .rf-mood:first-child{margin-left:0}.rf-swatch{width:14px;height:10px;border-radius:3px;background:color-mix(in oklab,var(--wash) 42%,var(--bg));border-top:2px solid var(--accent)}.rf-swatch.rf-want,.rf-swatch.rf-mood{height:0;border-radius:0;background:none;width:18px}.rf-swatch.rf-mood{border-top:2px dashed var(--muted)}
.rf-plot{position:relative;height:84px;margin:12px 0 18px}.rf-plot.rf-tall{height:190px;border-bottom:1px solid var(--line)}.rf-plot>svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}.rf-plot polygon{fill:color-mix(in oklab,var(--wash) 42%,var(--bg))}.rf-plot polyline{fill:none;stroke-width:2;stroke-linejoin:round;vector-effect:non-scaling-stroke}.rf-plot line{stroke:var(--line);stroke-width:1;vector-effect:non-scaling-stroke}.rf-plot .rf-here,.rf-plot polyline.rf-want,.rf-plot polyline.rf-v1{stroke:var(--accent)}.rf-plot polyline.rf-mood{stroke:var(--muted);stroke-dasharray:5 4}.rf-plot polyline.rf-v2{stroke:var(--text);stroke-dasharray:8 4}.rf-plot polyline.rf-v3{stroke:var(--muted);stroke-dasharray:2 4}
.rf-dot{position:absolute;width:8px;height:8px;margin:-4px 0 0 -4px;border-radius:50%;box-shadow:0 0 0 2px var(--bg)}.rf-dot.rf-want{background:var(--accent)}.rf-dot.rf-mood{background:var(--bg);border:2px solid var(--muted)}.rf-y{position:absolute;right:calc(100% + 8px);transform:translateY(-50%);font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}
.rf-drop-at{position:absolute;display:flex;align-items:center;gap:5px;transform:translate(-6px,-6px);z-index:1}.rf-drop-at b{font-size:12px;line-height:12px;font-variant-numeric:tabular-nums}.rf-drop-at .rf-mark{width:12px;height:12px;box-shadow:0 0 0 2px var(--bg)}
.rf-crowded .rf-drop-at{transform:translate(-3px,-3px)}.rf-crowded .rf-drop-at .rf-mark{width:6px;height:6px;border-width:1px;box-shadow:none}
.rf-under{position:relative;height:16px;margin-top:-8px}.rf-under span{position:absolute;transform:translateX(-50%);font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums}.rf-stills{position:relative;height:68px;margin:-10px 0 16px}.rf-stills img{position:absolute;top:0;height:100%;padding:0 2px;box-sizing:border-box;object-fit:contain}.rf .rf-plot polygon.rf-loud{fill:color-mix(in oklab,var(--muted) 16%,transparent)}.rf .rf-swatch.rf-loud{border-top:0;background:color-mix(in oklab,var(--muted) 16%,transparent)}.rf .rf-louds{display:inline-flex;align-items:center;gap:8px;white-space:nowrap;margin-left:10px}.rf .rf-from span:only-child{text-align:left;margin-top:4px}.rf-time span:last-child{transform:translateX(-100%)}.rf-from{display:flex;justify-content:space-between;gap:20px;font-size:12px;color:var(--muted)}.rf-from span:last-child{text-align:right}
.rf-bands{position:absolute;inset:0 22px 0 46px;z-index:2}.rf-band{position:absolute;top:0;bottom:0}.rf-band:hover{background:color-mix(in oklab,var(--text) 6%,transparent)}.rf-band .rf-tip{top:60px;left:calc(100% + 6px);width:220px}.rf-band.rf-late .rf-tip{left:auto;right:calc(100% + 6px)}.rf-band:hover .rf-tip{visibility:visible;opacity:1}
.rf-everywhere{margin-top:12px}.rf-everywhere summary{cursor:pointer;color:var(--accent);width:fit-content}.rf-scroll{overflow-x:auto;margin-top:8px}.rf-everypart{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}.rf-everypart th,.rf-everypart td{padding:7px 14px 7px 0;border-bottom:1px solid var(--line);text-align:right;font-weight:400;vertical-align:top}.rf-everypart th:first-child{text-align:left}.rf-everypart tr:first-child th{color:var(--muted);font-size:12px}
.rf-moments{display:grid;gap:0}.rf-moments>li{display:grid;grid-template-columns:minmax(0,15em) minmax(0,1fr);gap:8px 24px;padding:14px 0;border-top:1px solid var(--line);break-inside:avoid}.rf-at b,.rf-at small{display:block;overflow-wrap:anywhere}.rf-moments ul{display:grid;gap:12px}.rf-moments ul li{display:flex;gap:4px;align-items:flex-start}.rf-moments ul li>div{min-width:0}.rf-moments ul p{overflow-wrap:anywhere}.rf-moments small a{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:2px}.rf-moments .rf-mark{width:9px;height:9px;margin:0 2px 0 3px}.rf .rf-group-of{margin:0 0 12px;padding:10px 14px;border-radius:8px;background:var(--tint)}.rf-group-of b,.rf-group-of small{display:block}.rf-likes{display:grid;gap:12px}.rf-likes li{display:flex;gap:4px}.rf-likes li>div{min-width:0;overflow-wrap:anywhere}.rf .rf-taste{margin-top:18px;max-width:72ch}
.rf-tally{display:flex;flex-wrap:wrap;gap:8px 28px;margin-bottom:14px!important}.rf-tally li{display:grid;grid-template-columns:auto auto 1fr;gap:0 8px;align-items:center}.rf-tally small{grid-column:2/4}.rf .rf-stroke{width:22px;height:0;border-top:3px solid var(--accent)}.rf .rf-stroke.rf-v2{border-top:3px dashed var(--text)}.rf .rf-stroke.rf-v3{border-top:3px dotted var(--muted)}.rf-versions{padding-right:52px}.rf-ends{position:absolute;left:calc(100% + 8px);transform:translateY(-50%);font-size:12px;font-weight:600;white-space:nowrap}.rf .rf-many th:not(:first-child){white-space:nowrap}.rf .rf-many td{min-width:5.5em}.rf .rf-many th:first-child{min-width:9em}
@media(max-width:720px){.rf-stay{padding:14px 14px 12px 36px}.rf-stay.rf-versions{padding-right:44px}.rf-bands{inset:0 14px 0 36px}.rf-what{margin-left:-20px!important}.rf-plot.rf-tall{height:150px}}
.rf-block{container-type:inline-size}.rf .rf-pair{grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr))}
@container (max-width:640px){.rf .rf-moments>li,.rf .rf-two{grid-template-columns:minmax(0,1fr)}.rf .rf-row{grid-template-columns:1fr auto;gap:6px 12px}.rf .rf-path{grid-row:2;grid-column:1/3;margin:6px 0}.rf .rf-plain{grid-template-columns:repeat(2,minmax(0,1fr))!important}.rf .rf-plain>div+div{border-left:0}.rf .rf-plain>div:nth-child(n+3){border-top:1px solid var(--line)}.rf .rf-plain>div:nth-child(even){border-left:1px solid var(--line)}.rf .rf-grades>div{grid-template-columns:1fr auto;gap:6px 12px}.rf .rf-grades .rf-scale{grid-row:2;grid-column:1/3}.rf .rf-grades .rf-axis{display:none}.rf .rf-breakdown>div{grid-template-columns:1fr 3em;grid-template-areas:"n s" "b b" "c c"}.rf .rf-ratings{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media print{.rf-plot.rf-tall{height:130px}.rf-plot{height:60px}.rf-stay{break-inside:avoid}}`;
