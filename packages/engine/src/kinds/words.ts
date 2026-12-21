// The website's words, said of something else. Used by the kinds that are met in a scene of their own.
import { text } from "../types.ts";

/** Says a website's words of `thing`: "the site" becomes "the feed", and what is on a website is in a feed. */
export const wordsFor = (thing: string, where: "in" | "on" = "in") => (t: string) => t.replace(/\bon (the|this) (?:web)?site\b/g, `${where} $1 ${thing}`).replace(/\b(?:web)?site(s?)\b/g, `${thing}$1`);
/** The same tool with its descriptions reworded. Names and choices stay as they are. */
export const reworded = <T>(tool: T, say: (t: string) => string): T => JSON.parse(JSON.stringify(tool), (key, v: unknown) => (key === "description" && typeof v === "string" ? say(v) : v)) as T;
/** The study brief with what people are doing, the kind of study and how people really do it. The tests see that both replacements still find their words. */
export const studyOf = (doing: string, habits: string, say: (t: string) => string) => say(text.study
  .replace("looking at a website, for a usability study", () => doing)
  .replace(/How real people use websites\n[\s\S]*?\n\n(?=Being honest)/, () => `${habits}\n\n`));
/** Someone's reason to be here, before `told`. A blind person isn't given one. */
export const situated = (mode: string, situation: string, told: string) => `${mode !== "blind" && situation.trim() ? `Your situation: ${situation}\n\n` : ""}${told}`;
