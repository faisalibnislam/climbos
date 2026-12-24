// The website's words, said of something else. Used by the kinds that are met in a scene of their own.
import { text, type Media } from "../types.ts";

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
/** Told to the report's writer when a video is under test. */
export const STILLS = "The video was shown as still pictures with its captions, and nobody could play it. Don't report that it didn't play, and say nothing about its motion, its pace or how it sounds.";
/** How much someone uses social apps, by how many they are on. It names none, because the feed or profile they see is on one that isn't named either. */
export const socialHabit = ({ networks: { length: n } }: Media) => (n === 0 ? "You seldom open social apps." : n === 1 ? "You open a social app now and then." : n < 4 ? "You use social apps most days." : "You are on social apps many times a day.");
