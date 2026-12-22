import { DECK_STEPS, GLANCE_STEPS, readDoc, showsDoc } from "../doc.ts";
import { docChecks } from "../docChecks.ts";
import { text, type Subject, type SubjectType } from "../types.ts";
import { reworded, situated, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

const sender = (subject?: Subject) => (subject && readDoc(subject).sender) || "Someone";
/** What the study drew around the document, and that a file shown without its design isn't to blame for how it looks. */
const around = (what: string, list: string) => (subject: Subject) => `The study made the viewer around the ${what}: the bar, the buttons and the ${list}. Don't report problems with them.${readDoc(subject).drawn ? "" : " The file was shown as words and pictures only. Its fonts, colours, spacing and layout are the study's, not the author's. Report nothing about how it looks."}`;

/** What the three documents share. Someone sent it, and people know from the start what they are looking at. */
const sent = (type: Extract<SubjectType, "deck" | "proposal" | "onePager">, noun: string, doing: string, habits: string, told: string) => {
  const say = wordsFor(noun);
  return {
    type, noun, plural: `${noun}s`, reader: "reader", readers: "readers", study: studyOf(doing, habits, say), studyName: "reading study",
    act: reworded(text.act, say), interview: reworded(text.interview, say), wants: ["work"],
    says: {
      technology: ["You find screens hard and don't know many common symbols, such as a three-line menu icon.", "You manage familiar layouts, but unusual ones and jargon slow you down.", "You read on screens every day without trouble.", "You know how documents are put together and try shortcuts."],
      trust: ["You trust what you read easily.", `You trust a ${noun} that looks decent.`, "You want signs that the sender is real before you trust it.", `You are suspicious until a ${noun} proves itself.`],
      it: `this ${noun}`,
    },
    opening: (setup, situation) => situated(setup.mode, situation, `${sender(setup.subject)} ${told}`),
    // Their checks need the file's words, so the runner adds them.
    checks: (subject) => docChecks(subject),
    shows: (mime) => showsDoc(type, mime),
  } satisfies Partial<Kind>;
};

/** A sales or pitch deck, flipped through slide by slide. */
export const deck: Kind = {
  ...sent("deck", "deck", "going through a deck they were sent, for a reading study", `How real people read a deck they were sent
- They flip. Most slides get a few seconds, and a slide full of text gets skipped.
- They look for what it is, what it costs or asks, and why they should believe it. Often they jump ahead to find it.
- They stop when they have their answer or lose interest. Few reach the last slide.
- They don't read every slide to be polite, and they don't try to help the study.`,
  "sent you this deck. You have a few minutes between other things. Go through it the way you normally would: read what holds you, skip what doesn't, and close it when you have seen enough."),
  describe: "You describe slide decks for a reading study.", scene: "slides", steps: DECK_STEPS, parts: ["opening", "slides", "proof", "price", "ask"],
  reason: "to have been sent this deck",
  made: around("slides", "slide list"),
  caveat: "Simulated readers are good at finding problems. They don’t predict whether a deal closes or money is raised.",
};

/** A proposal or a quote, read page by page by people with a say in the decision. */
export const proposal: Kind = {
  ...sent("proposal", "proposal", "reading a proposal their company was sent, for a reading study", `How real people read a proposal
- They look for the price first, then for what they get for it.
- They read the parts that touch their own job and skim the rest.
- They look for what could go wrong: a vague scope, missing dates, terms that tie them in.
- They rarely decide alone. They think about who else must agree and what those people will ask.
- They don't read every page to be polite, and they don't try to help the study.`,
  "sent your company this proposal, and it is on your desk because your company has to decide on it. Read it the way you would before that decision."),
  describe: "You describe proposals and quotes for a reading study.", scene: "paper", parts: ["summary", "scope", "price", "terms", "ask"],
  reason: "to have a part in what their company decides about this proposal",
  made: around("pages", "contents list"),
  caveat: "Simulated readers are good at finding problems. They don’t predict whether a proposal is accepted.",
};

const skim = sent("onePager", "one-pager", "skimming a short document they were sent, for a reading study", `How real people skim a short document
- They give it half a minute at most.
- They read the headline, the biggest numbers and whatever is in bold, and look at the pictures.
- They remember one or two things, often not the ones the writer wanted.
- They believe a claim more when a name, a number or a customer stands behind it.
- They don't study it to be polite, and they don't try to help the study.`,
"sent you this. You have about half a minute before your next thing. Skim it the way you normally would.");
skim.interview.input_schema.properties.purpose.description = "What they remember it said, in their own words. Only what stuck.";
skim.interview.input_schema.properties.could_do.description = "The claims, names or numbers they remember. Only what they could repeat to a colleague.";
/** A one-pager, a case study or a lead magnet, skimmed for half a minute. What it hopes people remember (`points`) is told only to the report's writer. */
export const onePager: Kind = {
  ...skim,
  describe: "You describe short documents for a reading study.", scene: "paper", steps: GLANCE_STEPS, timeUp: "Your half-minute is up, and you put it away.", parts: ["headline", "body", "proof", "ask"],
  reason: "to have been sent this",
  made: around("pages", "contents list"),
  caveat: "Simulated readers are good at finding problems. They don’t predict downloads, leads or sales.",
};
