import { MIXED, readAsk, readSupport } from "../more.ts";
import { text, type SubjectType } from "../types.ts";
import { askAboutIt } from "./searchAd.ts";
import { reworded, situated, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

/** What the three share: words on a plain page. `from` is who the readers are told wants to learn, where a website's study says its owner. */
const said = (type: Extract<SubjectType, "aiAnswer" | "brandVoice" | "support">, noun: string, from: string, doing: string, habits: string, asks: Partial<Record<keyof Kind["interview"]["input_schema"]["properties"], string>> = {}, say = wordsFor(noun)) => {
  const interview = reworded(text.interview, say);
  for (const [name, description] of Object.entries(asks)) interview.input_schema.properties[name as keyof typeof asks].description = description;
  return {
    type, noun, study: studyOf(doing, habits, (t) => say(t.replace("The site's owner", () => from))), act: reworded(text.act, say), interview,
    scene: "paper", checks: () => [], shows: () => false,
  } satisfies Partial<Kind>;
};
const made = () => "The study made the page around the text. Don't report problems with it.";
/** What the marks in a scrubbed text are. Without this, "Hi [name]," reads like a template nobody filled in. */
const MARKED = "Words in square brackets, such as [name] or [number], stand for personal details the study took out. In the real message the details were there, so";
const atTheEnd = "What the message at the end asks for";
const technology = ["You find screens hard and don't know many common symbols, such as a three-line menu icon.", "You manage familiar layouts, but unusual ones and jargon slow you down.", "You read on screens every day without trouble."];

/** What an AI assistant answers when a buyer asks it for advice. The brand that hopes to be named is told to nobody before the visit is over. */
export const aiAnswer: Kind = {
  ...said("aiAnswer", "AI answer", "The assistant's maker", "reading what an AI assistant answered, for a buying study", `How real people read an AI assistant's answer
- They read the first lines and the names in bold or in a list, and skim the rest.
- They take the first one or two names as the recommendation.
- They rarely check the sources. A claim that sounds off sends some of them to search for themselves.
- They act on a short list: they look up one or two names and forget the others.
- They don't read to the end to be polite, and they don't try to help the study.`),
  place: "assistant", plural: "AI answers", reader: "buyer", readers: "buyers", studyName: "buying study", describe: "You describe what an AI assistant answered for a buying study.",
  // Buyers can read the closing questions from the first screen on, so they ask about “it”, and only `closing` says which name that is.
  interview: askAboutIt(), wants: ["work", "media"], rotates: true, asks: true, steps: 12, hidden: "brand", parts: ["answer"],
  caveat: "This is what one AI assistant answered on one day. Other assistants, and this one on another day, may answer differently. Simulated buyers don’t predict sales.",
  says: {
    technology: [...technology, "You know that AI assistants make mistakes and how to ask them better questions."],
    trust: ["You trust what an AI assistant says easily.", "You trust an answer that sounds sensible.", "You want to see where a claim comes from before you trust it.", "You are suspicious of every answer until you have checked it yourself."],
    it: "this answer",
  },
  // Their question is what they came with, so every reader is told it, a blind one too: an answer without its question means nothing.
  opening: (_setup, situation) => `${situation.trim() ? `You asked an AI assistant this: “${situation.trim()}”` : "You asked an AI assistant for advice."} This is its answer. Read it the way you normally would and decide what you would do next.`,
  closing: (subject) => {
    const { brand } = readAsk(subject);
    return `These questions are about one of the names in that answer${brand ? `: “${brand}”` : ""}. If the answer never mentioned it, say so. “It” in the questions means that name, so answer about it and not about the assistant or the other names. Not being mentioned and not being picked are both normal. If the answer never mentioned it, take the middle of any scale.
- noticed: whether the answer mentioned it at all
- purpose: what it is or does, as far as the answer told them
- clarity: how clear that was
- trust: how much they trust it after reading the answer
- would_return: how likely they are to look at it another time
- intent: whether they would look it up or get in touch: now, maybe later, unlikely or no`;
  },
  arrives: (subject) => `Each of them is about to ask an AI assistant for help choosing ${readAsk(subject).category || "something to buy"}. Write the exact question each would type, in their own words, in one or two sentences. Don't name any company or product.`,
  reason: "to be asking this right now", usual: (subject) => `Which ${(subject && readAsk(subject).category) || "one"} would you recommend for someone like me?`,
  made: () => "The study made the page around the answer. The answer itself was written by an AI assistant, not by the brand, so report what it says and never how it is written.",
};

/** Several pieces of one company's writing, read for a change of voice. Readers aren't told that before the end: the closing questions can be read from the first screen on, so only `closing` asks about it. The company's rules and the words it never uses are told only to the report's writer. */
export const brandVoice: Kind = {
  ...said("brandVoice", "set of pieces", "The company behind them", "reading a few things a company has written, for a reading study", `How real people read a company's writing
- They skim, and stop at what concerns them.
- Long sentences that say little lose them.
- They don't read every line to be thorough, and they don't try to help the study.`,
  { purpose: "What this company does, as this person understood it. Say if they aren't sure", intent: "Whether they would buy from this company or get in touch", could_do: atTheEnd, worst: atTheEnd }, wordsFor("page", "on")),
  place: "page",
  plural: "sets of pieces", reader: "customer", readers: "customers", studyName: "reading study", describe: "You describe pieces of a company's writing for a reading study.", wants: ["media"], parts: ["tone"],
  caveat: "Simulated customers are good at noticing a change of voice. They don’t predict what customers think of the brand.",
  says: {
    technology: [...technology, "You know how companies write online and skip the usual phrases."],
    trust: ["You trust what a company writes easily.", "You trust a page that looks decent.", "You want signs that a company means what it writes before you trust it.", "You are suspicious of what a company writes until it proves itself."],
    it: "this writing",
  },
  opening: (setup, situation) => situated(setup.mode, situation, `These are a few things ${setup.subject?.fields.company?.trim() || "one company"} has written: pages, emails or posts. Read them the way you normally would.`),
  closing: () => `These questions are about everything you read on that page, which all comes from one company. Two of them ask for this:
- could_do: the pieces, by title exactly as written, that sounded as if someone else wrote them. None if they all sounded alike, which is normal
- worst: the one sentence that sounded least like the rest, quoted. Nothing if none did`,
  usual: () => "You came across this company this week and want to know what it is like.",
  made,
  as: (subject) => (subject.fields.order === MIXED.order ? mixed : null),
};
/** The same, with the pieces in another order for each reader. */
const mixed: Kind = { ...brandVoice, as: undefined, rotates: true, made: () => `${made()} The pieces stood in another order for each reader, so name them by their titles and never by a page number.` };

/** A reply from customer support, read by the customer who asked. Who or what wrote it is told only to the report's writer. */
export const support: Kind = {
  ...said("support", "support reply", "Whoever wrote the reply", "reading the reply to a message they sent to customer support, for a support study", `How real people read a support reply
- They look for the answer to their own question first, and skim the rest.
- They read it once, and stop as soon as they think they know what to do.
- They don't praise a reply to be polite, and they don't try to help the study.
- ${MARKED} read them as if they were.`,
  { purpose: "What the reply told them to do, as far as they could tell.", task_outcome: "Whether they think this reply would solve their problem", intent: "Whether they would do what the reply says: now, maybe later, unlikely or no. No when they would write again or give up" }),
  plural: "support replies", reader: "customer", readers: "customers", studyName: "support study", describe: "You describe customer support replies for a support study.", wants: [], rotates: true, steps: 10, parts: ["solution", "tone"],
  caveat: "Simulated customers are good at finding unclear or cold replies. They don’t predict satisfaction scores.",
  says: {
    technology: [...technology, "You know how support teams work and have often tried the obvious fixes already."],
    trust: ["You trust a reply easily.", "You trust a reply that sounds decent.", "You want signs that someone read your message before you trust the answer.", "You are suspicious of every reply until it solves the problem."],
    it: "this reply",
  },
  // What they wrote is their situation. Another one could contradict it, so none is passed on.
  opening: (setup) => `You wrote to ${(setup.subject && readSupport(setup.subject).company) || "a company"}’s support, and this is what you wrote and what came back. Read the reply the way you would if the problem were yours.`,
  usual: () => "You wrote to customer support and are waiting for an answer.",
  made: () => `${made()} ${MARKED} never report the marks or call the reply a template because of them.`,
};
