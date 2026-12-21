import { adChecks } from "../adChecks.ts";
import { text, type Subject } from "../types.ts";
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

/** The closing questions, two of them asked the way they make sense of an ad. */
const interview = () => {
  const tool = reworded(text.interview), asks = tool.input_schema.properties;
  asks.would_return.description = "How likely they are to click an ad from this advertiser another time. 1 is never, 3 is maybe, 5 is certainly";
  asks.intent.description = "Whether they would do what the ad asks, such as visit the page, sign up or buy";
  return tool;
};

/** What was searched for, in quotation marks, or null when there is no search term. */
const term = (subject?: Pick<Subject, "title">) => (subject?.title.trim() ? `“${subject.title.trim()}”` : null);

/** An ad met on a results page, among other ads and results. */
export const searchAd: Kind = {
  type: "searchAd", noun: "search ad", plural: "search ads", reader: "searcher", readers: "searchers",
  study, studyName: "search study", act: reworded(text.act), interview: interview(), wants: ["media"], serp: true, rotates: true,
  parts: ["headline", "description", "address", "sitelink"],
  caveat: "Simulated searchers are good at finding problems. They don’t predict click-through rate, cost per click or conversions.",
  says: {
    technology: ["You find searching online hard and don't know many common symbols, such as a three-line menu icon.", "You manage simple searches, but unusual layouts and jargon slow you down.", "You search online every day without trouble.", "You know how search engines work and can tell an ad from an ordinary result."],
    trust: ["You trust search results easily.", "You trust a result that looks decent.", "You want signs that a company is real before you click its result.", "You are suspicious of every result until it proves itself."],
    it: "this results page",
  },
  // A blind searcher isn't told why they search, only what they typed.
  opening: (setup, situation) => `${setup.mode !== "blind" && situation.trim() ? `Your situation: ${situation}\n\n` : ""}You typed ${term(setup.subject) ?? "a search"} into a search engine. This is the results page. Do what you normally would: click what you'd click, search again or leave.`,
  arrives: (subject) => `Every one of them has just typed ${term(subject) ? `this into a search engine: ${term(subject)}` : "a search into a search engine"}. Give each a reason in their own life to search for it today. Don't mention an ad or an advertiser.`,
  describe: "You describe search ads for a search study.",
  checks: (subject) => adChecks(subject),
  shows: () => false,
};
