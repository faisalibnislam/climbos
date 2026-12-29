// What a report shows of a quick look, an idea, a price list and a shelf. Nobody can leave any of them, so there is no line of who stayed and nothing a grade could rest on: people answer questions, and the answers are counted.
// The counting itself is in looks.ts, ideas.ts, prices-said.ts and onShelf.ts. Drawn the same for the app, a shared page and the PDF.
import { block, escapeHtml as e, mark, pct, plural, portrait, share, type FaceSource } from "./figures.ts";
import { ideaForm, ideaSaid } from "./ideas.ts";
import { answersOf, glance, lookForm, said } from "./looks.ts";
import { onShelf, readShelf, rivalNames, shelfForm } from "./onShelf.ts";
import { LEAST, pricesSaid, type PricePer, type PricesSaid, type Range } from "./prices-said.ts";
import { kindOf } from "./kinds/index.ts";
import { completed, type Run, type Step, type Visit } from "./types.ts";

export type Counted = "look" | "idea" | "pricing" | "shelf";
/** Where a report is read. One that leaves the team names no other business. */
export type Where = "team" | "shared";
/** Which of them a test is of, or null for any other test. */
export function countedIn({ setup: { subject, battle } }: Pick<Run, "setup">): Counted | null {
  if (battle || !subject) return null;
  return subject.type === "look" || subject.type === "shelf" ? subject.type : subject.type === "idea" ? ideaForm(subject) : null;
}
/** Why it has no grade. */
export const NO_MARK: Record<Counted, string> = { look: "No grade: a passing look is counted, not graded.", idea: "No grade: whether people would change to it says more.", pricing: "No grade: which plan people take says more.", shelf: "No grade: people chose between several things." };

/** What the closing questions were about, since each of these asks its own: the four ratings, the last one in a sentence, who could say what it is, and what a low mark for trust means. */
export type Marks = { /** The first three in a word each, for a narrow column. */ short: [string, string, string]; /** What they were asked it was. */ purpose: string; clarity: string; ease: string; trust: string; again: string; back: string; got: string; doubted: string };
export const MARKS: Record<Counted, Marks> = {
  look: { short: ["Clear", "Easy", "Trusted"], purpose: "What they took it for", clarity: "Clear what it is", ease: "Easy to take in", trust: "Trusted who is behind it", again: "Would know it again", back: "would know it again next week", got: "told rightly what it is", doubted: "What made them wary" },
  idea: { short: ["Clear", "Fits", "Believed"], purpose: "What it is, in their words", clarity: "Clear what it is", ease: "Would fit into their life", trust: "Believed that it works", again: "Would still use it after half a year", back: "would still use it after half a year", got: "could say what it is", doubted: "What they didn’t believe" },
  pricing: { short: ["Clear", "Easy", "Sure"], purpose: "What is sold, in their words", clarity: "Clear what each plan has", ease: "Easy to find their plan", trust: "Sure of what they’d pay", again: "Would still pay after half a year", back: "would still pay after half a year", got: "could say what is sold", doubted: "Why they weren’t sure what they’d pay" },
  shelf: { short: ["Clear", "Easy", "Sure"], purpose: "What decided it", clarity: "Easy to tell apart", ease: "Easy to choose", trust: "Sure they chose right", again: "Would choose the same again", back: "would choose the same again", got: "knew what they were after", doubted: "Why they weren’t sure of their choice" },
};
/** The same for one test: a slogan has no maker in sight, so people were asked whether they believed it. */
export const marksOf = (run: Pick<Run, "setup">): Marks | null => { const kind = countedIn(run); return !kind ? null : kind === "look" && lookForm(run.setup.subject!) === "slogan" ? { ...MARKS.look, short: ["Clear", "Easy", "Believed"], trust: "Believed it", doubted: "What they didn’t believe" } : MARKS[kind]; };
/** The same for any test whose kind has names of its own for its questions, such as whether a CV was believed. Null where the usual names hold. */
export const namesFor = (run: Pick<Run, "setup">): Marks | null => marksOf(run) ?? kindOf(run.setup).named ?? null;
/** What picking something up is called where it stands. */
const PICKED = { packaging: ["Picked it up", "picked it up", "Picked up"], listing: ["Opened it", "opened it", "Opened"], local: ["Tapped it", "tapped it", "Tapped"] } as const;
const TOOK = { packaging: ["Took it", "took it", "took nothing"], listing: ["Would order it", "would order it", "would order nothing"], local: ["Would get in touch", "would get in touch with it", "would get in touch with none"] } as const;
const pickedAs = (run: Run) => PICKED[shelfForm(run.setup.subject!)], tookAs = (run: Run) => TOOK[shelfForm(run.setup.subject!)];

// The numbers, each once

