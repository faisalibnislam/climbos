// Fix and test again: the rules for a subject line and preview, shared by the server, which writes and starts them,
// and the dialog, which lets the person edit them first.
import { KINDS, type Finding, type Run } from "@climbos/engine";

/** The longest subject line and preview climbOS writes or tests. */
export const MOST_SUBJECT = 60, MOST_PREVIEW = 140;
/** The smallest spending limit a test may have, in dollars. */
export const MIN_LIMIT = 0.1;

/** Line breaks, tabs and other control characters, which have no place in an inbox line. */
export const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
/** Characters nobody sees: zero-width ones and those that turn text the other way, which can make a line read differently from what it says. */
export const HIDDEN = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
/** One line with single spaces: line breaks, tabs and runs of spaces become one space. */
export const oneLine = (t: string) => t.replace(new RegExp(CONTROL.source, "g"), " ").replace(/\s+/g, " ").trim();
/** Characters as a person counts them: an emoji is one. */
export const charCount = (s: string) => [...s].length;
/** The same words, ignoring case and spaces. */
export const same = (a: string, b: string) => a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();
/** Text with something in it besides spaces, or undefined. */
export const filled = (s: string | undefined) => (s?.trim() ? s : undefined);
/** A spending limit split evenly between tests, in dollars rounded down to the cent, so together they never pass it. */
export const splitLimit = (total: number, tests: number) => Math.floor((total / tests) * 100 + 1e-9) / 100; // the small amount keeps $0.30 for three at $0.10 each

export const NOT_REWRITABLE = "climbOS writes new subject lines only for a finding about the subject line or preview of a finished email test.";
/** A finished newsletter or cold email test, and a finding about its subject line or preview. */
export const rewritable = (run: Pick<Run, "status" | "setup">) => run.status === "finished" && Boolean(run.setup.subject && KINDS[run.setup.subject.type]?.inbox);
export const canRewrite = (run: Pick<Run, "status" | "setup">, f: Pick<Finding, "part">) => rewritable(run) && (f.part === "subject" || f.part === "preview");
