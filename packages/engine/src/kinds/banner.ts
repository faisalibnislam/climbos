import { isPicture, OWN_BANNER, readBanner } from "../post.ts";
import { socialChecks } from "../socialChecks.ts";
import { hostOf, text, webAddress, type Subject } from "../types.ts";
import { askAboutIt } from "./searchAd.ts";
import { reworded, situated, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

const ofArticle = wordsFor("article");
/** The closing questions. A reader can read them from the first screen on, so they ask about “it”, and only `closing` says that it is an ad. */
const interview = askAboutIt();
interview.input_schema.properties.would_return.description = "How likely they are to notice it another time. 1 is never, 3 is maybe, 5 is certainly";

/** Whose ad it is, by the address it opens or the website it is for. */
function named(subject: Subject): string {
  const url = webAddress(readBanner(subject).finalUrl), from = (url && hostOf(url)) || subject.fields.brand?.trim();
  return from ? `the ad from “${from}”` : "one ad in the article";
}

/** Display ads in the ad places of a made-up article. */
export const banner: Kind = {
  type: "banner", noun: "banner ad", plural: "banner ads", reader: "reader", readers: "readers", place: "article",
  study: studyOf("reading an article, for a reading study", `How real people read an article
- They came for the article. They read the headline and the first lines, then skim, and many leave before the end.
- Their eyes skip the places where ads usually sit, unless something there catches them.
- Reading on, opening something else on the page and leaving are all normal.
- They don't read or click anything to be polite, and they don't try to help the study.`, ofArticle),
  studyName: "reading study", act: reworded(text.act, ofArticle), interview, wants: [], scene: "article", rotates: true, hidden: "ad", own: OWN_BANNER,
  caveat: "Simulated readers are good at finding problems. They don’t predict viewability, click-through rate or sales.",
  says: {
    technology: ["You find screens hard and don't know many common symbols, such as a three-line menu icon.", "You manage familiar layouts, but unusual ones and jargon slow you down.", "You read the news on screens every day without trouble.", "You know how online articles are put together and try shortcuts."],
    trust: ["You trust what you read easily.", "You trust an article that looks decent.", "You want signs that a source is real before you trust it.", "You are suspicious of what you read until it proves itself."],
    it: "this article",
  },
  opening: (setup, situation) => situated(setup.mode, situation, "You opened this article to read it. Do what you normally would."),
  closing: (subject) => `The questions are about one thing beside that article: ${named(subject)}.${readBanner(subject).banners.length > 1 ? " It may have been in more than one place on the page." : ""} “It” in the questions means that ad, so answer about the ad and not about the article or the other ads. Not noticing it, skipping it and not clicking it are all normal. If they didn't notice it, say so in purpose, and take the middle of any scale they saw too little to judge.
- noticed: whether they noticed that ad during the visit, before this message
- purpose: what the ad was for, as far as they could tell. If they didn't notice an ad, say so
- clarity: how clear that was
- trust: how much they trust the advertiser behind it
- would_return: how likely they are to notice another ad from this advertiser
- intent: whether they would do what the ad asks, such as visit the page, sign up or buy`,
  arrives: () => "Each of them is reading a news article online. Give each a reason in their own day to be reading the news now. Don't mention an ad.",
  reason: "to be reading the news right now",
  describe: "You describe banner ads for a reading study.",
  checks: (subject) => socialChecks(subject),
  shows: isPicture,
};
