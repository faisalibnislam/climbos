// What the kinds met part by part have in common: how people's habits are told where there is nothing to press, why people stop, and one tool with the words of each form.
import { cutWords, unseen } from "../post.ts";
import { object, string, type Schema } from "../schema.ts";
import { text, type Subject } from "../types.ts";
import type { Kind } from "./index.ts";
import { reworded } from "./words.ts";

/** Somebody's title or cover line on one line of ours, short, and unable to close the quotes around it. It ends the sentence it stands in. */
export const quoted = (t: string | undefined, most = 120) => { const s = unseen((t ?? "").replace(/[“”"„«»]/g, "")).trim(); const q = cutWords(s, most); return q ? `“${q}”${/[.!?…。！？]$/.test(q) ? "" : "."}` : ""; };

// ---- Habits, in words that fit someone who reads, watches or listens

export const CURIOSITY = ["You go for what you already know you like.", "You look around a little.", "You give things that sound interesting a go.", "You like to get to the bottom of everything."], RISK = ["You avoid anything you're unsure about.", "You are careful with what you don't know.", "You'll try things.", "You start first and think later."];
export const APPS = ["You find apps hard, and others put things on for you.", "You use the few apps you know.", "You find something to put on without trouble.", "You know how apps pick what they suggest to you."];
export const SOLD = ["Price hardly matters to you.", "You notice price.", "When something is being sold to you, you want to know early what it costs.", "Whatever is being sold to you needs a very good reason."];
export const watches = { technology: APPS, curiosity: CURIOSITY, risk: RISK, attention: ["You are easily distracted and forget what was said a minute ago.", "Your attention drifts after a few minutes.", "You stay focused for a while.", "You stay focused and remember details."], reading: ["You catch the gist and miss the details.", "You half listen until something holds you.", "You follow most of what is said.", "You follow closely and notice small things."] };

/** The reasons to stop that mean the same everywhere, around the ones each form words itself. */
export const stops = (own: string) => `Why they stop, or not_leaving when they go on. Only someone who got what they came for picks satisfied. ${own} frustrated: something in it annoyed them. ran_out_of_patience: they had given it long enough`;
export const more = (what: string, most: string) => `How much they want ${what}. 1 is not at all, 3 is they'd go on if nothing better came along, 5 is ${most}. When it ends here, how much they'd want more of it`;
export const NOTHING = "or 'Nothing stood out'";
/** Said of the closing question about a task by every kind without one. */
export const NO_TASK = "Always not_applicable, because nobody had a task";

export const fill = (t: string, words: Record<string, string>) => t.replace(/\{(\w+)\}/g, (all, name: string) => words[name] ?? all);
/** The same tool with other descriptions, by field, and one for the tool itself. */
export function asking<T>(tool: T, descriptions: Record<string, string>, own?: string): T {
  const out = reworded(tool, (t) => t) as unknown as { description: string; input_schema: { properties: Record<string, { description: string }> } };
  for (const [name, description] of Object.entries(descriptions)) out.input_schema.properties[name]!.description = description;
  if (own) out.description = own;
  return out as T;
}

/** A word with its article. */
export const a = (w: string) => `${/^[aeio]/i.test(w) ? "an" : "a"} ${w}`;
/** What is known of a work before its first part, each only when somebody gave it: what to say before it, its words, and the most letters it may have. */
export const known = (...all: [before: string, given: string | undefined, most?: number][]) => all.map(([before, given, most]) => { const q = quoted(given, most); return q && ` ${before} ${q}`; }).join("");
/** A type with its forms, by the name in `fields.form`. The first is the type itself, and `as` swaps in another when the subject names one. */
export function forms(all: [form: string, kind: Kind][]): Kind {
  const [first, ...others] = all, by = new Map<string | undefined, Kind>(others);
  return { ...first![1], as: (subject: Subject) => by.get(subject.fields.form) ?? null };
}

/** One of a kind's own questions: what somebody mutters, how they feel, and what this question asks. Nobody can leave at it. `mood` says what the feeling is about. */
export const question = (asked: string, mood: string, own: Record<string, Schema> = {}, comment = "What goes through their head, in plain words, one or two short sentences") => ({ name: "act", description: `${asked} Every answer is this person speaking, so they say “I” and never “he” or “she” of themselves.`, strict: true, input_schema: object({ comment: string(comment), mood: { ...(text.act.input_schema.properties.mood as unknown as Schema), description: mood }, ...own }) }) as unknown as typeof text.act;
/** What the kinds with questions of their own say about honesty, after what is theirs. `voice` is whom people sound like, `unlike` whom not. */
export const honest = (first: string, voice: string, unlike: string, more: string[] = []) => `Being honest
- ${first}
- Never make up a fault. When something works for them, say that just as plainly.
- When something simply isn't for this person, that is their taste and no fault of it. Say it as taste.
${more.map((m) => `- ${m}\n`).join("")}- comment is what they'd mutter, in plain words, in one or two short sentences, in English. They talk like ${voice}, not like ${unlike}.
- Let the behaviour described below decide what happens. Don't let the person's country, job or age stand in for it.`;
