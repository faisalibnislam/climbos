// A search ad: what was typed in, which headlines each searcher is shown, and what they did on the results page. No extra question is asked of them.
import { countedIn, NO_MARK } from "./counted.ts";
import { inEnglish } from "./adChecks.ts";
import { stoodInNote } from "./adCodes.ts";
import { block, escapeHtml as e, mark, plural, portrait, type FaceSource } from "./figures.ts";
import { fnv1a } from "./hash.ts";
import { BOARD } from "./doc.ts";
import { actionRow, inboxActs, scenePath, underPath } from "./inbox.ts";
import { hiddenAs, kindOf, type Kind } from "./kinds/index.ts";
import { mentions, readAsk, SHELF } from "./more.ts";
import { feedActs } from "./social.ts";
import { madeSince, completed, deviceFor, type Device, type Persona, type Run, type Setup, type Subject, type Visit } from "./types.ts";

/** Google's limits for a responsive search ad: characters, and how many of each. An ad shows at most 6 links on a computer and 8 on a phone. */
export const AD_LIMITS = { headline: 30, description: 90, path: 15, sitelink: 25, business: 25, headlines: [3, 15], descriptions: [2, 4], sitelinks: 8 } as const;

const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Length as Google counts it: an emoji is one, and a Chinese, Japanese or Korean character is two. */
export function adLength(s: string): number {
  let n = 0;
  for (const { segment } of graphemes.segment(s)) n += WIDE.test(segment) ? 2 : 1;
  return n;
}

/** One entry per line, however the list was pasted. Order and doubles are kept. */
export const linesOf = (text: string): string[] => text.split(/\r\n|\n|\r/).map((l) => l.trimStart().replace(/^(?:\d+[.)]|[-•*])\s+/, "").replace(/\s+/g, " ").trim()).filter(Boolean);

export type SearchAd = { term: string; headlines: string[]; descriptions: string[]; finalUrl: string; path: [string, string]; business: string; sitelinks: string[]; seed: string };
export function readAd(subject: Subject): SearchAd {
  const field = (name: string) => (subject.fields[name] ?? "").trim(), list = (name: string) => linesOf(subject.fields[name] ?? "");
  return { term: subject.title.trim(), headlines: list("headlines"), descriptions: list("descriptions"), finalUrl: field("finalUrl"), path: [field("path1"), field("path2")], business: field("business"), sitelinks: list("sitelinks"), seed: field("seed") };
}

/** The scene's paths. The scene draws them and the engine counts them. */
export const SERP = { list: "/", own: "/ad/own", sitelink: "/ad/own/site/", ad: "/ad/", result: "/result/", search: "/search" } as const;
/** What the page at a results path was, in the words a report uses. Null for a path a results page doesn't have. */
export function resultsPage(path: string): string | null {
  if (path.startsWith(SERP.sitelink)) return "Clicked a link under the ad";
  if (underPath(path, SERP.own)) return "Clicked the ad";
  return path === SERP.list ? "The results page" : path.startsWith(SERP.ad) ? "Another ad" : path.startsWith(SERP.result) ? "Another result" : underPath(path, SERP.search) ? "Searched again" : null;
}

/** What one searcher is shown: the ad's words, and its place among the four ads from the top. `turn` is which of the test's people it is, counted from 0: other scenes give people their places by it. */
export type Shown = { headlines: string[]; descriptions: string[]; sitelinks: string[]; position: 1 | 2 | 3; turn?: number };
/** The words this reader is shown. Each reader starts where the one before stopped, so no headline is shown more than once more than another, on phones and desktops alike. The second group goes on after the first. */
export function adShown(setup: Setup, reader: string, device: Device): Shown {
  const ad = readAd(setup.subject!), start = fnv1a(ad.seed), people = [...setup.personas, ...(setup.confirm?.personas ?? [])];
  const i = Math.max(0, people.findIndex((p) => p.id === reader)), before = people.slice(0, i).map((p) => deviceFor(setup, p));
  const turn = (all: string[], most: Record<Device, number>) => {
    const fits = (d: Device) => Math.min(all.length, most[d]), from = start + before.reduce((n, d) => n + fits(d), 0);
    return Array.from({ length: fits(device) }, (_, k) => all[(from + k) % all.length]!);
  };
  return { headlines: turn(ad.headlines, { desktop: 3, phone: 2 }), descriptions: turn(ad.descriptions, { desktop: 2, phone: 1 }), /* A phone has them in a row to swipe through, which nobody here can, so it shows the ones that fit. */ sitelinks: ad.sitelinks.slice(0, device === "desktop" ? 6 : 4), position: adPosition(ad.seed, i), turn: i };
}

