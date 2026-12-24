import { adChecks } from "../adChecks.ts";
import { readAd } from "../ad.ts";
import { hostOf, text, webAddress, type Subject } from "../types.ts";
import { socialHabit } from "./words.ts";
import type { Kind } from "./index.ts";

/** A website's words, said of a results page. Names, choices and everything else stay as they are. */
const ofResults = (t: string) => t.replace(/\b(?:web)?site(s?)\b/g, "results page$1");
/** The same tool with its descriptions in a results page's words. Names and choices stay as they are. */
const reworded = <T>(tool: T): T => JSON.parse(JSON.stringify(tool), (key, v: unknown) => (key === "description" && typeof v === "string" ? ofResults(v) : v)) as T;

const habits = `How real people use a results page
- They typed the search for a reason and want an answer fast. Most look at the first few results and little else.
- Many skip anything marked as an ad without reading it. Others click the first thing that matches their words.
- They judge a result by its headline, its address and a few words under it. They don't read every result.
- Clicking an ad, clicking another result, searching again with other words and leaving are all normal.
- They don't click a result to be polite, and they don't try to help the study.

`;
/** The study brief, with a results page in place of a website. It doesn't say an ad is being tested. The tests see that both replacements still find their words. */
const study = ofResults(text.study
  .replace("looking at a website, for a usability study", "using a search engine, for a search study")
  .replace(/How real people use websites\n[\s\S]*?\n\n(?=Being honest)/, habits));

/** The closing questions of a kind that keeps what it tests to itself. People can read them from the first screen on, so they ask about “it”, and only `closing` says what it is. Each call gives a copy of its own. */
export const askAboutIt = () => {
  const tool = reworded(text.interview), asks = tool.input_schema.properties;
  tool.description += " That message says what “it” is.";
  asks.purpose.description = "What it is for, as this person understood it. Say if they aren't sure";
  asks.clarity.description = "How clear it was what it offers. 1 is not at all, 3 is so-so, 5 is completely";
  asks.ease.description = "How easy it was to take in. 1 is very hard, 3 is so-so, 5 is very easy";
  asks.could_do.description = "Things this person noticed it offers, in their own words. Only what they saw";
  asks.confusing_words.description = "Words in it they didn't understand. Empty when none";
  asks.one_change.description = "The one thing they would change about it, or 'Nothing'";
  asks.would_return.description = "How likely they are to choose it another time. 1 is never, 3 is maybe, 5 is certainly";
  asks.intent.description = "Whether they would do what it asks, such as visit, sign up or buy";
  // Asked first, because the other answers mean little from someone who never noticed it.
  const noticed = { type: "boolean", description: "Whether this person noticed it during the visit, before this message." };
  return { ...tool, input_schema: { ...tool.input_schema, properties: { noticed, ...asks }, required: ["noticed", ...tool.input_schema.required] } };
};

/** The ad by a name every searcher could have seen: the business, or else the address. Headlines differ from one searcher to the next. */
export function namedAd(subject: Subject): string {
  const ad = readAd(subject), url = webAddress(ad.finalUrl), from = ad.business || (url && hostOf(url));
  return from ? `the ad from “${from}”` : ad.headlines[0] ? `the ad “${ad.headlines[0]}”` : "one ad on the results page";
}

/** What was searched for, in quotation marks, or null when there is no search term. */
const term = (subject?: Pick<Subject, "title">) => (subject?.title.trim() ? `“${subject.title.trim()}”` : null);

/** An ad met on a results page, among other ads and results. */
export const searchAd: Kind = {
  type: "searchAd", noun: "search ad", place: "results page", plural: "search ads", reader: "searcher", readers: "searchers",
  study, studyName: "search study", act: reworded(text.act), interview: askAboutIt(), wants: ["media"], serp: true, rotates: true, hidden: "ad",
  parts: ["headline", "description", "address", "sitelink"],
  caveat: "Simulated searchers are good at finding problems. They don’t predict click-through rate, cost per click or conversions.",
  says: {
    technology: ["You find searching online hard and don't know many common symbols, such as a three-line menu icon.", "You manage simple searches, but unusual layouts and jargon slow you down.", "You search online every day without trouble.", "You know how search engines work and can tell an ad from an ordinary result."],
    trust: ["You trust search results easily.", "You trust a result that looks decent.", "You want signs that a company is real before you click its result.", "You are suspicious of every result until it proves itself."],
    // Nobody is told that they block ads: they are shown some, so it would only make them doubt what they see.
    it: "this results page", media: socialHabit,
  },
  // A blind searcher isn't told why they search, only what they typed.
  opening: (setup, situation) => `${setup.mode !== "blind" && situation.trim() ? `Your situation: ${situation}\n\n` : ""}You typed ${term(setup.subject) ?? "a search"} into a search engine. This is the results page. Do what you normally would: click what you'd click, search again or leave.`,
  closing: (subject) => `The questions are about one thing on that page: ${namedAd(subject)}. “It” in the questions means that ad, so answer about the ad and not about the results page or the search engine. Not noticing it, skipping it and not clicking it are all normal. If they didn't notice it, say so in purpose, and take the middle of any scale they saw too little to judge.
- noticed: whether they noticed that ad during the visit, before this message
- purpose: what the ad offers, as they understood it
- clarity: how clear that was
- trust: how much they trust the business behind the ad
- would_return: how likely they are to click an ad from this business another time
- intent: whether they would do what the ad asks, such as visit the page, sign up or buy`,
  arrives: (subject) => `Every one of them has just typed ${term(subject) ? `this into a search engine: ${term(subject)}` : "a search into a search engine"}. Give each a reason in their own life to search for it today. Don't mention an ad or an advertiser.`,
  reason: "to make this search",
  describe: "You describe search ads for a search study.",
  checks: (subject) => adChecks(subject),
  shows: () => false,
};
