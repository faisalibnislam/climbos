// Text clean-up shared by sentiment and themes. Tokenising works on Unicode
// letter and number classes, so any alphabet splits into words; the stopword
// list and the plural folding are English.

/**
 * Normalises feedback text: Unicode NFKC, lower case, curly quotes and dashes
 * made plain, links, email addresses and @handles removed, whitespace collapsed.
 */
export function normalise(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‛′`´]/g, "'")
    .replace(/[“”„″]/g, '"')
    .replace(/[‐‑]/g, "-")
    .replace(/[‒-―]/g, " ")
    .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/g, " ")
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/gu, " ")
    .replace(/(^|\s)@\w+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// A word is letters, marks or digits, optionally joined by single apostrophes or
// hyphens inside it ("can't", "cover-up"). Everything else separates words.
const WORD = /[\p{L}\p{M}\p{N}]+(?:['-][\p{L}\p{M}\p{N}]+)*/gu;

/** Splits already normalised text into words. */
export function words(normalised: string): string[] {
  return normalised.match(WORD) ?? [];
}

/** Normalises and splits text into words. */
export function tokenise(text: string): string[] {
  return words(normalise(text));
}

/**
 * Splits text into sentences on . ! ? ; and line breaks (keeping the original
 * wording for quotes). Abbreviations like "e.g." may split early; that only
 * shortens a quote.
 */
export function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?;])\s+|[\r\n]+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Words that never start or end a theme. Short English function words plus feedback filler. */
export const STOPWORDS: ReadonlySet<string> = new Set(
  (
    "a about above after again against all almost also although always am among an and another any anybody anyone anything " +
    "are aren't around as at back be became because become been before being below between both but by can can't cannot " +
    "could couldn't did didn't do does doesn't doing don't done down during each either else enough etc even ever every " +
    "everyone everything few first for from further get gets getting got gotten had hadn't has hasn't have haven't having " +
    "he her here hers herself him himself his how however i i'd i'll i'm i've if in into is isn't it it's its itself just " +
    "last least less let let's like lot lots made make makes many may me might mine more most much must mustn't my myself " +
    "need needs never next no nobody none nor not nothing now of off often oh ok okay on once one only or other others " +
    "otherwise our ours ourselves out over own per perhaps please quite rather really said same say says see seem seemed " +
    "seems several shall she should shouldn't since so some somebody someone something sometimes still such sure than " +
    "that that's the their theirs them themselves then there there's these they they'd they'll they're they've thing things " +
    "this those though through thus till to too toward towards two under until up upon us use used using very via was wasn't " +
    "way we we'd we'll we're we've well went were weren't what what's whatever when whenever where wherever whether which " +
    "while who whoever whole whom whose why will with within without won't would wouldn't yeah yes yet you you'd you'll " +
    "you're you've your yours yourself yourselves " +
    // Feedback filler that says nothing about the topic.
    "thank thanks thx pls also again definitely absolutely totally overall bit little lot lots kind sort stuff anyway " +
    "will would recommend recommended review reviews star stars day days week weeks month months year years"
  ).split(" "),
);

/** Words that flip the sentiment of the next few words. */
export const NEGATORS: ReadonlySet<string> = new Set(
  (
    "not no never none nobody nothing neither nor without hardly barely scarcely cannot can't don't doesn't didn't isn't " +
    "aren't wasn't weren't won't wouldn't shouldn't couldn't haven't hasn't hadn't mustn't dont doesnt didnt isnt arent " +
    "wasnt werent wont wouldnt shouldnt couldnt havent hasnt hadnt cant aint ain't"
  ).split(" "),
);

/**
 * Folds an English plural to its singular so "prices" and "price" count as one
 * theme: -ies → -y (longer than 4 letters), -sses/-shes/-ches/-xes/-zes → drop "es",
 * other -s → drop "s" (not -ss, -us, -is, or words of 3 letters or fewer).
 */
export function singular(word: string): string {
  if (word.length <= 3 || !word.endsWith("s")) return word;
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(?:ss|sh|ch|x|z)es$/.test(word)) return word.slice(0, -2);
  if (/(?:ss|us|is|'s)$/.test(word)) return word.endsWith("'s") ? word.slice(0, -2) : word;
  return word.slice(0, -1);
}
