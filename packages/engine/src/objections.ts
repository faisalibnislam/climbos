// What stops people buying, signing up or getting in touch. Each visitor to a website names up to three things once the visit is over. The report's writer says which
// of them mean the same, in the one call it makes anyway, and the people are counted here. Nothing of it counts toward the grade.
import { cutText } from "./post.ts";
import { firstAsk, promiseAsked, promiseTidied, promisesTold } from "./promises.ts";
import { array, integer, object, string, type Schema } from "./schema.ts";
import { completed, text, type Analysis, type Intent, type Interview, type Run, type Stops, type Visit } from "./types.ts";

/** What a website wants of people, as the headings say it. The last is for one that sells nothing and asks for nothing. */
export const WANTS = ["buying", "signing up", "getting in touch", "going further"] as const satisfies readonly Stops["wants"][];
/** The most one person can name, and the most letters each is kept with. */
const MOST = 3, LETTERS = 300;
const line = (s: string) => cutText(s.replace(/\s+/g, " ").trim(), LETTERS);

// ---- What a visitor is asked

const WORDS = text.site;
/** The closing questions of a website, with whether it is for them, what would stop them and whether it was what they expected. What each means is only said once the visit is over. */
export const asksWhy = (tool: typeof text.interview): typeof text.interview => ({ ...tool, input_schema: { ...tool.input_schema, properties: { ...tool.input_schema.properties, ...WORDS.interview }, required: [...tool.input_schema.required, ...Object.keys(WORDS.interview)] } });
/** Said with the end of the visit. `expected` is what they said at the first screen. */
export const closingAsks = (expected: string | undefined) => `\n\n${WORDS.closing.intro}\n${[WORDS.closing.for_them, WORDS.closing.objections, promiseAsked(expected)].map((l) => `- ${l}`).join("\n")}`;
/** Every word of this that a visitor gets, for the mark of a website test. */
export const asksSaid = () => [firstAsk, closingAsks("Example"), closingAsks(undefined)];
/** Closing answers as they are kept: three objections at most and none of them empty. Everyone who wasn't asked keeps theirs as they were. */
export const tidied = (i: Interview): Interview => (i.objections || i.kept_promise ? {
  ...i, ...(i.objections ? { objections: i.objections.map((o) => ({ what: line(o.what), page: line(o.page) })).filter((o) => o.what).slice(0, MOST) } : {}), ...(i.kept_promise ? { kept_promise: promiseTidied(i.kept_promise) } : {}),
} : i);

// ---- What the report's writer does with it

const wasAsked = (v: Visit) => v.interview?.objections !== undefined;
type Said = { visitor: string; n: number; what: string; page: string };
/** Everything named by people the website is for, in the order of the visits. */
const allSaid = (run: Run): Said[] => completed(run).flatMap((v) => (v.interview!.for_them === false ? [] : (v.interview!.objections ?? []).map((o, n) => ({ visitor: v.id, n, ...o }))));
const number = (s: Pick<Said, "visitor" | "n">) => `${s.visitor}-${s.n + 1}`;
/** Whether the writer has anything to group: someone was asked. An older test is written up as it always was. */
export const asksWriter = (run: Run) => completed(run).some(wasAsked);
/** The rules that go with it. */
export const stopsRules = "- WHAT WOULD STOP THEM is for stops alone. Put together what means the same, and never count: that is done afterwards. A finding still has to rest on what the visits show, not on this list.\n";
export const stopsSchema = (previous?: Analysis): Schema => object({
  wants: { type: "string", enum: [...WANTS], description: "What this website wants people to do most. going further when it sells nothing and asks for nothing" },
  reasons: array(object({
    reason: string("What stops them, in a few plain words, such as 'The price only shows after signing up'"),
    said: array({ type: "string" }, "The numbers of everything under WHAT WOULD STOP THEM that means this, such as V01-1. Each number stands in one entry only"),
    same_as: integer(previous?.stops?.groups.length ? "The number of the reason from the last test that this is, or 0" : "0"),
  }), "What is listed under WHAT WOULD STOP THEM, with the same reason in other words as one entry. Never add one nobody gave. Empty when the list is"),
  study: array({ type: "string" }, "Numbers of what only the study caused, such as a button it stopped. Usually empty"),
  found_at: array(object({ visitor: string("Visitor ID"), step: integer("The step whose screen shows what they found instead") }), "One for everyone under WHAT WASN'T AS EXPECTED, when a step shows it"),
});
/** What people said, for the writer. Each stands on one line, so no words of a website or a visitor can pass for a record. */
export function stopsTold(run: Run, previous?: Analysis): string {
  const all = allSaid(run).map((s) => `- ${number(s)}${s.page ? `, on “${line(s.page)}”` : ""}: “${line(s.what)}”`), broke = promisesTold(run), old = previous?.stops?.groups ?? [];
  return `\nWHAT WOULD STOP THEM\n${all.join("\n") || "Nothing"}\n\nWHAT WASN'T AS EXPECTED\n${broke.join("\n") || "Nothing"}\n${old.length ? `\nREASONS IN THE LAST TEST\n${old.map((g, i) => `${i + 1}. ${line(g.what)}`).join("\n")}\n` : ""}`;
}
export type StopsDraft = { wants: Stops["wants"]; reasons: { reason: string; said: string[]; same_as: number }[]; study: string[]; found_at: { visitor: string; step: number }[] };
/** The writer's groups, with only what somebody really said and each thing in one of them. */
export function stopsOf(run: Run, r: StopsDraft, previous?: Analysis): Stops {
  const all = new Map(allSaid(run).map((s) => [number(s), { visitor: s.visitor, n: s.n }])), taken = new Set<string>(), old = previous?.stops?.groups ?? [], used = new Set<number>();
  const real = (numbers: string[]) => numbers.flatMap((x) => { const s = all.get(x.trim()); return s && !taken.has(x.trim()) && taken.add(x.trim()) ? [s] : []; });
  const study = real(r.study), groups = r.reasons.flatMap((g): Stops["groups"] => {
    const what = line(g.reason), said = what ? real(g.said) : [], was = old[g.same_as - 1];
    if (!said.length) return [];
    const again = was && !used.has(g.same_as) && used.add(g.same_as);
    return [{ what, said, ...(again ? { was: was.what } : {}) }];
  });
  const steps = new Map(completed(run).map((v) => [v.id, v.steps.length])), seen = new Set<string>(), foundAt = r.found_at.filter((x) => { const h = steps.get(x.visitor), off = run.visits.find((v) => v.id === x.visitor)?.interview?.kept_promise?.answer; return h !== undefined && x.step >= 0 && x.step < h && (off === "broken" || off === "partly") && !seen.has(x.visitor) && seen.add(x.visitor); });
  return { wants: WANTS.includes(r.wants) ? r.wants : "going further", groups, ...(study.length ? { study } : {}), ...(foundAt.length ? { foundAt: foundAt.map(({ visitor, step }) => ({ visitor, step })) } : {}) };
}

