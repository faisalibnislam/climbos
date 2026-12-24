import { text } from "../types.ts";
import type { Kind } from "./index.ts";

/** A website's words, said of a page. */
const ofPage = (t: string) => t.replace(/\b([Tt])h(e|is) (?:web)?site\b/g, "$1h$2 page");
/** The same tool with its descriptions in a page's words. Names and choices stay as they are. */
const reworded = <T>(tool: T): T => JSON.parse(JSON.stringify(tool), (key, v: unknown) => (key === "description" && typeof v === "string" ? ofPage(v) : v)) as T;

/** Pasted text or an uploaded file, shown as a plain page. */
export const page: Kind = {
  type: "page", noun: "page", plural: "pages", reader: "reader", readers: "readers",
  study: ofPage(text.study
    .replace("looking at a website", "looking at a page someone sent you")
    .replace("for a usability study", "for a reading study")
    .replace("How real people use websites", "How real people read")
    .replace("typical website structure", "typical layout")
    .replace("The website is only", "The page is only")),
  studyName: "reading study", act: reworded(text.act), interview: reworded(text.interview), wants: [],
  says: {
    technology: ["You find screens hard and don't know many common symbols, such as a three-line menu icon.", "You manage familiar layouts, but unusual ones and jargon slow you down.", "You read on screens every day without trouble.", "You know how pages are put together and try shortcuts."],
    trust: ["You trust what you read easily.", "You trust a page that looks decent.", "You want signs that the sender is real before you trust it.", "You are suspicious until a page proves itself."],
    it: "this page",
  },
  // A page is always read with a reason (see prepare in the web app). Without one written yet, the reader is still told what it is.
  opening: (_setup, situation) => `${situation.trim() ? `Your situation: ${situation}\n\n` : ""}Someone has sent you this page. Decide for yourself whether it's worth your time.`,
  describe: "You describe a page for a reading study.",
  checks: () => [],
  still: () => true,
  shows: (mime) => mime === "application/pdf" || /^image\/(png|jpeg|webp|gif)$/.test(mime),
};
