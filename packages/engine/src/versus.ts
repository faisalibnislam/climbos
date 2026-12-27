// Two tests side by side: a website and a competitor, or two versions of one website, seen by the same visitors.
// Every number is counted from the visits. Only visitors who finished both sides are compared one to one.
import { textDoc } from "./doc.ts";
import { block, dial, escapeHtml as e, figureCss, hasFinal, one, pct, portrait, reportWords, vars, whole, tableCss, wideCss, type FaceSource } from "./figures.ts";
import { adSummary, adVersusFigures, grasped, judged, namedTo, noGrade, readAd } from "./ad.ts";
import { alikeInList, boardVersus, boardVersusFigures } from "./docActs.ts";
import { inboxSummary, inboxVersusFigures, openedFirst } from "./inbox.ts";
import { kindOf } from "./kinds/index.ts";
import { cutText, readPost } from "./post.ts";
import { shelfSummary } from "./moreActs.ts";
import { pageCss, type Brand } from "./report.ts";
import { otherHabits, scorecard, stats } from "./scoring.ts";
import { countedIn, countedSides, countedVersus, DECIDES, withoutRivals, type SideCount } from "./counted.ts";
import { byParts, endTitle, stayingVersus, toTheEnd } from "./staying.ts";
import { bannerSummary, bannerVersus, feedSummary, feedVersus, feedVersusFigures } from "./social.ts";
import { addressOf, completed, madeSince, nameOf, title, type Run, type Visit } from "./types.ts";

export type Relation = "competitor" | "versions" | "adToPage";
/**
 * What each side is called. An email's or a search ad's versions are the original and the options tested beside it (`more` is a third side);
 * a website's two versions are A and B, a social ad's or a post's are A, B and C, and competitors go by name. An ad and the page it opens are two steps of one journey.
 */
export function sideNames(a: Run, b: Run, relation: Relation, more: Run[] = []): [string, string, ...string[]] {
  // Only the kind is read: a list names its sides without their visits.
  const letter = (i: number) => String.fromCharCode(65 + i), others = [b, ...more], { inbox, serp } = kindOf(a.setup);
  if (relation === "versions") return (inbox || serp ? ["Original", ...others.map((_, i) => `Option ${letter(i)}`)] : [a, ...others].map((_, i) => `Version ${letter(i)}`)) as [string, string, ...string[]];
  if (relation === "adToPage") return ["The ad", "The landing page"];
  return [nameOf(a), nameOf(b), ...more.map(nameOf)];
}
/** What decides between versions of a social ad, a post, banners or a job post: what is counted, and how a side that got more of it is spoken of. Null for every other kind. */
const sceneCount = (r: Run): { by: "clicks" | "engaged" | "opens"; title: string; most: (word: string) => string; none: string } | null => {
  const { type, scene } = kindOf(r.setup);
  if (scene === "article") return { by: "clicks", title: "Clicked a banner", most: (word) => `got ${word} clicks`, none: "Nobody clicked" };
  if (scene === "board") return { by: "opens", title: "Opened it", most: (word) => `was opened by ${word} job seekers`, none: "Nobody opened it" };
  if (scene !== "feed") return null;
  return type === "socialPost" ? { by: "engaged", title: "Liked, commented or shared", most: (word) => `had ${word} viewers like, comment or share`, none: "Nobody liked, commented or shared" }
    : { by: "clicks", title: "Tapped through", most: (word) => `was tapped through by ${word} viewers`, none: "Nobody tapped through" };
};
/** The last thing counted on each side of what has no scene: a final button pressed, an email reply's Send, an ad clicked, or what a new kind has instead. Null for one with nothing to press. */
const plainCount = (r: Run): { title: string; n: number } | null => {
  const { type } = kindOf(r.setup), shelf = shelfSummary(r);
  if (countedIn(r)) return null;
  if (byParts(r)) return { title: "Got to the end", n: toTheEnd(r).length };
  if (shelf) return type === "appListing" ? { title: "Pressed Get", n: shelf.got } : { title: "Kept watching", n: shelf.watched };
  if (type === "aiAnswer") return { title: "Read an answer that named it", n: completed(r).filter((v) => namedTo(v, r)).length };
  return hasFinal(r) ? pressedLast(r) : null;
};
const pressedLast = (r: Run) => (reportWords(r).serp ? { title: "Clicked the ad", n: adSummary(r)?.clicked ?? 0 } : reportWords(r).inbox ? { title: "Pressed Send on a reply", n: inboxSummary(r)?.replied ?? 0 } : { title: "Pressed a final button", n: stats(r).reachedFinal });
/** What a version shows, in short, to tell it from the others: an ad's headline or the start of the text, or the banners' files. */
function shownBy(r: Run): string {
  if (kindOf(r.setup).scene === "board") return short(flat(r.setup.subject!.title), 90);
  const subject = r.setup.subject!, { headline, text } = readPost(subject), line = flat(headline || text);
  return line ? short(line, 90) : subject.files.map((f) => f.name).join(", ");
}
const flat = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
/** The start of a text, ending at a word. Only a first word longer than half of it is cut through, as is a language without spaces. */
function short(s: string, most: number): string {
  const cut = cutText(s, most);
  if (cut === s) return s;
  const word = /^\s/.test(s.slice(cut.length)) ? cut.length : cut.lastIndexOf(" ");
  return `${(word >= cut.length / 2 ? cut.slice(0, word) : cut).replace(/[\s,;:–-]+$/, "")}…`;
}
/** A post's text as people read it: without the marks for headings and lists, and each line closed like a sentence. */
const plainWords = (text = "") => textDoc(text).sheets.flatMap((s) => s.blocks).flatMap((b) => (b.t === "pic" ? [] : b.t === "table" ? b.rows.map((r) => r.join(", ")) : b.text.split("\n"))).map((l) => l.trim()).filter(Boolean).map((l) => (/[\p{P}]$/u.test(l) ? l : `${l}.`)).join(" ");
const repeats = (all: string[]) => new Set(all).size < all.length;
/**
 * What tells each version of something in a feed, an article, a profile or a design from the others: its headline, else the first words of its text, else its pictures' names, else its button.
 * Only what differs between the sides is used. Where nothing readable does, every one is empty and the letter is all there is to call a side by.
 */