export type Fact = { title: string; /** The visits it is true of, and how many it could be true of. */ who: string[]; n: number; of: number; /** The same after a number, such as “4 still had the name”. */ says: string };
/** The three numbers a report opens with. */
export function factsOf(run: Run): Fact[] {
  const kind = countedIn(run), done = completed(run), back = done.filter((v) => v.interview!.would_return >= 4).map((v) => v.id);
  if (!kind || !done.length) return [];
  const m = marksOf(run)!, fact = (who: string[], of: number, says: string): Fact => ({ title: says.charAt(0).toUpperCase() + says.slice(1), who, n: who.length, of, says }), got = (run.analysis?.understood ?? []).filter((id) => done.some((v) => v.id === id));
  if (kind === "look") {
    const g = glance(run)!, slogan = lookForm(run.setup.subject!) === "slogan";
    return [...(g.understood ? [fact(g.understood, g.of, m.got)] : []), ...(g.name ? [fact(g.name.kept, g.of, slogan ? "still had most of it after three other things" : "still had the name after three other things")] : []), ...(!g.name ? [fact(back, done.length, m.back)] : [g.name.caught ? fact(g.name.caught, g.of, "caught the name at a glance") : fact(done.filter((v) => v.interview!.ease >= 4).map((v) => v.id), done.length, slogan ? "found it easy to take in" : "found it easy to read and say")])];
  }
  if (kind === "shelf") {
    const s = onShelf(run)!, own = s.things.find((t) => t.own)!;
    return [fact(own.noticed, s.of, "saw it first"), fact(own.picked, s.of, pickedAs(run)[1]), fact(own.chosen, s.of, tookAs(run)[1])];
  }
  const i = ideaSaid(run)!;
  if (kind === "pricing") return [fact(i.plans.flatMap((p) => p.visitors), i.of, "would take a plan"), fact(got, i.of, m.got), fact(back, i.of, m.back)];
  return [fact([...i.trouble.often, ...i.trouble.sometimes], i.of, "have this trouble at least sometimes"), fact(got, i.of, m.got), fact(i.switches.yes, i.of, "would change to it")];
}
/** The numbers in one sentence, for the five lines a report starts with. */
export function countedLine(run: Run): string {
  const all = factsOf(run), kind = countedIn(run), of = all[0]?.of ?? 0;
  if (!all.length) return "";
  const first = all.map((f, i) => `${f.n}${i ? (f.of === of ? "" : ` of ${f.of}`) : ` of ${f.of}`} ${f.says}`), more = kind === "shelf" ? [`${onShelf(run)!.nothing.length} ${tookAs(run)[2]}`] : [];
  return `${new Intl.ListFormat("en-US").format([...first, ...more])}.`;
}
/** The number each group is told apart by, and whom it holds. */
export function mainCount(run: Run): { title: string; who: string[] } | null {
  const kind = countedIn(run);
  if (!kind) return null;
  if (kind === "shelf") return { title: tookAs(run)[0], who: onShelf(run)!.things.find((t) => t.own)!.chosen };
  if (kind === "look") { const g = glance(run)!; return g.name ? { title: lookForm(run.setup.subject!) === "slogan" ? "Kept the line" : "Kept the name", who: g.name.kept } : { title: "Would know it again", who: completed(run).filter((v) => v.interview!.would_return >= 4).map((v) => v.id) }; }
  const i = ideaSaid(run)!;
  return kind === "idea" ? { title: "Would change to it", who: i.switches.yes } : { title: "Would take a plan", who: i.plans.flatMap((p) => p.visitors) };
}

// Money

/** Four prices are for a payment, a month, a year or one use. */
const PER: Record<PricePer, string> = { once: "paid once", month: "for one month", year: "for one year", use: "for one use" };
export const UNSURE_PRICES = "Simulated people don’t predict what real people pay.";
/** An amount as people write it, without cents where there are none. */
export const money = (n: number, currency: string): string => { const whole = Math.abs(n - Math.round(n)) < 0.005 || n >= 100; try { return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(n); } catch { return `${n} ${currency}`; } };
const between = (r: Range, k: "cheap" | "good" | "dear" | "tooDear") => { const [low, high] = [money(r[k].low, r.currency), money(r[k].high, r.currency)]; return low === high ? low : `${low} to ${high}`; };
/** A round number at the end of the axis, so its middle is one too. */
const nice = (top: number) => { const unit = 10 ** Math.floor(Math.log10(Math.max(top, 0.01))); return ([1, 2, 4, 5, 8, 10].find((x) => x * unit >= top) ?? 10) * unit; };
const LINES = [["cheap", "Too cheap to trust"], ["good", "Good value"], ["dear", "Getting expensive"], ["tooDear", "Too expensive"]] as const;
/**
 * Why some answers are in no range, for each money by itself: people named prices for different periods, or too few of them did. Answers for different periods are never added up as if they were for one,
 * because nine of them wouldn't be “too few for a range, which takes five”.
 */
