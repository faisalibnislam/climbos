// The pictures in a report: HTML and SVG as text, without scripts, so a shared page, a PDF, the web app and the Mac app all draw the same ones.
// Color never carries meaning alone: good is a disc, neutral a ring and bad a diamond, everywhere.
import { goal, insightCss, maps, unsure, wordsAndTrust, type PictureSource } from "./insight.ts";
import { translatedLine } from "./languages.ts";
import { breakdownHtml, CONTEXT, executiveHtml, summaryCss } from "./summary.ts";
import { quickFigures } from "./quick.ts";
import { compare, groupRows, scorecard, stats, technical, wishToGoOn, type GroupKind } from "./scoring.ts";
import { faceOf } from "./faces.ts";
import { conditions } from "./prompts.ts";
import { BATTLE_CAVEAT, battleFigures } from "./battle-report.ts";
import { countedFigures, countedIn, factsOf, marksOf, namesFor, type Where } from "./counted.ts";
import { declined } from "./claude.ts";
import { HEARD } from "./kinds/media.ts";
import { anyClickLeadsOn, doingOf, hiddenAs, kindOf, leaveTitle } from "./kinds/index.ts";
import { hillside, lookCss } from "./look.ts";
import { byParts, endTitle, endTone, inParts, partName, partsOf, stayingFigure, toTheEnd, whoFor } from "./staying.ts";
import { inboxActs, inboxSummary } from "./inbox.ts";
import { byOpeners, actedOnIt, adActs, adSummary, grasped, judged, noGrade, noticedAd } from "./ad.ts";
import { boardSummary } from "./docActs.ts";
import { mainAct } from "./social.ts";
import { stopsPart } from "./stops.ts";
import { fileOrder, scenePage } from "./pages.ts";
import { completed, hostOf, ids, isComplete, madeSince, headName, isFriction, title, type Act, type CheckArea, type Finding, type Leave, type Mood, type Persona, type Run, type Visit } from "./types.ts";

export const escapeHtml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const e = escapeHtml;
/** The words a report uses for what was tested and who tested it. A website keeps the words it always had. */
/** Why somebody who was chosen isn't counted, in plain words and without a name of whoever plays them. Null for everybody who took part, and for whoever was stopped with the test. */
export function whyMissing(v: Pick<Visit, "status">): string | null {
  if (!("failed" in v.status)) return null;
  const said = v.status.failed._0;
  return said === declined().message ? "The AI that plays them declined to answer, which can happen with some subjects" : said.startsWith("Claude") ? "An answer of theirs never came or couldn’t be read" : "Something went wrong while they were at it";
}
/** How many of a group couldn't take part, and why. Without it a report on nine people says nothing of the tenth. Null when everybody could. */
export function missingSaid(run: Pick<Run, "setup" | "visits">): string | null {
  const why = run.visits.flatMap((v) => whyMissing(v) ?? []), { reader, readers } = kindOf(run.setup);
  if (!why.length) return null;
  const reasons = [...Map.groupBy(why, (w) => w)].map(([w, all]) => `${w.charAt(0).toLowerCase()}${w.slice(1)}${why.length > all.length ? ` (${all.length})` : ""}`);
  return `${why.length} of the ${run.visits.length} ${run.visits.length === 1 ? reader : readers} chosen couldn’t take part and ${why.length === 1 ? "isn’t" : "aren’t"} counted: ${reasons.join(", or ")}.`;
}
/** The kind's caveat, after who is missing, so every report and every page of it says that once. */
const withMissing = (run: Run, caveat: string | undefined) => { const gone = (kindOf(run.setup).reads || run.setup.battle) && missingSaid(run); return gone ? [gone, caveat].filter(Boolean).join(" ") : caveat; };
export const reportWords = (run: Run) => {
  const k = kindOf(run.setup), battle = run.setup.battle !== undefined, site = k.type === "website" && !battle, it = hiddenAs(k), feed = k.scene === "feed", article = k.scene === "article", board = k.scene === "board", parts = k.reads !== undefined, /* Asked questions of its own, so its ratings have names of their own. */ marks = marksOf(run), named = k.named;
  return {
    thing: site ? "site" : k.noun, Thing: battle ? "Competitor battle" : site && !named ? "Website" : k.noun.charAt(0).toUpperCase() + k.noun.slice(1),
    simulated: site ? "simulated visitor" : `simulated ${k.reader}`, People: site ? "Visitors" : k.readers.charAt(0).toUpperCase() + k.readers.slice(1),
    /** Rated 4 or 5 on coming back. For an email, that is opening the sender's next one. */
    back: named ? named.back : k.inbox ? "would open the next one" : k.serp ? "would click its ads again" : feed ? "would stop on its next one" : article ? "would notice its next ad" : board ? "would open its company’s next post" : marks ? marks.back : parts ? "would want more" : "would come back",
    /** What the people who got it could do. Someone who never noticed an ad can't say what it offers, which isn't the same as not understanding it. */
    got: it ? (it === "ad" ? "could say what the ad offers" : board ? "could say what the job is" : `could say what the ${it} was for`) : marks ? marks.got : named ? named.got : parts ? `could say what the ${k.noun} is about` : `understood what the ${site ? "site" : k.noun} is for`,
    /** A website test, whose words never change. A battle has a buyer's. */
    site,
    /** Read in an inbox, where the one stopped button is a reply's Send. */
    inbox: Boolean(k.inbox),
    /** Met on a results page, where the one stopped button is the search button. */
    serp: Boolean(k.serp),
    /** Read, watched or heard part by part, without a browser, and what its people are doing meanwhile. */
    parts, doing: doingOf(k),
    /** Met in a scene of its own: a feed, an article, a profile or a design's screens. Its checks read what was uploaded, and measure no page. */
    scene: Boolean(k.scene),
    /** What the one stopped button in the scene is called, once pressed. */
    pressed: k.inbox ? "Pressed Send" : k.serp ? "Pressed Search" : feed ? "Posted a comment" : "Pressed a final button",
    /** Kept from its readers until the visit is over, so some may never have noticed it, and what it is called: the ad, the post. */
    hides: it !== null, it: it ?? "ad",
    /** How to read the marks when some never noticed the ad. A test from before that was asked can only say that a 3 may mean it. */
    middle: byOpeners(run) && judged(run).length < completed(run).length ? `Only the ${plural(judged(run).length, k.reader)} who opened it ${judged(run).length === 1 ? "is" : "are"} counted.` : !it ? null : judged(run).length < completed(run).length ? `Only the ${plural(judged(run).length, k.reader)} who noticed the ${it} ${judged(run).length === 1 ? "is" : "are"} counted.`
      : completed(run).some((v) => v.interview!.noticed === undefined && !actedOnIt(v)) ? `${k.readers[0]!.toUpperCase()}${k.readers.slice(1)} who didn’t notice the ${it} give a 3, so a 3 can mean they missed it, not that it was unclear.` : null,
    one: site ? "visitor" : k.reader, many: site ? "visitors" : k.readers,
    /** A step that ends the visit. An email's readers leave the inbox it sits in. */
    left: battle ? "Stopped looking" : site ? "Left the site" : k.inbox ? "Left the inbox" : k.serp ? "Left the results page" : parts ? "Stopped here" : `Left the ${k.place ?? k.noun}`,
    /** The fourth rating, the one on coming back. */
    again: named ? named.again : k.inbox ? "Would open the next one" : k.serp ? "Would click its ads again" : feed ? "Would stop on its next one" : article ? "Would notice its next ad" : board ? "Would open its next post" : marks ? marks.again : parts ? "Would want more" : "Worth returning to",
    /** When words were refused to whoever listened, that stands here too, so every report and every page of it says it once. */
    caveat: battle ? withMissing(run, BATTLE_CAVEAT) : withMissing(run, run.work?.soundless ? k.caveat?.replace(HEARD, `This ${k.noun} has no sound. ${k.readers.charAt(0).toUpperCase()}${k.readers.slice(1)} read what is ${k.type === "video" ? "on the screen" : "written of it"}.`) : run.work?.wordless ? `${k.caveat} ${k.type === "song" ? "Not all of its lyrics" : "Not all that is said in it"} could be written out. There visitors read what it is about.` : k.caveat),
  };
};
/** "of 10", or for an ad that some never noticed, "of the 4 who noticed it". */
export const ofJudged = (run: Run) => { const n = judged(run).length; return n === completed(run).length ? `of ${n}` : `of the ${n} who ${byOpeners(run) ? "opened" : "noticed"} it`; };
/** What the second group confirmed, for the top of a report. Null when the test had no second group or nothing was marked. */
export function seenNote(run: Run): string | null {
  const c = run.confirm;
  if (!c) return null;
  if (c.failed) return "The second group couldn’t be compared, so findings aren’t marked.";
  const all = run.analysis?.findings.filter((f) => f.seen) ?? [], twice = all.filter((f) => f.seen === 2).length, people = c.visits.filter(isComplete).length;
  return all.length ? `${twice} of ${all.length} ${all.length === 1 ? "finding" : "findings"} ${twice === 1 ? "was" : "were"} also hit by a second group of ${people} simulated ${people === 1 ? "person" : "people"}.` : null;
}
/** Whether a second group hit a finding too, and what that means. Both groups are played by the same AI, so they are never called independent. */
export const SEEN = {
  2: { text: "Hit by both groups", why: "A second group of 3 simulated people hit it too. The same AI plays both groups, so this is not proof from real people." },
  1: { text: "Hit by one group", why: "Only the first group hit it. Rare problems can still be real." },
} as const;
/** Whether a finding's mark from the second group can be shown: there was one, and the two groups were compared. */
export const showsSeen = (run: Run, f: Finding): f is Finding & { seen: 1 | 2 } => Boolean(run.confirm && !run.confirm.failed && f.seen);
/** Green for both groups, gray for one. Styled here rather than in the report's own CSS, so reports without a second group stay byte for byte the same. */
const seenLook = { 2: "background:color-mix(in oklab,var(--good) 16%,transparent);color:var(--good)", 1: "background:color-mix(in oklab,var(--mid) 16%,transparent);color:var(--muted)" } as const;
/** The tag after a finding's severity, with the reason on hover and for screen readers. Empty when `showsSeen` says no. */
export const seenTag = (run: Run, f: Finding) => {
  if (!showsSeen(run, f)) return "";
  const { text, why } = SEEN[f.seen];
  return `<span title="${escapeHtml(why)}" style="display:inline-block;padding:0 6px;border-radius:6px;font-size:12px;font-weight:500;line-height:18px;white-space:nowrap;${seenLook[f.seen]}">${text}<span class=rf-sr>: ${escapeHtml(why)}</span></span>`;
};
const decimal = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1, roundingMode: "halfEven" } as Intl.NumberFormatOptions);
export const one = (v: number) => decimal.format(v);
/** Rounds halves away from zero, as Swift does. */
export const whole = (v: number) => String(Math.sign(v) * Math.round(Math.abs(v)) || 0);
export const plural = (n: number, word: string) => `${n} ${n === 1 ? word : /\bperson$/.test(word) ? word.replace(/person$/, "people") : `${word}s`}`;