export function versionLabels(runs: Run[], most = 90): string[] {
  const none = runs.map(() => "");
  if (!alike(runs) || !runs.every((r) => r.setup.subject && kindOf(r.setup).scene)) return none;
  const has = runs.map(({ setup, setup: { subject: s } }) => kindOf(setup).scene === "board" ? [s!.title, s!.fields.pay, s!.fields.place, plainWords(s!.text)].map(flat) : [flat(s!.fields.headline), flat(s!.text || s!.fields.bio), s!.files.map((f) => f.name).join(", "), flat(s!.fields.button)]);
  const columns = has[0]!.map((_, k) => ({ k, all: has.map((h) => h[k]!) })).filter(({ all }) => new Set(all).size > 1).map(({ k, all }) => {
    const cut = all.map((s) => short(s, most));
    // Two posts are quoted from the word where they part, as is anything whose quotes would be the same.
    const post = k === 3 && runs.every((r) => kindOf(r.setup).scene === "board");
    if ((!repeats(cut) && !post) || repeats(all)) return cut;
    let at = 0;
    while (at < all[0]!.length && all.every((s) => s[at] === all[0]![at])) at++;
    const from = all[0]!.lastIndexOf(" ", at - 1) + 1;
    return all.map((s) => (from ? `…${short(s.slice(from), most)}` : short(s, most)));
  });
  let out = none;
  // Two sides that share a headline are told apart by the next thing that differs.
  for (const all of columns) if (repeats(out)) out = out.map((name, i) => (!name ? all[i]! : all[i] && out.filter((x) => x === name).length > 1 ? `${name}, ${all[i]}` : name));
  return repeats(out) ? none : out;
}
/** A version as the heading names it: its letter, and what tells it from the others. */
const called = (runs: Run[], names: string[], i: number) => { const label = versionLabels(runs, 48)[i]; return label ? `${names[i]}, “${label}”,` : names[i]!; };
/** The words a comparison uses. A website's never change. */
const versusWords = (r: Run, relation: Relation = "versions") => {
  const w = reportWords(r), versions = relation === "versions", scene = sceneCount(r), article = kindOf(r.setup).scene === "article", board = kindOf(r.setup).scene === "board";
  return {
    /** A feed or an article, where some may never notice what was tested, and what it is called. */
    scene: scene !== null, hides: w.hides, it: w.it,
    inbox: w.inbox, serp: w.serp, site: w.site, one: w.one, many: w.many, parts: w.parts, hard: w.parts ? "Stopped because something put them off" : "Left because something was hard", again: w.inbox || w.serp || scene || w.parts ? w.again : "Would come back", got: w.hides ? (w.it === "ad" ? "Could say what the ad offers" : board ? "Could say what the job is" : `Could say what the ${w.it} was for`) : w.parts ? "Could say what it is about" : "Understood what it is for", byOne: `${w.one.charAt(0).toUpperCase()}${w.one.slice(1)} by ${w.one}`,
    marks: `The average of their marks for clarity, ease, trust and ${w.inbox ? "opening the next one" : w.serp ? "clicking its ads again" : article ? "noticing its next ad" : board ? "opening its next post" : scene ? "stopping on its next one" : w.parts ? "wanting more" : "coming back"}, out of 5, and ${w.parts ? "how it ended for them" : "why they left"}.`,
    /** What sits under a side's name: the subject line of an email, the first headlines of a search ad, the words of a post, the address of anything else. */
    under: (x: Run, all: Run[]) => (scene ? (versions ? versionLabels(all)[all.indexOf(x)]! : shownBy(x)) : w.serp ? readAd(x.setup.subject!).headlines.slice(0, 2).join(" | ") : w.inbox ? nameOf(x) : w.parts ? (new Set(all.map(nameOf)).size > 1 ? nameOf(x) : "") : addressOf(x)),
    /** The line under the sides. Null for a website, which keeps its own. */
    note: (sides: number) => {
      const each = `${sides > 2 ? "every" : "both"} ${versions ? "version" : w.inbox ? "email" : "side"}${sides > 2 ? "" : "s"}`, tie = "They are simulated, and grades move a few points between tests, so treat a small gap as a tie.";
      if (scene) return `The same ${w.many} met ${each}, ${article ? "in the same article" : board ? "in the same place in the list. The other posts are made to fit each version, so they can differ" : "in the same place among the same posts"}. They are simulated, and what they do and their grades move a little between tests, so treat a small gap as a tie.${article ? ` ${w.caveat}` : ""}`;
      if (countedIn(r)) return `The same ${w.many} ${countedIn(r) === "shelf" ? "met" : "got"} ${each}, with nothing else changed. They are simulated, so treat a small gap as a tie.`;
      if (w.parts) return `The same ${w.many} went through ${each}, part by part. ${tie} This shows where each one loses people. It doesn’t predict what real people will do.`;
      return w.site ? null : w.serp ? `The same ${w.many} met ${each}, among the same other results. They are simulated, and their clicks and grades move a little between tests, so treat a small gap as a tie.` : w.inbox ? `The same ${w.many} read ${each}. ${tie}` : `The same ${w.many} tried ${each}. ${tie} This shows what each side makes hard. It doesn’t predict what real people will do.`;
    },
  };
};
/** Whom a count of what people thought is of, when some never noticed the ad. Left out for every other kind, whose counts are of everyone who finished. */
const among = <T extends Run[]>(all: T, of: number[]) => (reportWords(all[0]!).hides ? { of } : {});
/** Grades move about this much between two tests of the same thing, so a smaller gap says nothing. */
const CLOSE = 8;