/** The ad's place among the four ads, from the top, for the searcher at `i`. Every three searchers get all three places, and each three start one further on, so no headline keeps to one place. */
export const adPosition = (seed: string, i = 0) => (1 + ((fnv1a(`position:${seed}`) + i + Math.floor(i / 3)) % 3)) as 1 | 2 | 3;

export type AdActs = { clicked: boolean; clickedAt: number | null; sitelink: boolean; competitors: number; organic: number; searchedAgain: boolean; first: "own" | "competitor" | "organic" | "search" | null };
export function adActs(v: Visit): AdActs {
  const acts: AdActs = { clicked: false, clickedAt: null, sitelink: false, competitors: 0, organic: 0, searchedAgain: false, first: null };
  const ads = new Set<string>(), results = new Set<string>();
  v.steps.forEach((s, i) => {
    const path = scenePath(s.url), other = /^\/ad\/(\d+)(?:\/|$)/.exec(path)?.[1], result = /^\/result\/(\d+)(?:\/|$)/.exec(path)?.[1];
    if (underPath(path, SERP.own)) {
      acts.clicked = true;
      acts.clickedAt ??= i;
      if (path.startsWith(SERP.sitelink)) acts.sitelink = true;
      acts.first ??= "own";
    } else if (other) {
      ads.add(other);
      acts.first ??= "competitor";
    } else if (result) {
      results.add(result);
      acts.first ??= "organic";
    } else if (underPath(path, SERP.search) || (path === SERP.list && s.stoppedAt != null)) {
      // The only button to stop on the results page itself is the search button.
      acts.searchedAgain = true;
      acts.first ??= "search";
    }
  });
  acts.competitors = ads.size;
  acts.organic = results.size;
  return acts;
}

/** Whether someone did something to what was tested: clicked it, in a feed stopped on it or hid it, or on a job site or a shelf opened it. */
export const actedOnIt = (v: Visit) => { const f = feedActs(v); return adActs(v).clicked || f.stopped || f.hid || v.steps.some((s) => { const p = scenePath(s.url); return underPath(p, BOARD.own) || underPath(p, SHELF.own); }); };
/** Whether someone left a feed, a job site or a shelf before what was tested was ever on their screen. They say nothing about it, good or bad. */
export const neverReached = (v: Visit) => v.onScreen === false && !actedOnIt(v);
/** Whether an AI assistant's answer to this person named the brand. Null for anything else, and for a test whose answers aren't there. */
export const namedTo = (v: Visit, run: Run): boolean | null => kindOf(run.setup).type !== "aiAnswer" || !run.answers || !run.setup.subject ? null : mentions(run.answers[v.id]?.answer ?? "", readAsk(run.setup.subject).brand) > 0;
/**
 * Whether a finished reader noticed what was tested. Doing something to it is noticing it, nobody notices a post that was never on their screen, and a test that didn't ask counts everyone.
 * With the `run`, nobody noticed a brand that the AI answer they read doesn't name, whatever they say.
 */