function tooFew(p: PricesSaid): string[] {
  const list = new Intl.ListFormat("en-US"), all = [...Map.groupBy(p.few, (f) => f.currency)].map(([currency, few]) => ({ currency, few, n: few.reduce((n, f) => n + f.visitors.length, 0), has: p.ranges.some((r) => r.currency === currency) }));
  const lone = all.filter((x) => !x.has && x.few.length === 1 && x.n < LEAST);
  return [
    ...all.filter((x) => !lone.includes(x)).map(({ currency, few, n, has }) => { const parts = list.format(few.map((f) => `${f.visitors.length} ${PER[f.per]}`)); return has ? `${n === 1 ? "1 more answer" : `${n} more answers`} in ${currency} ${n === 1 ? "is" : "are"} for something else and in no range: ${parts}.` : few.length > 1 ? `The ${n} answers in ${currency} are for different periods, and none has the five a range takes: ${parts}.` : `Fewer than five of the ${n} answers in ${currency} could be used, and a range takes five.`; }),
    ...(lone.length ? [`${lone.map((x, i) => (i ? `${x.n} in ${x.currency}` : `${plural(x.n, "answer")} in ${x.currency}`)).reduce((a, b, i, l) => `${a}${i === l.length - 1 ? " and " : ", "}${b}`)} ${lone.length === 1 && lone[0]!.n === 1 ? "is" : "are"} too few for a range, which takes five${lone.length > 1 ? " in one currency" : ""}.`] : []),
  ];
}
function prices(run: Run, from: FaceSource | undefined, still: boolean): string {
  const p = pricesSaid(run);
  if (!p) return "";
  const one = (r: PricesSaid["ranges"][number]) => {
    const top = nice(r.tooDear.high), at = (n: number) => pct((n / top) * 100), notes = [`From ${r.used} of ${plural(r.of, "answer")} in ${r.currency}, ${PER[r.per]}.`, r.turned ? `${r.turned.answers} of them named a price ${PER[r.turned.from]}, which counts here by the ${r.per}.` : "", r.never ? `${r.never} would never pay for it.` : "", r.reordered ? `${r.reordered} had two of the prices swapped, which were put in order.` : "", r.left ? `${r.left} made no sense and ${r.left === 1 ? "was" : "were"} left out.` : ""].filter(Boolean).join(" ");
    return `<div class=rf-prices><p><small>${e(notes)}</small></p>${LINES.map(([k, title]) => `<div class="rf-price${k === "good" ? " rf-fair" : ""}"><span>${title}</span><span class=rf-money aria-hidden=true><i style="left:${at(r[k].low)};width:${at(r[k].high - r[k].low)}"></i><u style="left:${at(r[k].middle)}"></u></span><b>${e(between(r, k))}<small>middle ${e(money(r[k].middle, r.currency))}</small></b></div>`).join("")}<div class="rf-price rf-scaled" aria-hidden=true><span></span><span class=rf-money>${[0, 0.5, 1].map((x) => `<em style="left:${x * 100}%">${e(money(top * x, r.currency))}</em>`).join("")}</span><b></b></div></div>`;
  };
  const rest = [...tooFew(p), p.unread.length ? `${plural(p.unread.length, "answer")} named no money anybody knows.` : ""].filter(Boolean).join(" ");
  return block(countedIn(run) === "pricing" ? "What the plan is worth to them" : "What they would pay", `${UNSURE_PRICES}${p.ranges.length ? " Each bar is where half of the answers lie, and the line in it is the one in the middle." : ""}`, `${p.ranges.map(one).join("")}${rest ? `<p class=rf-taste>${e(rest)}</p>` : ""}${p.worth.length ? `<h3>In their words</h3>${words(run, p.worth, "worth", from, still, 3)}` : ""}`);
}

// Words

type Quoted = { visitor: string; said: string; /** What stands before the name, such as what they took. */ of?: string }[];
/** Which step of theirs an answer was given at, counted from 1. */
const stepAt = (v: Visit, key: string) => Math.max(1, v.steps.findIndex((s) => s.act.answers?.[key] !== undefined) + 1);
/** Two names at most, and how many more said the same. */
const sayers = (all: string[]) => new Intl.ListFormat("en-US").format(all.length > 3 ? [...all.slice(0, 2), `${all.length - 2} more`] : all);
/** What people said to one question, each with their name, and what several said alike only once. The rest is one press away, and all of it is on paper. */
function words(run: Run, all: Quoted, key: string, from: FaceSource | undefined, still: boolean, most = 4): string {
  const alike = [...Map.groupBy(all, (x) => `${x.said.toLowerCase()} ${x.of ?? ""}`).values()].sort((a, b) => b.length - a.length);
  const row = (same: Quoted) => {
    const { visitor, said, of } = same[0]!, v = run.visits.find((x) => x.id === visitor)!, who = [...new Set(same.map((x) => x.visitor))].map((id) => run.visits.find((x) => x.id === id)!.persona.name), name = e(who.length > 1 ? sayers(who) : `${v.persona.name}, ${v.persona.age}`);
    return `<li>${portrait(v.persona, from, "rf-small-face")}<div><p>“${e(said)}”</p><small>${still ? name : `<a href="#${v.id}-${stepAt(v, key)}">${name}</a>`}${of ? ` · ${e(of)}` : ""}</small></div></li>`;
  };
  const list = (part: Quoted[]) => `<ul class=rf-said>${part.map(row).join("")}</ul>`, rest = alike.slice(most);
  return still ? list(alike) : `${list(alike.slice(0, most))}${rest.length ? `<details class=rf-everywhere><summary>${rest.length} more</summary>${list(rest)}</details>` : ""}`;
}
/** Two or more lists of what people said side by side. One that is empty says so, since that is an answer too. */
const beside = (run: Run, lists: [title: string, all: Quoted, key: string, empty: string][], from: FaceSource | undefined, still: boolean) => `<div class=rf-lists-of>${lists.map(([title, all, key, empty]) => `<div><h3>${e(title)}</h3>${all.length ? words(run, all, key, from, still) : `<p class=rf-none-said>${e(empty)}</p>`}</div>`).join("")}</div>`;
/** Rows of a count each, with everybody's share as a bar. */
const tally = (rows: [title: string, n: number, tone: "good" | "mid" | "bad"][], of: number) => `<div class=rf-counts>${rows.map(([title, n, tone]) => `<div><span>${e(title)}</span><span class=rf-long aria-hidden=true><i class="rf-${tone}" style="width:${pct((n / Math.max(of, 1)) * 100)}"></i></span><b>${n} of ${of}</b></div>`).join("")}</div>`;
const saidAt = (run: Run, key: string): Quoted => completed(run).flatMap((v) => { const t = said(answersOf(v)[key]); return t ? [{ visitor: v.id, said: t }] : []; });
const namesOf = (run: Run, ids: string[]) => new Intl.ListFormat("en-US").format(ids.map((id) => run.visits.find((v) => v.id === id)!.persona.name));