/** A step in words. `left` names leaving in the kind's words: a website's by default. */
export function describe(a: Act, left = "Left the site"): string {
  const t = a.target ? ` “${a.target}”` : "";
  switch (a.action) {
    case "click": return `Clicked${t}`;
    case "hover": return `Pointed at${t}`;
    case "type": return `Typed “${a.text}”${a.target ? ` in${t}` : ""}`;
    case "choose": return `Chose “${a.text}”`;
    case "scroll_down": return "Scrolled down";
    case "scroll_up": return "Scrolled up";
    case "back": return "Went back";
    case "tab": return a.count > 1 ? `Pressed Tab ${a.count} times` : "Pressed Tab";
    case "enter": return "Pressed Return";
    case "escape": return "Pressed Escape";
    case "wait": return "Waited";
    case "leave": return left;
    case "list": return "Went back to the list";
    case "go_on": return "Went on";
  }
}

type Tone = "good" | "mid" | "bad";
export const toneOf = (m: Mood): Tone => (m === "delighted" || m === "interested" ? "good" : m === "neutral" ? "mid" : "bad");
export const leaveTone = (l: Leave): Tone => (l === "satisfied" || l === "task_done" ? "good" : isFriction(l) || l === "lost_trust" || l === "bored" ? "bad" : "mid");
export const gradeTone = (letter: string) => (letter === "A" || letter === "B" ? "good" : letter === "F" ? "bad" : "warn");
export const mark = (t: Tone) => `<i class="rf-mark rf-${t}"></i>`;
export const pct = (v: number) => `${Math.round(v * 100) / 100}%`;
/** A heading as an address within the page. */
export const slug = (heading: string) => heading.toLowerCase().replace(/\W+/g, "-").replace(/^-|-$/g, "");
export const block = (heading: string, note: string, body: string, cls = "") => `<section id="${slug(heading)}" class="rf-block ${cls}"><h2>${e(heading)}</h2>${note && `<p class=rf-note>${e(note)}</p>`}${body}</section>`;
const person = (on: boolean) => `<svg class="rf-person${on ? " rf-on" : ""}" viewBox="0 0 16 20" aria-hidden=true><circle cx=8 cy=5 r=4 /><path d="M1 19.5a7 8.5 0 0 1 14 0z"/></svg>`;

/** Where a picture comes from: an address, or the file itself for a page that must stand alone. */
export type FaceSource = (id: string) => string | undefined;
/** Someone's picture. The name always stands next to it, so a screen reader can skip it. */
export function portrait(p: Persona, from?: FaceSource, cls = "") {
  const src = from?.(faceOf(p));
  return src ? `<img class="rf-face ${cls}" src="${e(src)}" alt="">` : `<span class="rf-face ${cls}" aria-hidden=true>${e(p.name.split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? "").join(""))}</span>`;
}

/** The grade as a ring around its letter. */
export function dial(letter: string, value: number) {
  const r = 54, c = 2 * Math.PI * r, part = (Math.max(0, Math.min(100, value)) / 100) * c;
  return `<div class="rf-dial rf-${gradeTone(letter)}" role=img aria-label="Grade ${letter}, ${whole(value)} of 100"><svg viewBox="0 0 128 128" aria-hidden=true><circle class=rf-track cx=64 cy=64 r=${r} /><circle class=rf-arc cx=64 cy=64 r=${r} stroke-dasharray="${one(part)} ${one(c)}" transform="rotate(-90 64 64)"/></svg><b>${letter}</b><span>${whole(value)} of 100</span></div>`;
}

