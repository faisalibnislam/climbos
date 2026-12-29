// From the ad to the page: the searchers who clicked an ad under test go on to the page it opens. The page is tested as any website; only who visits it, and why, comes from the ad test.
import { adActs, adNotes, adShown, grasped, judged, readAd, SERP } from "./ad.ts";
import { block, escapeHtml as e, portrait, type FaceSource } from "./figures.ts";
import { scenePath, underPath } from "./inbox.ts";
import { kindOf } from "./kinds/index.ts";
import type { Brand } from "./brand-page.ts";
import { completed, madeSince, pagesSeen, title, type Intent, type Leave, type Persona, type Run, type Setup, type Visit } from "./types.ts";
import { pairFile } from "./versus.ts";

const sentence = (s: string) => (/[.!?…。！？]$/.test(s) ? s : `${s}.`);
/** Whether someone clicked the ad itself. A link under the ad has a page of its own, which nobody here has, so whoever chose only that can't go on: they would say that the page lacks what they clicked. */
export const clickedThrough = (v: Visit) => v.steps.some((s) => { const p = scenePath(s.url); return underPath(p, SERP.own) && !p.startsWith(SERP.sitelink); });
/** Why this searcher is on the page: their own reason to search, and the ad in the words they were shown. */
function arrival(ad: Run, v: Visit): string {
  const shown = adShown(ad.setup, v.persona.id, v.device), said = [shown.headlines.join(" | "), shown.descriptions.join(" ")].filter(Boolean).map(sentence).join(" ");
  return `${v.situation.trim()} You typed “${readAd(ad.setup.subject!).term}” into a search engine and clicked this ad: “${said}” You are now on the page it opened.`.trim();
}

/**
 * The landing page's test, cut down to the searchers who finished the ad test and clicked the ad itself. Everything about them comes from the ad test,
 * so a restart, which begins from the setup saved here, gives the same people again. A second group would be people who never clicked, so none comes along.
 */
export function landingSetup(page: Setup, ad: Run): Setup {
  const { confirm: _, ...site } = page, went = completed(ad).filter(clickedThrough);
  return {
    ...site, mode: "motivation", devices: ad.setup.devices, personas: went.map((v) => v.persona),
    situations: Object.fromEntries(went.map((v, n) => [`V${String(n + 1).padStart(2, "0")}`, arrival(ad, v)])),
  };
}

/** Whether this searcher chose only a link under the ad and so was left out of the page's test. In a pair from before engine 4 they went on with the others. */
export function wentAside(ad: Run, v: Visit, page: Run | null): boolean {
  if (!adActs(v).clicked || clickedThrough(v)) return false;
  const on = page ? completed(page) : [], same = (x: Visit) => x.persona.id === v.persona.id;
  return !on.some(same) && (madeSince(ad, 4) || (on.length > 0 && !page!.visits.some(same)));
}

/**
 * `noticed` counts the searchers who noticed the ad or clicked it. `arrived` finished their visit to the page; `leftFirst` of them saw one page and never scrolled,
 * `understood` it (null until the page has a report), and `acted` say they would act now. `aside` of those who clicked chose only a link under the ad. `people` are all the searchers.
 */
export type Journey = { searchers: number; noticed: number; clicked: number; aside: number; arrived: number; leftFirst: number; understood: number | null; acted: number; people: { persona: Persona; clicked: boolean; aside?: true; firstWords: string | null; left: Leave | null; intent: Intent | null }[] };
/** What became of each searcher. Null when `ad` isn't a test with a results page. */
export function journey(ad: Run, page: Run | null): Journey | null {
  if (!kindOf(ad.setup).serp) return null;
  const searchers = completed(ad), on = page ? completed(page) : [], visits = new Map(on.map((v) => [v.persona.id, v])), got = new Set(page ? grasped(page) : []);
  const people = searchers.map((s) => {
    const v = visits.get(s.persona.id);
    return { persona: s.persona, clicked: adActs(s).clicked, ...(wentAside(ad, s, page) ? { aside: true as const } : {}), firstWords: v?.steps[0]?.act.comment || null, left: v?.leaveReason ?? null, intent: v?.interview?.intent ?? null };
  });
  return {
    searchers: searchers.length, noticed: judged(ad).length, clicked: people.filter((p) => p.clicked).length, aside: people.filter((p) => p.aside).length, arrived: on.length,
    leftFirst: on.filter((v) => pagesSeen(v) === 1 && !v.steps.some((s) => (s.scrolled ?? 0) > 0)).length,
    understood: page?.analysis ? on.filter((v) => got.has(v.id)).length : null,
    acted: on.filter((v) => v.interview!.intent === "act_now").length, people,
  };
}

