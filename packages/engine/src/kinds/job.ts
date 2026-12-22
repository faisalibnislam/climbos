import { BOARD, readJob } from "../doc.ts";
import { jobChecks } from "../docChecks.ts";
import { text, type Subject } from "../types.ts";
import { askAboutIt } from "./searchAd.ts";
import { reworded, situated, studyOf, wordsFor } from "./words.ts";
import type { Kind } from "./index.ts";

/** A website's words, said of a job site. The name holds "site" itself, so it goes in last. */
const ofJobSite = (t: string) => wordsFor("\u0001", "on")(t).replaceAll("\u0001", "job site");
/** The closing questions. A job seeker can read them from the first screen on, so they ask about “it”, and only `closing` says which post that is. */
const interview = askAboutIt();
interview.input_schema.properties.would_return.description = "How likely they are to open it another time. 1 is never, 3 is maybe, 5 is certainly";
interview.input_schema.properties.intent.description = "Whether they would apply: now, maybe later, unlikely or no";

/** What was searched for. Null without a subject or a term. */
const term = (subject?: Subject) => (subject && readJob(subject).term) || null;

/** A job post, met on a made-up job site among other posts for the same search. Who the employer wants (`wanted`) is told only to the report's writer. */
export const jobPost: Kind = {
  type: "jobPost", noun: "job post", plural: "job posts", place: "job site", reader: "job seeker", readers: "job seekers",
  study: studyOf("looking through job posts, for a job search study", `How real people look through job posts
- They scan titles, companies, places and pay. Most posts are never opened.
- A post with no pay or no place loses many of them before they open it.
- Once inside they look for what the work is, what is asked of them and what they get. A long list of requirements puts off people who meet most of it.
- They save far more posts than they apply to. Applying takes effort, so they do it only when the job fits.
- They don't open every post to be thorough, and they don't try to help the study.`, ofJobSite),
  studyName: "job search study", act: reworded(text.act, ofJobSite), interview, wants: ["work"], scene: "board", rotates: true,
  hidden: "post", own: `.row:has(a[href$="${BOARD.own}"]),a[href$="${BOARD.own}"]`,
  parts: ["title", "pay", "duties", "requirements", "company"],
  caveat: "Simulated job seekers are good at finding problems. They don’t predict how many people apply or who is hired.",
  says: {
    technology: ["You find searching online hard and don't know many common symbols, such as a three-line menu icon.", "You manage simple searches, but unusual layouts and jargon slow you down.", "You find your way around most job sites without trouble.", "You know how job sites work and try filters and shortcuts."],
    trust: ["You trust job posts easily.", "You trust a post that looks decent.", "You want signs that a company is real before you apply.", "You are suspicious of every post until it proves itself."],
    it: "this job site",
  },
  opening: (setup, situation) => situated(setup.mode, situation, `You searched a job site for ${term(setup.subject) ? `“${term(setup.subject)}”` : "jobs like yours"}. These are the results. Look through them the way you normally would.`),
  closing: (subject) => {
    const { title, company } = readJob(subject);
    return `These questions are about one of the posts on that job site${title && company ? `: “${title}” at ${company}` : ""}. “It” in the questions means that post, so answer about the post and not about the job site or the other posts. Not noticing it, passing over it and not applying are all normal. If they didn't notice it, say so in purpose, and take the middle of any scale they saw too little to judge.
- noticed: whether they noticed that post during the visit, before this message
- purpose: what the job is, as far as they could tell
- clarity: how clear that was
- trust: how much they trust the company behind the post
- would_return: how likely they are to open another post from this company
- intent: whether they would apply: now, maybe later, unlikely or no`;
  },
  arrives: (subject) => `Each of them is looking at ${term(subject) ? `jobs like “${term(subject)}”` : "job posts"} today. Give each a reason in their own working life to be looking now. Don't mention a company or a particular post.`,
  reason: "to be looking at jobs right now",
  describe: "You describe job posts for a job search study.",
  made: (subject) => `The study made the job site, the other posts and their order. Each person saw the post under test at a different place in the list. Don't report problems with the site or the other posts.${subject.fields.boardBy === "bank" ? " The other posts were the study's plain built-in ones, so don't compare their writing with the post's." : ""}`,
  checks: (subject) => jobChecks(subject),
  shows: () => false,
};