/** One figure per visitor, so "2 of 6" looks like two people of six. */
function people(n: number, of: number, label: string, tone: Tone, said = `of ${of}`) {
  return `<div class="rf-fact rf-${tone}"><p class=rf-big>${n}<small> ${said}</small></p><p>${e(label)}</p><div class="rf-people${of > 12 ? " rf-many" : ""}">${Array.from({ length: of }, (_, i) => person(i < n)).join("")}</div></div>`;
}
/** Whether a test's people can reach a final button, such as Sign up. A listing counts Get instead, and an answer, pieces of writing and a support reply have none. */
export const hasFinal = (run: Run) => { const { scene, type, reads } = kindOf(run.setup); return !reads && scene !== "shelf" && type !== "aiAnswer" && type !== "brandVoice" && type !== "support"; };
/** The same for a work met part by part: how far people got and how much they wanted to, since nobody clicks or opens a page. */
function glanceParts(run: Run) {
  const done = completed(run), n = done.length, w = reportWords(run), wants = wishToGoOn(done), looked = done.filter((v) => v.picked !== undefined), mean = (all: number[]) => all.reduce((a, b) => a + b, 0) / Math.max(all.length, 1);
  const plain: [string, string][] = [[one(mean(done.map((v) => v.steps.filter((s) => s.part).length))), `${run.work ? `of ${plural(run.work.parts.length, "part")}` : "parts"}, on average`], ...(wants ? [[`${one(wants)} of 5`, "wanted to go on, on average"] as [string, string]] : []), [`${stats(run).friction} of ${n}`, "stopped because something put them off"], ...(looked.length ? [[`${looked.filter((v) => v.picked).length} of ${looked.length}`, "would have picked it among others"] as [string, string]] : [])];
  return `<section class="rf-block rf-glance" aria-label="At a glance"><div class=rf-facts>${people(toTheEnd(run).length, n, "got to the end", "good")}${people(grasped(run).length, n, w.got, "good")}${people(done.filter((v) => v.interview!.would_return >= 4).length, n, w.back, "good")}</div><dl class=rf-plain${plain.length === 4 ? "" : ` style="grid-template-columns:repeat(${plain.length},minmax(0,1fr))"`}>${plain.map(([v, l]) => `<div><dt>${e(l)}</dt><dd>${v}</dd></div>`).join("")}</dl></section>`;
}
function glance(run: Run) {
  // What is counted there opens with numbers of its own.
  if (countedIn(run)) return "";
  if (byParts(run)) return glanceParts(run);
  const t = stats(run), n = t.visitors, done = completed(run), w = reportWords(run);
  // An email's readers see one inbox, not pages, and the only button stopped is a reply's Send.
  const mail = w.inbox ? inboxSummary(run) : null, others = done.reduce((sum, v) => sum + inboxActs(v).others, 0) / Math.max(n, 1);
  // An ad's searchers see one results page, and the only button stopped there is the search button.
  const ads = w.serp ? adSummary(run) : null, opened = done.reduce((sum, v) => { const a = w.serp ? adActs(v) : null; return sum + (a ? a.competitors + a.organic : 0); }, 0) / Math.max(n, 1);
  // A document has no final button of its own.
  const doc = fileOrder(run.setup, run.setup.url) !== null, jobs = boardSummary(run), act = mainAct(run) ?? (jobs && ([`${jobs.applied} of ${n}`, "started to apply"] as [string, string])), able = judged(run), m = able.length, again = able.filter((v) => v.interview!.would_return >= 4).length, plain: [string, string][] = [
    mail ? [one(others), "other emails opened, on average"] : ads ? [one(opened), "other ads and results opened, on average"] : [one(t.averagePages), "pages seen, on average"], [one(t.averageSteps), "actions taken, on average"], ...((doc && !t.clicks) || /* Every click leads on there. */ (madeSince(run, 4) && anyClickLeadsOn(run.setup)) ? [] : [[`${t.deadClicks} of ${t.clicks}`, "clicks seemed to do nothing"] as [string, string]]), ...((mail ? [[`${mail.replied} of ${n}`, "pressed Send on a reply"]] : ads ? [[`${ads.searchedAgain} of ${n}`, "searched again"]] : act ? [act] : !doc && hasFinal(run) ? [[`${t.reachedFinal} of ${n}`, "pressed a final button, such as Sign up"]] : []) as [string, string][]),
  ];
  return `<section class="rf-block rf-glance" aria-label="At a glance"><div class=rf-facts>${m ? people(grasped(run).length, m, w.got, "good", ofJudged(run)) : ""}${people(t.friction, n, "left because something was hard", "bad")}${m ? people(again, m, w.back, "good", ofJudged(run)) : ""}</div><dl class=rf-plain>${plain.map(([v, l]) => `<div><dt>${e(l)}</dt><dd>${v}</dd></div>`).join("")}</dl></section>`;
}

const SEVERITY = ["critical", "high", "medium", "low"] as const, EFFORT = ["small", "medium", "large"] as const;
export const badge = (f: Finding, i: number) => `<span class="rf-no rf-${f.severity}">${i + 1}</span>`;
/** Where each problem sits between how much it hurts and how much work it is. */
function fixFirst(run: Run) {
  const all = run.analysis?.findings ?? [], n = completed(run).length, w = reportWords(run);
  if (!all.length) return "";
  const cell = (sev: string, effort: string) => all.map((f, i) => (f.severity === sev && f.effort === effort ? `<a href="#${e(f.id)}" aria-label="${e(`${i + 1}. ${f.title}`)}">${badge(f, i)}</a>` : "")).join("");
  const grid = `<div class=rf-grid><span></span>${EFFORT.map((x) => `<span class=rf-head>${x[0]!.toUpperCase()}${x.slice(1)} fix</span>`).join("")}${SEVERITY.map((sev, y) => `<span class=rf-side>${e(title("severity", sev))}</span>${EFFORT.map((x, i) => `<div class="rf-cell${y < 2 && i === 0 ? " rf-start" : ""}">${cell(sev, x)}</div>`).join("")}`).join("")}</div><p class=rf-note>The shaded corner is where a small fix removes a serious problem.</p>`;
  const list = `<div><ol class=rf-list>${all.slice(0, 8).map((f, i) => `<li><a href="#${e(f.id)}">${badge(f, i)}<span><b>${e(f.title)}</b><small>${f.visitors.length} of ${n} ${w.many}, ${f.effort} fix${w.parts && partsOf(run, f).length ? `, in ${e(inParts(partsOf(run, f)))}` : ""}</small></span><span class=rf-reach aria-hidden=true><i style="width:${pct((f.visitors.length / Math.max(n, 1)) * 100)}"></i></span></a></li>`).join("")}</ol>${all.length > 8 ? `<p class=rf-note>${plural(all.length - 8, "smaller problem")} more under Findings.</p>` : ""}</div>`;
  return block("Fix these first", "", `<div class=rf-two>${list}<div>${grid}</div></div>`);
}

const LEVEL: Record<Mood, number> = { delighted: 0, interested: 0.5, neutral: 1.5, bored: 2.2, confused: 2.5, suspicious: 2.6, frustrated: 3 };
const stepLink = (v: Visit, i: number) => `#${v.id}-${i + 1}`;
function journey(run: Run, v: Visit, most: number, still: boolean, from: FaceSource | undefined, left: string, why: string) {
  const x = (i: number) => (((v.steps[i]!.part ?? i + 1) - 0.5) / most) * 100, y = (m: Mood) => (LEVEL[m] / 3) * 100, p = v.persona;
  // A first look among others comes before the first part, and is told where people picked.
  const line = v.steps.flatMap((s, i) => (s.part === 0 ? [] : [`${one(x(i))},${one(y(s.act.mood))}`])).join(" ");
  const beads = v.steps.map((s, i) => {
    if (s.part === 0) return "";
    const inside = `${mark(toneOf(s.act.mood))}${s.stoppedAt != null ? "<i class=rf-flag></i>" : ""}${s.nothingHappened ? "<i class=rf-dead>×</i>" : ""}`, at = `left:${pct(x(i))};top:${pct(y(s.act.mood))}`;
    const says = s.part ? partName(s) : `Step ${i + 1}: ${describe(s.act, left)}`;
    return still ? `<span class=rf-bead style="${at}">${inside}</span>` : `<a class="rf-bead${i >= most / 2 ? " rf-late" : ""}" href="${stepLink(v, i)}" style="${at}" aria-label="${e(`${p.name}, ${says}, ${s.act.mood}`)}">${inside}<span class=rf-tip><b>${e(says)}</b>${e(s.act.comment)}${s.nothingHappened ? "<em>Nothing visible happened.</em>" : ""}${s.stoppedAt != null ? "<em>Stopped before it was sent.</em>" : ""}</span></a>`;
  }).join("");
  const tone = endTone(run, v);
  return `<div class=rf-row><div class=rf-who>${portrait(p, from)}<span><b>${e(p.name)}</b><small>${p.age}, ${e(byParts(run) ? p.occupation : title("device", v.device).toLowerCase())}</small></span></div><div class=rf-path><svg viewBox="0 0 100 100" preserveAspectRatio=none aria-hidden=true><line x1=0 x2=100 y1=50 y2=50 /><polyline points="${line}"/></svg>${beads}</div><div class=rf-end>${mark(tone)}<span>${e(why)}</span></div></div>`;
}
/** Every visit as a line that rises and falls with the visitor's mood. */
function journeys(run: Run, still: boolean, from?: FaceSource) {
  // Everybody answered the same questions, so their lines would say nothing.
  if (countedIn(run)) return "";
  const w = reportWords(run), site = w.site, done = completed(run).filter((v) => v.steps.length), most = Math.max(1, ...done.map((v) => (w.parts ? v.steps.at(-1)!.part ?? 1 : v.steps.length)));
  if (!done.length) return "";
  const rows = done.map((v) => journey(run, v, most, still, from, w.left, endTitle(run, v))), more = rows.slice(12);
  const key = `<ul class=rf-key><li>${mark("good")}Interested or delighted</li><li>${mark("mid")}Neutral</li><li>${mark("bad")}Confused, annoyed, bored or suspicious</li>${done.some((v) => v.steps.some((s) => s.nothingHappened)) ? "<li><i class=rf-dead>×</i>A click that did nothing</li>" : ""}${done.some((v) => v.steps.some((s) => s.stoppedAt != null)) ? `<li><span class=rf-bead>${mark("good")}<i class=rf-flag></i></span>${w.pressed}</li>` : ""}</ul>`;
  return block(site ? "How each visit went" : `How each ${w.one} got on`, `Left to right, one mark for each ${w.parts ? "part" : "action"}. The line climbs when the ${w.one} likes ${w.parts ? "it" : "what they see"} and drops when ${w.parts ? "it loses them" : "something goes wrong"}.${still ? "" : w.parts ? " Point at a mark to read what they thought, or open it to see all they said." : " Point at a mark to read what they thought, or click it to see the step."}`,
    `${key}<div class="rf-journeys${most > 22 ? " rf-tight" : ""}">${rows.slice(0, 12).join("")}${more.length ? (still ? more.join("") : `<details><summary>${plural(more.length, site ? "more visit" : `more ${w.one}`)}</summary>${more.join("")}</details>`) : ""}</div>`);
}

