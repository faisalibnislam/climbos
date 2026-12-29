import { DAY_STEPS, momentLine, readSeries, SERIES_STEPS } from "../more.ts";
import { seriesNext } from "../moreActs.ts";
import { text, type Subject, type SubjectType } from "../types.ts";
import type { Want } from "../prompts.ts";
import type { Kind } from "./index.ts";

/** A website's words, said of an email. Names, choices and everything else stay as they are. */
const ofEmail = (t: string) => t
  .replace(/\b(on|in) (the|this) (?:web)?site\b/g, "in $2 email")
  .replace(/\b([Aa]) (?:web)?site\b/g, "$1n email")
  .replace(/\b(?:web)?sites\b/g, "emails")
  .replace(/\b(?:web)?site\b/g, "email");
/** The same tool with its descriptions in an email's words. Names and choices stay as they are. */
const reworded = <T>(tool: T): T => JSON.parse(JSON.stringify(tool), (key, v: unknown) => (key === "description" && typeof v === "string" ? ofEmail(v) : v)) as T;

const habits = `How real people go through email
- They scan the sender and the subject line, and sometimes the first words after it. Most emails are never opened.
- Opening an email isn't reading it. They glance at the top and decide fast.
- They delete, skip or report spam without much thought when an email isn't for them.
- They reply only when they really would. Replying, clicking and doing nothing are all normal results.
- They don't open every email for completeness, and they don't try to help the study.

`;
/** The study brief, with an inbox in place of a website. The tests see that both replacements still find their words. */
const study = ofEmail(text.study
  .replace("looking at a website, for a usability study", "going through their email, for an inbox study")
  .replace("The site's owner", "The site's sender")
  .replace(/How real people use websites\n[\s\S]*?\n\n(?=Being honest)/, habits));

/** The closing questions, two of them asked the way they make sense of an email. */
export const interview = () => {
  const tool = reworded(text.interview), asks = tool.input_schema.properties;
  asks.would_return.description = "How likely they are to open this sender's next email. 1 is never, 3 is maybe, 5 is certainly";
  asks.intent.description = "Whether they would do what the email asks, such as reply, click or buy";
  return tool;
};

// A .txt is read as pasted text; pictures only ever come from the email's own remote images.
const shows = (mime: string) => mime === "message/rfc822" || mime === "text/html" || mime === "text/plain" || /^image\/(png|jpeg|gif|webp)$/.test(mime);

/** An email, found in an inbox among other mail. Newsletters and cold emails differ only in the inbox and what readers are told about themselves, and a press release also in who reads it. */
export const email = (type: Extract<SubjectType, "newsletter" | "coldEmail" | "pressRelease" | "sequence" | "productEmail" | "application" | "message" | "invitation">, noun: string, plural: string, inbox: NonNullable<Kind["inbox"]>, wants: Want[], told: string | ((subject?: Subject) => string)): Kind => ({
  type, noun, plural, reader: "reader", readers: "readers",
  study, studyName: "inbox study", act: reworded(text.act), interview: interview(), wants, inbox, dark: true,
  parts: ["subject", "preview", "sender", "body"],
  caveat: "Simulated readers are good at finding problems. They don’t predict open, click or reply rates.",
  says: {
    technology: ["You find email hard and don't know many common symbols, such as a three-line menu icon.", "You manage your email, but unusual layouts and jargon slow you down.", "You use email every day without trouble.", "You know how email works and check where links really go."],
    trust: ["You trust emails easily.", "You trust an email that looks decent.", "You want signs that the sender is real before you trust an email.", "You are suspicious of every email until it proves itself."],
    it: "this email",
  },
  // An email is never tested with a task (see prepare in the web app). A blind reader isn't told why they are here.
  opening: (setup, situation) => `${setup.mode !== "blind" && situation.trim() ? `Your situation: ${situation}\n\n` : ""}${typeof told === "string" ? told : told(setup.subject)}`,
  describe: `You describe ${plural} for an inbox study.`,
  // Their checks need the file and DNS, so the runner adds them.
  checks: () => [],
  shows,
});

/** A day, and no hint of the email: a reason to open it would decide what the test is there to find out. */
export const DAY = "Give each a moment of an ordinary day in which they open their email. Don't mention any email, sender, company or product.";
export const PERSONAL = "This is your email inbox as you find it today. Go through it the way you normally would: open what you'd open and skip the rest.";
const WORK = "This is your work inbox as you find it today. Some senders you know and some you don't. Go through it the way you normally would.";