function lookFigures(run: Run, from: FaceSource | undefined, still: boolean): string {
  const g = glance(run)!, form = lookForm(run.setup.subject!), slogan = form === "slogan", blind = completed(run).length - g.of;
  const chips = g.words.length ? `<h3>Words used by two or more</h3><ul class=rf-chips>${g.words.slice(0, 12).map((w) => `<li>${e(w.word)} <b>${w.visitors.length}</b></li>`).join("")}</ul>` : "";
  const other = g.name?.other.length ? `<h3>What they had in mind instead</h3><ul class=rf-chips>${g.name.other.slice(0, 8).map((n) => `<li>${e(n)}</li>`).join("")}</ul>` : "";
  const warned = g.warnings.length ? block("Meanings to know about", "What it means or sounds like in a language of theirs, as they said it. Ask somebody who grew up with it.", `<ul class=rf-warned>${g.warnings.map((w) => { const v = run.visits.find((x) => x.id === w.visitor)!; return `<li>${mark("bad")}<div><b>${e(w.language)}: ${e(w.meaning)}</b><small>${still ? e(v.persona.name) : `<a href="#${v.id}-${stepAt(v, "meanings")}">${e(v.persona.name)}</a>`}, ${v.persona.age}, ${e(v.persona.country)}</small></div></li>`; }).join("")}</ul>`) : "";
  const aloud = g.said.length ? `<div><h3>${slogan ? "In their own words" : "How they say it"}</h3>${slogan ? words(run, saidAt(run, "says"), "says", from, still) : `<ul class=rf-chips>${g.said.slice(0, 10).map((x) => `<li>${e(x.as)} <b>${x.visitors.length}</b></li>`).join("")}</ul>`}</div>` : "", reminds = g.reminds.length ? `<div><h3>What it reminds them of</h3>${words(run, g.reminds.map((r) => ({ visitor: r.visitor, said: r.of })), "reminds", from, still)}</div>` : "";
  return block("What a passing look left", `They got it once and then answered without it.${blind ? ` ${blind} ${blind === 1 ? "person" : "people"} who can’t see it ${blind === 1 ? "isn’t" : "aren’t"} counted.` : ""}`, `<div class=rf-lists-of><div><h3>What they took it for</h3>${words(run, saidAt(run, "thing"), "thing", from, still, 5)}</div><div>${chips || "<h3>Words used by two or more</h3><p class=rf-none-said>No word came up twice.</p>"}${other}</div></div>`)
    + warned + (aloud || reminds ? block(slogan ? "What it says to them" : "How the name works", "Asked at the end, with it in front of them again.", `<div class=rf-lists-of>${aloud}${reminds}</div>`) : "");
}
function ideaFigures(run: Run, from: FaceSource | undefined, still: boolean): string {
  const i = ideaSaid(run)!, { trouble: t, switches: s } = i, never = s.no.filter((id) => t.never.includes(id)).length, about = run.setup.subject!.fields.about?.trim();
  return block("Before they heard of it", `${about ? `They were asked about “${about}” in their own life.` : "They were asked about their own life."} Nobody knew why.`, `<div class=rf-lists-of><div><h3>Does it give them trouble?</h3>${tally([["Often", t.often.length, "good"], ["Sometimes", t.sometimes.length, "mid"], ["Never", t.never.length, "mid"]], i.of)}</div><div><h3>What they use now</h3>${words(run, i.uses, "uses", from, still, 3)}</div></div>`)
    + block("Would they change to it?", "From what they do now, at a price that is fair to them.", `<div class=rf-lists-of><div>${tally([["Yes", s.yes.length, "good"], ["Maybe", s.maybe.length, "mid"], ["No", s.no.length, "bad"]], i.of)}${never ? `<p class=muted>${never === s.no.length ? "All" : never} of those who said no never have this trouble, so it isn’t for them.</p>` : ""}</div><div><h3>What decides it</h3>${words(run, saidAt(run, "why"), "switches", from, still, 3)}</div></div>`)
    + prices(run, from, still)
    + block("What holds them back", "", beside(run, [["What worries them", i.worries, "worries", "Nobody named a worry."], ["What is missing", i.missing, "missing", "Nobody missed anything."]], from, still));
}
function pricingFigures(run: Run, from: FaceSource | undefined, still: boolean): string {
  const i = ideaSaid(run)!, took = new Map(i.plans.flatMap((p) => p.visitors.map((v) => [v, p.plan] as const)));
  return block("Which plan they would take", "", `<div class=rf-lists-of><div>${tally([...i.plans.map((p): [string, number, "good"] => [p.plan, p.visitors.length, "good"]), ["None of them", i.none.length, "bad"]], i.of)}</div><div><h3>Why</h3>${words(run, saidAt(run, "why").map((x) => ({ ...x, of: took.get(x.visitor) ?? "None of them" })), "plan", from, still)}</div></div>`)
    + block("What they can’t tell", "", i.unclear.length ? words(run, i.unclear, "unclear", from, still, 6) : "<p class=rf-none-said>Everything was clear to them.</p>") + prices(run, from, still);
}
function shelfFigures(run: Run, from: FaceSource | undefined, still: boolean, where: Where): string {
  const s = onShelf(run, where)!, own = s.things.find((t) => t.own)!, all = [own, ...s.things.filter((t) => !t.own)].sort((a, b) => Number(b.own) - Number(a.own) || b.chosen.length - a.chosen.length || b.picked.length - a.picked.length), [, , picked] = pickedAs(run), [, , none] = tookAs(run);
  const by = new Map(s.things.map((t) => [t.id, t.name])), marks = own.clear === null ? "" : ` Close up, yours was clear to them ${own.clear} of 5 and trusted ${own.trust} of 5.`;
  const rows = all.map((t) => `<tr${t.own ? " class=rf-yours" : ""}><th scope=row>${e(t.name)}${t.own ? " <small>yours</small>" : ""}</th>${[t.noticed, t.picked, t.chosen].map((who) => `<td>${share(who.length, s.of, t.own ? "good" : "mid")}</td>`).join("")}</tr>`).join("");
  return block("What they looked at and took", `Each of them saw all of it at once, in one of six orders.${marks}`, `<div class=rf-scroll tabindex=0 role=group aria-label=Table><table class="rf-everypart rf-shelf"><tr><td></td><th scope=col>Saw first</th><th scope=col>${picked}</th><th scope=col>Chose</th></tr>${rows}<tr><th scope=row>Nothing</th><td></td><td></td><td>${share(s.nothing.length, s.of, "mid")}</td></tr></table></div>`)
    + block("For and against yours", "", beside(run, [["What speaks for it", s.why.for, "chosen", "Nobody had a reason for it."], ["What speaks against it", s.why.against, "chosen", "Nobody had a reason against it."]], from, still))
    + (s.why.others.length || s.why.nothing.length ? block("Why they went another way", "", beside(run, [["Took another one", s.why.others.map((o) => ({ ...o, of: by.get(o.thing) })), "chosen", "Nobody took another one."], [none.charAt(0).toUpperCase() + none.slice(1), s.why.nothing, "chosen", "Everybody took something."]], from, still)) : "")
    + (s.missing.length ? block("What they couldn’t find out", "Before they chose.", words(run, s.missing, "missing", from, still, 6)) : "");
}
const person = (on: boolean) => `<svg class="rf-person${on ? " rf-on" : ""}" viewBox="0 0 16 20" aria-hidden=true><circle cx=8 cy=5 r=4 /><path d="M1 19.5a7 8.5 0 0 1 14 0z"/></svg>`;
/** The three numbers, one figure for each person. */
const facts = (all: Fact[]) => `<section class="rf-block rf-glance" aria-label="At a glance"><div class=rf-facts>${all.map((f) => `<div class="rf-fact rf-good"><p class=rf-big>${f.n}<small> of ${f.of}</small></p><p>${e(f.says)}</p><div class="rf-people${f.of > 12 ? " rf-many" : ""}">${Array.from({ length: f.of }, (_, i) => person(i < f.n)).join("")}</div></div>`).join("")}</div></section>`;

