import { isPicture, isVideo, OWN_POST, PLACE, readPost } from "../post.ts";
import { socialChecks } from "../socialChecks.ts";
import { hostOf, text, webAddress, type Subject, type SubjectType } from "../types.ts";
import { askAboutIt } from "./searchAd.ts";
import { reworded, situated, socialHabit, STILLS, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

const ofFeed = wordsFor("feed");
const study = studyOf("scrolling a social feed, for a feed study", `How real people use a feed
- They are passing time, not looking for anything. Most posts get less than two seconds.
- They scroll past almost every ad without reading it. A picture or a first line has to earn the stop.
- Video starts silent. Most never turn the sound on, and most leave within three seconds.
- Liking is cheap, commenting is rare and sharing is rarer. Tapping through to a page outside the feed is rarest.
- They don't stop on a post to be polite, and they don't try to help the study.`, ofFeed);

const place = (subject?: Subject) => (subject ? PLACE[readPost(subject).style] : "a social app");
/** The post by what every viewer could have seen: whose it is, or else the address it opens. */
function named(subject: Subject, noun: string): string {
  const post = readPost(subject), url = webAddress(post.finalUrl), from = post.name || (url && hostOf(url));
  return from ? `the ${noun} from “${from}”` : `one ${noun} in the feed`;
}

/** A post met in a feed, among made-up posts. An ad and an ordinary post differ only in what can be asked of them. */
const feed = (type: Extract<SubjectType, "socialAd" | "socialPost">, noun: "ad" | "post", asks: string, parts: Kind["parts"], caveat: string): Kind => {
  // Viewers can read the closing questions from the first screen on, so they ask about “it”, and only `closing` says what it is.
  const interview = askAboutIt();
  interview.input_schema.properties.would_return.description = "How likely they are to stop for it another time. 1 is never, 3 is maybe, 5 is certainly";
  interview.input_schema.properties.intent.description = `Whether they would do what it asks, such as ${asks}`;
  const kind: Kind = {
    type, noun: `social ${noun}`, plural: `social ${noun}s`, reader: "viewer", readers: "viewers", place: "feed",
    study, studyName: "feed study", act: reworded(text.act, ofFeed), interview, wants: ["media"], scene: "feed", rotates: true, hidden: noun, own: OWN_POST, parts, caveat,
    says: {
      technology: ["You find apps hard and don't know many common symbols, such as a three-line menu icon.", "You manage the apps you know, but unusual layouts and jargon slow you down.", "You find your way around most apps without trouble.", "You know how feeds work and why you are shown what you see."],
      trust: ["You trust what you see in a feed easily.", "You trust an account that looks decent.", "You want signs that an account is real before you trust it.", "You are suspicious of every account until it proves itself."],
      it: "this feed", media: socialHabit,
    },
    opening: (setup, situation) => situated(setup.mode, situation, `You have a few minutes and you're scrolling ${place(setup.subject)}. This is your feed. Do what you normally would: keep scrolling, stop on what interests you, or close it.`),
    closing: (subject) => `The questions are about one thing in that feed: ${named(subject, noun)}. “It” in the questions means that ${noun}, so answer about the ${noun} and not about the feed or the other posts. Not noticing it, scrolling past it and not tapping it are all normal. If they didn't notice it, say so in purpose, and take the middle of any scale they saw too little to judge.
- noticed: whether they noticed that ${noun} during the visit, before this message
- purpose: what the ${noun} was for, as far as they could tell. If they scrolled past without taking it in, say so
- clarity: how clear that was
- trust: how much they trust the account behind the ${noun}
- would_return: how likely they are to stop on another post from this account
- intent: whether they would do what the ${noun} asks, such as ${asks}`,
    arrives: (subject) => `None of them went looking for this. Each is scrolling ${place(subject)} with a few minutes to spare. Give each a moment in their own day for it, such as a break at work or the sofa in the evening. Don't mention an ad, a post or a brand.`,
    reason: "to be scrolling right now",
    describe: `You describe social ${noun}s for a feed study.`,
    checks: (subject) => socialChecks(subject),
    shows: (mime) => isPicture(mime) || isVideo(mime),
  };
  const filmed: Kind = { ...kind, made: () => STILLS };
  return { ...kind, as: (subject) => (readPost(subject).video ? filmed : null) };
};

export const socialAd = feed("socialAd", "ad", "visit the page, sign up or buy", ["creative", "text", "headline", "button"], "Simulated viewers are good at finding problems. They don’t predict reach, view rate, click-through rate or sales.");
export const socialPost = feed("socialPost", "post", "comment, share or open its link", ["creative", "text"], "Simulated viewers are good at finding problems. They don’t predict reach, likes, comments or shares.");
