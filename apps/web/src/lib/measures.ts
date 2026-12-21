// What a team can say really happened, by type of test, and the simulated count that stands beside it. Counts only, never a forecast.
import { KINDS, sideNames, type Relation, type Run, type SubjectType } from "@climbos/engine";
import { SIM_OF, type Signals } from "@climbos/cloud/agreement";
import { typeLook, type Words } from "./test-types";

export type Measure = "winner" | "openRate" | "clickRate" | "replyRate" | "conversionRate" | "other";
const NAME: Record<Measure, string> = { winner: "Which side won", openRate: "Open rate", clickRate: "Click rate", replyRate: "Reply rate", conversionRate: "Conversion rate", other: "Something else" };
const RATES: Partial<Record<SubjectType, Measure[]>> = { newsletter: ["openRate", "clickRate"], coldEmail: ["openRate", "replyRate", "clickRate"], searchAd: ["clickRate", "conversionRate"] };
export const isRate = (m: Measure) => m.endsWith("Rate");

/** `sides` is how many sides there are to choose between. An ad and its landing page are two steps, so they have none. */
export const measuresFor = (type: SubjectType, sides: number): Measure[] => [...(sides >= 2 ? ["winner" as const] : []), ...(RATES[type] ?? ["conversionRate" as const]), "other"];
export const measureName = (m: Measure, type: SubjectType) => (m === "clickRate" && type === "searchAd" ? "Click-through rate" : NAME[m]);

/** What this test's simulated people did, beside a real rate. Null when the test doesn't say. */
export function simLine(m: Measure, signals: Signals | null, words: Words): string | null {
  const key = SIM_OF[m], count = key ? signals?.[key] : undefined;
  if (!signals || !key || count === undefined || signals.people < 1) return null;
  // Only an email's people open something first. Without that, the click was on the ad itself.
  const did = { opened: "opened it", clicked: signals.opened === undefined ? "clicked the ad" : "clicked a link", replied: "replied", acted: "said they would act now" }[key];
  return `In this test, ${count} of ${signals.people} ${signals.people === 1 ? words.one : words.many} ${did}.`;
}
/** Why a real rate has no simulated count beside it. */
export function simMissing(m: Measure, signals: Signals | null, words: Words): string {
  if (!signals) return "No simulated number to show: this test finished before climbOS started keeping them.";
  if (signals.people < 1) return `No simulated number to show: no ${words.many} finished this test.`;
  return "This kind of test has no simulated number to show beside it.";
}

type Side = { side: number; host: string; title: string | null; subject: string | null; relation: Relation | null };
/** Each side's name by its number, the way the comparison names it. A deleted side leaves the others' names alone. */
export function namesOfSides(rows: Side[]): Map<number, string> {
  const first = rows[0];
  if (!first) return new Map();
  // The engine names sides by their place, so a missing one is filled with any other.
  const all = Array.from({ length: Math.max(2, ...rows.map((r) => r.side + 1)) }, (_, n) => rows.find((r) => r.side === n) ?? first)
    .map((r) => ({ setup: { url: `https://${r.host}`, ...(r.subject ? { subject: { type: r.subject, title: r.title ?? "", files: [], fields: {} } } : {}) } }) as unknown as Run);
  const names = sideNames(all[0]!, all[1]!, first.relation ?? "competitor", all.slice(2));
  return new Map(rows.map((r) => [r.side, names[r.side]!] as const).sort((a, b) => a[0] - b[0]));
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
