import { readClip, readListing, SHELF } from "../more.ts";
import { isPicture, isVideo } from "../post.ts";
import { text, type Subject } from "../types.ts";
import { askAboutIt } from "./searchAd.ts";
import { reworded, situated, socialHabit, STILLS, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

/** The closing questions. People can read them from the first screen on, so they ask about “it”, and only `closing` says what that is. */
const asks = (again: string, act: string) => {
  const tool = askAboutIt(), of = tool.input_schema.properties;
  of.would_return.description = `${again}. 1 is never, 3 is maybe, 5 is certainly`;
  of.intent.description = act;
  return tool;
};
const made = (place: string, others: string) => `The study made the ${place}, the other ${others} and their order. Each person saw the one under test at a different place. The others have drawn pictures where it has real ones, so don't compare how they look. Don't report problems with the ${place} or the others.`;
/** What both shelves share: the thing under test sits among others, and nobody is told which it is. */
const shelf = { scene: "shelf", rotates: true, wants: ["media"], own: `a[href$="${SHELF.own}"]`, checks: () => [] } satisfies Partial<Kind>;

/** What was searched for. Null without a subject or a term. */
const term = (subject?: Subject) => (subject && readListing(subject).term) || null;
const inStore = wordsFor("app store");

/** An app's listing, met among the results of a search in a made-up app store. */
export const appListing: Kind = {
  ...shelf, type: "appListing", noun: "app listing", place: "app store", plural: "app listings", reader: "shopper", readers: "shoppers", hidden: "app",
  study: studyOf("looking for an app, for an app search study", `How real people look for an app
- They scan icons and names. Most results are never opened.
- A name that says what the app does beats a clever one. A subtitle is read only when the name leaves a question.
- Once inside they look at the first two pictures and the first lines of the description, then decide.
- A price, a sign-up wall or a vague first line sends many of them back to the results.
- They don't open every result to be thorough, and they don't try to help the study.`, inStore),
  studyName: "app search study", act: reworded(text.act, inStore),
  interview: asks("How likely they are to open it another time", "Whether they would get it: now, maybe later, unlikely or no"),
  parts: ["title", "icon", "screenshots", "description"],
  caveat: "Simulated shoppers are good at finding problems. They don’t predict installs or ratings. The icon under test is the only real one among drawings, so it catches the eye more than it would in a real app store, and the share who opened it is likely too high.",
  says: {
    technology: ["You find apps hard and don't know many common symbols, such as a three-line menu icon.", "You manage the apps you know, but unusual layouts and jargon slow you down.", "You find and install apps without trouble.", "You know how app stores work and compare a few apps before you pick."],
    trust: ["You trust apps easily.", "You trust an app that looks decent.", "You want signs that the maker is real before you install anything.", "You are suspicious of every app until it proves itself."],
    it: "this app store", media: socialHabit,
  },
  opening: (setup, situation) => situated(setup.mode, situation, `You searched an app store for ${term(setup.subject) ? `“${term(setup.subject)}”` : "apps like this"}. These are the results. Look through them the way you normally would.`),
  closing: (subject) => {
    const { name } = readListing(subject);
    return `These questions are about one of the apps you saw${name ? `: “${name}”` : ""}. “It” in the questions means that app, so answer about the app and not about the app store or the other apps. Not noticing it, passing over it and not getting it are all normal. If they didn't notice it, say so in purpose, and take the middle of any scale they saw too little to judge.
- noticed: whether they noticed that app during the visit, before this message
- purpose: what the app does, as far as they could tell
- clarity: how clear that was
- trust: how much they trust its maker
- would_return: how likely they are to open it another time
- intent: whether they would get it: now, maybe later, unlikely or no`;
  },
  arrives: (subject) => `Each of them is looking for ${term(subject) ? `an app for “${term(subject)}”` : "an app"} today. Give each a reason in their own day to be looking now. Don't mention an app or a company.`,
  reason: "to be looking for an app right now", usual: () => "You want an app for something you have to do this week.",
  describe: "You describe app listings for an app search study.",
  made: () => made("store", "apps"),
  shows: isPicture,
};

const inApp = wordsFor("video app");
/** A video's title, picture and first seconds, met among what a made-up video app suggests. */
export const youtube: Kind = {
  ...shelf, type: "youtube", noun: "video", place: "video app", plural: "videos", reader: "viewer", readers: "viewers", hidden: "video",
  study: studyOf("picking something to watch, for a viewing study", `How real people pick a video
- They decide on the picture and the title together, in about a second each.
- A title that promises one clear thing beats one that hides it. A picture they can't read at a glance is skipped.
- Once it plays they give it a few seconds. If the opening doesn't deliver what the title promised, they leave.
- Most of what is suggested is never opened.
- They don't open a video to be polite, and they don't try to help the study.`, inApp),
  studyName: "viewing study", act: reworded(text.act, inApp),
  interview: asks("How likely they are to open another one from the same people", "Whether they would watch it: now, maybe later, unlikely or no"),
  parts: ["title", "thumbnail", "opening", "description"],
  caveat: "Simulated viewers are good at finding problems. They don’t predict views, click-through rate or watch time. The thumbnail under test is the only real one among drawings, so it catches the eye more than it would in a real video app, and the share who opened it is likely too high.",
  says: {
    technology: ["You find apps hard and don't know many common symbols, such as a three-line menu icon.", "You manage the apps you know, but unusual layouts and jargon slow you down.", "You find your way around most apps without trouble.", "You know how apps pick what they suggest to you."],
    trust: ["You trust what you watch easily.", "You trust a channel that looks decent.", "You want signs that a channel knows its subject before you trust it.", "You are suspicious of every title until the video proves it."],
    it: "this video app", media: socialHabit,
  },
  opening: (setup, situation) => situated(setup.mode, situation, "You opened a video app with a few minutes to spare. This is what it suggests. Do what you normally would."),
  closing: (subject) => {
    const { title } = readClip(subject);
    return `These questions are about one of the videos you saw${title ? `: “${title}”` : ""}. “It” in the questions means that video, so answer about the video and not about the video app or the other videos. Not noticing it, passing over it and not watching it are all normal. If they didn't notice it, say so in purpose, and take the middle of any scale they saw too little to judge.
- noticed: whether they noticed that video during the visit, before this message
- purpose: what the video is about, as far as they could tell
- clarity: how clear that was
- trust: how much they trust the channel behind it
- would_return: how likely they are to open another video from this channel
- intent: whether they would watch it: now, maybe later, unlikely or no`;
  },
  arrives: () => "None of them is looking for anything in particular. Each opened a video app with a few minutes to spare. Give each a moment in their own day for it. Don't mention a video or a channel.",
  reason: "to be looking for something to watch right now", usual: () => "You have a few minutes to yourself.",
  describe: "You describe a video's title, thumbnail and opening for a viewing study.",
  made: (subject) => `${made("video app", "videos")}${readClip(subject).video ? ` ${STILLS}` : ""}`,
  shows: (mime) => isPicture(mime) || isVideo(mime),
};