/** Everything that is counted, or nothing for any other test. `still` is for paper, where nothing can be opened. */
export function countedFigures(run: Run, from?: FaceSource, still = false, where: Where = "team", /** Without the three numbers, where the page has already said them. */ said = false): string {
  const kind = countedIn(run);
  if (!kind || !completed(run).length) return "";
  return `<style>${countedCss}</style>${said ? "" : facts(factsOf(run))}${kind === "look" ? lookFigures(run, from, still) : kind === "idea" ? ideaFigures(run, from, still) : kind === "pricing" ? pricingFigures(run, from, still) : shelfFigures(run, from, still, where)}`;
}
/** For a slide: the numbers, and for prices their ranges. */
export function countedSlides(run: Run, where: Where = "team"): { heading: string; body: string }[] {
  const kind = countedIn(run);
  if (!kind || !completed(run).length) return [];
  const table = (rows: string[][]) => `<table class=grades>${rows.map(([name, ...rest]) => `<tr><th>${e(name!)}</th>${rest.map((x) => `<td>${e(x)}</td>`).join("")}</tr>`).join("")}</table>`, out: { heading: string; body: string }[] = [];
  if (kind === "shelf") { const s = onShelf(run, where)!; out.push({ heading: "What they looked at and took", body: table([["", "Saw first", pickedAs(run)[2], "Chose"], ...s.things.map((t) => [t.own ? `${t.name} (yours)` : t.name, ...[t.noticed, t.picked, t.chosen].map((x) => `${x.length} of ${s.of}`)]), ["Nothing", "", "", `${s.nothing.length} of ${s.of}`]]) }); }
  if (kind === "pricing") { const i = ideaSaid(run)!; out.push({ heading: "Which plan they would take", body: table([...i.plans.map((p) => [p.plan, `${p.visitors.length} of ${i.of}`]), ["None of them", `${i.none.length} of ${i.of}`]]) }); }
  const g = kind === "look" ? glance(run)! : null;
  if (g?.words.length || g?.warnings.length) out.push({ heading: "What a passing look left", body: `${g.words.length ? `<p class=lead>${e(g.words.slice(0, 6).map((w) => w.word).join(", "))}</p><p class=note>Words used by two or more people.</p>` : ""}${g.warnings.length ? `<ul class=works>${g.warnings.slice(0, 4).map((w) => `<li><b>${e(w.language)}</b><p>${e(w.meaning)}</p></li>`).join("")}</ul>` : ""}` });
  const r = (kind === "idea" || kind === "pricing") && pricesSaid(run)?.ranges[0];
  if (r) out.push({ heading: kind === "pricing" ? "What the plan is worth to them" : "What they would pay", body: `${table(LINES.map(([k, title]) => [title, between(r, k)]))}<p class=note>${UNSURE_PRICES} Half of ${r.used} answers lie in each range, ${PER[r.per]}.</p>` });
  return out;
}

// Versions side by side

