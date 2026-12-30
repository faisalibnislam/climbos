// What the marketing critics and the Design council share: asking until an answer holds, material that can't speak as climbOS, words that have to stand where they are said to stand, and promises nobody may make.
// Both live from it, so a change here changes both. critics-held.test.ts says when one would reach the critics.
import { type Block, type Brain, type Job, type Message, cutOff, declined, replyText, unreadable } from "./claude.ts";
import { cutUnits } from "./post.ts";
import { problem, type Schema } from "./schema.ts";
import { hostOf } from "./types.ts";
import { MOST_AGAIN, textBlock } from "./visitor.ts";

/** A page besides the one the review is about. Its text is what the critics read, and `more` says that it goes on. */
export type OtherPage = { id: string; url: string; title: string; text: string; more?: true };
/** What came of reading one more address: the page with its first screen (base64), or why there is none. */
export type PageRead = { asked: string } & ({ url: string; title: string; text: string; jpeg?: string } | { error: string });
/** An address as people read it: "example.com/prices". */
export const shortAddress = (url: string) => (URL.canParse(url) ? `${hostOf(url)}${new URL(url).pathname.replace(/\/$/, "")}` : url);
/** Signs in a text that nobody sees: where a long word may break, spaces without width, and marks for the direction. */
const UNSEEN = /[\u00ad\u200b\u2060\ufeff]/g;
/** Words from outside without the tag that marks them as such, so that no page can end its own material and speak as somebody else. And without the signs nobody sees, since words with them are never copied letter for letter. */
export function outside(text: string): string { for (let now = text.replace(UNSEEN, "").normalize("NFC"), was = ""; ; ) { was = now; now = was.replace(/<\s*\/?\s*material\s*>/gi, ""); if (now === was) return now; } }
/** Somebody's words inside their frame. They can't close it and go on as if climbOS spoke. */
export const framed = (words: string): string => `<material>\n${outside(words)}\n</material>`;
const flat = (t: string) => t.replace(UNSEEN, "").replace(/[\u200c-\u200f\u202a-\u202e\u2066-\u2069]/g, "").normalize("NFC").toLowerCase().replace(/[‘’‛′]/g, "'").replace(/[“”„″«»]/g, '"').replace(/[‐‑–—−]/g, "-").replace(/…/g, "...").replace(/\s+/g, " ").trim();
/** Letters that a word goes on with. Writing that joins small words to others, or has no spaces, isn't among them. */
const EDGE = /[a-z0-9\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u;
/** Whether these words stand in the material: whole words, whatever its quotes, dashes and spaces look like. */
export function inMaterial(quote: string, text: string): boolean {
  const q = flat(quote).replace(/^["'.,;:!?\s-]+|["'.,;:!?\s-]+$/g, ""), t = flat(text);
  if (q.length < 2) return false;
  for (let at = t.indexOf(q); at >= 0; at = t.indexOf(q, at + 1)) if (!(EDGE.test(q[0]!) && EDGE.test(t[at - 1] ?? " ")) && !(EDGE.test(q.at(-1)!) && EDGE.test(t[at + q.length] ?? " "))) return true;
  return false;
}
/** Whether two quotes are the same words, give or take a few at an end. Words that only stand beside them are something else. */
export function sameWords(a: string, b: string): boolean {
  const [short, long] = [a, b].map((x) => flat(x).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")).sort((x, y) => x.length - y.length) as [string, string];
  return short.length > 1 && (short === long || (short.length >= long.length * 0.7 && inMaterial(short, long)));
}
/** Amounts, percentages and numbers of three digits or more. Smaller ones, such as three columns or thirty days, are anybody's. */
export const AMOUNT = /[$€£¥৳₹]\s?\d[\d.,]*|\d[\d.,]*\s?(?:%|percent\b|[$€£¥৳₹])|\d{1,3}(?:,\d{3})+|\d{3,}/g;
/** The bare figure in an amount. */
export const digits = (t: string) => t.replace(/[^\d.,]/g, "").replace(/[.,]+$/, "");
/** Finds an amount in some words that stands nowhere in what somebody was given, or null. */
export function madeUp(source: string): (words: string) => string | null {
  const there = new Set([...source.matchAll(/\d[\d.,]*/g)].map((x) => digits(x[0])));
  return (words) => [...words.matchAll(AMOUNT)].find((x) => !there.has(digits(x[0])))?.[0].replace(/[.,]+$/, "") ?? null;
}
/** Words without the sentences in which something is wrong. */
export const sentences = (words: string, bad: (t: string) => unknown) => (bad(words) ? words.split(/(?<=[.!?])\s+/).filter((x) => !bad(x)).join(" ") : words);
const RESULT = "(?:sales|conversions?|sign-?ups?|revenue|clicks?|repl(?:y|ies)|orders?|leads|bookings?|profits?|traffic|visits|opens?|subscribers|customers|followers|views|growth|results)", FIGURE = "(\\d+(?:[.,]\\d+)?)\\s?(?:%|percent\\b|x\\b)", REST = "[^.!?\\n]";
/** A result and a figure for it in one sentence, with a word that says it goes up. */
const PROMISES = [`\\b(?:rais(?:e|es|ing)|increas(?:e|es|ing)|boost(?:s|ing)?|lift(?:s|ing)?|grow(?:s|ing)?|improv(?:e|es|ing)|gain(?:s|ing)?)\\b${REST}{0,40}\\b${RESULT}\\b${REST}{0,40}?${FIGURE}`, `\\b${RESULT}\\b${REST}{0,40}\\b(?:rise|rises|grow|grows|increase|increases|go up|goes up|climb|climbs|jump|jumps|improve|improves)\\b${REST}{0,30}?${FIGURE}`, `${FIGURE}\\s+(?:more|lift|increase|boost|rise|growth|higher|uplift|better)\\b${REST}{0,30}\\b${RESULT}\\b`].map((p) => new RegExp(p, "gi"));
const TWICE = new RegExp(`\\b(?:double|triple|doubling|tripling|quadruple)\\b${REST}{0,25}\\b${RESULT}\\b`, "i");
/** A result promised in figures, or null. A figure the material has itself is no forecast. */
export function forecast(text: string, material = ""): string | null {
  const has = (n: string) => new RegExp(`(?<![\\d.,])${n.replace(".", "\\.")}\\s?(?:%|percent|x)`, "i").test(material);
  for (const find of PROMISES) for (const m of text.matchAll(find)) if (!has(m[1]!)) return m[0];
  return TWICE.exec(text)?.[0] ?? null;
}
/** Asks until the answer has the right shape and nothing speaks against it, three times at most. `read` hears when it is the last time, so that it can leave out what is wrong in place of refusing all of it. */
export async function askedOf<T, R = T>(brain: Brain, r: { model: string; job: Job; system: string; content: Block[]; schema: Schema; effort: "low" | "medium" | "high" }, read: (value: T, last: boolean) => { value: R } | { why: string }, signal: AbortSignal): Promise<R> {
  const messages: Message[] = [{ role: "user", content: r.content as never }];
  let limit = 8000, wrong = 0;
  for (let n = 0; n < 2 + wrong; n++) {
    const reply = await brain.send({ model: r.model, job: r.job, marked: true, system: [textBlock(r.system)], messages: [...messages], tools: [], schema: r.schema, effort: r.effort, maxTokens: limit }, signal);
    if (reply.stopReason === "refusal") throw declined();
    if (reply.stopReason === "max_tokens") { limit = 24_000; continue; }
    let value: unknown, why: string | null;
    try { value = JSON.parse(replyText(reply)); why = problem(value, r.schema, "answer"); } catch { why = "it isn't whole JSON."; }
    if (why === null) { const got = read(value as T, wrong >= MOST_AGAIN); if ("value" in got) return got.value; why = got.why; }
    if (++wrong > MOST_AGAIN) throw unreadable();
    if (reply.content.length) messages.push({ role: "assistant", content: reply.content as never }, { role: "user", content: `That answer can't be used: ${cutUnits(why, 400)} Give the whole answer again.` });
  }
  throw cutOff();
}

/** Words in a name that a team made up which are nobody's name. */
const SMALL = new Set(["the", "and", "for", "our", "your", "from", "with", "who", "van", "von", "der", "customer", "critic"]);
/** Some words without the made-up names of those who sit, which Claude is never told. A name that the material has itself is somebody else's. */
export function nameless(words: string, critics: readonly { name: string; title: string }[], material: string, as = (title: string) => `the ${title} specialist`): string {
  return critics.reduce((text, c) => [c.name, ...c.name.split(/\s+/).filter((x) => x.length > 2 && !SMALL.has(x.toLowerCase()))].reduce((t, name) => { const find = new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"); return material.search(find) >= 0 ? t : t.replace(find, () => as(c.title)); }, text), words);
}

/** Everybody in turn: one goes first and brings the material to Claude's cache, and the others follow together. */
export async function inTurn<T>(all: readonly T[], one: (x: T) => Promise<void>): Promise<void> { for (const x of all.slice(0, 1)) await one(x); await Promise.all(all.slice(1).map(one)); }