/** `counted`: see `versionsVerdict`. `names`: what the sides are called when one of them was deleted, since their places no longer say. */
export type VersusOptions = { counted?: boolean; names?: string[] };
export type Verdict = { /** The side that stood out, or null when no single one did. */ side: number | null; by: "clicks" | "engaged" | "opens" | "grade"; /** Too little between the first two to call. */ close: boolean; /** For job posts: the side that led and those that looked just like it in the list. Who opened them then says nothing, so `side` is null. */ alike?: number[] };
/** Under 3 people, or under a fifth of them, is a difference a few people choosing otherwise would undo. Tests from before engine 5 are still read by this. */
const LEAST_PEOPLE = 3, LEAST_SHARE = 0.2;
type Did = { n: number; of: number };
/** A gap that two equal sides would show in more than 1 of 20 tests isn't called. */
const BY_CHANCE = 0.05;
/**
 * How often two sides that are equally good would differ at least this much, by Fisher's exact test, two-sided: of all ways to share out the people who did it
 * between the sides, the chance of those no likelier than the one that came out. It holds for small groups, and the same people on both sides only make it more careful.
 */
export function chanceOf(a: Did, b: Did): number {
  const logs = [0], did = a.n + b.n;
  for (let i = 1; i <= a.of + b.of; i++) logs.push(logs[i - 1]! + Math.log(i));
  const ways = (n: number, k: number) => logs[n]! - logs[k]! - logs[n - k]!, odds = (k: number) => Math.exp(ways(a.of, k) + ways(b.of, did - k) - ways(a.of + b.of, did));
  let sum = 0;
  for (let k = Math.max(0, did - b.of); k <= Math.min(did, a.of); k++) if (odds(k) <= odds(a.n) * (1 + 1e-9)) sum += odds(k);
  return Math.min(1, sum);
}
/** Whether the sides are held to that test. One made since engine 5 is enough. */
const tested = (runs: Run[]) => runs.some((r) => madeSince(r, 5));
/** How many of a side's finished people did what decides its comparison. */
const decidingOne = (r: Run): Did => { const ad = adSummary(r), readers = reportWords(r).inbox ? completed(r) : []; return ad ? { n: ad.clicked, of: ad.searchers } : { n: readers.filter(openedFirst).length, of: readers.length }; };
const alike = (runs: Run[]) => runs.every((r) => r.setup.subject?.type === runs[0]!.setup.subject?.type);
/** The same for every side. Versions of an ad, a post or banners are counted on the people who finished them all, and in a feed reached every one, so every count is of the same people. */
function deciding(runs: Run[]): Did[] {
  const scene = alike(runs) ? sceneCount(runs[0]!) : null;
  if (!scene) return runs.map(decidingOne);
  const feed = feedVersus(runs), article = bannerVersus(runs), board = boardVersus(runs);
  if (board) return board.sides.map((s) => ({ n: s.opened, of: board.people.length }));
  return feed ? feed.sides.map((s) => ({ n: scene.by === "engaged" ? s.engaged : s.clicked, of: feed.people.length })) : article ? article.clicked.map((n) => ({ n, of: article.people })) : runs.map(decidingOne);
}
/** One count, a number a side. `none` says that no side is the best. `of` is whom it is of when that isn't everyone who finished, and `fewer` says the lowest is the best. */
type Count = { title: string; values: number[]; of?: number[]; fewer?: boolean; none?: boolean };
/** The last count of every side. For an ad, a post or banners it is what decides, of the same people, so the table can't point another way than the heading. Null when no one can be counted. */
function finalCount(runs: Run[]): Count | null {
  const scene = alike(runs) ? sceneCount(runs[0]!) : null;
  if (!scene) { const all = runs.map(plainCount); return all[0] ? { title: all[0].title, values: all.map((c) => c?.n ?? 0) } : null; }
  const did = deciding(runs);
  return did[0]!.of ? { title: scene.title, values: did.map((d) => d.n), of: did.map((d) => d.of), ...(versionsVerdict(runs).alike ? { none: true } : {}) } : null;
}
/** How many a comparison in a feed, an article or on a job site counts, and how many left before reaching what is tested. */
function metIn(runs: Run[]): { people: number; gone: number } | null {
  const met = feedVersus(runs) ?? boardVersus(runs);
  return met ? { people: met.people.length, gone: met.gone } : bannerVersus(runs);
}
/** Whether such a comparison has nobody to count because someone left before reaching it on every side. */
const nobodyReached = (runs: Run[]) => { const met = metIn(runs); return Boolean(met?.gone && !met.people); };
/**
 * The side most people clicked (search ads, social ads and banners), opened (emails and job posts), or liked, commented on or shared (posts), as a share of those
 * who finished it, or the one graded highest (everything else). For a social ad, a post, banners and a job post that is a share of those who finished every side.
 * It names the same side as the cloud's `preferredSide`, which scores real results and compares the same people (`whoDecided`). `counted` is false for emails from before their counts were
 * kept with the test: those go by the grade there, so they do here. A job post that looks like another version in the list can't win by who opened it.
 */
