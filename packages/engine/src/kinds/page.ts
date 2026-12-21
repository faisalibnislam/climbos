import { text } from "../types.ts";
import type { Kind } from "./index.ts";

/** Pasted text or an uploaded file, shown as a plain page. */
export const page: Kind = {
  type: "page", noun: "page", plural: "pages", reader: "reader", readers: "readers",
  study: text.study
    .replace("looking at a website", "looking at a page someone sent you")
    .replace("for a usability study", "for a reading study")
    .replace("How real people use websites", "How real people read")
    .replace("typical website structure", "typical layout")
    .replace("The website is only", "The page is only"),
  opening: (_setup, situation) => `Your situation: ${situation}\n\nSomeone has sent you this page. Decide for yourself whether it's worth your time.`,
  describe: "You describe a page for a reading study.",
  checks: () => [],
  shows: (mime) => mime === "application/pdf" || /^image\/(png|jpeg|webp|gif)$/.test(mime),
};
