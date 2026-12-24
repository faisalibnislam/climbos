import { isPicture } from "../post.ts";
import { opening } from "../prompts.ts";
import { socialChecks } from "../socialChecks.ts";
import { text, type Setup } from "../types.ts";
import { reworded, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

const ofPrototype = wordsFor("prototype");
/** A website's opening in a prototype's words. The task and the situation are put in afterwards, so what a person typed is never reworded. */
function opened(setup: Setup, situation: string): string {
  const TASK = "\u0001", WHY = "\u0002", said = ofPrototype(opening({ ...setup, task: TASK }, WHY));
  return (situation.trim() ? said : said.replace(`Your situation: ${WHY}\n\n`, "")).replace(WHY, () => situation).replace(TASK, () => setup.task);
}

/** A design clicked through before it is built: uploaded screens, or a public share link. */
export const prototype: Kind = {
  type: "prototype", noun: "prototype", plural: "prototypes", reader: "visitor", readers: "visitors",
  study: studyOf("trying an early design, for a usability study", `How real people use an early design
- They use it like the real product and get confused when something doesn't respond.
- They click what looks clickable. When nothing happens they try once more, then something else.
- They judge it by whether they can tell what to do next.`, ofPrototype),
  studyName: "usability study", act: reworded(text.act, ofPrototype), interview: reworded(text.interview, ofPrototype), wants: [], scene: "screens",
  live: (subject) => Boolean(subject.link) && subject.files.length === 0,
  caveat: "Simulated visitors are good at finding problems in a design. They don’t predict how the finished product will do.",
  says: {
    technology: ["You find apps and screens hard and don't know many common symbols, such as a three-line menu icon.", "You manage familiar screens, but unusual layouts and jargon slow you down.", "You use apps and online services every day without trouble.", "You know how apps are built and try shortcuts and hidden menus."],
    trust: ["You trust what is on a screen easily.", "You trust a product that looks decent.", "You want signs that a company is real before you trust it.", "You are suspicious until a product proves itself."],
    it: "this prototype",
  },
  opening: (setup, situation) => `${opened(setup, situation)}\n\nThis is an early design, not the finished product. Some things don't respond yet. Click where you would expect to.${setup.subject && prototype.live!(setup.subject) ? " A design tool shows it. The tool's own bar, buttons and messages, such as its name, zoom, comments, sharing or signing in, aren't part of the design, so leave them alone. A button that would sign you in, pay or send something is stopped by the study, on the design's own screens too. That isn't a fault in the design." : ""}`,
  reason: "to want something like this and try an early design of it",
  describe: "You describe design prototypes for a usability study.",
  made: (subject) => prototype.live!(subject) ? "Parts of an early design aren't connected yet, so a press on one does nothing. When that happens, say that people expected this to work, and name what they pressed and what they expected. It is a wish and no fault: never call it broken or a dead button, and rate it low unless it stopped them from seeing the rest."
    : "Every click on a screen opened the next one, wherever it landed, so never say that anyone found the right button or finished the task.",
  checks: (subject) => socialChecks(subject),
  shows: (mime) => mime === "application/pdf" || isPicture(mime),
};