export function versionsVerdict(runs: Run[], counted = true): Verdict {
  const w = reportWords(runs[0]!), same = alike(runs), did = deciding(runs), scene = same ? sceneCount(runs[0]!) : null;
  if (scene && did.some((d) => !d.of)) return { side: null, by: scene.by, close: true };
  const by = scene ? scene.by : same && did.every((d) => d.of > 0) ? (w.serp ? "clicks" : w.inbox && counted ? "opens" : "grade") : "grade";
  const known = (by === "grade" ? runs.map((r) => scorecard(r)?.overall) : did.map((d) => d.n / d.of)).flatMap((value, side) => (value === undefined ? [] : [{ side, value }])).sort((a, b) => b.value - a.value);
  const [first, second] = known;
  if (!first || !second) return { side: null, by, close: true };
  const twins = scene?.by === "opens" ? alikeInList(runs, first.side) : [];
  if (twins.length) return { side: null, by, close: true, alike: twins };
  const gap = first.value - second.value, fewest = Math.min(did[first.side]!.of, did[second.side]!.of);
  // The small amount keeps 0.6 - 0.4 at a fifth.
  return { side: gap === 0 ? null : first.side, by, close: by === "grade" ? gap < CLOSE : tested(runs) ? chanceOf(did[first.side]!, did[second.side]!) > BY_CHANCE : gap + 1e-9 < LEAST_SHARE || gap * fewest + 1e-9 < LEAST_PEOPLE };
}
/** What a comparison decided by clicks, opens or likes says at the top, and the counts behind it. Null when the grades decide, which have their own words. */
function verdictWords(runs: Run[], names: string[], versions: boolean, counted?: boolean): { title: string; text: string } | null {
  const v = versionsVerdict(runs, counted), ad = Boolean(reportWords(runs[0]!).serp), did = deciding(runs), more = runs.length > 2, scene = v.by === "grade" ? null : sceneCount(runs[0]!);
  if (v.by === "grade") {
    if (!ad) return null;
    const none = names.filter((_, i) => !did[i]!.of);
    return { title: "No side stood out", text: none.length ? `Nobody finished ${list.format(none)}, so the clicks can’t be compared.` : "These are different kinds of test, so the clicks can’t be compared." };
  }
  const name = v.side === null ? "" : names[v.side] === "Original" ? "The original" : names[v.side]!;
  if (scene && !did[0]!.of) return { title: "No side stood out", text: `Nobody ${nobodyReached(runs) ? "reached it on" : "finished"} every side, so there is nothing to compare.` };
  const first = Boolean(kindOf(runs[0]!.setup).daySteps), what = scene ? scene.most(more ? "the most" : "more") : ad ? `got ${more ? "the most" : "more"} clicks` : first ? `had its first email opened by ${more ? "the most" : "more"} readers` : `was opened by ${more ? "the most" : "more"} readers`;
  const asked = scene ? new Set(runs.flatMap((r) => r.visits.map((x) => x.persona.id))).size : 0, { one, many } = reportWords(runs[0]!), of = did[0]!.of;
  const counts = scene ? `${did.every((d) => !d.n) ? `${scene.none} on ${more ? "any" : "either"} side. ` : ""}${scene.title}: ${names.map((n, i) => `${n} ${did[i]!.n} of ${did[i]!.of}`).join(", ")}.${asked > of ? ` Each count is of the ${of === 1 ? `one ${one}` : `${of} ${many}`} who finished every side${metIn(runs)?.gone ? " and reached it on each" : ""}.` : ""}`
    : `${ad ? "Clicked the ad" : first ? "Opened the first email" : "Opened the email"}: ${names.map((n, i) => `${n} ${did[i]!.n} of ${did[i]!.of}`).join(", ")}.${did.some((d) => d.of !== did[0]!.of) ? " Each count is of everyone who finished that side." : ""}`;
  if (v.alike) return { title: "No side stood out", text: `${list.format(v.alike.map((i) => names[i]!))} look the same in the list of jobs, so who opened them says nothing about which is better. Who would apply on each side is shown below. ${counts}` };
  if (v.side === null) return { title: "No side stood out", text: counts };
  return v.close ? { title: "Too close to call", text: `${name} ${what}, but ${tested(runs) ? "a gap this small can happen by chance in a group this size" : "the difference is too small to call"}. ${counts}` } : { title: `${versions && scene ? called(runs, names, v.side) : name} ${what} in this test`, text: counts };
}
const list = new Intl.ListFormat("en-US", { type: "conjunction" });
/** Which side a count marks as the best: only one whose lead over every other is unlikely by chance. */
const leader = (c: SideCount): number => {
  const top = c.fewer ? Math.min(...c.values) : Math.max(...c.values), at = c.values.indexOf(top), did = c.values.map((n, i) => ({ n, of: c.of[i]! }));
  return c.values.lastIndexOf(top) === at && did.every((d, i) => i === at || chanceOf(did[at]!, d) <= BY_CHANCE) ? at : -1;
};
/** What the comparison of a look, an idea, a price list or a package says at the top. None of them has a grade, so the count that says most decides. Null for any other kind. */
function countedWords(runs: Run[], names: string[]): { title: string; text: string } | null {
  const kind = countedIn(runs[0]!);
  if (!kind) return null;
  const c = countedSides(runs)?.counts[DECIDES[kind].at];
  if (!c) return { title: "Nothing to compare", text: `Nobody finished every version, or they are different kinds of test.` };
  const best = leader(c), text = `${c.title}: ${names.map((n, i) => `${n} ${c.values[i]} of ${c.of[i]}`).join(", ")}.`;
  return best < 0 ? { title: "Too close to call", text: `${text} A gap this small can happen by chance in a group this size.` } : { title: DECIDES[kind].says(runs.length > 2 ? "Most" : "More", names[best]!), text };
}
/** Which sides have no grade and why, for ads and posts that too few people noticed or reached. Sides with the same reason share a sentence. Null when every side has a grade. */
function ungraded(runs: Run[], names: string[]): string | null {
  const why = new Map<string, string[]>();
  runs.forEach((r, i) => { if (!scorecard(r)) { const reason = noGrade(r)?.replace(/^No grade: /, "") ?? ""; why.set(reason, [...(why.get(reason) ?? []), names[i]!]); } });
  return why.size ? [...why].map(([reason, none]) => `${list.format(none)} ${none.length > 1 ? "have" : "has"} no grade${reason ? `: ${reason}` : "."}`).join(" ") : null;
}
/** A side's grade, or why it has none. */
const gradeOf = (r: Run) => { const c = scorecard(r); return c ? dial(c.letter, c.overall) : `<p style="flex:none;width:7.5em;margin:0;font-weight:600">${e(noGrade(r) ?? "No grade")}</p>`; };
/** Whether sides can be compared: each has a written report and a grade. Ads and posts are compared by what people did, so they need no grade. */
const comparable = (runs: Run[]) => runs.every((r) => r.analysis && (scorecard(r) || reportWords(r).hides || countedIn(r)));

