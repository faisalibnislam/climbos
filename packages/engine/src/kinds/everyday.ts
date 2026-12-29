// Everyday: an important message, a fundraiser and an invitation. A speech is read out part by part, so it stands with the works in writing.ts.
// People close to the sender read them. Nobody answers, gives or accepts, and every report says so.
import { fundraiserChecks, invitationChecks, messageChecks } from "../everydayChecks.ts";
import { opening } from "../prompts.ts";
import { firstAsk } from "../promises.ts";
import { text, type Subject } from "../types.ts";
import { aboutOne, email, interview as inboxAsks, made as madeInbox, PERSONAL } from "./email.ts";
import { asking, forms, quoted } from "./parts.ts";
import { page } from "./page.ts";
import { website } from "./website.ts";
import { reworded, situated, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

type Asks = Parameters<typeof asking>[1];
const sender = (s?: Subject) => { const name = quoted(s?.fields.fromName, 80); return name ? name.replace(/^“|”\.?$/g, "") : ""; };
/** Who it is for, in the sender's words. Everyone who reads it stands in for one of them. */
const meant = (s?: Subject) => { const to = quoted(s?.fields.to, 200); return to ? ` The sender wrote it for these people: ${to} Read it as one of them would.` : ""; };
const POLITE = "- They don't read on to be polite, and they don't try to help the study.";
const CLOSE = (what: string) => (s: Subject) => `Each of them knows whoever sent this ${what}, some well and some only a little.${quoted(s.fields.to, 200) ? ` The sender wrote it for these people: ${quoted(s.fields.to, 200)} Each is one of them.` : ""} Give each how they know the sender, how things have been between them lately, and what they are in the middle of. Don't say what the ${what} says or how they will take it.`;

/** Something short that somebody close sent, on a page of its own. */
function shown(type: "message" | "invitation" | "fundraiser", noun: string, o: { doing: string; study: string; habits: string; asks: Asks }): Pick<Kind, "type" | "noun" | "plural" | "reader" | "readers" | "study" | "studyName" | "act" | "interview" | "says" | "wants" | "describe" | "shows" | "still" | "checks"> {
  const say = wordsFor(noun);
  return {
    type, noun, plural: `${noun}s`, reader: "reader", readers: "readers", studyName: o.study, wants: [],
    study: studyOf(o.doing, `${o.habits}\n${POLITE}`, say).replace(`The ${noun}'s owner`, "Whoever wrote it"),
    act: reworded(text.act, say), interview: asking(reworded(text.interview, say), o.asks),
    says: { ...page.says!, trust: ["You take people at their word.", "You believe what sounds sensible.", "You notice when something isn't quite said.", "You look for what is behind the words."], it: `this ${noun}` },
    describe: `You describe ${noun}s for ${/^[aeio]/i.test(o.study) ? "an" : "a"} ${o.study}.`, checks: () => [], shows: page.shows, still: () => true,
  };
}
const NOBODY_ANSWERS = "Nobody could answer, so never report that a reply, a button or a link did nothing.";
/** An email from somebody the reader may know, found among other mail. */
const mail = (type: "message" | "invitation", inbox: "personal" | "work", asks: Asks, closing: string, same: Partial<Kind>): Kind => ({
  ...email(type, type, `${type}s`, inbox, ["media"], (s) => `${inbox === "work" ? "This is your work inbox as you find it today. Some of these emails are from people you work with." : `${PERSONAL} Some of these emails are from people you know.`}`),
  interview: asking(inboxAsks(), asks), place: "inbox", closing: (s) => `${aboutOne(s)}${sender(s) ? ` You know ${sender(s)}.` : " You know whoever sent it."}${meant(s)}\n${closing}`, usual: () => "You have a few minutes for your email.",
  made: () => `${madeInbox()} Readers were told that they know some of the senders, and not which. ${NOBODY_ANSWERS}`, ...same,
});

// ---- Important message

const MESSAGE: Asks = {
  purpose: "What the message says and what it wants of them, in their own words. Say if they couldn't tell", could_do: "What they would do now, step by step. Empty when they'd do nothing",
  clarity: "How clear it was what the sender means. 1 is not at all, 3 is so-so, 5 is completely", ease: "How easily it read. 1 is hard work, 3 is so-so, 5 is it read itself",
  trust: "How well the message treats them. 1 is cold or unfair, 3 is so-so, 5 is kind and fair", trust_reason: "How it made them feel, and which words did that",
  best: "The words that did most good, or 'Nothing stood out'", worst: "The words that hurt, annoyed or worried them most, or 'Nothing stood out'",
  confusing_words: "Words or sentences they could read in two ways, or didn't understand. Empty when none", one_change: "The one thing they would want to be said differently, or 'Nothing'",
  would_return: "How things stand between them and the sender after this. 1 is much worse, 3 is the same, 5 is much better", intent: "Whether they would do what the message asks, or answer it kindly when it asks for nothing: now, maybe later, unlikely or no",
};
const MESSAGE_SAME: Partial<Kind> = {
  arrives: CLOSE("message"), reason: "to be looking at their messages right now",
  named: { short: ["Clear", "Easy", "Kind"], purpose: "What they understood", clarity: "Clear what is meant", ease: "Easy to read", trust: "Treated them well", again: "Closer than before", back: "would feel closer to the sender", got: "understood what is meant", doubted: "How it made them feel", act: "Would they do what it asks?" },
  caveat: "Simulated readers are good at finding what can be misread. They don’t know the people you are writing to, or what is between you.",
};
const onPhone: Kind = {
  ...shown("message", "message", { doing: "reading a message on their phone from somebody they know", study: "reading study", asks: MESSAGE, habits: `How real people read a message that matters
- They read it at once, and fast. Then they read it again, and look for what is behind the words.
- They hear the sender's voice in it. A word that is colder or warmer than usual is noticed.
- They ask themselves what this means for them and what they are supposed to do. When that isn't said, they fill it in, often with something worse.
- A long message is skimmed for the point. What stands in the middle is missed.` }),
  checks: (s) => messageChecks(s.text ?? ""), parts: ["opening", "text", "tone", "ask"], usual: () => "Your phone buzzes while you are in the middle of something.",
  opening: (setup, situation) => situated(setup.mode, situation, `A message has just come in on your phone, from ${sender(setup.subject) || "somebody you know"}. You know each other.${meant(setup.subject)} Read it the way you read any message from them.`),
  made: () => `The study drew the phone's message app around the message. Don't report problems with it. ${NOBODY_ANSWERS}`, ...MESSAGE_SAME,
};
const inMail = (inbox: "personal" | "work"): Kind => mail("message", inbox, MESSAGE, `- purpose: what it says and what it wants of them
- clarity: how clear that was
- trust: how well it treats them, with how it made them feel in trust_reason
- would_return: how things stand between them and the sender after it
- intent: whether they would do what it asks`, MESSAGE_SAME);
const byMail = inMail("personal"), atWork = inMail("work");
/** Where a message is met, as `fields.form` says it, and where an email arrives, as `fields.inbox` does. The first is used when that is missing. */
export const MESSAGE_FORMS = ["phone", "email"] as const, INVITE_FORMS = ["email", "card"] as const;
/** A message that matters: read on a phone, or found in an inbox. */
export const message: Kind = { ...onPhone, as: ({ fields }) => (fields.form !== "email" ? null : fields.inbox === "work" ? atWork : byMail) };

// ---- Invitation

const INVITE: Asks = {
  purpose: "What they are invited to, when and where, as they would tell whoever they live with. Say what they couldn't tell", could_do: "What they would still have to ask or find out before they could say yes. Empty when nothing is missing",
  clarity: "How clear it was what it is, when, where and what is expected of them. 1 is not at all, 3 is so-so, 5 is completely", ease: "How quickly they found what they need. 1 is they had to search for it, 3 is so-so, 5 is at a glance",
  trust: "How sure they are that they are really wanted there. 1 is not at all, 3 is unsure, 5 is fully", trust_reason: "What made them feel welcome, or not",
  best: "What makes them want to come, or 'Nothing stood out'", worst: "What puts them off or worries them, or 'Nothing stood out'",
  confusing_words: "Words they didn't understand, such as a dress code. Empty when none", one_change: "The one thing they would want to be different, or 'Nothing'",
  would_return: "How much they look forward to it. 1 is not at all, 3 is a little, 5 is very much", intent: "Whether they would come: say yes now, maybe later, unlikely or no",
};
const INVITE_SAME: Partial<Kind> = {
  arrives: CLOSE("invitation"), reason: "to be going through what came for them today",
  named: { short: ["Clear", "Easy", "Welcome"], purpose: "What they are invited to", clarity: "Clear what, when and where", ease: "Easy to find things", trust: "Felt welcome", again: "Look forward to it", back: "would look forward to it", got: "could say what it is, when and where", doubted: "Why they weren’t sure they are wanted", act: "Would they come?" },
  caveat: "Simulated guests are good at finding what an invitation leaves open. They don’t predict who comes.",
};
const invited = mail("invitation", "personal", INVITE, `- purpose: what they are invited to, when and where
- clarity: how clear that was
- trust: how sure they are that they are really wanted there
- would_return: how much they look forward to it
- intent: whether they would come`, INVITE_SAME);
const card: Kind = {
  ...shown("invitation", "invitation", { doing: "looking at an invitation from somebody they know", study: "reading study", asks: INVITE, habits: `How real people read an invitation
- They look for four things: what it is, when, where, and what they have to do. When one is missing they put the card aside.
- They think at once of who else will be there, what it costs them, what to wear and how to get there.
- They notice whether it sounds as if they are wanted, or as if everybody got it.
- They seldom answer at once. What makes that easy helps, and a date to answer by helps more.` }),
  checks: (s) => invitationChecks(s.text ?? "", s.files.length > 0), parts: ["headline", "text", "ask"], usual: () => "You are going through what came for you today.",
  opening: (setup, situation) => situated(setup.mode, situation, `An invitation has come for you, from ${sender(setup.subject) || "somebody you know"}. You know each other.${meant(setup.subject)} Look at it the way you normally would.`),
  made: () => `The study shows the invitation on a plain page. Don't report problems with that page. ${NOBODY_ANSWERS}`, ...INVITE_SAME,
};
/** An invitation, by email or as a card. */
export const invitation: Kind = forms([[INVITE_FORMS[0], invited], [INVITE_FORMS[1], card]]);

// ---- Fundraiser

const GIVE: Asks = {
  purpose: "Who needs help, how much is needed and what it is for, in their own words. Say what they couldn't tell", could_do: "What the money would do, as far as they could tell. Only what they saw",
  clarity: "How clear it was who gets the money and what it is for. 1 is not at all, 3 is so-so, 5 is completely",
  trust: "How much they believe that this is real and that the money goes where it says. 1 is not at all, 3 is unsure, 5 is fully", trust_reason: "What made them believe it or doubt it",
  best: "What moved them most, or 'Nothing stood out'", worst: "What put them off or made them doubt, or 'Nothing stood out'",
  would_return: "How likely they are to pass it on to somebody. 1 is never, 3 is maybe, 5 is certainly", intent: "Whether they would give something: now, maybe later, unlikely or no. Saying so costs nothing here, so weigh it as if it were their own money",
};
const GIVE_HABITS = `How real people look at a page that asks for money
- They get such requests all the time, and pass most of them by. That is a normal result.
- They look for who it is about, what happened, how much is needed and what exactly it is for.
- They ask themselves who gets the money and how they would know. A name, a picture and a plain sum help. Big words without them don't.
- They give to somebody, seldom to a cause in general. Being pushed or made to feel guilty turns many away.
- What others gave and what has been reached so far counts.`;
const GIVE_SAME: Partial<Kind> = {
  arrives: () => "Each of them has come across a page that asks for money, some through a friend and some by chance. Give each a moment in their own day, what they last gave to if anything, and how much there is to spare this month. Don't mention what this one is for, and don't say whether they will give.",
  reason: "to have come across a page that raises money", usual: () => "Somebody you know passed this on, and you have a minute.",
  named: { short: ["Clear", "Easy", "Believed"], purpose: "Who needs it, and what for", clarity: "Clear who and what for", ease: "Easy to use", trust: "Believed it is real", again: "Would pass it on", back: "would pass it on", got: "could say who needs help and what for", doubted: "What made them doubt it", act: "Would they give something?" },
  caveat: "Simulated readers are good at finding what makes people doubt. They don’t predict how much is given, and nobody gave anything.",
};
/** The words or the picture of a fundraiser, shown as a page. */
export const fundraiser: Kind = {
  ...shown("fundraiser", "fundraiser", { doing: "looking at a page that raises money", study: "giving study", asks: { ...GIVE, ease: "How easy it was to find what they wanted to know. 1 is very hard, 3 is so-so, 5 is very easy" }, habits: GIVE_HABITS }),
  checks: (s) => fundraiserChecks(s.text ?? "", s.files.length > 0), parts: ["headline", "body", "proof", "ask"],
  opening: (setup, situation) => situated(setup.mode, situation, "This page asks for money, for somebody or something. You came across it just now. Decide for yourself whether it's worth your time, and whether you would give."),
  made: () => "The study shows the fundraiser on a plain page. Nobody could give, and nobody was asked to pay. Never report that a button to give is missing or does nothing, and never say how much would be raised.", ...GIVE_SAME,
};
/** A fundraiser on the web, visited as any website is. The study stops the button that gives. */
export const fundraiserSite: Kind = {
  ...website, noun: "fundraiser", plural: "fundraisers", studyName: "giving study",
  study: website.study.replace("looking at a website, for a usability study", "looking at a page that raises money, for a giving study").replace("How real people use websites\n", `${GIVE_HABITS}\n`),
  interview: asking(website.interview, GIVE),
  opening: (setup, situation) => `${opening(setup, situation)}\n\nIt asks for money, for somebody or something. Whether you would give is up to you, and the study stops it before anything is paid.\n\n${firstAsk}`,
  tells: () => ["Nobody could give anything: the study stops every form and every payment. Never say how much would be raised."], ...GIVE_SAME,
};
