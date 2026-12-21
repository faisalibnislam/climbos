// From the ad to the page: the searchers who clicked an ad under test go on to the page it opens. The page is tested as any website; only who visits it, and why, comes from the ad test.
import { adActs, adNotes, adShown, grasped, judged, readAd, SERP } from "./ad.ts";
import { block, escapeHtml as e, portrait, type FaceSource } from "./figures.ts";
import { scenePath } from "./inbox.ts";
import { kindOf } from "./kinds/index.ts";
import type { Brand } from "./report.ts";
import { completed, pagesSeen, title, type Intent, type Leave, type Persona, type Run, type Setup, type Visit } from "./types.ts";
import { pairFile } from "./versus.ts";

const sentence = (s: string) => (/[.!?…。！？]$/.test(s) ? s : `${s}.`);
/** Why this searcher is on the page: their own reason to search, and the ad in the words they were shown, with the link under it when that is what they clicked first. */
function arrival(ad: Run, v: Visit): string {
  const shown = adShown(ad.setup, v.persona.id, v.device), said = [shown.headlines.join(" | "), shown.descriptions.join(" ")].filter(Boolean).map(sentence).join(" ");
  const at = adActs(v).clickedAt, path = at === null ? "" : scenePath(v.steps[at]!.url), link = path.startsWith(SERP.sitelink) ? shown.sitelinks[Number(path.slice(SERP.sitelink.length)) - 1] : undefined;
  return `${v.situation.trim()} You typed “${readAd(ad.setup.subject!).term}” into a search engine and clicked ${link ? `the link “${link}” in ` : ""}this ad: “${said}” You are now on the page it opened.`.trim();
}

/**
 * The landing page's test, cut down to the searchers who finished the ad test and clicked the ad. Everything about them comes from the ad test,
 * so a restart, which begins from the setup saved here, gives the same people again. A second group would be people who never clicked, so none comes along.
 */
export function landingSetup(page: Setup, ad: Run): Setup {
  const { confirm: _, ...site } = page, went = completed(ad).filter((v) => adActs(v).clicked);
  return {
    ...site, mode: "motivation", devices: ad.setup.devices, personas: went.map((v) => v.persona),
    situations: Object.fromEntries(went.map((v, n) => [`V${String(n + 1).padStart(2, "0")}`, arrival(ad, v)])),
  };
}

/**
 * `noticed` counts the searchers who noticed the ad or clicked it. `arrived` finished their visit to the page; `leftFirst` of them saw one page and never scrolled,
 * `understood` it (null until the page has a report), and `acted` say they would act now. `people` are all the searchers.
 */
export type Journey = { searchers: number; noticed: number; clicked: number; arrived: number; leftFirst: number; understood: number | null; acted: number; people: { persona: Persona; clicked: boolean; firstWords: string | null; left: Leave | null; intent: Intent | null }[] };
/** What became of each searcher. Null when `ad` isn't a test with a results page. */
export function journey(ad: Run, page: Run | null): Journey | null {
  if (!kindOf(ad.setup).serp) return null;
  const searchers = completed(ad), on = page ? completed(page) : [], visits = new Map(on.map((v) => [v.persona.id, v])), got = new Set(page ? grasped(page) : []);
  const people = searchers.map((s) => {
    const v = visits.get(s.persona.id);
    return { persona: s.persona, clicked: adActs(s).clicked, firstWords: v?.steps[0]?.act.comment || null, left: v?.leaveReason ?? null, intent: v?.interview?.intent ?? null };
  });
  return {
    searchers: searchers.length, noticed: judged(ad).length, clicked: people.filter((p) => p.clicked).length, arrived: on.length,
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
/** What it means when nobody clicked. */
export const NO_CLICK = "That is the finding: the ad didn’t earn a click from these people.";
/** The ad test's own check of whether the page keeps the ad's promise. */
export const messageMatch = (ad: Run) => ad.audit?.checks.find((c) => c.id === "messageMatch") ?? null;
/** Who is missing from the page's numbers. Null when everyone who clicked finished a visit. */
export const missingNote = (j: Journey): string | null => (j.clicked > j.arrived ? `${j.clicked - j.arrived} of the ${j.clicked} ${j.clicked === 1 ? "person" : "people"} who clicked didn’t finish the visit to the page.` : null);

/** The way from the ad to the page in one line, then the people who clicked, ending with what an ad test can't tell. `broke` says why the page's test ended without a report. */
export function journeyFigures(ad: Run, page: Run | null, from?: FaceSource, broke?: string): string {
  const j = journey(ad, page);
  if (!j || !j.searchers) return "";
  const way = journeySteps(j).flatMap((s) => (s.n === null ? [] : s.id === "searched" ? [`<b>${s.n}</b> ${s.n === 1 ? "searcher" : "searchers"}`] : [`<b>${s.n} of ${s.of}</b> ${lower(s.title)}`]));
  const note = !j.clicked ? `Nobody clicked the ad, so nobody reached the page. ${NO_CLICK}` : [broke, !j.arrived ? "Nobody has finished a visit to the page." : missingNote(j)].filter(Boolean).join(" ");
  const people = j.people.filter((p) => p.clicked).map((p) => {
    const words = p.firstWords ? `<span style="display:block;overflow-wrap:anywhere">“${e(p.firstWords)}”</span>` : "";
    return `<li>${portrait(p.persona, from, "rf-small-face")}<div><b>${e(p.persona.name)}</b> <small>${p.left ? e(title("leave", p.left)) : "Didn’t finish a visit to the page"}</small>${words}</div></li>`;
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