/** Said instead of ratings when nobody noticed an ad or a post on every side. Nothing when nobody reached it, which was just said. A search ad's words never change. */
const unrated = (runs: Run[], w: ReturnType<typeof versusWords>, sides: { every: string; any: string }) =>
  nobodyReached(runs) ? "" : w.scene && runs.every((r) => !judged(r).length) ? `Nobody noticed the ${w.it} on ${sides.any} side.` : `No ${w.one} noticed the ${w.it} on ${sides.every}, so their ratings aren’t compared.`;
const mean = (v: Visit) => { const i = v.interview!; return (i.clarity + i.ease + i.trust + i.would_return) / 4; };
/** `rows` is empty when a side has no grade. */
export function versus(a: Run, b: Run, counted = true) {
  const [x, y] = [scorecard(a), scorecard(b)], verdict = versionsVerdict([a, b], counted);
  if (!comparable([a, b])) return null;
  const rows = !x || !y ? [] : [{ title: "Overall", a: x.overall, b: y.overall }, ...x.scores.flatMap((s) => { const o = y.scores.find((t) => t.id === s.id); return o ? [{ title: s.title, a: s.value, b: o.value }] : []; })];
  const others = new Map(judged(b).map((v) => [v.persona.id, v]));
  const people = judged(a).flatMap((v) => { const o = others.get(v.persona.id); return o ? [{ a: v, b: o, gap: mean(o) - mean(v) }] : []; });
  const s = stats(a), t = stats(b), back = (r: Run) => judged(r).filter((v) => v.interview!.would_return >= 4).length, last = finalCount([a, b]);
  const sure: { of?: number[] } = among([a, b], [judged(a).length, judged(b).length]);
  return {
    rows, people, verdict, close: verdict.side === null || verdict.close,
    counts: countedIn(a) ? (countedSides([a, b])?.counts ?? []).map((c) => ({ title: c.title, a: c.values[0]!, b: c.values[1]!, of: c.of })) : [
      { title: versusWords(a).got, a: grasped(a).length, b: grasped(b).length, ...sure }, { title: versusWords(a).hard, a: s.friction, b: t.friction },
      { title: versusWords(a).again, a: back(a), b: back(b), ...sure }, ...(last ? [{ title: last.title, a: last.values[0]!, b: last.values[1]!, ...(last.of ? { of: last.of } : {}) }] : []),
    ], of: [s.visitors, t.visitors] as const, preferred: [people.filter((p) => p.gap <= -0.5).length, people.filter((p) => p.gap >= 0.5).length] as const,
  };
}

const hard = (r: Run, name: string) => `<div><h3>${e(name)}</h3>${r.analysis!.findings.length ? `<ol>${r.analysis!.findings.slice(0, 5).map((f) => `<li><b>${e(f.title)}</b><small>${title("severity", f.severity)}, ${f.visitors.length} of ${completed(r).length} ${reportWords(r).many}</small></li>`).join("")}</ol>` : "<p>No problems stood out.</p>"}</div>`;
const works = (r: Run, name: string) => `<div><h3>${e(name)}</h3>${r.analysis!.strengths.length ? `<ul>${r.analysis!.strengths.slice(0, 4).map((f) => `<li><b>${e(f.title)}</b><small>${e(f.detail)}</small></li>`).join("")}</ul>` : "<p>Nothing stood out.</p>"}</div>`;

