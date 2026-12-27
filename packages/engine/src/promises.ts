// Promise against reality: what somebody read into a website's first screen, and into an ad before it, and whether the website was that.
// They say the first with their first action and the second once the visit is over. Nothing of it counts toward the grade.
import { cutText } from "./post.ts";
import { completed, text, type Interview, type KeptPromise, type Run, type Visit } from "./types.ts";

const WORDS = text.site, MOST = 300;
const line = (s: string) => cutText(s.replace(/\s+/g, " ").trim(), MOST);

// ---- What a visitor is asked

/** The act tool with room for what they expect. It isn't required, so later actions leave it out and the tools stay the same all through a visit: Claude keeps a conversation in its cache only as long as they do. */
export const expecting = (act: typeof text.act): typeof text.act => ({ ...act, input_schema: { ...act.input_schema, properties: { ...act.input_schema.properties, expects: { type: "string", description: WORDS.expects } } as typeof act.input_schema.properties } });
/** Asked with the first screen. */
export const firstAsk = WORDS.first;
/** What they said they expect, tidied. Undefined when they said nothing. */
export const expected = (said: string | undefined) => line(said ?? "") || undefined;
/** Asked once the visit is over, with their own words from the start: by then they stand far up in the conversation. */
export const promiseAsked = (said: string | undefined) => (said ? WORDS.closing.kept_promise.replace("{expected}", () => said) : WORDS.closing.none_expected);
export const promiseTidied = (k: KeptPromise): KeptPromise => ({ answer: k.answer, different: line(k.different), page: line(k.page) });

// ---- What came of it

/** One person's expectation and what became of it. `first` and `broke` are the steps whose screens show both. `broke` is null when nobody can say which one it was. */
export type Promised = { visitor: string; expected: string; found: string; page: string; how: KeptPromise["answer"]; kept: boolean; first: number; broke: number | null };
const ORDER: KeptPromise["answer"][] = ["broken", "partly", "kept", "never_checked"];
const asked = (v: Visit): { said: string; kept: NonNullable<Interview["kept_promise"]> } | null => { const said = v.steps[0]?.act.expects, kept = v.interview?.kept_promise; return said && kept ? { said, kept } : null; };
const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The last screen of the page they named, when its title or address says that name. */
function screenOf(v: Visit, page: string): number | null {
  const name = plain(page);
  if (name.length < 3) return null;
  const at = v.steps.findLastIndex((s) => { let path = ""; try { path = decodeURI(new URL(s.url).pathname); } catch { /* the title may still say it */ } return ` ${plain(s.pageTitle)} `.includes(` ${name} `) || plain(path) === name; });
  return at < 0 ? null : at;
}
/** Everyone who said what they expected and whether it was so: the broken ones first, then those kept in part. Older visits were never asked and aren't here. */
export function promises(run: Run): Promised[] {
  const told = new Map(run.analysis?.stops?.foundAt?.map((x) => [x.visitor, x.step]));
  return completed(run).flatMap((v): Promised[] => {
    const a = asked(v);
    if (!a) return [];
    const { answer: how, different, page } = a.kept, off = how === "broken" || how === "partly", step = told.get(v.id);
    return [{ visitor: v.id, expected: a.said, found: off ? different : "", page: off ? page : "", how, kept: how === "kept", first: 0, broke: !off ? null : step !== undefined && step < v.steps.length ? step : screenOf(v, page) }];
  }).sort((a, b) => ORDER.indexOf(a.how) - ORDER.indexOf(b.how));
}
/** The ones that didn't come out as expected, a line each, for the report's writer. */
export const promisesTold = (run: Run): string[] => promises(run).filter((p) => p.how === "broken" || p.how === "partly").map((p) => `- ${p.visitor} expected “${line(p.expected)}”. ${p.how === "broken" ? "Not so" : "Only partly so"}${p.page ? `, on “${line(p.page)}”` : ""}${p.found ? `: “${line(p.found)}”` : ""}`);