const from = ({ fields }: Subject) => fields.fromName?.trim() || fields.fromAddress?.trim() || "";
/** Which email the closing questions are about, by what everyone could see in the list. */
export const aboutOne = (subject: Subject, sender = from(subject)) => `These questions are about one email in that inbox${subject.title.trim() ? `: “${subject.title.trim()}”` : ""}${sender ? ` from ${sender}` : ""}. “The email” in the questions means that one, so answer about it and not about the inbox or the other emails. Not opening it is normal. If they didn't open it, say so in purpose, answer from what they saw of it in the list, and take the middle of any scale they saw too little to judge.`;
export const made = () => "The study made the inbox and the other emails. Don't report problems with them. The study's inbox also leaves out background pictures and keeps only the color behind them, and shows “Image not shown” in place of a picture it couldn't load. In a real inbox both would usually be there, so never report either as a fault of the email.";

/** An email whose readers aren't told which one is tested before the closing questions. */
const found = (kind: Kind, known: string, reason: string): Kind => ({ ...kind, place: "inbox", closing: (subject) => aboutOne(subject), arrives: () => DAY, reason, usual: () => "You have a few minutes for your email.", made: () => `${made()} ${known}` });
export const newsletter = found(email("newsletter", "newsletter", "newsletters", "personal", ["media"], `${PERSONAL} You signed up for some of these newsletters at some point, and others found their way to you.`), "Readers were told that they signed up for some of the newsletters in the inbox, and not for which.", "to be going through their email right now");
export const coldEmail = found(email("coldEmail", "email", "emails", "work", ["work", "media"], WORK), "Nobody had dealt with the sender before, as with any cold email. Not knowing them is expected, so report it only when the email itself doesn't say who they are.", "to be going through their work inbox right now");

const asked = interview();
asked.input_schema.properties.intent.description = "Whether they would cover it, ask for more or pass it to a colleague";
/** A press release, found by a journalist in their inbox among other pitches. */
export const pressRelease: Kind = {
  ...email("pressRelease", "press release", "press releases", "press", ["work", "media"], "This is your work inbox as you find it today. Much of it is news that people hope you will cover. Go through it the way you normally would."),
  reader: "journalist", readers: "journalists", interview: asked, place: "inbox",
  closing: (subject) => `${aboutOne(subject)}
- purpose: what the news was, as far as they could tell
- clarity: how clear that was
- trust: how much they trust its sender
- would_return: how likely they are to open the next email from this sender
- intent: whether they would cover it, ask for more or pass it to a colleague`,
  arrives: () => "Give each a beat and a working day. Don't mention a release, an email, a sender, a company or a story.",
  reason: "to be going through their work inbox right now",
  caveat: "Simulated journalists are good at finding problems. They don’t predict coverage.",
  made,
};

// Closing one email isn't the end of a day. Closing the inbox is.
const daily = reworded(text.act), does = daily.input_schema.properties.action;
does.description = does.description.replace("leave: close the email", "leave: close the inbox");
/** Emails sent over several days, met one day after the other. Whether the inbox is a personal or a work one is the subject's to say. */
export const sequence: Kind = {
  ...email("sequence", "email sequence", "email sequences", "personal", ["work", "media"], (subject) => (subject && readSeries(subject).inbox === "work" ? WORK : PERSONAL)),
  act: daily,
  place: "inbox", steps: SERIES_STEPS, daySteps: DAY_STEPS, next: (setup, visit) => seriesNext(setup, visit), parts: ["subject", "body", "ask", "sequence"],
  closing: (subject) => `These questions are about the emails that came from ${from(subject) || subject.fields.brand?.trim() || "the same sender"} over those days. “The email” in the questions means all of them together, so answer about them and not about the inbox or the other emails. Not opening them is normal. If they opened none, say so in purpose, answer from what they saw in the list, and take the middle of any scale they saw too little to judge.`,
  usual: () => "You have a few minutes for your email.",
  made,
  caveat: "Simulated readers are good at finding problems. They don’t predict open rates, replies or sales, and a few minutes stand in for days.",
};

/** An email a product sends on its own, such as a receipt. Readers know what they did just before it came. */
export const productEmail: Kind = {
  ...email("productEmail", "product email", "product emails", "personal", ["media"], (subject) => [momentLine(subject?.fields.moment ?? "", subject?.fields.company?.trim() || (subject?.fields.brand ?? "")), PERSONAL].filter(Boolean).join(" ")),
  place: "inbox", closing: (subject) => aboutOne(subject, from(subject) || subject.fields.brand?.trim()), usual: () => "You have a few minutes for your email.",
  made,
  caveat: "Simulated readers are good at finding problems. They don’t predict open rates or what customers do next.",
};