/** Said when Claude judged the sides to be about different topics, so the same people had different habits. */
export const HABITS_DIFFER = "Not quite like for like: visitors were told habits about different topics on each side.";
/** The line under a side's name. Only a version with nothing to tell it apart has none. */
const under = (words: string, scene: boolean) => (words || !scene ? `<p class=rf-note>${e(words)}</p>` : "");
/** The comparison as part of a page. */
export function versusFigures(a: Run, b: Run, relation: Relation, from?: FaceSource, o: VersusOptions = {}) {
  const v = versus(a, b, o.counted);
  if (!v) return "";
  const [p, q] = (o.names ?? sideNames(a, b, relation)) as [string, string], w = versusWords(a, relation), key = `<ul class=rf-key><li><i class=rf-a></i>${e(p)}</li><li><i class=rf-b></i>${e(q)}</li></ul>`, n = v.people.length;
  const own = countedWords([a, b], [p, q]), said = own ?? verdictWords([a, b], [p, q], relation === "versions", o.counted), none = ungraded([a, b], [p, q]), heading = said?.title ?? (v.close ? "Too close to call" : `${relation === "versions" ? called([a, b], [p, q], v.verdict.side === 0 ? 0 : 1) : v.verdict.side === 0 ? p : q} graded higher`);
  const rated = w.hides ? (n ? `Of ${n} ${n === 1 ? w.one : w.many} who noticed the ${w.it} on both sides, ${v.preferred[0]} rated ${p} higher, ${v.preferred[1]} rated ${q} higher, and ${n - v.preferred[0] - v.preferred[1]} saw little difference.` : unrated([a, b], w, { every: "both sides", any: "either" })) : n ? `${v.preferred[0]} of ${n} ${w.many} rated ${p} higher, ${v.preferred[1]} rated ${q} higher, and ${n - v.preferred[0] - v.preferred[1]} saw little difference.` : `No ${w.one} finished both ${w.parts ? "versions" : "sides"}.`;
  const lead = [said?.text, own ? "" : rated, otherHabits(a, b) ? HABITS_DIFFER : ""].filter(Boolean).join(" ");
  const side = (r: Run, name: string) => `<div>${own ? "" : gradeOf(r)}<div><h2>${e(name)}</h2>${under(w.under(r, [a, b]), w.scene || w.parts)}<p>${e(r.analysis!.headline)}</p></div></div>`;
  const rows = v.rows.map((r) => `<div><span>${e(r.title)}</span><span class=rf-scale><i class="rf-span rf-mid" style="left:${pct(Math.min(r.a, r.b))};width:${pct(Math.abs(r.a - r.b))}"></i><i class=rf-a style="left:${pct(r.a)}"></i><i class=rf-b style="left:${pct(r.b)}"></i></span><span class=rf-score>${whole(r.a)} · ${whole(r.b)}</span></div>`).join("");
  const heads = `<tr><th></th><th>${e(p)}</th><th>${e(q)}</th></tr>`, counts = v.counts.map((c) => `<tr><th>${e(c.title)}</th><td>${c.a} of ${(c.of ?? v.of)[0]}</td><td>${c.b} of ${(c.of ?? v.of)[1]}</td></tr>`).join("");
  const people = v.people.map((r) => `<tr><th><span class=rf-who>${portrait(r.a.persona, from, "rf-small-face")}<span>${e(r.a.persona.name)}<small>${r.a.persona.age}, ${e(r.a.persona.occupation)}</small></span></span></th>${[r.a, r.b].map((o, i) => `<td${(i === 0 ? r.gap <= -0.5 : r.gap >= 0.5) ? " class=rf-more" : ""}><b>${one(mean(o))}</b><small>${e(endTitle([a, b][i]!, o))}</small></td>`).join("")}</tr>`).join("");
  return `<header class=rf-versus><h1>${e(heading)}</h1><p class=rf-lead>${e(lead)}</p><div class=rf-sides>${side(a, p)}${side(b, q)}</div><p class=rf-note>${w.note(2) ?? `The same visitors tried both${relation === "versions" ? " versions" : " websites"}. They are simulated, and grades move a few points between tests, so treat a small gap as a tie. This shows what each side makes hard. It doesn’t say which one real people will buy from.`}</p></header>`
    // An email's sides start with what its readers did in the inbox, an ad's with what its searchers did on the results page, and a post's with what its viewers did in the feed. They end with what simulated people can't tell.
    + inboxVersusFigures([a, b], [p, q], from) + adVersusFigures([a, b], [p, q], from) + feedVersusFigures([a, b], [p, q], from) + boardVersusFigures([a, b], [p, q], from) + stayingVersus([a, b], [p, q])
    + (own ? countedVersus([a, b], [p, q], leader) : none ? block("Grades side by side", "", `<p>${e(none)}</p>`) : block("Grades side by side", "From 0 to 100.", `<div class="rf-changes rf-both">${rows}</div>${key}`))
    + (own ? "" : block(`What ${w.many} did`, "", `<table class=rf-table>${heads}${counts}</table>`))
    + (people && !own ? block(w.byOne, w.marks, `<table class=rf-table>${heads}${people}</table>`) : "")
    + block("What was hard", "The most serious problems on each side.", `<div class=rf-two>${hard(a, p)}${hard(b, q)}</div>`, "rf-lists") + block("What worked", "", `<div class=rf-two>${works(a, p)}${works(b, q)}</div>`, "rf-lists");
}
export const versusCss = `.rf-versus h1{font-size:30px;font-weight:700;line-height:1.15;margin:0 0 8px;text-wrap:balance;overflow-wrap:anywhere}.rf-sides{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:28px;margin:22px 0 14px}.rf-sides>div{display:flex;gap:20px;align-items:center}.rf-sides h2{margin:0;font-size:17px;font-weight:650;overflow-wrap:anywhere}.rf-sides .rf-note{margin:0 0 6px;overflow-wrap:anywhere}
.rf i.rf-a,.rf i.rf-b{width:14px;height:14px;border-radius:50%;box-sizing:border-box;flex:none;display:inline-block}.rf i.rf-a{background:var(--accent);border:3px solid var(--accent)}.rf i.rf-b{background:var(--bg);border:3px solid var(--text)}.rf-both .rf-scale>i.rf-a,.rf-both .rf-scale>i.rf-b{position:absolute;top:50%;transform:translate(-50%,-50%);z-index:1}
${tableCss}
.rf-lists h3{font-size:15px;margin:0 0 8px;overflow-wrap:anywhere}.rf-lists ol,.rf-lists ul{margin:0;padding:0 0 0 20px;display:grid;gap:10px}.rf-lists ol{list-style:decimal}.rf-lists ul{list-style:disc}.rf-lists small{display:block;color:var(--muted)}`;