/** One mark for each visitor, in rows. */
function units(rows: [string, number, Tone][], of: number) {
  return `<div class=rf-units>${rows.map(([name, n, tone]) => `<div><span>${e(name)}</span><span class=rf-marks aria-hidden=true>${of <= 25 ? mark(tone).repeat(n) : `<i class="rf-bar rf-${tone}" style="width:${pct((n / of) * 100)}"></i>`}</span><b>${n}</b></div>`).join("")}</div>`;
}
function endings(run: Run) {
  if (countedIn(run)) return "";
  const t = stats(run), m = judged(run).length, act = kindOf(run.setup).named?.act, note = m === t.visitors ? "" : m ? `${ofJudged(run)[0]!.toUpperCase()}${ofJudged(run).slice(1)}.` : byOpeners(run) ? "Nobody opened it." : `Nobody noticed the ${reportWords(run).it}.`;
  // Whoever got to the end of a work isn't one of those who had seen enough of it.
  if (byParts(run)) {
    const why = [...Map.groupBy(completed(run), (v) => endTitle(run, v))].sort((a, b) => b[1].length - a[1].length);
    return `<div class="rf-pair">${block("How it ended for them", "", units(why.map(([name, who]) => [name, who.length, endTone(run, who[0]!)]), t.visitors))}${block(act ?? "Would they act on it?", act ? "What they said themselves when it was over." : "Such as buying, watching or sharing it.", units(t.intents.map((r) => [title("intent", r.intent), r.count, r.intent === "act_now" ? "good" : r.intent === "no" ? "bad" : "mid"]), t.visitors))}</div>`;
  }
  return `<div class="rf-pair">${block("Why they left", "", units(t.leaveReasons.map((r) => [leaveTitle(run.setup, r.reason), r.count, leaveTone(r.reason)]), t.visitors))}${block(act ?? "Would they act?", note, m ? units(t.intents.map((r) => [title("intent", r.intent), r.count, r.intent === "act_now" ? "good" : r.intent === "no" ? "bad" : "mid"]), t.visitors) : "")}</div>`;
}