export const noticedAd = (v: Visit, run?: Run) => !(run && namedTo(v, run) === false) && ((v.interview?.noticed !== false && v.onScreen !== false) || actedOnIt(v));
/** Whether only those who opened it can judge what was tested: an email, since engine 4. Before that, people who passed it over were graded on its row in the list. */
export const byOpeners = (run: Run): boolean => !!kindOf(run.setup).inbox && madeSince(run, 4);
/** Whether some of the finished people may not count, because they never met what was tested. */
export const someCount = (run: Run): boolean => hiddenAs(kindOf(run.setup)) !== null || byOpeners(run);
/** The finished people whose answers are about what was tested: everyone, except those who never noticed the ad or post, or never opened the email. */
export const judged = (run: Run): Visit[] => (hiddenAs(kindOf(run.setup)) ? completed(run).filter((v) => noticedAd(v, run)) : byOpeners(run) ? completed(run).filter((v) => inboxActs(v).opened) : completed(run));
/** Whom the report says understood it, leaving out those who never noticed it. */
export const grasped = (run: Run): string[] => {
  const ids = run.analysis?.understood ?? [];
  if (!someCount(run)) return ids;
  const who = new Set(judged(run).map((v) => v.id));
  return ids.filter((id) => who.has(id));
};
/** How many of the people who missed it left before reaching it, when that is most of them. 0 otherwise, so what they missed is told as before. */
const mostlyGone = (run: Run) => { const missed = completed(run).length - judged(run).length, gone = completed(run).filter(neverReached).length; return gone * 2 > missed ? gone : 0; };
/** In how many answers an AI assistant named the brand, in words, when it was too few to judge. Null for anything else, and when the answers aren't there. */
function rarelyNamed(run: Run): string | null {
  const given = kindOf(run.setup).type === "aiAnswer" ? run.visits.flatMap((v) => run.answers?.[v.id] ?? []) : [], { length: of } = given;
  if (!of) return null;
  const n = given.filter((a) => mentions(a.answer, readAsk(run.setup.subject!).brand)).length;
  return n === 0 ? "the assistant didn’t name it" : n < 3 || n * 2 < of ? `the assistant named it in ${n} of ${plural(of, "answer")}` : null;
}
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** Why a test has no grade, when too few people noticed the ad or post to judge it: under 3, or under half. For an email, when fewer than 3 opened it. Null for anything else. */
export function noGrade(run: Run): string | null {
  if (run.setup.battle) return "No grade: buyers chose between websites.";
  // Nobody can leave these, and what their ratings are about says little of how good the thing is.
  const counted = countedIn(run);
  if (counted) return NO_MARK[counted];
  const kind = kindOf(run.setup), it = hiddenAs(kind), of = completed(run).length, saw = judged(run).length;
  // Most emails are never opened, so that alone is no reason. Under three opinions are too few.
  if (of && byOpeners(run)) return saw >= 3 ? null : `No grade: too few ${kind.readers} opened the ${kind.noun}.`;
  if (!it || !of || (saw >= 3 && saw * 2 >= of)) return null;
  const why = mostlyGone(run) ? null : kind.scene === "shelf" && saw * 2 < of ? "most people never opened it" : rarelyNamed(run);
  return `No grade: ${why ?? `too few ${kind.readers} ${mostlyGone(run) ? "reached" : "noticed"} the ${it}`}.`;
}
/** What to try when most people missed it. */
const advice = (kind: Kind) => (kind.scene === "feed" ? "Give it a stronger picture or first line, then test again." : kind.scene === "article" ? "Make the banner say one thing in large words, then test again." : kind.scene === "board" ? "Use the job title people search for and show the pay, then test again." : kind.type === "appListing" ? "Say what the app does in its name or subtitle, then test again."
  : kind.type === "youtube" ? "Make the title promise one clear thing and the picture readable at a glance, then test again." : kind.type === "aiAnswer" ? "Publish pages that answer the questions these buyers asked, then ask again later." : "Put the words people search for at the start of your headlines, then test again.");
/**
 * What a report leads with when most people didn't notice the ad or post, or left before reaching it. Counted here, never written by the analyst. Null otherwise.
 * `told` is the same for the analyst's instructions.
 */
