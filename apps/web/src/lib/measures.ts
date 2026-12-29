// What a team can say really happened, by type of test, and the simulated count that stands beside it. Counts only, never a forecast.
import { KINDS, type SubjectType } from "@climbos/engine";
import { SIM_OF, type Signals } from "@climbos/cloud/agreement";
import { typeLook, type Words } from "./test-types";

export type Measure = "winner" | "openRate" | "clickRate" | "replyRate" | "conversionRate" | "engagementRate" | /** Of those who saw the real thing, or were asked: how many bought it, and how many chose it. It is in no count of agreement, since a test counts choices and not sales. */ "soldRate" | "chosenRate" | "other";
const NAME: Record<Measure, string> = { winner: "Which side won", openRate: "Open rate", clickRate: "Click rate", replyRate: "Reply rate", conversionRate: "Conversion rate", engagementRate: "Engagement rate", soldRate: "Sold", chosenRate: "Chosen by real people", other: "Something else" };
/** A deal, a signature, what someone remembers, an assistant’s answer, a voice and a reply come with no rate to copy from anywhere. */
const NO_NUMBER = { deck: [], proposal: [], onePager: [], aiAnswer: [], brandVoice: [], support: [], cv: [], portfolio: [], message: [], speech: [], invitation: [], fundraiser: [] } satisfies Partial<Record<SubjectType, Measure[]>>;
const RATES: Partial<Record<SubjectType, Measure[]>> = { newsletter: ["openRate", "clickRate"], coldEmail: ["openRate", "replyRate", "clickRate"], application: ["openRate", "replyRate"], searchAd: ["clickRate", "conversionRate"], socialAd: ["clickRate", "engagementRate", "conversionRate"], socialPost: ["engagementRate", "clickRate"], banner: ["clickRate"], profile: [], prototype: [], pressRelease: ["openRate", "replyRate"], jobPost: ["clickRate"], sequence: ["openRate", "replyRate", "clickRate"], productEmail: ["openRate", "clickRate"], appListing: ["conversionRate"], youtube: ["clickRate"], shelf: ["soldRate", "clickRate", "chosenRate"], look: ["chosenRate", "clickRate"], idea: ["chosenRate", "soldRate"], ...NO_NUMBER };
/** Buyers who compare websites choose one of them. */
const BATTLE: Measure[] = ["chosenRate", "soldRate"];
/** The types whose click rate goes by the name ads use. */
const ADS: SubjectType[] = ["searchAd", "socialAd", "banner", "youtube"];
export const isRate = (m: Measure) => m.endsWith("Rate");

/** `sides` is how many sides there are to choose between. An ad and its landing page are two steps, so they have none. */
export const measuresFor = (type: SubjectType, sides: number, battle = false): Measure[] => [...(sides >= 2 ? ["winner" as const] : []), ...(battle ? BATTLE : RATES[type] ?? ["conversionRate" as const]), "other"];
export const measureName = (m: Measure, type: SubjectType) => (m === "clickRate" && ADS.includes(type) ? "Click-through rate" : m === "clickRate" && type === "jobPost" ? "Opened the post" : m === "clickRate" && (type === "shelf" || type === "look") ? "Clicked" : m === "conversionRate" && type === "appListing" ? "Install rate" : NAME[m]);
/** What the Real results card says before anything is added. */
export function nothingYet(type: SubjectType, sides: number, battle = false): string {
  const first = measuresFor(type, sides, battle)[0]!;
  if (first === "other" && type in NO_NUMBER) return "There is no number to enter for this type yet.";
  return `Add what happened once the real thing ran${first === "other" ? "" : `, such as ${first === "winner" ? "which side won" : type === "jobPost" ? "how many opened the post" : first === "soldRate" ? "how many bought it" : first === "chosenRate" ? "how many real people chose it" : `the ${measureName(first, type).toLowerCase()}`}`}.`;
}

/** What was counted in the types whose words differ. */
const DID: Partial<Record<SubjectType, Partial<Record<Measure, string>>>> = { appListing: { conversionRate: "pressed Get" }, youtube: { clickRate: "opened the video" }, sequence: { openRate: "opened the first email" } };
/** What this test's simulated people did, beside a real rate. Null when the test doesn't say. */
export function simLine(m: Measure, signals: Signals | null, words: Words, type?: SubjectType): string | null {
  const key = SIM_OF[m], count = key ? signals?.[key] : undefined;
  if (!signals || !key || count === undefined || signals.people < 1) return null;
  // Only an email's people open something first, and only a feed's can like or share. An article has readers and banners. Otherwise the click was on the ad itself.
  const clicked = signals.opened !== undefined ? "clicked a link" : signals.engaged !== undefined ? "tapped through" : words.one === "reader" ? "clicked a banner" : words.one === "job seeker" ? "opened the post" : "clicked the ad";
  const did = (type && DID[type]?.[m]) ?? { opened: "opened it", clicked, replied: "replied", engaged: "liked, commented or shared", acted: "said they would act now" }[key];
  return `In this test, ${count} of ${signals.people} ${signals.people === 1 ? words.one : words.many} ${did}.`;
}
/** Why a real rate has no simulated count beside it. */
export function simMissing(m: Measure, signals: Signals | null, words: Words): string {
  if (m === "soldRate" || m === "chosenRate") return `What the simulated ${words.many} did is counted at the top of this report.`;
  if (!signals) return "No simulated number to show: this test finished before climbOS started keeping them.";
  if (signals.people < 1) return `No simulated number to show: no ${words.many} finished this test.`;
  return "This kind of test has no simulated number to show beside it.";
}

/** "Search ads", the way a list names a type's tests. */
export function typesName(type: string): string {
  const many = KINDS[type as SubjectType]?.plural ?? typeLook(type as SubjectType).title;
  return many.charAt(0).toUpperCase() + many.slice(1);
}

type Group = { subject: string; model: string; results: number; pairs: number; agreed: number };
/** Fewer pairs than this say too little to call one model better than another. */
const LEAST_PAIRS = 5;
/** For each type: `best`, the model that agreed in the largest share of its pairs among those with enough of them, and `most`, the one with the most pairs. */
export function bestModels(groups: Group[]): { subject: string; best: Group | null; most: Group | null }[] {
  const share = (g: Group) => g.agreed / g.pairs;
  return [...new Set(groups.map((g) => g.subject))].map((subject) => {
    const own = groups.filter((g) => g.subject === subject && g.pairs > 0);
    return {
      subject, best: own.filter((g) => g.pairs >= LEAST_PAIRS).sort((a, b) => share(b) - share(a) || b.pairs - a.pairs)[0] ?? null,
      most: own.sort((a, b) => b.pairs - a.pairs)[0] ?? null,
    };
  });
}