/** A page about two tests or more as a file of its own, with the team's branding. `named` is its title after climbOS or the company. */
export function pairFile(a: Run, named: string, body: string, brand?: Brand | null) {
  const color = brand && /^#[0-9a-fA-F]{6}$/.test(brand.color) ? `:root{--accent:light-dark(${brand.color},color-mix(in oklab,${brand.color} 55%,#fff));--wash:${brand.color}}` : "";
  const top = brand ? `<div class=brand>${brand.logo ? `<img alt="${e(brand.company)}" src="${e(brand.logo)}">` : `<b>${e(brand.company)}</b>`}</div>` : "", foot = brand ? [brand.footer || brand.company, brand.website].filter(Boolean).map(e).join(" · ") : `Made with climbOS · © ${new Date(a.date).getUTCFullYear()} Space Cherries LLC. All rights reserved.`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>${e(`${brand?.company ?? "climbOS"}${named}`)}</title><style>${vars}${figureCss}${pageCss}${versusCss}${versusManyCss}${color}</style></head><body class=rp><main class=rf>${top}${body}<footer>${foot}</footer></main></body></html>`;
}
/** The comparison as a file of its own. */
export function versusHtml(first: Run, second: Run, relation: Relation, given: { brand?: Brand | null; face?: FaceSource; /** More sides, in order. */ more?: Run[] } & VersusOptions = {}) {
  // A file can go anywhere, so it names no other business somebody put on the shelf.
  const a = withoutRivals(first), b = withoutRivals(second), o = { ...given, ...(given.more ? { more: given.more.map(withoutRivals) } : {}) };
  const all = o.more?.length ? [a, b, ...o.more] : null, names = o.names ?? sideNames(a, b, relation, o.more);
  return pairFile(a, ` comparison: ${all ? ((reportWords(a).serp || reportWords(a).scene) && relation === "versions" ? names : all.map(nameOf)).join(", ") : names.join(" and ")}`, all ? versusManyFigures(all, o.face, relation, o) : versusFigures(a, b, relation, o.face, o), o.brand);
}

/** Three or four sites at once: your website first, then up to three competitors, seen by the same visitors. Or an email's original subject line and two options, or versions of an ad or a post. `rows` is empty when a side has no grade. */
export function versusMany(all: Run[], relation: Relation = "competitor") {
  const cards = all.map((r) => scorecard(r));
  if (all.length < 2 || !comparable(all)) return null;
  const names = sideNames(all[0]!, all[1]!, relation, all.slice(2)), graded = cards.every(Boolean), last = finalCount(all);
  const rows = !graded ? [] : [{ title: "Overall", values: cards.map((c) => c!.overall) }, ...cards[0]!.scores.flatMap((s) => { const v = cards.map((c) => c!.scores.find((t) => t.id === s.id)?.value); return v.every((x) => x !== undefined) ? [{ title: s.title, values: v as number[] }] : []; })];
  const byPerson = all.map((r) => new Map(judged(r).map((v) => [v.persona.id, v])));
  const people = judged(all[0]!).flatMap((v) => { const each = byPerson.map((m) => m.get(v.persona.id)); return each.every(Boolean) ? [{ person: v.persona, visits: each as Visit[], means: (each as Visit[]).map(mean) }] : []; });
  const order = cards.map((c, i) => ({ i, g: c?.overall ?? -1 })).sort((a, b) => b.g - a.g), back = (r: Run) => judged(r).filter((v) => v.interview!.would_return >= 4).length;
  const sure: { of?: number[] } = among(all, all.map((r) => judged(r).length));
  return {
    names, rows, people, close: order.length > 1 && order[0]!.g - order[1]!.g < CLOSE, best: order[0]!.i, of: all.map((r) => completed(r).length),
    counts: (countedIn(all[0]!) ? countedSides(all)?.counts ?? [] : [
      { title: versusWords(all[0]!, relation).got, values: all.map((r) => grasped(r).length), ...sure }, { title: versusWords(all[0]!, relation).hard, values: all.map((r) => stats(r).friction), fewer: true },
      { title: versusWords(all[0]!, relation).again, values: all.map(back), ...sure }, ...(last ? [last] : []),
    ]) as Count[],
    /** How many visitors rated each site the highest of all, by a clear half point. */
    favourite: all.map((_, i) => people.filter((p) => p.means.every((m, j) => j === i || p.means[i]! - m >= 0.5)).length),
  };
}
export function versusManyFigures(all: Run[], from?: FaceSource, relation: Relation = "competitor", o: VersusOptions = {}) {
  const found = versusMany(all, relation), v = found && { ...found, names: o.names ?? found.names };
  if (!v) return "";
  const w = versusWords(all[0]!, relation), versions = relation === "versions";
  const own = countedWords(all, v.names), said = own ?? verdictWords(all, v.names, versions, o.counted), none = ungraded(all, v.names), n = v.people.length, best = (values: number[], fewer = false) => { const top = fewer ? Math.min(...values) : Math.max(...values); return values.filter((x) => x === top).length === 1 ? values.indexOf(top) : -1; };
  const verdict = said?.title ?? (v.close ? "Too close to call" : `${versions ? called(all, v.names, v.best) : v.names[v.best]!} graded highest`), read = w.hides ? `noticed the ${w.it} on` : w.inbox ? "read" : w.parts ? "went through" : "tried";
  const rated = !n ? (w.hides ? unrated(all, w, { every: "every side", any: "any" }) : w.site ? "No visitor finished every site." : `No ${w.one} finished every side.`) : v.favourite.every((f) => !f) ? `None of the ${n} ${w.many} who ${read} all ${all.length} rated one clearly highest.` : `Of ${n} ${w.many} who ${read} all ${all.length}: ${v.names.flatMap((name, i) => (v.favourite[i] ? [`${v.favourite[i]} rated ${name} highest`] : [])).join(", ")}.`;
  const lead = [said?.text, own ? "" : rated, all.some((r) => otherHabits(all[0]!, r)) ? HABITS_DIFFER : ""].filter(Boolean).join(" ");
  const heads = `<tr><th></th>${v.names.map((x, i) => `<th>${e(x)}${i || versions ? "" : " <small>yours</small>"}</th>`).join("")}</tr>`;
  const cell = (text: string, top: boolean) => `<td${top ? " class=rf-more" : ""}>${text}${top ? " <small>best</small>" : ""}</td>`;
  const grades = v.rows.map((r) => { const b = best(r.values); return `<tr><th>${e(r.title)}</th>${r.values.map((x, i) => cell(`<b>${whole(x)}</b>`, i === b)).join("")}</tr>`; }).join("");
  /** Which side a count marks as the best: since engine 5 only one whose lead over the next is unlikely by chance. */
  const leads = (c: Count) => {
    const top = c.none ? -1 : best(c.values, c.fewer), did = c.values.map((n, i) => ({ n, of: (c.of ?? v.of)[i]! }));
    return top < 0 || !tested(all) || did.every((x, i) => i === top || chanceOf(did[top]!, x) <= BY_CHANCE) ? top : -1;
  };
  const counts = v.counts.map((c) => { const b = leads(c); return `<tr><th>${e(c.title)}</th>${c.values.map((x, i) => cell(`${x} of ${(c.of ?? v.of)[i]}`, i === b)).join("")}</tr>`; }).join("");
  const people = v.people.map((p) => { const b = best(p.means); return `<tr><th><span class=rf-who>${portrait(p.person, from, "rf-small-face")}<span>${e(p.person.name)}<small>${p.person.age}, ${e(p.person.occupation)}</small></span></span></th>${p.visits.map((o, i) => cell(`<b>${one(p.means[i]!)}</b><small>${e(endTitle(all[i]!, o))}</small>`, i === b)).join("")}</tr>`; }).join("");
  const sides = all.map((r, i) => `<div>${own ? "" : gradeOf(r)}<div><h2>${e(v.names[i]!)}</h2>${under(w.under(r, all), w.scene || w.parts)}<p>${e(r.analysis!.headline)}</p></div></div>`).join("");
  return `<header class=rf-versus><h1>${e(verdict)}</h1><p class=rf-lead>${e(lead)}</p><div class=rf-sides>${sides}</div><p class=rf-note>${w.note(all.length) ?? "The same visitors tried every website. They are simulated, and grades move a few points between tests, so treat a small gap as a tie. This shows what each site makes hard. It doesn’t say which would sell more."}</p></header>`
    + inboxVersusFigures(all, v.names, from) + adVersusFigures(all, v.names, from) + feedVersusFigures(all, v.names, from) + boardVersusFigures(all, v.names, from) + stayingVersus(all, v.names)
    + (own ? countedVersus(all, v.names, leader) : none ? block("Grades side by side", "", `<p>${e(none)}</p>`) : block("Grades side by side", "From 0 to 100. The best in each row is marked.", `<div class=rf-wide><table class="rf-table rf-many">${heads}${grades}</table></div>`))
    + (own ? "" : block(`What ${w.many} did`, "", `<div class=rf-wide><table class="rf-table rf-many">${heads}${counts}</table></div>`))
    + (people && !own ? block(w.byOne, w.marks, `<div class=rf-wide><table class="rf-table rf-many">${heads}${people}</table></div>`) : "")
    + block("What was hard", `The most serious problems on each ${w.site ? "site" : "side"}.`, `<div class=rf-n>${all.map((r, i) => hard(r, v.names[i]!)).join("")}</div>`, "rf-lists") + block("What worked", "", `<div class=rf-n>${all.map((r, i) => works(r, v.names[i]!)).join("")}</div>`, "rf-lists");
}
export const versusManyCss = `${wideCss}.rf-n{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:24px}`;