export function unnoticed(run: Run): { missed: number; of: number; headline: string; summary: string; advice: string; told: string } | null {
  const kind = kindOf(run.setup), it = hiddenAs(kind);
  if (!it) return null;
  const of = completed(run).length, saw = judged(run).length, missed = of - saw;
  if (missed * 2 <= of) return null;
  const left = mostlyGone(run), gone = completed(run).filter(neverReached).length, thought = saw ? ` What the ${saw === 1 ? "one" : saw} who noticed it thought is below.` : "";
  if (left) return {
    missed, of, headline: `${left} of ${plural(of, kind.reader)} left before reaching your ${it}.`,
    summary: `So this test says little about the ${it} itself.${missed > left ? ` ${missed - left} more reached it and didn’t notice it.` : ""}${thought}`,
    advice: `Test again with more ${kind.readers}, so that enough of them reach it.`, told: `${left} of ${of} ${kind.readers} left before the ${it} was on their screen. Lead with that, and don't call the ${it} unclear or say it was missed because of how it looks.`,
  };
  const untold = completed(run).filter((v) => namedTo(v, run) === false).length;
  if (untold) {
    const rare = rarelyNamed(run), says = `The answer didn’t name it for ${untold} of ${plural(of, kind.reader)}.`, overlooked = missed > untold ? ` ${missed - untold} more read its name and didn’t notice it.` : "";
    return { missed, of, headline: rare ? `${capital(rare)}.` : says, summary: `${rare ? "" : "Most people can’t judge it. "}So this test says little about how clear or trustworthy it is.${overlooked}${thought}`, advice: advice(kind), told: `${says.replace("’", "'")}${overlooked.replace("’", "'")} Lead with that and don't call the ${it} unclear.` };
  }
  const never = kind.scene === "shelf" ? "most people never opened it" : rarelyNamed(run), didnt = `${missed} of ${plural(of, kind.reader)} didn’t notice your ${it}.`;
  if (never) return {
    missed, of, headline: `${capital(never)}.`, summary: `${didnt} So this test says little about how clear or trustworthy it is.${gone ? ` ${gone} of them left before reaching it.` : ""}${thought}`, advice: advice(kind),
    told: `${missed} of ${of} ${kind.readers} didn't notice the ${it}${kind.scene === "shelf" ? "" : `, and ${never.replace("’", "'")}`}. Lead with that and don't call the ${it} unclear.`,
  };
  return {
    missed, of, told: `${missed} of ${of} ${kind.readers} didn't notice the ${it}. Lead with that and don't call the ${it} unclear.`, headline: `${missed} of ${plural(of, kind.reader)} didn’t notice your ${it}.`,
    summary: `So this test says little about how clear or trustworthy it is.${gone ? ` ${gone} of them left before reaching it.` : ""}${thought}`,
    advice: advice(kind),
  };
}

const did = {
  clicked: (a: AdActs) => a.clicked,
  competitor: (a: AdActs) => a.competitors > 0,
  organic: (a: AdActs) => a.organic > 0,
  searchedAgain: (a: AdActs) => a.searchedAgain,
  nothing: (a: AdActs) => a.first === null,
};
type Did = keyof typeof did;
const ROWS: [name: string, key: Did][] = [["Clicked your ad", "clicked"], ["Clicked a competitor’s ad", "competitor"], ["Clicked another result", "organic"], ["Searched again", "searchedAgain"], ["Did none of these", "nothing"]];

export type AdSummary = { searchers: number; clicked: number; competitor: number; organic: number; searchedAgain: number; nothing: number; blockers: number };
/** How many of the finished searchers did each thing. Null when this kind of test has no results page. */
export function adSummary(run: Run): AdSummary | null {
  if (!kindOf(run.setup).serp) return null;
  const done = completed(run), acts = done.map(adActs), n = (key: Did) => acts.filter(did[key]).length;
  return { searchers: done.length, clicked: n("clicked"), competitor: n("competitor"), organic: n("organic"), searchedAgain: n("searchedAgain"), nothing: n("nothing"), blockers: done.filter((v) => v.persona.media?.adBlocker === true).length };
}

/** For each headline and description, how many finished searchers were shown it and how many of those clicked the ad. One typed twice has one row. */
export function headlineTable(run: Run): { text: string; part: "headline" | "description"; shown: number; clicked: number }[] {
  if (!kindOf(run.setup).serp) return [];
  const ad = readAd(run.setup.subject!), seen = completed(run).map((v) => ({ shown: adShown(run.setup, v.persona.id, v.device), clicked: adActs(v).clicked }));
  const rows = (part: "headline" | "description", key: "headlines" | "descriptions") => [...new Set(ad[key])].map((text) => {
    const saw = seen.filter((s) => s.shown[key].includes(text));
    return { text, part, shown: saw.length, clicked: saw.filter((s) => s.clicked).length };
  });
  return [...rows("headline", "headlines"), ...rows("description", "descriptions")];
}

