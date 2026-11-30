// The words for what a workspace sells: its offerings (business profile)
// and its own keywords (intent settings). Job posts and headlines that
// mention them hint at the problem the workspace solves. Safe in the browser.

export type Term = { phrase: string; words: string[] };

const STOP = new Set(
  "a an and or the of for to in on at by with from our your we you us it its is are be as that this these those all any per via plus more most new other others etc services service solutions solution small business businesses company companies help helping people team local software platform platforms app apps tool tools consulting consultancy agency system systems product products online digital".split(
    " ",
  ),
);

/** A rough English stem, so "returns" matches "return" and "bookkeepers" matches "bookkeeper". */
export function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length > 5 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us") && !w.endsWith("is")) return w.slice(0, -1);
  return w;
}

const wordsOf = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}+#&.-]*/gu) ?? []).map((w) => w.replace(/[.-]+$/, ""));

function termFrom(raw: string): Term | null {
  const phrase = raw.replace(/\s+/g, " ").replace(/^[\s\-–•*·:]+|[\s.;:,]+$/g, "").trim().slice(0, 60);
  if (phrase.length < 2) return null;
  // Acronyms the owner typed ("HR", "IT") are kept as they are; other words are stemmed and stop words dropped.
  const tokens = phrase.match(/[\p{L}\p{N}][\p{L}\p{N}+#&.-]*/gu) ?? [];
  const words: string[] = [];
  let acronyms = 0;
  for (const tok of tokens) {
    const t = tok.replace(/[.-]+$/, "");
    const acronym = t.length >= 2 && t.length <= 5 && t === t.toUpperCase() && /\p{L}/u.test(t);
    const w = t.toLowerCase();
    if (acronym) {
      acronyms += 1;
      words.push(w);
    } else if (w.length >= 2 && !STOP.has(w)) words.push(stem(w));
  }
  const unique = [...new Set(words)];
  if (!unique.length || unique.length > 4) return null;
  // One short word matches too much on its own unless it's an acronym.
  if (unique.length === 1 && unique[0]!.length < 3 && !acronyms) return null;
  return { phrase, words: unique };
}

/** Offerings from the business profile's free text: one per line, comma, semicolon or "and". */
export function offeringsFrom(text: string | null | undefined): string[] {
  if (!text?.trim()) return [];
  const parts = text
    .split(/\r?\n|[;,•·]|\s+(?:and|&)\s+|\.\s+/i)
    .map((p) => p.replace(/^\s*(we\s+(offer|do|provide|sell)|offering|offerings)\s*:?\s*/i, "").replace(/\s*\bfor\b.*$/i, "").trim())
    .filter((p) => p.length >= 2 && p.length <= 60);
  return [...new Map(parts.map((p) => [p.toLowerCase(), p])).values()].slice(0, 20);
}

/** The workspace's terms: its keywords first, then its offerings, at most 40. */
export function intentTerms(input: { offerings?: string | null; keywords?: readonly string[] | null }): Term[] {
  const seen = new Set<string>();
  const out: Term[] = [];
  for (const raw of [...(input.keywords ?? []), ...offeringsFrom(input.offerings)]) {
    const t = termFrom(raw);
    if (!t) continue;
    const key = t.words.join(" ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= 40) break;
  }
  return out;
}

/** True when every word of the term appears in the text (as whole words, roughly stemmed). */
export function termMatches(term: Term, text: string): boolean {
  if (!text) return false;
  const have = new Set(wordsOf(text).map(stem));
  return term.words.every((w) => have.has(w));
}

export type TermMatch = { term: string; titles: string[]; inTitle: number; roles: number };

/**
 * Job posts that mention a term: per term, the matching titles (at most 5).
 * A mention in a title or department counts; mentions only in descriptions
 * count when at least two roles have them (one passing mention is noise, and
 * a company describing itself would match every post). Terms with no match
 * are left out.
 */
export function matchJobs(jobs: readonly { title: string; department: string | null; text?: string | null }[], terms: readonly Term[]): TermMatch[] {
  const out: TermMatch[] = [];
  for (const term of terms) {
    const inTitle = jobs.filter((j) => termMatches(term, `${j.title} ${j.department ?? ""}`));
    const inText = jobs.filter((j) => !inTitle.includes(j) && j.text && termMatches(term, j.text));
    // Mentioned in (nearly) every post's description: that's how the company describes itself.
    const selfDescribed = jobs.length >= 4 && inText.length >= jobs.length * 0.8;
    const hits = inTitle.length ? [...inTitle, ...(selfDescribed ? [] : inText)] : inText.length >= 2 && !selfDescribed ? inText : [];
    if (hits.length) out.push({ term: term.phrase, titles: [...new Set(hits.map((j) => j.title))].slice(0, 5), inTitle: inTitle.length, roles: hits.length });
  }
  return out;
}