/** Which pages lift people's mood and which spoil it. */
function pages(run: Run) {
  // The line of who stayed has the mood at each part.
  if (byParts(run)) return "";
  const w = reportWords(run), home = hostOf(run.setup.url), found = new Map<string, { name: string; path: string; who: Set<string>; n: Record<Tone, number>; dead: number; at: number | null }>();
  for (const v of completed(run)) for (const s of v.steps) {
    const at = /^[a-z]+:\/\/([^/?#]*)([^?#]*)/i.exec(s.url), host = (at?.[1] ?? "").replace(/^www\./, ""), scene = scenePage(run.setup, s.url);
    // Made-up pages of one kind are one row, called by what they are.
    const path = scene ?? (host.split(":")[0] === home ? "" : host) + (at?.[2] || "/");
    const p = found.get(path) ?? { name: scene ?? (s.pageTitle || path), path: scene ? "" : path, who: new Set<string>(), n: { good: 0, mid: 0, bad: 0 }, dead: 0, at: fileOrder(run.setup, s.url) };
    p.who.add(v.id); p.n[toneOf(s.act.mood)]++; if (s.nothingHappened) p.dead++;
    found.set(path, p);
  }
  const all = [...found.values()].sort((a, b) => b.who.size - a.who.size || b.n.bad - a.n.bad).slice(0, 8).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (all.length < 2) return "";
  const row = (p: (typeof all)[number]) => {
    const total = p.n.good + p.n.mid + p.n.bad;
    return `<div><span class=rf-page><b>${e(p.name)}</b>${p.path ? `<small>${e(p.path)}</small>` : ""}</span><span class=rf-stack role=img aria-label="${p.n.good} good, ${p.n.mid} neutral and ${p.n.bad} bad moments">${(["good", "mid", "bad"] as const).map((t) => (p.n[t] ? `<i class="rf-${t}" style="flex:${p.n[t]}">${p.n[t] / total >= 0.08 ? p.n[t] : ""}</i>` : "")).join("")}</span><small>${plural(p.who.size, w.one)}${p.dead ? `, ${plural(p.dead, "dead click")}` : ""}</small></div>`;
  };
  return block(scenePage(run.setup, run.setup.url) && kindOf(run.setup).type !== "page" ? "Mood at each point" : "Mood on each page", `Every action counted by how the ${w.one} felt: good on the left, neutral in the middle, bad on the right.`, `<div class=rf-pages>${all.map(row).join("")}</div>`);
}

function grades(run: Run) {
  const card = scorecard(run);
  if (!card) return "";
  const zones = `<span class=rf-zones aria-hidden=true><i style="flex:60"></i><i style="flex:10"></i><i style="flex:10"></i><i style="flex:10"></i><i style="flex:10"></i></span>`;
  return block("Grades", `Counted from what ${reportWords(run).many} did and said${reportWords(run).serp || reportWords(run).scene || byParts(run) ? "" : ", and from measured checks"}.`, `<div class=rf-grades><div class=rf-axis aria-hidden=true><span></span><span class=rf-letters>${[["F", 60], ["D", 10], ["C", 10], ["B", 10], ["A", 10]].map(([l, w]) => `<i style="flex:${w}">${l}</i>`).join("")}</span><span></span></div>${card.scores.map((s) => `<div><span class=rf-name><b>${e(s.title)}</b><small>${e(s.basis)}</small></span><span class=rf-scale>${zones}<i class="rf-pin rf-${gradeTone(s.letter)}" style="left:${pct(Math.max(1.5, Math.min(98.5, s.value)))}"></i></span><span class=rf-score>${whole(s.value)} <b>${s.letter}</b></span></div>`).join("")}</div>`);
}

function ratings(run: Run) {
  const done = judged(run), w = reportWords(run), marks = namesFor(run), kinds = marks ? ([["clarity", marks.clarity], ["ease", marks.ease], ["trust", marks.trust], ["would_return", marks.again]] as const) : [["clarity", "Clear"], ["ease", w.hides ? "Easy to take in" : w.parts ? "Easy to follow" : "Easy to use"], ["trust", w.parts ? "Believable" : "Trustworthy"], ["would_return", w.again]] as const;
  if (!done.length) return "";
  const each = kinds.map(([key, name]) => {
    const all = done.map((v) => v.interview![key]), counts = [1, 2, 3, 4, 5].map((r) => all.filter((x) => x === r).length), top = Math.max(...counts, 1);
    return `<div><p><b>${name}</b><span>${one(all.reduce((a, b) => a + b, 0) / all.length)}</span></p><div class=rf-hist role=img aria-label="${counts.map((c, i) => `${c} gave ${i + 1}`).join(", ")}">${counts.map((c, i) => `<span><em>${c || ""}</em><i style="height:${c ? Math.max(6, (c / top) * 64) : 2}px"${c ? "" : " class=rf-none"}></i><small>${i + 1}</small></span>`).join("")}</div></div>`;
  }).join("");
  return block(`How ${w.many} rated it`, `How many gave each mark, from 1 (poor) to 5 (excellent), with the average.${w.middle ? ` ${w.middle}` : ""}`, `<div class=rf-fit><div class=rf-ratings>${each}</div></div>`);
}

function discovery(run: Run, from?: FaceSource) {
  // Of a glance and a shelf the counts say it already.
  if (countedIn(run) === "look" || countedIn(run) === "shelf") return "";
  const { hides } = reportWords(run), done = judged(run), ids = new Set(done.map((v) => v.id));
  // An ad's or a post's features count only the people who noticed it.
  const all = (run.analysis?.features ?? []).map((f) => (hides || byOpeners(run) ? { ...f, visitors: f.visitors.filter((id) => ids.has(id)) } : f));
  if (!all.length || !done.length) return "";
  const rows = [...all].sort((a, b) => Number(b.primary) - Number(a.primary) || b.visitors.length - a.visitors.length), name = (f: (typeof all)[number]) => `<span>${e(f.name)}${f.primary ? " <small>main</small>" : ""}</span>`;
  const body = done.length <= 12
    ? `<div class=rf-matrix style="--n:${done.length}"><div class=rf-cols><span></span>${done.map((v) => `<span><i>${e(v.persona.name.split(" ")[0]!)}</i>${portrait(v.persona, from, "rf-small-face")}</span>`).join("")}<span></span></div>${rows.map((f) => `<div>${name(f)}${done.map((v) => { const seen = f.visitors.includes(v.id), short = !seen && f.part !== undefined && !v.steps.some((s) => (s.part ?? 0) >= f.part!); return `<span class=rf-seen>${short ? "<span aria-hidden=true>–</span>" : mark(seen ? "good" : "mid")}<span class=rf-sr>${e(v.persona.name)} ${seen ? "noticed it" : short ? "didn’t get there" : "missed it"}</span></span>`; }).join("")}<b>${f.visitors.length}</b></div>`).join("")}</div>`
    : `<div class=rf-units>${rows.map((f) => `<div>${name(f)}<span class=rf-marks><i class="rf-bar rf-good" style="width:${pct((f.visitors.length / done.length) * 100)}"></i></span><b>${f.visitors.length}</b></div>`).join("")}</div>`;
  const w = reportWords(run);
  if (w.parts) return block("What stuck", `What is in the ${w.thing}, and which of the ${plural(done.length, w.one)} took it in.${rows.some((f) => f.part !== undefined && done.some((v) => !f.visitors.includes(v.id) && !v.steps.some((s) => (s.part ?? 0) >= f.part!))) ? " A dash means they had stopped before it came." : ""}`, body);
  return block("Who noticed what", hides ? `What the ${w.it} offers, and which of the ${plural(done.length, w.one)} who noticed the ${w.it} picked it up.` : `What the ${w.thing} offers, and which of the ${done.length} ${w.many} noticed it.`, body);
}

/** Points a score can move between two tests of an unchanged website. */
export const NOISE = 5;
/** Before and after on one line each. */
export function changes(run: Run, previous: Run) {
  const c = compare(run, previous);
  return c ? `<div class="rf-changes rf-since">${c.changes.map((x) => { const d = Number(whole(x.after)) - Number(whole(x.before)), lo = Math.min(x.before, x.after), small = Math.abs(d) <= NOISE, tone = small ? "mid" : d > 0 ? "good" : "bad"; return `<div><span>${e(x.title)}</span><span class=rf-scale><i class="rf-span rf-${tone}" style="left:${pct(lo)};width:${pct(Math.abs(x.after - x.before))}"></i><i class=rf-was style="left:${pct(x.before)}"></i><i class="rf-now rf-${tone}" style="left:${pct(x.after)}"></i></span><span class=rf-score>${whole(x.before)} → <b>${whole(x.after)}</b> <small>${d > 0 ? "+" : ""}${d}${d && small ? " · normal variation" : ""}</small></span></div>`; }).join("")}</div><ul class=rf-key><li><i class=rf-was></i>Before</li><li><i class="rf-now rf-good"></i>Now</li></ul>` : "";
}

/** Every measured check as one square. */
export function checks(run: Run) {
  const a = run.audit;
  if (!a) return "";
  const word = { pass: "passed", warning: "could be better", fail: "problem", notChecked: "not checked" } as const, sign = { pass: "✓", warning: "!", fail: "×", notChecked: "" } as const;
  const rows = ids<CheckArea>("check").flatMap((area) => {
    const all = a.checks.filter((c) => c.area === area), value = technical(a, area);
    return all.length ? [`<div><span>${e(title("check", area))}</span><span class=rf-squares>${all.map((c) => `<i class="rf-sq rf-${c.result}${c.weight ? "" : " rf-free"}" title="${e(`${c.title}: ${word[c.result]}${c.weight ? "" : ", not graded"}`)}">${sign[c.result]}</i>`).join("")}</span><b>${value === null ? "" : whole(value)}</b></div>`] : [];
  }).join("");
  return `<div class=rf-checks>${rows}</div><ul class=rf-key>${(["pass", "warning", "fail", "notChecked"] as const).filter((r) => a.checks.some((c) => c.result === r)).map((r) => `<li><i class="rf-sq rf-${r}">${sign[r]}</i>${word[r][0]!.toUpperCase()}${word[r].slice(1)}</li>`).join("")}${a.checks.some((c) => !c.weight) ? `<li><i class="rf-sq rf-notChecked rf-free"></i>Dashed: not graded</li>` : ""}</ul>`;
}

/** How a group's shares look, beside its numbers. */
export const share = (n: number, of: number, tone: Tone) => `<span class=rf-share>${n} of ${of}<i><i class="rf-${tone}" style="width:${pct((n / Math.max(of, 1)) * 100)}"></i></i></span>`;
export const hasGroups = (run: Run, kinds: GroupKind[]) => kinds.some((k) => groupRows(k, run).length > 1);

export function strengths(run: Run) {
  const all = run.analysis?.strengths ?? [], n = completed(run).length;
  return all.length ? block("What works", "", `<ul class=rf-works>${all.map((s) => `<li>${mark("good")}<div><b>${e(s.title)}</b><p>${e(s.detail)}</p>${s.visitors.length ? `<small>${s.visitors.length} of ${n} ${reportWords(run).many}</small>` : ""}</div></li>`).join("")}</ul>`) : "";
}
export function questions(run: Run) {
  const all = run.analysis?.checkWithPeople ?? [];
  return all.length ? block("Ask real people", `Simulated ${reportWords(run).many} can’t settle these.`, `<ul class=rf-ask>${all.map((q) => `<li>${e(q)}</li>`).join("")}</ul>`) : "";
}

/** How it was met, in a word or two. A novel or a film is only ever met one way, so its report says what it was. */
export const metHow = (run: Run) => (byParts(run) || run.setup.battle || run.setup.siteAs ? reportWords(run).Thing : title("mode", run.setup.mode));
/** The first thing anyone reads: the verdict, why, and the grade. */
export function hero(run: Run, meta: string, caution: string, land = "") {
  const a = run.analysis, card = scorecard(run), read = translatedLine(run);
  return `<header id="result" class=rf-hero><div class=rf-open><div><p class=rf-meta>${meta}</p><h1>${e(a?.headline ?? (headName(run)))}</h1>${a ? `<p class=rf-lead>${e(a.summary)}</p>` : ""}${run.setup.mode === "task" ? `<p><b>Their task:</b> ${e(run.setup.task)}</p>` : ""}<p class=rf-note>${e(caution)}</p></div>${card ? dial(card.letter, card.overall) : noGrade(run) ? `<p style="flex:none;max-width:11em;font-weight:600">${noGrade(run)}</p>` : ""}</div>${run.analysis ? land : ""}</header>${read ? `<p style="margin:14px 0 0">${e(read)}</p>` : ""}${run.setup.condition ? `<p class=rf-trial><b>Trial conditions, no grade.</b> ${e(conditions[run.setup.condition].says)} Don’t compare this test with ordinary ones.</p>` : ""}`;
}

/** The charts every version of the report shows, in reading order. `still` is for paper, where nothing can be pointed at. */
export const figures = (run: Run, still = false, from?: FaceSource, picture: PictureSource = () => undefined, where: Where = "team") => (run.setup.battle ? battleFigures(run, from, still) : run.analysis && completed(run).length ? [stayingFigure(run, from, still, false, picture), executiveHtml(run), CONTEXT, countedFigures(run, from, still, where), glance(run), fixFirst(run), stopsPart(run, from, picture, still), whoFor(run, from), goal(run, from), maps(run, picture, { still, most: still ? 4 : 12 }), journeys(run, still, from), endings(run), pages(run), wordsAndTrust(run), grades(run), breakdownHtml(run), ratings(run), discovery(run, from)].join("") : "");

/** The whole overview for the web and Mac apps, which have pages of their own for everything else. `caution` takes the place of the kind's caveat, from `overviewCaution`. */
export const overview = (run: Run, from?: FaceSource, picture?: PictureSource, caution?: string) => `<div class=rf>${hero(run, `${e(metHow(run))}, ${plural(completed(run).length, reportWords(run).simulated)}${run.setup.signedIn ? ", signed in" : ""}`, caution ?? reportWords(run).caveat ?? "Good for finding problems, not for predicting sales or sign-ups.", byParts(run) || run.setup.battle ? "" : hillside(run, from))}${run.setup.quick ? `${stayingFigure(run, from, false, false, picture)}${quickFigures(run, from)}` : `${figures(run, false, from, picture)}<div class=rf-pair>${strengths(run)}${questions(run)}</div>${unsure(run)}`}</div>`;
/** Where the app shows a piece of the report. */
export type PiecePlace = "summary" | "problems" | "people" | "pages" | "grade";
/** The same charts by place, for the app's own report, which has a tab for each. Everything `overview` draws is here once, but for what the app says itself: the header with its notes, the five lines, the list of problems, what works, and what to ask real people. A quick check keeps its list, since its notes stand under it. */
export function reportPieces(run: Run, from?: FaceSource, picture: PictureSource = () => undefined): Record<PiecePlace, string> {
  const wrap = (...all: string[]) => { const html = all.join(""); return html && `<div class=rf>${html}</div>`; }, none = { problems: "", people: "", pages: "", grade: "" };
  if (run.setup.battle) return { summary: wrap(battleFigures(run, from, false), pair(strengths(run), questions(run))), ...none };
  if (run.setup.quick) return { summary: wrap(stayingFigure(run, from, false, false, picture), quickFigures(run, from)), ...none };
  const drawn = Boolean(run.analysis && completed(run).length), when = (html: () => string) => (drawn ? html() : ""), noticed = () => discovery(run, from), parts = byParts(run);
  return {
    summary: wrap(when(() => stayingFigure(run, from, false, false, picture)), when(() => countedFigures(run, from, false, "team", true)), ),
    problems: wrap(when(() => stopsPart(run, from, picture, false))),
    people: wrap(when(() => counts(run)), when(() => journeys(run, false, from)), when(() => endings(run)), when(() => goal(run, from)), when(() => whoFor(run, from)), when(() => (parts ? noticed() : ""))),
    pages: wrap(when(() => maps(run, picture, { still: false, most: 12 })), when(() => pages(run)), when(() => (parts ? "" : noticed())), when(() => wordsAndTrust(run))),
    grade: wrap(when(() => grades(run)), when(() => breakdownHtml(run)), when(() => ratings(run))),
  };
}
/** The averages under the counts. The counts themselves open the summary, from `keyNumbers`. */
const counts = (run: Run) => glance(run).replace(/<div class=rf-facts>.*?<\/div>(?=<dl)/s, "");
/** What must be known before reading a result: that it was read in translation, or that the test was made harder on purpose. */
export const resultNotes = (run: Run): string[] => [translatedLine(run), run.setup.condition && `Trial conditions, no grade. ${conditions[run.setup.condition].says} Don’t compare this test with ordinary ones.`].flatMap((x) => (x ? [x] : []));
export type KeyNumber = { n: number; of: number; /** After the number, such as "of 10". */ said: string; label: string; /** Whether more is better, worse, or neither. */ more: "good" | "bad" | "plain" };
/** The few counts a result opens with. A battle opens with who chose whom instead. */
export function keyNumbers(run: Run): KeyNumber[] {
  const done = completed(run), n = done.length, w = reportWords(run), t = stats(run), count = (x: number, label: string, more: KeyNumber["more"], of = n, said = `of ${of}`): KeyNumber => ({ n: x, of, said, label, more });
  if (!n || run.setup.battle) return [];
  if (countedIn(run)) return factsOf(run).map((f) => count(f.n, f.says, "good", f.of));
  if (byParts(run)) return [count(toTheEnd(run).length, "got to the end", "good"), count(grasped(run).length, w.got, "good"), count(t.friction, "stopped because something put them off", "bad"), count(done.filter((v) => (v.interview?.would_return ?? 0) >= 4).length, w.back, "good")];
  const able = judged(run), m = able.length, mail = w.inbox ? inboxSummary(run) : null, jobs = boardSummary(run), act = mainAct(run), did = /^(\d+) of (\d+)$/.exec(act?.[0] ?? "");
  const pressed = mail ? count(mail.replied, "pressed Send on a reply", "plain") : jobs ? count(jobs.applied, "started to apply", "plain") : did ? count(Number(did[1]), act![1], "plain", Number(did[2])) : !act && !w.serp && fileOrder(run.setup, run.setup.url) === null && hasFinal(run) ? count(t.reachedFinal, "pressed a final button, such as Sign up", "plain") : null;
  return [...(m ? [count(grasped(run).length, w.got, "good", m, ofJudged(run))] : []), count(t.friction, "left because something was hard", "bad"), ...(pressed ? [pressed] : []), ...(m ? [count(able.filter((v) => v.interview!.would_return >= 4).length, w.back, "good", m, ofJudged(run))] : [])];
}
const pair = (a: string, b: string) => (a || b ? `<div class=rf-pair>${a}${b}</div>` : "");
/** The overview as a page of its own, for the Mac app. */
export const overviewPage = (run: Run, from?: FaceSource, picture?: PictureSource) => `<!DOCTYPE html><html lang=en><meta charset=utf-8><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>Overview</title><style>${vars}${figureCss}body{margin:0;padding:24px 24px 48px;background:var(--bg);font:14px/1.5 Inter,-apple-system,sans-serif;color:var(--text)}.rf{max-width:980px}</style>${overview(run, from, picture)}`;

const palette = { text: ["#161815", "#ecf0e8"], muted: ["#62635f", "#a0a59c"], line: ["#dededc", "#343831"], fill: ["#f4f5f1", "#1f231c"], bg: ["#fff", "#171a15"], accent: ["#4d6043", "#b3e273"], wash: ["#94c256", "#a2d462"], land: ["#b1e86b", "#a2d462"], good: ["#5c8f2c", "#a2d462"], mid: ["#8d8f88", "#858b7f"], bad: ["#c8385a", "#f07f98"], warn: ["#b3560f", "#f5a66a"], on: ["#fff", "#171a15"] };
/** The colors, on whatever the page picks. They follow its color-scheme, so an app's own theme switch works too. */
export const colorsOn = (selector: string) => `${selector}{${Object.entries(palette).map(([k, [light, dark]]) => `--${k}:light-dark(${light},${dark})`).join(";")}}`;
export const vars = `:root{color-scheme:light dark}${colorsOn(":root")}@media print{:root{color-scheme:light}}`;

const coreCss = `${insightCss}${summaryCss}.rf .rf-trial{margin-top:14px;padding:12px 16px;border-radius:8px;border:1px solid var(--warn)}.rf-quick ul,.rf-quick ol{list-style:none;margin:14px 0 0;padding:0}.rf-quick ul{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:28px}.rf-quick .rf-who{display:flex;gap:12px;align-items:center}.rf-quick .rf-who p{margin:0}.rf-quick .rf-who small{display:block;color:var(--muted)}.rf-quick blockquote{margin:12px 0;padding:0;border:0;font-size:15px}.rf-quick dl{display:flex;gap:22px;margin:12px 0 10px}.rf-quick dt{font-size:12px;color:var(--muted)}.rf-quick dd{font-size:19px;font-weight:650;margin:0}.rf-quick dd small{font-size:12px;font-weight:400;color:var(--muted)}.rf-left{color:var(--muted)}.rf .rf-fixes ol{display:grid;gap:16px;list-style:none;margin:14px 0 0;padding:0}.rf .rf-quick>h2+p{margin-top:10px}.rf-fixes li{display:flex;gap:12px}.rf-fixes li p{margin:2px 0;max-width:72ch}.rf-fixes small{color:var(--muted)}@media print{.rf-quick ul{grid-template-columns:repeat(3,1fr);gap:18px}}
.rf,.rf *{box-sizing:border-box}.rf{color:var(--text);font-size:14px;line-height:1.5;--tint:color-mix(in oklab,var(--wash) 16%,var(--bg))}.rf p,.rf h1,.rf h2,.rf ul,.rf ol,.rf dl,.rf dd{margin:0;padding:0}.rf ul,.rf ol{list-style:none}.rf a{color:inherit;text-decoration:none}.rf small,.rf em{font-size:12px;color:var(--muted);font-style:normal;font-weight:400}.rf b{font-weight:600}
.rf-block{margin-top:44px;min-width:0}.rf-block h2{font-size:20px;line-height:1.25;font-weight:650;letter-spacing:-.01em}.rf .rf-note{color:var(--muted);font-size:13px;margin-top:4px;max-width:72ch}.rf-block h2~div,.rf-block h2~ul{margin-top:16px}
.rf-hero{display:flex;gap:36px;justify-content:space-between;align-items:center;background:var(--tint);border-radius:12px;padding:32px}.rf-hero>div:first-child{min-width:0}.rf .rf-meta{font-size:13px;color:var(--muted);overflow-wrap:anywhere}.rf .rf-hero h1{font-size:30px;line-height:1.18;letter-spacing:-.02em;font-weight:680;margin:8px 0 12px;text-wrap:balance}.rf .rf-lead{font-size:16px;max-width:66ch;margin-bottom:10px}
.rf-dial{position:relative;flex:none;width:148px;height:148px;display:flex;flex-direction:column;align-items:center;justify-content:center}.rf-dial svg{position:absolute;inset:0}.rf-dial circle{fill:none;stroke-width:9}.rf-track{stroke:color-mix(in oklab,var(--text) 10%,transparent)}.rf-arc{stroke:var(--c);stroke-linecap:round}.rf-dial b{font-size:56px;line-height:1;font-weight:700;color:var(--c)}.rf-dial span{font-size:12px;color:var(--muted);margin-top:4px}
.rf-good{--c:var(--good)}.rf-mid{--c:var(--mid)}.rf-bad{--c:var(--bad)}.rf-warn{--c:var(--warn)}
.rf-mark{display:inline-block;flex:none;width:11px;height:11px;border-radius:50%;background:var(--c)}.rf-mark.rf-mid{background:var(--bg);border:2px solid var(--mid)}.rf-mark.rf-bad{border-radius:2px;transform:rotate(45deg) scale(.86)}
.rf .rf-glance{margin-top:20px}.rf-facts{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.rf-fact{border:1px solid var(--line);border-radius:12px;padding:18px}.rf-big{font-size:38px;line-height:1.05;font-weight:680;letter-spacing:-.02em}.rf-big small{font-size:16px}.rf-people{display:flex;flex-wrap:wrap;gap:7px;margin-top:16px}.rf-person{width:25px;height:31px;fill:color-mix(in oklab,var(--text) 14%,transparent)}.rf-person.rf-on{fill:var(--c)}.rf-many{gap:3px}.rf-many .rf-person{width:10px;height:13px}
.rf-plain{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-top:16px!important}.rf-plain div{display:flex;flex-direction:column-reverse;justify-content:flex-end;padding:0 18px}.rf-plain dd{font-size:19px;font-weight:600;font-variant-numeric:tabular-nums}.rf-plain dt{font-size:12.5px;color:var(--muted)}
.rf-two{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:36px;align-items:start}.rf-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 40px}
.rf-no{flex:none;display:inline-grid;place-items:center;min-width:24px;height:24px;padding:0 5px;border-radius:7px;font-size:13px;font-weight:650;background:var(--c);color:var(--on);font-variant-numeric:tabular-nums}.rf-critical,.rf-high{--c:var(--bad)}.rf-medium{--c:var(--warn)}.rf-low{--c:var(--mid)}
.rf-list li+li{border-top:1px solid var(--line)}.rf-list a{display:grid;grid-template-columns:auto minmax(0,1fr) 64px;gap:12px;align-items:center;padding:11px 0}.rf-list b{display:block;line-height:1.35}.rf-list a:hover b,.rf-list a:focus-visible b{text-decoration:underline;text-underline-offset:2px}.rf-reach{height:7px;border-radius:4px;background:color-mix(in oklab,var(--text) 9%,transparent);overflow:hidden}.rf-reach i{display:block;height:100%;background:var(--muted);border-radius:4px}
.rf-grid{display:grid;grid-template-columns:auto repeat(3,1fr);gap:4px}.rf-head,.rf-side{font-size:12px;color:var(--muted)}.rf-head{text-align:center;padding-bottom:4px}.rf-side{align-self:center;padding-right:10px}.rf-cell{min-height:54px;border-radius:7px;background:var(--fill);display:flex;flex-wrap:wrap;gap:5px;align-content:center;justify-content:center;padding:8px}.rf-start{background:color-mix(in oklab,var(--wash) 42%,var(--bg))}
.rf-key{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:12.5px;color:var(--muted)}.rf .rf-key{margin-top:12px}.rf-key li{display:flex;align-items:center;gap:7px;position:relative}
.rf-face{flex:none;display:inline-grid;place-items:center;width:34px;height:34px;border-radius:50%;object-fit:cover;background:var(--tint);color:var(--muted);font-size:12px;font-weight:500;font-style:normal}.rf-face.rf-big-face{width:56px;height:56px;font-size:18px}.rf-face.rf-small-face{width:22px;height:22px;font-size:9px;vertical-align:-6px;margin-right:6px}
.rf-journeys{border:1px solid var(--line);border-radius:12px}.rf-row{display:grid;grid-template-columns:172px minmax(0,1fr) 148px;gap:16px;align-items:center;padding:13px 18px}.rf-row+.rf-row,.rf-journeys details{border-top:1px solid var(--line)}.rf-journeys summary{padding:12px 18px;cursor:pointer;color:var(--accent)}.rf-who{display:flex;gap:10px;align-items:center;min-width:0}.rf-who>span{min-width:0}.rf-who b,.rf-who small{display:block;line-height:1.35}.rf-path{position:relative;height:42px}.rf-path svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}.rf-path line{stroke:var(--line);stroke-width:1;stroke-dasharray:2 4;vector-effect:non-scaling-stroke}.rf-path polyline{fill:none;stroke:color-mix(in oklab,var(--text) 28%,transparent);stroke-width:2;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.rf-bead{position:relative;display:grid;place-items:center;width:20px;height:20px;border-radius:50%}.rf-path .rf-bead{position:absolute;margin:-10px 0 0 -10px}.rf-bead .rf-mark{box-shadow:0 0 0 2px var(--bg)}.rf-tight .rf-mark{width:8px;height:8px}.rf-tight .rf-bead{width:12px;margin-left:-6px}.rf-flag{position:absolute;inset:0;border:2px solid var(--good);border-radius:50%}.rf-dead{font:700 12px/1 system-ui;color:var(--bad)}.rf-bead .rf-dead{position:absolute;top:17px}.rf-end{display:flex;gap:8px;align-items:center;font-size:13px;line-height:1.3}
.rf-tip{visibility:hidden;opacity:0;position:absolute;z-index:5;top:26px;left:-8px;width:250px;background:var(--text);color:var(--bg);border-radius:8px;padding:10px 12px;font-size:12.5px;line-height:1.4;pointer-events:none;transition:opacity .12s}.rf-late .rf-tip{left:auto;right:-8px}.rf-tip b,.rf .rf-tip em{display:block}.rf .rf-tip em{color:inherit;opacity:.75;margin-top:4px}.rf-bead:hover,.rf-bead:focus-visible{z-index:6}.rf-bead:hover .rf-tip,.rf-bead:focus-visible .rf-tip{visibility:visible;opacity:1}.rf a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.rf-units>div{display:grid;grid-template-columns:minmax(0,9.5em) minmax(0,1fr) auto;gap:14px;align-items:center;padding:8px 0;border-top:1px solid var(--line)}.rf-units>div:first-child{border-top:0}.rf-units b,.rf-matrix b,.rf-checks b{font-variant-numeric:tabular-nums;text-align:right;min-width:1.6em}.rf-marks{display:flex;flex-wrap:wrap;gap:5px}.rf-bar{display:block;height:10px;border-radius:0 4px 4px 0;background:var(--c)}
.rf-pages>div{display:grid;grid-template-columns:minmax(0,15em) minmax(0,1fr) 150px;gap:18px;align-items:center;padding:8px 0}.rf-page b,.rf-page small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.35}.rf-stack{display:flex;gap:2px;height:24px}.rf-stack i{background:var(--c);color:var(--on);font:600 12px/24px inherit;font-style:normal;font-size:12px;line-height:24px;text-align:center;min-width:4px}.rf-stack i:first-child{border-radius:5px 0 0 5px}.rf-stack i:last-child{border-radius:0 5px 5px 0}.rf-stack i:only-child{border-radius:5px}.rf-stack .rf-mid{background:color-mix(in oklab,var(--text) 14%,var(--bg));color:var(--text)}
.rf-grades>div,.rf-changes>div{display:grid;grid-template-columns:minmax(0,17em) minmax(0,1fr) 64px;gap:20px;align-items:center;padding:9px 0}.rf-changes>div{grid-template-columns:minmax(0,11em) minmax(0,1fr) 120px}.rf-since>div{grid-template-columns:minmax(0,11em) minmax(0,1fr) 184px}.rf-grades .rf-axis{padding:0}.rf-name b,.rf-name small{display:block;line-height:1.4}.rf-scale{position:relative;height:14px;display:block}.rf-changes .rf-scale::before{content:"";position:absolute;inset:6px 0;border-radius:2px;background:color-mix(in oklab,var(--text) 10%,transparent)}.rf-zones,.rf-letters{display:flex;gap:2px;height:14px}.rf-zones i{background:color-mix(in oklab,var(--text) 7%,var(--bg))}.rf-zones i:nth-child(2){background:color-mix(in oklab,var(--text) 10%,var(--bg))}.rf-zones i:nth-child(3){background:color-mix(in oklab,var(--text) 13%,var(--bg))}.rf-zones i:nth-child(4){background:color-mix(in oklab,var(--good) 26%,var(--bg))}.rf-zones i:nth-child(5){background:color-mix(in oklab,var(--good) 44%,var(--bg));border-radius:0 5px 5px 0}.rf-zones i:first-child{border-radius:5px 0 0 5px}.rf-letters i{font-style:normal;font-size:11px;color:var(--muted);text-align:center}.rf-pin{position:absolute;top:-4px;width:8px;height:22px;margin-left:-4px;border-radius:4px;background:var(--c);box-shadow:0 0 0 2px var(--bg)}.rf-score{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.rf-ratings{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:28px}.rf-fit{container-type:inline-size}.rf-ratings>div{display:flex;flex-direction:column}.rf-ratings .rf-hist{margin-top:auto;padding-top:12px}@container (max-width:600px){.rf .rf-ratings{grid-template-columns:repeat(2,minmax(0,1fr))}}.rf-ratings p{display:flex;gap:8px;justify-content:space-between;border-bottom:1px solid var(--line);padding-bottom:6px!important}.rf-hist{display:grid;grid-template-columns:repeat(5,1fr);gap:4px;margin-top:12px}.rf-hist span{display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:104px}.rf-hist i{width:100%;background:var(--accent);border-radius:4px 4px 0 0}.rf-hist .rf-none{background:var(--line);border-radius:0}.rf-hist em{color:var(--text)}
.rf-matrix>div{display:grid;grid-template-columns:minmax(0,16em) repeat(var(--n),minmax(18px,1fr)) 2em;align-items:center;padding:8px 0;border-top:1px solid var(--line)}.rf-matrix>.rf-cols{border:0;align-items:end;padding-bottom:4px}.rf-cols>span{display:grid;justify-items:center;gap:6px}.rf-cols .rf-face{margin:0}.rf-cols i{writing-mode:vertical-rl;transform:rotate(180deg);font-style:normal;font-size:12px;color:var(--muted)}.rf-seen{display:grid;place-items:center}.rf-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
.rf-span,.rf-was,.rf-now{position:absolute}.rf-span{top:5px;height:4px;background:var(--c)}.rf-was,.rf-now{top:0;width:14px;height:14px;margin-left:-7px;border-radius:50%}.rf-was{background:var(--bg);border:2px solid var(--mid)}.rf-now{background:var(--c);box-shadow:0 0 0 2px var(--bg)}.rf-key .rf-was,.rf-key .rf-now{position:static;margin:0;width:11px;height:11px}
.rf-checks>div{display:grid;grid-template-columns:9em minmax(0,1fr) 2.4em;gap:14px;align-items:center;padding:7px 0}.rf-squares{display:flex;flex-wrap:wrap;gap:4px}.rf-sq{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:5px;font:700 12px/1 system-ui;background:var(--c);color:var(--on)}.rf-pass{--c:var(--good)}.rf-warning{--c:var(--warn)}.rf-fail{--c:var(--bad)}.rf-sq.rf-notChecked{background:none;border:1.5px solid var(--line)}.rf-sq.rf-free{background:none;color:var(--c);border:1.5px dashed var(--c)}.rf-sq.rf-free.rf-notChecked{border-color:var(--mid)}.rf-key .rf-sq{width:16px;height:16px;font-size:10px;border-radius:4px}
.rf-share{display:block;white-space:nowrap}.rf-share>i{display:block;width:72px;height:4px;border-radius:2px;background:color-mix(in oklab,var(--text) 9%,transparent);margin-top:3px}.rf-share>i>i{display:block;height:100%;border-radius:2px;background:var(--c)}
.rf-works li{display:flex;gap:12px;padding:10px 0}.rf-works .rf-mark{margin-top:5px}.rf-works li+li,.rf-ask li+li{border-top:1px solid var(--line)}.rf-ask li{padding:10px 0}
@media(max-width:720px){.rf-hero{flex-direction:column-reverse;align-items:flex-start;padding:22px;gap:18px}.rf .rf-hero h1{font-size:25px}.rf-dial{width:116px;height:116px}.rf-dial b{font-size:38px}.rf-dial span{font-size:10px;margin-top:2px}.rf-facts,.rf-two,.rf-pair{grid-template-columns:minmax(0,1fr)}.rf-plain,.rf-ratings{grid-template-columns:repeat(2,minmax(0,1fr))}.rf-plain div{padding:0}.rf-row{grid-template-columns:1fr auto;gap:6px 12px}.rf-path{grid-row:2;grid-column:1/3;margin:6px 0}.rf-pages>div{grid-template-columns:minmax(0,1fr) auto;gap:4px 12px}.rf-stack{grid-row:2;grid-column:1/3}.rf-grades>div{grid-template-columns:1fr auto;gap:6px 12px}.rf-grades .rf-scale{grid-row:2;grid-column:1/3}.rf-grades .rf-axis{display:none}.rf-changes>div,.rf-since>div{grid-template-columns:1fr auto;gap:6px 12px}.rf-changes .rf-scale{grid-row:2;grid-column:1/3}.rf-matrix>div{grid-template-columns:minmax(0,7.5em) repeat(var(--n),minmax(12px,1fr)) 1.6em}.rf-tip{display:none}}
@media(prefers-reduced-motion:reduce){.rf-tip{transition:none}}
@media print{.rf{font-size:11px}.rf-block{margin-top:26px}.rf-hero{padding:20px}.rf .rf-hero h1{font-size:22px}.rf .rf-lead{font-size:12.5px}.rf-big{font-size:26px}.rf-row,.rf-facts,.rf-list li,.rf-grid,.rf-pages>div,.rf-grades>div,.rf-ratings,.rf-matrix,.rf-units>div,.rf-works li{break-inside:avoid}.rf-block :is(h2,h2+p,h3,h3+p){break-after:avoid;break-inside:avoid}.rf-block h2{font-size:16px}.rf-two>*,.rf-glance>*,.rf-grades,.rf-breakdown{break-inside:avoid}.rf-row{padding:8px 14px}.rf-path{height:32px}.rf-cell{min-height:36px}}`;
export const figureCss = `${coreCss}${lookCss}`;
/** A table of figures, and one wide enough to scroll by itself. A panel's figures use both. */
export const tableCss = `.rf-table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}.rf-table th,.rf-table td{text-align:left;padding:9px 14px 9px 0;border-bottom:1px solid var(--line);vertical-align:top;font-weight:400}.rf-table th:first-child{width:44%}.rf-table tr:first-child th{color:var(--muted);font-size:12.5px;overflow-wrap:anywhere}.rf-table small{display:block;color:var(--muted)}.rf-table b{font-weight:500}.rf-table .rf-more b{font-weight:750}.rf-table .rf-who{display:flex;gap:10px;align-items:center}`;
export const wideCss = `.rf-wide{overflow-x:auto}.rf-many th:first-child{width:auto;min-width:11em}.rf-many td small{font-size:12px}`;