export type AdVersus = { sides: { clicked: number; competitor: number; organic: number }[]; people: { persona: Persona; clicked: boolean[] }[]; dropped: number };
/** Every side with only the people who finished them all, in the same order. */
function together(runs: Run[]): { runs: Run[]; dropped: number } | null {
  if (runs.length < 2 || runs.some((r) => !kindOf(r.setup).serp)) return null;
  const finished = runs.map((r) => new Map(completed(r).map((v) => [v.persona.id, v])));
  const everyone = [...new Set(runs.flatMap((r) => r.visits.map((v) => v.persona.id)))], keep = everyone.filter((id) => finished.every((m) => m.has(id)));
  return { runs: runs.map((r, i) => ({ ...r, visits: keep.map((id) => finished[i]!.get(id)!) })), dropped: everyone.length - keep.length };
}
/** Sides compared on the same people. Anyone who didn't finish every side is left out, and counted. */
export function adVersus(runs: Run[]): AdVersus | null {
  const same = together(runs);
  if (!same) return null;
  return {
    sides: same.runs.map((r) => { const { clicked, competitor, organic } = adSummary(r)!; return { clicked, competitor, organic }; }),
    people: same.runs[0]!.visits.map((v, i) => ({ persona: v.persona, clicked: same.runs.map((r) => adActs(r.visits[i]!).clicked) })),
    dropped: same.dropped,
  };
}

const TITLE = "What searchers did on the results page";
/** From how many viewers on a headline's clicks are counted: with fewer they are close to noise, so only who saw it is said. Reports from before engine 4 counted from 3. */
export const enoughSaw = (run: Pick<Run, "engine">) => (madeSince(run, 4) ? 8 : 3);
/** Why some of an ad's words have no clicks beside them. */
export const FEW_SAW = "Clicks are counted from 8 viewers on. Fewer say too little about one line.";
/** The ad's words, each with how many who saw it clicked the ad. */
function words(run: Run, side?: string): string {
  const table = headlineTable(run), enough = enoughSaw(run), counts = madeSince(run, 4);
  const part = (name: string, rows: typeof table) => {
    if (!rows.length) return "";
    const some = rows.some((r) => r.shown >= enough);
    const lines = rows.map((r) => {
      if (counts && r.shown < enough) return `<div><span style="overflow-wrap:anywhere"><bdi>${e(r.text)}</bdi></span><span class=rf-marks aria-hidden=true></span><b>${r.shown} saw it</b></div>`;
      const marks = r.shown <= 25 ? mark("good").repeat(r.clicked) + mark("mid").repeat(r.shown - r.clicked) : `<i class="rf-bar rf-good" style="width:${Math.round((r.clicked / r.shown) * 100)}%"></i>`;
      return `<div><span style="overflow-wrap:anywhere"><bdi>${e(r.text)}</bdi>${r.shown < enough ? "<br><small>Too few saw it to say</small>" : ""}</span><span class=rf-marks aria-hidden=true>${marks}</span><b>${r.clicked} of ${r.shown}</b></div>`;
    }).join("");
    return `<h3>${e(side ? `${side}: ${name.toLowerCase()}` : name)}</h3><p class=rf-note>${[(!counts || some) && "Clicked the ad, of the searchers who were shown each one.", counts && rows.some((r) => r.shown < enough) && FEW_SAW].filter(Boolean).join(" ")}</p><div class=rf-units>${lines}</div>`;
  };
  return part("Headlines", table.filter((r) => r.part === "headline")) + part("Descriptions", table.filter((r) => r.part === "description"));
}
/** Who may never see a real ad. Null when nobody blocks ads, and since engine 4, where nobody in an ad test is told that they do. */
const blocking = (s: AdSummary) => (s.blockers ? `${s.blockers} of ${plural(s.searchers, "searcher")} block${s.searchers === 1 ? "s" : ""} ads. On a real results page they may never see yours.` : null);
/** What to know when reading the numbers: how many didn't notice the ad, that it moved among the ads, who blocks ads, that an ad in another language stood among English results, and what stood in for the codes Google fills in. */
export function adNotes(run: Run): { missed: string | null; place: string | null; blockers: string | null; language: string | null; stoodIn: string | null } {
  const s = adSummary(run);
  if (!s) return { missed: null, place: null, blockers: null, language: null, stoodIn: null };
  const missed = s.searchers - judged(run).length;
  const places = new Set(completed(run).map((v) => adShown(run.setup, v.persona.id, v.device).position));
  return { missed: missed ? `${missed} of ${plural(s.searchers, "searcher")} didn’t notice the ad.` : null, place: places.size > 1 ? "The ad’s place among the ads varied from person to person." : null, blockers: madeSince(run, 4) ? null : blocking(s), language: amongEnglish(run), stoodIn: stoodInNote(run) };
}
/** The built-in results, shown when none were written for the search, are in English. */
function amongEnglish(run: Run): string | null {
  const subject = run.setup.subject!, ad = readAd(subject);
  return subject.fields.results || inEnglish([ad.term, ...ad.headlines, ...ad.descriptions]) ? null : "The other ads and results on the page were in English.";
}
const asides = (all: (string | null | undefined)[]) => all.map((t) => (t ? `<p class=rf-note>${e(t)}</p>` : "")).join("");

