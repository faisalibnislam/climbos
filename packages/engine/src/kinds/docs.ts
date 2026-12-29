import { DECK_STEPS, GLANCE_STEPS, readDoc, showsDoc } from "../doc.ts";
import { docChecks } from "../docChecks.ts";
import { text, type Subject, type SubjectType } from "../types.ts";
import { reworded, situated, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

const sender = (subject?: Subject) => (subject && readDoc(subject).sender) || "Someone";
/** What the study drew around the document, and that a file shown without its design isn't to blame for how it looks. */
export const around = (what: string, list: string) => (subject: Subject) => `The study made the viewer around the ${what}: the bar, the buttons and the ${list}. Don't report problems with them.${readDoc(subject).drawn ? " On a phone or a zoomed-in screen it was drawn small. Don't report small text that only readers on those met, unless the check of the smallest text flags it too." : " The file was shown as words and pictures only. Its fonts, colours, spacing and layout are the study's, not the author's. Report nothing about how it looks."}`;

/** Said to someone who sees a file as it was drawn: the viewer shows a “Larger” link where that makes its words small. Without a subject it is said too, so the kind's mark covers it. */
export const zoom = (subject?: Subject) => (!subject || readDoc(subject).drawn ? " You can’t pinch to zoom here. On a small screen, “Larger” opens a page bigger." : "");

export const DOC_SAYS = (noun: string) => ({
  technology: ["You find screens hard and don't know many common symbols, such as a three-line menu icon.", "You manage familiar layouts, but unusual ones and jargon slow you down.", "You read on screens every day without trouble.", "You know how documents are put together and try shortcuts."],
  trust: ["You trust what you read easily.", `You trust a ${noun} that looks decent.`, "You want signs that the sender is real before you trust it.", `You are suspicious until a ${noun} proves itself.`],
  it: `this ${noun}`,
});
/** What the three documents share. Someone sent it, and people know from the start what they are looking at. */
const sent = (type: Extract<SubjectType, "deck" | "proposal" | "onePager">, noun: string, doing: string, habits: string, told: string) => {
  const say = wordsFor(noun), interview = reworded(text.interview, say);
  interview.input_schema.properties.could_do.description = "Things it offers that this person noticed, in their own words. Only what they saw";
  return {
    type, noun, plural: `${noun}s`, reader: "reader", readers: "readers", study: studyOf(doing, habits, say), studyName: "reading study",
    act: reworded(text.act, say), interview, wants: ["work"],
    says: DOC_SAYS(noun),
    opening: (setup, situation) => situated(setup.mode, situation, `${sender(setup.subject)} ${told}${zoom(setup.subject)}`),
    // Their checks need the file's words, so the runner adds them.
    checks: (subject) => docChecks(subject),
    shows: (mime) => showsDoc(type, mime),
    still: () => true,
  } satisfies Partial<Kind>;
};

/** Turning a slide or a page takes little of someone's patience: at a website's price, the middle person would have had enough around the 14th and nobody could reach a 20th. */
export const PACE = 0.35;

/** A sales or pitch deck, flipped through slide by slide. */
export const deck: Kind = {
  ...sent("deck", "deck", "going through a deck they were sent, for a reading study", `How real people read a deck they were sent
- They flip. Most slides get a few seconds, and they skip what doesn't concern them.
- They look for what matters to them, and often jump ahead to find it.
- They stop when they have their answer or lose interest. Few reach the last slide.
- They don't read every slide to be polite, and they don't try to help the study.`,
  "sent you this deck. You have a few minutes between other things. Go through it the way you normally would: read what holds you, skip what doesn't, and close it when you have seen enough."),
  describe: "You describe slide decks for a reading study.", scene: "slides", steps: DECK_STEPS, pace: PACE, parts: ["opening", "slides", "proof", "price", "ask"],
  reason: "to have been sent this deck",
  made: around("slides", "slide list"),
  caveat: "Simulated readers are good at finding problems. They don’t predict whether a deal closes or money is raised.",
};

/** What a proposal costs is the company's money, so nobody weighs it as if they paid for it themselves. */
const COMPANY_MONEY = ["It is your company's money, and you leave the price to others at your company.", "It is your company's money. You check that the total looks reasonable for your company.", "It is your company's money. You look for the total early and ask what your company gets for it.", "You guard your company's money. Every line of a price needs a reason."];
/** A proposal or a quote, read page by page by people with a say in the decision. */
export const proposal: Kind = {
  ...sent("proposal", "proposal", "reading a proposal their company was sent, for a reading study", `How real people read a proposal
- They go to the part that matters most to them first, and seldom read from front to back.
- They read the parts that touch their own job and skim the rest. Many stop before the last page.
- They rarely decide alone. They think about who else must agree and what those people will ask.
- They don't read every page to be polite, and they don't try to help the study.`,
  "sent your company this proposal. Your company is the client: whatever name the proposal gives its client, and wherever it says “you”, it means the company you work for. It is on your desk because your company has to decide on it. Read it the way you would before that decision."),
  says: { ...DOC_SAYS("proposal"), price: COMPANY_MONEY },
  describe: "You describe proposals and quotes for a reading study.", scene: "paper", steps: DECK_STEPS, pace: PACE, parts: ["summary", "scope", "price", "terms", "ask"],
  reason: "to have a part in what their company decides about this proposal",
  made: around("pages", "contents list"),
  caveat: "Simulated readers are good at finding problems. They don’t predict whether a proposal is accepted.",
};

/** Said only now: someone who knows they will be asked what they remember reads differently. */
const FROM_MEMORY = `The document is put away, so answer from memory and not by looking through the pictures again. Forgetting most of it is normal.
- purpose: what they remember it said, in their own words. Only what stuck
- could_do: the claims, names or numbers they remember. Only what they could repeat to a colleague. Leave it empty when nothing stuck`;
/** What a skimmed one-pager and a longer short document share. */
const short = {
  describe: "You describe short documents for a reading study.", scene: "paper", parts: ["headline", "body", "proof", "ask"], reason: "to have been sent this", recalls: true, closing: () => FROM_MEMORY, made: around("pages", "contents list"),
  caveat: "Simulated readers are good at finding problems. They don’t predict downloads, leads or sales.",
} satisfies Partial<Kind>;
/** A case study or a lead magnet: read for as long as it holds someone, and then asked what stuck. */
const unhurried: Kind = {
  ...sent("onePager", "one-pager", "reading a case study or a guide they were sent, for a reading study", `How real people read a case study or a guide
- They look at the headline, the headings and the pictures first, then read the parts that concern them.
- They skim the rest and skip what they don't need. Many stop before the end.
- They don't study it to be polite, and they don't try to help the study.`,
  "sent you this, and you have a few minutes for it. Go through it the way you normally would: read what holds you, skip what doesn't, and close it when you have seen enough."),
  ...short, steps: DECK_STEPS, pace: PACE,
};
/** A one-pager, skimmed for half a minute, and in the same form a case study or a lead magnet, which isn't. What it hopes people remember (`points`) is told only to the report's writer. */
export const onePager: Kind = {
  ...sent("onePager", "one-pager", "skimming a short document they were sent, for a reading study", `How real people skim a short document
- They give it half a minute at most.
- They read the headline, the biggest numbers and whatever is in bold, and look at the pictures.
- They believe a claim more when a name, a number or a customer stands behind it.
- They don't study it to be polite, and they don't try to help the study.`,
  "sent you this. You have about half a minute before your next thing. Skim it the way you normally would."),
  ...short, steps: GLANCE_STEPS, timeUp: "Your half-minute is up, and you put it away.",
  as: (subject) => (subject.fields.clock === "none" ? unhurried : null),
};
