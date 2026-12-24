// Fix and test again for a social ad or a post: the rules for its new words, shared by the server, which writes and starts them, and the
// dialog, which lets the person edit them first. Its pictures and video never change.
import { fillAd, graphemes, POST_LIMITS, unknownCodes, type FeedStyle, type Finding, type Run } from "@climbos/engine";
import { hasHidden } from "./ad-lines";
import { CONTROL, oneLine } from "./subject-lines";

export type PostWords = { text: string; headline: string };
export const NOT_REWRITABLE_SOCIAL = "climbOS writes new words only for a finding about the text or headline of a finished social ad or post test.";
/** A finished test of a social ad or a post, and a finding about its text or headline. */
export const rewritableSocial = (run: Pick<Run, "status" | "setup">) => run.status === "finished" && (run.setup.subject?.type === "socialAd" || run.setup.subject?.type === "socialPost");
export const canRewriteSocial = (run: Pick<Run, "status" | "setup">, f: Pick<Finding, "part">) => rewritableSocial(run) && (f.part === "text" || f.part === "headline");

/** The longest headline a test takes. A feed cuts it off far earlier, which the counter shows. */
const MOST_HEADLINE = 300;
const letters = (all: RegExp) => new RegExp(all.source, "g");
/** A post's text as the test keeps it: its lines stay, without stray control characters or spaces at their ends. */
export const postText = (t: string) => t.replace(/\r\n?|[\u2028\u2029]/g, "\n").split("\n").map((l) => l.replace(letters(CONTROL), " ").trimEnd()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
/** Hidden characters, apart from those that make the flags of England, Scotland and Wales. */
export const hiddenIn = (t: string) => hasHidden(t.replace(/\u{1f3f4}[\u{e0020}-\u{e007f}]+/gu, ""));
/** The same words, whatever the spaces. Capitals count: writing them small can be the whole fix. */
export const sameWords = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");
/** An option as it is tested. A post has no headline. */
export const tidyWords = (o: PostWords, ad: boolean): PostWords => ({ text: postText(o.text), headline: ad ? oneLine(o.headline) : "" });

/** What a version of the words is held to: the feed it is met in, and what the finding is about. */
export type WordRules = { feed: FeedStyle; /** An ad, which has a headline too. */ ad: boolean; /** What has to change. Either will do without it. */ part?: "text" | "headline" };
/** What a finding asks to change. A post has only its text. */
export const partOf = (f: Pick<Finding, "part"> | undefined, ad: boolean): WordRules["part"] => (f ? (ad && f.part === "headline" ? "headline" : "text") : undefined);

/** What stops a version from being tested, in the words the person reads, or null. `other` is the option before it. */
export function wordsTrouble(typed: PostWords, original: PostWords, { feed, ad, part }: WordRules, other?: PostWords): string | null {
  // As typed: tidying the spaces would turn a byte order mark into a space.
  if (hiddenIn(typed.text) || (ad && hiddenIn(typed.headline))) return "Take out the hidden character, such as one that turns text the other way.";
  const { text, headline } = tidyWords(typed, ad), was = tidyWords(original, ad), { most } = POST_LIMITS[feed];
  if (!text && was.text) return "Type the text.";
  if (graphemes(text) > most) return `Keep the text to ${most.toLocaleString("en-US")} characters.`;
  if (graphemes(headline) > MOST_HEADLINE) return `Keep the headline to ${MOST_HEADLINE} characters.`;
  if (part === "headline" && !headline) return "Type a headline.";
  const { left } = ad ? fillAd({ type: "socialAd", title: "", text, files: [], fields: { headline } }) : { left: [] };
  if (left.length) return unknownCodes("socialAd", left);
  const kept = { text: sameWords(text, was.text), headline: sameWords(headline, was.headline) };
  if (part ? kept[part] : kept.text && kept.headline) return part === "headline" ? "Change the headline in each option." : "Change the text in each option.";
  const before = other && tidyWords(other, ad);
  if (before && sameWords(text, before.text) && sameWords(headline, before.headline)) return "Make the two options different.";
  return null;
}