// ---- Counted

/** One reason, whose it is, and a quote or two of theirs with the page each was said of. */
export type Objection = { what: string; people: string[]; quotes: { visitor: string; words: string; page: string }[]; /** What the same reason was called in the test before. */ was?: string };
/** How close somebody was to going on, from what they did and said: pressing the last button comes first, then what they say they would do. */
const NEAR: Record<Intent, number> = { act_now: 3, maybe_later: 2, unlikely: 1, no: 0 };
const nearness = (v: Visit) => (v.steps.some((s) => s.stoppedAt != null) ? 4 : NEAR[v.interview!.intent]);
/**
 * The reasons, those of most people first. Someone who said the same thing twice is one person. Among as many people, the reason of those who were closest to going on comes first.
 * What the writer put nowhere stays, in the person's own words. Whoever the website isn't for isn't counted, and neither is what the study did.
 */
export function objections(run: Run): Objection[] {
  const left = new Map(allSaid(run).map((s) => [number(s), s])), near = new Map(completed(run).map((v) => [v.id, nearness(v)])), take = (x: { visitor: string; n: number }) => { const s = left.get(number(x)); left.delete(number(x)); return s ? [s] : []; };
  const stops = run.analysis?.stops;
  for (const s of stops?.study ?? []) take(s);
  const groups: { what: string; said: Said[]; was?: string }[] = (stops?.groups ?? []).map((g) => ({ what: g.what, said: g.said.flatMap(take), ...(g.was ? { was: g.was } : {}) })), same = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  for (const said of Map.groupBy(left.values(), (s) => same(s.what)).values()) groups.push({ what: said[0]!.what.replace(/[.\s]+$/, ""), said });
  return groups.filter((g) => g.said.length).map((g) => {
    const people = [...new Set(g.said.map((s) => s.visitor))].sort(), closest = [...people].sort((a, b) => near.get(b)! - near.get(a)!);
    const quotes = closest.slice(0, 2).map((id) => { const s = g.said.find((x) => x.visitor === id)!; return { visitor: id, words: s.what, page: s.page }; });
    return { o: { what: g.what, people, quotes, ...(g.was ? { was: g.was } : {}) }, near: people.reduce((t, id) => t + near.get(id)!, 0) / people.length };
  }).sort((a, b) => b.o.people.length - a.o.people.length || b.near - a.near).map((x) => x.o);
}
/** Whom it comes from: everyone who finished, how many of them were asked, whom the website isn't for, and who had nothing against it. */
export function askedWhy(run: Run): { of: number; asked: number; notFor: string[]; clear: string[] } {
  const done = completed(run), all = done.filter(wasAsked), meant = all.filter((v) => v.interview!.for_them !== false);
  return { of: done.length, asked: all.length, notFor: all.filter((v) => !meant.includes(v)).map((v) => v.id), clear: meant.filter((v) => !v.interview!.objections!.length).map((v) => v.id) };
}