export type SideCount = { title: string; /** One for each side. */ values: number[]; of: number[]; fewer?: true };
/** The same people in every version, by what is counted of them. Null for any other test, or when nobody finished them all. */
export function countedSides(runs: Run[]): { people: number; counts: SideCount[]; lines: { title: string; values: string[] }[] } | null {
  const kind = countedIn(runs[0]!);
  if (!kind || runs.some((r) => countedIn(r) !== kind)) return null;
  const lists = runs.map(completed), same = lists[0]!.filter((v) => lists.every((l) => l.some((x) => x.persona.id === v.persona.id))).map((v) => v.persona.id);
  if (!same.length) return null;
  const cut = runs.map((r): Run => { const visits = r.visits.filter((v) => same.includes(v.persona.id)), kept = new Set(visits.map((v) => v.id)); return { ...r, visits, ...(r.analysis ? { analysis: { ...r.analysis, understood: r.analysis.understood.filter((id) => kept.has(id)) } } : {}) }; });
  const all = cut.map(factsOf), titles = all[0]!.map((f) => f.title).filter((t) => all.every((f) => f.some((x) => x.title === t))), counts: SideCount[] = titles.map((title) => { const each = all.map((f) => f.find((x) => x.title === title)!); return { title, values: each.map((f) => f.n), of: each.map((f) => f.of) }; }), lines: { title: string; values: string[] }[] = [];
  const add = (title: string, n: number[], of: number[], fewer?: true) => counts.push({ title, values: n, of, ...(fewer ? { fewer } : {}) });
  if (kind === "look") {
    const g = cut.map((r) => glance(r)!);
    if (g.some((x) => x.warnings.length)) add("Named a meaning that puts people off", g.map((x) => new Set(x.warnings.map((w) => w.visitor)).size), g.map((x) => x.of), true);
    if (g.some((x) => x.words.length)) lines.push({ title: "Words used most", values: g.map((x) => x.words.slice(0, 4).map((w) => w.word).join(", ") || "None came up twice") });
  } else if (kind === "shelf") { const s = cut.map((r) => onShelf(r)!); add(tookAs(cut[0]!)[2].replace(/^./, (c) => c.toUpperCase()), s.map((x) => x.nothing.length), s.map((x) => x.of), true); }
  else {
    const i = cut.map((r) => ideaSaid(r)!);
    if (kind === "idea") add("Would maybe change to it", i.map((x) => x.switches.maybe.length), i.map((x) => x.of));
    else add("Found something unclear", i.map((x) => new Set(x.unclear.map((u) => u.visitor)).size), i.map((x) => x.of), true);
    const p = cut.map((r) => pricesSaid(r)?.ranges[0]);
    if (p.some(Boolean)) { /* A price for a month beside one for a year says which it is. */ const apart = new Set(p.flatMap((r) => (r ? [r.per] : []))).size > 1; for (const k of ["good", "tooDear"] as const) lines.push({ title: LINES.find(([x]) => x === k)![1], values: p.map((r) => (r ? `${between(r, k)}${apart ? `, ${PER[r.per]}` : ""}` : "Too few answers")) }); }
  }
  return { people: same.length, counts, lines };
}
/** The number that says most for each, by its place among the counts, and how the side that got more of it is spoken of. */
export const DECIDES: Record<Counted, { at: number; says: (more: string, name: string) => string }> = {
  look: { at: 0, says: (more, name) => `${more} people told rightly what ${name} is` }, idea: { at: 2, says: (more, name) => `${more} people would change to ${name}` },
  pricing: { at: 0, says: (more, name) => `${more} people would take a plan from ${name}` }, shelf: { at: 2, says: (more, name) => `${more} people chose ${name}` },
};
/** The table of them, under a heading of its own when it isn’t between versions. `best` marks the side that leads for good, as the comparison itself judges it. */
export function countedVersus(runs: Run[], names: string[], best: (c: SideCount) => number, heading = "The counts side by side"): string {
  const sides = countedSides(runs), kind = countedIn(runs[0]!);
  if (!sides) return "";
  const head = `<tr><td></td>${names.map((n) => `<th scope=col>${e(n)}</th>`).join("")}</tr>`, rows = sides.counts.map((c) => { const top = best(c); return `<tr><th scope=row>${e(c.title)}</th>${c.values.map((n, i) => `<td${i === top ? " class=rf-more" : ""}>${share(n, c.of[i]!, c.fewer ? "mid" : "good")}${i === top ? "<small>best</small>" : ""}</td>`).join("")}</tr>`; }).join("");
  return `<style>${countedCss}</style>${block(heading, `The same ${sides.people} ${sides.people === 1 ? "person" : "people"} ${heading.startsWith("Since") ? "both times" : "in every version"}.${kind === "idea" || kind === "pricing" ? ` ${UNSURE_PRICES}` : ""}`, `<div class=rf-scroll tabindex=0 role=group aria-label=Table><table class="rf-everypart rf-shelf rf-beside">${head}${rows}${sides.lines.map((l) => `<tr><th scope=row>${e(l.title)}</th>${l.values.map((v) => `<td>${e(v)}</td>`).join("")}</tr>`).join("")}</table></div>`)}`;
}

// What somebody answered at a step, in words

const SAID: Record<string, string> = {
  caught: "Caught their eye", thing: "Took it for", for_whom: "Meant for", kept: "Still had", words: "Their words for it", name: "The name", says: "Would say", reminds: "Reminds them of", meanings: "Means to them",
  often: "Trouble", last: "The last time", uses: "Uses now", costs: "What that costs", means: "In their words", against: "Against that", missing: "Missing", worries: "Worries", worth: "Worth", switches: "Would change", plan: "Would take", others: "Not the others", unclear: "Unclear", why: "Why",
  first: "Saw first", first_why: "Because of", picked: "Picked", looked: "Close up", chosen: "Chose", why_not: "Not the others",
};
/** Told in one line of their own, or by the answer beside them. */
const PRICES = ["cheap", "good", "dear", "tooDear"];
/** What somebody answered to the questions only this kind of test asks. Empty for any other. The things on a shelf go by their names. */
export function answersAt(run: Pick<Run, "setup">, step: Pick<Step, "act">, where: Where = "team"): { label: string; text: string }[] {
  const a = step.act.answers;
  if (!a || !countedIn(run)) return [];
  const things = run.setup.subject!.type === "shelf" ? readShelf(run.setup.subject!).things : [], called = (id: unknown) => { const t = things.find((x) => x.id === id); return t ? (t.real && where === "shared" ? `Rival ${t.id}` : t.name) : String(id); };
  const text = (k: string, v: (typeof a)[string]): string => {
    if (k === "first" || k === "chosen") return v === "none" ? "Nothing" : called(v);
    if (k === "picked") { const all = (v as string[]).map(called); return all.length ? new Intl.ListFormat("en-US").format(all) : "Nothing"; }
    if (!Array.isArray(v)) return String(v).trim();
    return v.map((x) => (typeof x === "string" ? x.trim() : k === "meanings" ? `${x.language}: ${x.meaning}` : k === "why_not" ? `${called(x.thing)}: ${x.reason}` : k === "looked" ? `${called(x.thing)}: ${[x.for, x.against && `but ${x.against}`].filter(Boolean).join(", ")}` : "")).filter(Boolean).join(k === "looked" || k === "why_not" ? "; " : ", ");
  };
  const out = Object.entries(a).flatMap(([k, v]) => (Object.hasOwn(SAID, k) ? [{ label: SAID[k]!, text: text(k, v) }] : [])).filter((x) => x.text), currency = said(a.currency).toUpperCase();
  return a.cheap === undefined ? out : [{ label: "Prices", text: PRICES.every((k) => Number(a[k]) === 0) ? "Would never pay" : PRICES.map((k) => money(Number(a[k]), currency)).join(", ") }, ...out];
}