/** What the searchers did, one row per action, then the ad's words and how to read them. The report's top says what it can't tell. Null without a results page or anyone who finished. */
export function adPart(run: Run): { note: string; body: string } | null {
  const s = adSummary(run), { missed, place, blockers, language, stoodIn } = adNotes(run);
  if (!s || !s.searchers) return null;
  return { note: `Shown to ${plural(s.searchers, "searcher")}, among other ads and results. One person can be in several rows.`, body: `<div class=rf-units>${ROWS.map(([name, key]) => actionRow(name, s[key], s.searchers)).join("")}</div>${words(run)}${asides([missed, place, language, stoodIn, blockers])}` };
}
/** The same rows as a figure of their own, ending with what it can't tell. */
export function adFigures(run: Run, _from?: FaceSource): string {
  const part = adPart(run);
  return part ? block(TITLE, part.note, part.body + asides([kindOf(run.setup).caveat])) : "";
}

/** The sides side by side, on the people who finished every one. */
export function adVersusFigures(runs: Run[], names: string[], from?: FaceSource): string {
  const same = together(runs), v = adVersus(runs);
  if (!same || !v) return "";
  if (!v.people.length) return block(TITLE, "Nobody finished every side, so there is nothing to compare.", `<p class=rf-note>${e(kindOf(runs[0]!.setup).caveat ?? "")}</p>`);
  const n = v.people.length, sums = same.runs.map((r) => adSummary(r)!);
  const heads = `<tr><th></th>${names.map((x) => `<th>${e(x)}</th>`).join("")}</tr>`;
  const rows = ROWS.map(([name, key]) => `<tr><th>${e(name)}</th>${sums.map((s) => `<td><b>${s[key]}</b> of ${n}</td>`).join("")}</tr>`).join("");
  // A mark under each side whose ad the person clicked.
  const people = v.people.map((p) => `<tr><th><span class=rf-who>${portrait(p.persona, from, "rf-small-face")}<span>${e(p.persona.name)}</span></span></th>${p.clicked.map((c) => `<td>${c ? `${mark("good")}<span class=rf-sr>Clicked</span>` : "<span class=rf-sr>Not clicked</span>"}</td>`).join("")}</tr>`).join("");
  const note = v.dropped ? `${plural(v.dropped, "searcher")} left out, because they didn’t finish every side.` : "The same searchers saw every side.";
  return block(TITLE, note, `<div class=rf-wide><table class="rf-table rf-many">${heads}${rows}${people}</table></div>${same.runs.map((r, i) => words(r, names[i])).join("")}${asides([...new Set(same.runs.map(stoodInNote)), adNotes(runs[0]!).blockers && blocking(sums[0]!), kindOf(runs[0]!.setup).caveat])}`);
}
