// Fix and test again for a search ad: the rules for a set of headlines and descriptions, shared by the server, which writes and starts
// them, and the dialog, which lets the person edit them first.
import { AD_LIMITS, adLength, fillAd, KINDS, linesOf, unknownCodes, type Finding, type Run } from "@climbos/engine";
import { HIDDEN, oneLine, same } from "./subject-lines";

export type AdLines = { headlines: string[]; descriptions: string[] };
export const NOT_REWRITABLE_AD = "climbOS writes new headlines only for a finding about the headlines or descriptions of a finished search ad test.";
/** A finished search ad test, and a finding about its headlines or descriptions. */
export const rewritableAd = (run: Pick<Run, "status" | "setup">) => run.status === "finished" && Boolean(run.setup.subject && KINDS[run.setup.subject.type]?.serp);
export const canRewriteAd = (run: Pick<Run, "status" | "setup">, f: Pick<Finding, "part">) => rewritableAd(run) && (f.part === "headline" || f.part === "description");

/** Characters nobody sees, more of them than an email's subject line is checked for. The joiner and non-joiner stay, since words in Persian and other scripts need them. */
const UNSEEN = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u2060-\u206f\u3164\uffa0\ufff9-\ufffb\p{Cs}\u{e0000}-\u{e007f}]/u;
export const hasHidden = (t: string) => HIDDEN.test(t) || UNSEEN.test(t);
export const withoutHidden = (t: string) => t.replace(new RegExp(HIDDEN.source, "g"), "").replace(new RegExp(UNSEEN.source, "gu"), "");
/** One entry per line as the test keeps them: no numbering, blank lines, tabs or double spaces. */
export const adLines = (all: string[]) => all.flatMap(linesOf).map(oneLine).filter(Boolean);
const joined = (all: string[]) => [...all].sort((a, b) => key(a).localeCompare(key(b)));
const key = (t: string) => t.replace(/\s+/g, "").toLowerCase();
/** The same lines, ignoring case, spaces and order: an ad turns its headlines round anyway. */
export const sameLines = (a: string[], b: string[]) => { const x = joined(a), y = joined(b); return x.length === y.length && x.every((t, i) => same(t, y[i]!)); };

/** What stops a set of lines from being tested, in the words the person reads, or null. `other` is the option before it. `part` is what the finding is about. */
export function adTrouble(typed: AdLines, original: AdLines, part?: "headline" | "description", other?: AdLines): string | null {
  // As typed: tidying the spaces would turn a byte order mark into a space.
  if ([...typed.headlines, ...typed.descriptions].some(hasHidden)) return "Take out the hidden character, such as one that turns text the other way.";
  const headlines = adLines(typed.headlines), descriptions = adLines(typed.descriptions), [least, most] = AD_LIMITS.headlines, [fewest, many] = AD_LIMITS.descriptions;
  if (headlines.length < least || headlines.length > most) return `Each version needs ${least} to ${most} headlines.`;
  if (descriptions.length < fewest || descriptions.length > many) return `Each version needs ${fewest} to ${many} descriptions.`;
  if (headlines.some((h) => adLength(h) > AD_LIMITS.headline)) return `Keep each headline to ${AD_LIMITS.headline} characters.`;
  if (descriptions.some((d) => adLength(d) > AD_LIMITS.description)) return `Keep each description to ${AD_LIMITS.description} characters.`;
  const { left } = fillAd({ type: "searchAd", title: "", files: [], fields: { headlines: headlines.join("\n"), descriptions: descriptions.join("\n") } });
  if (left.length) return unknownCodes("searchAd", left);
  const kept = { headline: sameLines(headlines, original.headlines), description: sameLines(descriptions, original.descriptions) };
  if (part ? kept[part] : kept.headline && kept.description) return part === "description" ? "Change the descriptions in each option." : "Change the headlines in each option.";
  if (other && sameLines(headlines, adLines(other.headlines)) && sameLines(descriptions, adLines(other.descriptions))) return "Make the two options different.";
  return null;
}