/** Whether a test has rivals on its shelf that somebody added, so real businesses. */
export const hasRivals = (run: Pick<Run, "setup">) => run.setup.subject?.type === "shelf" && rivalNames(run.setup.subject).length > 0;
/** Gives a text the letters of the real rivals in it in place of their names. A text of any other test stays as it is. */
export function rivalsOut(run: Pick<Run, "setup">): (text: string) => string {
  if (!hasRivals(run)) return (text) => text;
  const s = run.setup.subject!;
  const { things } = readShelf(s), quote = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+").replace(/['’]/g, "['’]"), ours = things.filter((t) => t.own).flatMap((t) => [t.name, t.line, t.text]).concat(s.fields.what).join(" ").toLowerCase();
  // People shorten a name of several words to its first one. That counts only as it is written, and only when it says nothing of the tested thing.
  const swaps = things.filter((t) => t.real).sort((a, b) => b.name.length - a.name.length).flatMap((t) => { const first = t.name.split(" ")[0]!, to = `Rival ${t.id}`; return [[new RegExp(`(?<![\\p{L}\\p{N}])${quote(t.name)}(?![\\p{L}\\p{N}])`, "giu"), to] as const, ...(first !== t.name && first.length > 3 && !ours.includes(first.toLowerCase()) ? [[new RegExp(`(?<![\\p{L}\\p{N}])${quote(first)}(?![\\p{L}\\p{N}])`, "gu"), to] as const] : [])]; });
  return (text) => swaps.reduce((t, [find, to]) => t.replace(find, to), text);
}
/**
 * Whoever reads a report outside the team finds no other business in it: what visitors said and what was written of it calls a real rival by its letter too, and the pictures with one on them are gone.
 * climbOS drew their names on those: the whole shelf, in every order, and each rival close up. Any other test comes back as it is.
 */
export function withoutRivals(run: Run): Run {
  if (!hasRivals(run)) return run;
  const swap = rivalsOut(run), own = readShelf(run.setup.subject!).things.find((t) => t.own)!.id, alone = new RegExp(`^close-${own}-\\d+\\.jpg$`);
  const clean = <T,>(x: T, key = ""): T => (key === "screenshot" ? ((alone.test(String(x)) ? x : "") as T) : typeof x === "string" ? (swap(x) as T) : Array.isArray(x) ? (x.map((y) => clean(y)) as T) : x && typeof x === "object" ? (Object.fromEntries(Object.entries(x).map(([k, v]) => [k, KEPT.has(k) ? v : clean(v, k)])) as T) : x);
  return { ...run, visits: clean(run.visits), ...(run.analysis ? { analysis: clean(run.analysis) } : {}), ...(run.confirm ? { confirm: clean(run.confirm) } : {}) };
}
/** What names a person or a step, and no business. */
const KEPT = new Set(["id", "persona", "url", "visitor", "visitors", "understood", "situation"]);

// How it was done, in a sentence

export function countedHow(run: Run, maker: string): string {
  const kind = countedIn(run)!, s = run.setup.subject!;
  if (kind === "shelf") return `${maker} drew what they saw${rivalNames(s).length ? "" : " and made up everything around yours"}. Each saw it in one of six orders, then close up what they picked, and then chose one or nothing.`;
  if (kind === "look") return "They got it once. Then it was taken away, and they answered from their own notes, with three unrelated things in between.";
  return kind === "idea" ? "They were asked about their own life first, then read the idea, and were asked about its price last." : "They saw the prices of this one offer and of no other.";
}

// For the report's writer

/** The numbers, so the writer counts nobody wrongly. No price is among them: climbOS shows those itself. */
export function countedTold(run: Run): string {
  const kind = countedIn(run);
  if (!kind) return "";
  const of = completed(run).length, who = (title: string, ids: string[]) => `- ${title}: ${ids.length} of ${of}${ids.length ? ` (${ids.join(", ")})` : ""}`;
  if (kind === "look") { const g = glance(run)!; return [...(g.name ? [who("Still had the name after three other things", g.name.kept)] : []), ...g.words.slice(0, 10).map((w) => `- Called it “${w.word}”: ${w.visitors.join(", ")}`), ...g.warnings.map((w) => `- Means “${w.meaning}” in ${w.language}, said ${w.visitor}`)].join("\n") || "Nothing came up twice."; }
  if (kind === "shelf") { const s = onShelf(run)!; return [...s.things.flatMap((t) => [who(`Saw ${t.id}, “${t.name}”, first`, t.noticed), who(`${pickedAs(run)[2]} ${t.id}`, t.picked), who(`Chose ${t.id}`, t.chosen)]), who("Chose nothing", s.nothing)].join("\n"); }
  const i = ideaSaid(run)!;
  return kind === "pricing" ? [...i.plans.map((p) => who(`Would take ${p.plan}`, p.visitors)), who("Would take none", i.none)].join("\n")
    : [who("Often have the trouble", i.trouble.often), who("Sometimes", i.trouble.sometimes), who("Never", i.trouble.never), who("Would change to it", i.switches.yes), who("Maybe", i.switches.maybe), who("Would not", i.switches.no)].join("\n");
}
/** What stood on a shelf, for the writer, who sees no picture of it. */
export const shelfTold = (run: Pick<Run, "setup">): string => (run.setup.subject?.type === "shelf" ? readShelf(run.setup.subject).things.map((t) => `${t.id}: ${[`“${t.name}”`, t.price, t.rating && `${t.rating} of 5 stars`, t.place, t.line].filter(Boolean).join(", ")}${t.text ? `\n${t.text}` : ""}`).join("\n\n") : "");

/** Drawn with the figures themselves, so every other report stays as it was. */
const countedCss = `.rf .rf-said{display:grid;gap:14px}.rf-said li{display:flex;gap:4px;align-items:flex-start}.rf-said li>div{min-width:0}.rf-said p{overflow-wrap:anywhere}.rf-said a{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:2px}.rf .rf-none-said{color:var(--muted)}.rf .rf-lists-of{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px 40px}.rf .rf-lists-of>div{min-width:0}.rf .rf-lists-of>div>h3:first-child{margin-top:0}
.rf .rf-chips{display:flex;flex-wrap:wrap;gap:8px}.rf-chips li{background:var(--tint);border-radius:8px;padding:5px 10px;overflow-wrap:anywhere;min-width:0}.rf-chips b{color:var(--muted);font-variant-numeric:tabular-nums;margin-left:4px}
.rf .rf-warned{display:grid;gap:12px}.rf-warned li{display:flex;gap:12px;align-items:flex-start}.rf-warned .rf-mark{margin-top:5px}.rf-warned b,.rf-warned small{display:block;overflow-wrap:anywhere}
.rf-counts{display:grid;gap:10px}.rf-counts>div{display:grid;grid-template-columns:minmax(6em,9em) minmax(0,1fr) auto;gap:12px;align-items:center}.rf-counts span:first-child{overflow-wrap:anywhere}.rf-counts b{font-variant-numeric:tabular-nums;white-space:nowrap}.rf-long{display:block;height:12px;border-radius:4px;background:color-mix(in oklab,var(--text) 7%,transparent);overflow:hidden}.rf-long i{display:block;height:100%;border-radius:4px;background:var(--c)}
.rf-prices{border:1px solid var(--line);border-radius:12px;padding:16px 20px 12px;break-inside:avoid}.rf-prices+.rf-prices{margin-top:14px}.rf-price{display:grid;grid-template-columns:11em minmax(0,1fr) 9.5em;gap:16px;align-items:center;padding:9px 0}.rf-price>b{font-variant-numeric:tabular-nums}.rf-price>b small{display:block}.rf-money{position:relative;display:block;height:14px;border-radius:4px;background:color-mix(in oklab,var(--text) 6%,transparent)}.rf-money i{position:absolute;top:0;bottom:0;min-width:4px;border-radius:4px;background:color-mix(in oklab,var(--muted) 45%,var(--bg))}.rf-fair .rf-money i{background:color-mix(in oklab,var(--good) 55%,var(--bg))}.rf-money u{position:absolute;top:-3px;bottom:-3px;width:2px;margin-left:-1px;border-radius:1px;background:var(--text)}.rf-scaled{padding:0 0 4px}.rf-scaled .rf-money{background:none}.rf-money em{position:absolute;transform:translateX(-50%)}.rf-money em:first-child{transform:none}.rf-money em:last-child{transform:translateX(-100%)}
.rf .rf-scroll{overflow-x:auto}.rf-shelf{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}.rf .rf-shelf th,.rf .rf-shelf td{padding:10px 14px 10px 0;border-bottom:1px solid var(--line);text-align:left;font-weight:400;vertical-align:top}.rf .rf-shelf tr:first-child th{color:var(--muted);font-size:12px}.rf .rf-shelf th:first-child{overflow-wrap:anywhere;min-width:7em}.rf .rf-shelf .rf-yours th,.rf .rf-shelf .rf-yours td{font-weight:600}.rf-shelf .rf-share>i{max-width:100%}.rf .rf-beside th:first-child{width:34%;min-width:8em}.rf-beside td{min-width:6em}.rf-beside .rf-more{font-weight:600}
.rf-block{container-type:inline-size}@container (max-width:640px){.rf .rf-lists-of{grid-template-columns:minmax(0,1fr)}.rf .rf-facts{grid-template-columns:minmax(0,1fr)}.rf-price{grid-template-columns:minmax(0,1fr) auto;gap:4px 12px}.rf-price .rf-money{grid-row:2;grid-column:1/3}.rf-price>b{text-align:right}.rf-price>b small{display:inline;margin-left:6px}.rf-scaled>span:first-child,.rf-scaled>b{display:none}.rf-scaled .rf-money{grid-row:1}.rf .rf-shelf th,.rf .rf-shelf td{padding-right:10px}}
@media print{.rf-counts,.rf-shelf,.rf-said li,.rf-warned li{break-inside:avoid}.rf-lists-of h3,.rf .rf-block h3{break-after:avoid}}`;