export type JourneyStep = { id: "searched" | "noticed" | "clicked" | "stayed" | "understood" | "acted"; title: string; /** Null when nobody can say yet. */ n: number | null; of: number };
/** The way from the ad to the page. The ad's steps are out of everyone who searched, the page's out of those who finished a visit to it. Without such a visit the way ends at the ad. */
export function journeySteps(j: Journey): JourneyStep[] {
  const { searchers, arrived } = j;
  return [
    { id: "searched", title: "Searchers", n: searchers, of: searchers }, { id: "noticed", title: "Noticed the ad", n: j.noticed, of: searchers }, { id: "clicked", title: "Clicked the ad", n: j.clicked, of: searchers },
    ...(arrived ? [
      { id: "stayed" as const, title: "Stayed past the first screen", n: arrived - j.leftFirst, of: arrived }, { id: "understood" as const, title: "Understood the page", n: j.understood, of: arrived },
      { id: "acted" as const, title: "Would act now", n: j.acted, of: arrived },
    ] : []),
  ];
}
const peopled = (n: number) => (n === 1 ? "1 person" : `${n} people`);
/** What it means when nobody clicked the ad: with so few people, nothing against it. `ad` is null when its visits aren't here. Reports from before engine 4 called it the finding. */
export function noClicks(ad: Run | null): string {
  if (ad && !madeSince(ad, 4)) return "That is the finding: the ad didn’t earn a click from these people.";
  const n = ad ? completed(ad).length : 0;
  return `With ${n ? peopled(n) : "so few people"}, no clicks is normal even for a good ad. Read their reason${n === 1 ? "" : "s"} for passing.`;
}
/** The ad test's own check of whether the page keeps the ad's promise. */
export const messageMatch = (ad: Run) => ad.audit?.checks.find((c) => c.id === "messageMatch") ?? null;
/** Who is missing from the page's numbers. Null when everyone who clicked finished a visit. */
export function missingNote(j: Journey): string | null {
  const went = j.clicked - j.aside;
  return went > j.arrived ? `${went - j.arrived} of the ${went} ${went === 1 ? "person" : "people"} who ${j.aside ? "clicked the ad itself" : "clicked"} didn’t finish the visit to the page.` : null;
}
/** Who clicked and never went on to the page, and why. Null when nobody chose only a link under the ad. */
export function asideNote({ aside, clicked }: Pick<Journey, "aside" | "clicked">): string | null {
  if (!aside) return null;
  const who = aside < clicked ? `${aside} of the ${clicked} people who clicked` : clicked === 1 ? "The only person who clicked" : `All ${clicked} people who clicked`;
  return `${who} chose a link under the ad. ${aside === 1 ? "That" : "Such a"} link has a page of its own, which this test doesn’t have, so they didn’t go on.`;
}

/** The way from the ad to the page in one line, then the people who clicked, ending with what an ad test can't tell. `broke` says why the page's test ended without a report. */
export function journeyFigures(ad: Run, page: Run | null, from?: FaceSource, broke?: string): string {
  const j = journey(ad, page);
  if (!j || !j.searchers) return "";
  const way = journeySteps(j).flatMap((s) => (s.n === null ? [] : s.id === "searched" ? [`<b>${s.n}</b> ${s.n === 1 ? "searcher" : "searchers"}`] : [`<b>${s.n} of ${s.of}</b> ${lower(s.title)}`]));
  const note = !j.clicked ? `Nobody clicked the ad, so nobody reached the page. ${noClicks(ad)}` : [broke, j.aside === j.clicked ? null : !j.arrived ? "Nobody has finished a visit to the page." : missingNote(j), asideNote(j)].filter(Boolean).join(" ");
  const people = j.people.filter((p) => p.clicked).map((p) => {
    const words = p.firstWords ? `<span style="display:block;overflow-wrap:anywhere">“${e(p.firstWords)}”</span>` : "";
    return `<li>${portrait(p.persona, from, "rf-small-face")}<div><b>${e(p.persona.name)}</b> <small>${p.left ? e(title("leave", p.left)) : p.aside ? "Chose a link under the ad" : "Didn’t finish a visit to the page"}</small>${words}</div></li>`;
  }).join("");
  const list = people ? `<h3>Their first words on the page, and why they left</h3><ul class=rf-out>${people}</ul>` : "", match = messageMatch(ad), { missed } = adNotes(ad);
  const promise = match ? `<h3>${e(match.title)}</h3><p>${e(match.detail)}</p>` : "";
  return block("From the ad to the page", note, `<p class=rf-said>${way.join(" → ")}</p>${list}${promise}${[missed, kindOf(ad.setup).caveat].map((t) => (t ? `<p class=rf-note>${e(t)}</p>` : "")).join("")}`);
}
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** The journey as a file of its own. */
export function journeyHtml(ad: Run, page: Run | null, o: { host: string; brand?: Brand | null; face?: FaceSource; /** Why the page's test ended without a report. */ broke?: string }): string {
  const name = `${o.host}, ad to page`, { term } = readAd(ad.setup.subject!);
  return pairFile(ad, `: ${name}`, `<header class=rf-versus><h1>${e(name)}</h1><p class=rf-lead>${e(`People searched for “${term}”. Whoever clicked the ad went on to the page it opens.`)}</p></header>${journeyFigures(ad, page, o.face, o.broke)}`, o.brand);
}
