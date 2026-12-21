// From the ad to the page: the searchers who clicked an ad under test go on to the page it opens. The page is tested as any website; only who visits it, and why, comes from the ad test.
import { adActs, adShown, readAd } from "./ad.ts";
import { block, escapeHtml as e, portrait, type FaceSource } from "./figures.ts";
import { kindOf } from "./kinds/index.ts";
import { completed, pagesSeen, title, type Intent, type Leave, type Persona, type Run, type Setup, type Visit } from "./types.ts";

const sentence = (s: string) => (/[.!?…。！？]$/.test(s) ? s : `${s}.`);
/** Why this searcher is on the page: their own reason to search, and the ad in the words they were shown. */
function arrival(ad: Run, v: Visit): string {
  const shown = adShown(ad.setup, v.persona.id, v.device), said = [shown.headlines.join(" | "), shown.descriptions.join(" ")].filter(Boolean).map(sentence).join(" ");
  return `${v.situation.trim()} You typed “${readAd(ad.setup.subject!).term}” into a search engine and clicked this ad: “${said}” You are now on the page it opened.`.trim();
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

/** `arrived` finished their visit to the page; `leftFirst` of them saw one page and never scrolled; `acted` say they would act now. `people` are all the searchers. */
export type Journey = { searchers: number; clicked: number; arrived: number; leftFirst: number; acted: number; people: { persona: Persona; clicked: boolean; firstWords: string | null; left: Leave | null; intent: Intent | null }[] };
/** What became of each searcher. Null when `ad` isn't a test with a results page. */
export function journey(ad: Run, page: Run | null): Journey | null {
  if (!kindOf(ad.setup).serp) return null;
  const searchers = completed(ad), on = page ? completed(page) : [], visits = new Map(on.map((v) => [v.persona.id, v]));
  const people = searchers.map((s) => {
    const v = visits.get(s.persona.id);
    return { persona: s.persona, clicked: adActs(s).clicked, firstWords: v?.steps[0]?.act.comment || null, left: v?.leaveReason ?? null, intent: v?.interview?.intent ?? null };
  });
  return {
    searchers: searchers.length, clicked: people.filter((p) => p.clicked).length, arrived: on.length,
    leftFirst: on.filter((v) => pagesSeen(v) === 1 && !v.steps.some((s) => (s.scrolled ?? 0) > 0)).length,
    acted: on.filter((v) => v.interview!.intent === "act_now").length, people,
  };
}

/** The way from the ad to the page in one line, then the people who clicked, ending with what an ad test can't tell. */
export function journeyFigures(ad: Run, page: Run | null, from?: FaceSource): string {
  const j = journey(ad, page);
  if (!j || !j.searchers) return "";
  const way = [[j.searchers, j.searchers === 1 ? "searcher" : "searchers"], [j.clicked, "clicked the ad"], ...(j.arrived ? [[j.arrived - j.leftFirst, "stayed past the first screen"], [j.acted, "would act now"]] : [])];
  const missing = j.clicked - j.arrived;
  const note = !j.clicked ? "Nobody clicked the ad, so nobody reached the page." : !j.arrived ? "Nobody has finished a visit to the page." : missing > 0 ? `${missing} of the ${j.clicked} people who clicked didn’t finish the visit to the page.` : "";
  const people = j.people.filter((p) => p.clicked).map((p) => {
    const words = p.firstWords ? `<span style="display:block;overflow-wrap:anywhere">“${e(p.firstWords)}”</span>` : "";
    return `<li>${portrait(p.persona, from, "rf-small-face")}<div><b>${e(p.persona.name)}</b> <small>${p.left ? e(title("leave", p.left)) : "Didn’t finish a visit to the page"}</small>${words}</div></li>`;
  }).join("");
  const list = people ? `<h3>Their first words on the page, and why they left</h3><ul class=rf-out>${people}</ul>` : "";
  return block("From the ad to the page", note, `<p class=rf-said>${way.map(([n, said]) => `<b>${n}</b> ${said}`).join(" → ")}</p>${list}<p class=rf-note>${e(kindOf(ad.setup).caveat ?? "")}</p>`);
}
