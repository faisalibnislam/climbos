// Fix and test again: the rules for a subject line and preview, shared by the server, which writes and starts them,
// and the dialog, which lets the person edit them first.
import { kindOf, type Finding, type Run } from "@climbos/engine";

/** The longest subject line and preview climbOS writes or tests. */
export const MOST_SUBJECT = 60, MOST_PREVIEW = 140;
/** The smallest limit a test may have, in hundreds of credits: 10 credits. */
export const MIN_LIMIT = 0.1;

/** Line breaks, tabs and other control characters, which have no place in an inbox line. */
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/**
 * Characters nobody sees that can make a line read differently from what it says: a zero-width space, direction marks, overrides and isolates,
 * and a byte order mark. The joiner and non-joiner stay: emoji such as 👩‍💻 and words in Persian and other scripts need them.
 */
export const HIDDEN = /[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
/** Said when the address an email is sent from isn't one, with the field named as its form names it. */
export const addressWhy = (type: string) => `Type the ${type === "pressRelease" ? "Sent from" : "From"} address as name@example.com.`;
/** One line with single spaces: line breaks, tabs and runs of spaces become one space. */
export const oneLine = (t: string) => t.replace(new RegExp(CONTROL.source, "g"), " ").replace(/\s+/g, " ").trim();
const letters = new Intl.Segmenter("en", { granularity: "grapheme" });
/** Characters as a person counts them: an emoji is one, even one made of several such as 👩‍💻. The server and the dialog count the same way. */
export const charCount = (s: string) => { let n = 0; for (const _ of letters.segment(s)) n++; return n; };
/** The same words, ignoring case and spaces. */
export const same = (a: string, b: string) => a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();
/** Text with something in it besides spaces, or undefined. */
export const filled = (s: string | undefined) => (s?.trim() ? s : undefined);
/** A limit split evenly between tests, in whole credits rounded down, so together they never pass it. */
export const splitLimit = (total: number, tests: number) => Math.floor((total / tests) * 100 + 1e-9) / 100; // the small amount keeps 30 credits for three at 10 each
/**
 * Each side's spending limit for "Fix and test again", in whole credits rounded up: its share of the test's limit, or what one side
 * is expected to cost and a quarter more when that is more, so no side pauses half way. `cost` is one side's expected cost, where 1 is 100 credits.
 */
export const sideLimit = (total: number, sides: number, cost: number) => Math.ceil(Math.max(splitLimit(total, sides), cost * 1.25) * 100 - 1e-9) / 100;

export const NOT_REWRITABLE = "climbOS writes new subject lines only for a finding about the subject line or preview of a finished email test.";
/** A finished newsletter or cold email test, and a finding about its subject line or preview. */
export const rewritable = (run: Pick<Run, "status" | "setup">) => run.status === "finished" && Boolean(run.setup.subject && /* A message on a phone and a card have none. */ kindOf(run.setup).inbox) && /* A sequence has a subject line in each email. */ run.setup.subject!.type !== "sequence";
export const canRewrite = (run: Pick<Run, "status" | "setup">, f: Pick<Finding, "part">) => rewritable(run) && (f.part === "subject" || f.part === "preview");
