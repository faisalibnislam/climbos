// Smart search (docs/intelligence-reference.md "Search"): plain language read
// as editable filter chips on Leads › Find, Companies, People, Lists,
// Signals, Intent, Opportunities and Tenders, and the ⌘K ranking. Safe in the
// browser.

export * from "./types";
export { baseLexicon, norm, COUNTRY_NAME, TECHNOLOGIES } from "./lexicon";
export { parseQuery, tokenize, snapDays, countryName, type ParseOptions, type Token } from "./parse";
export * from "./pages";
export { modelAsk, readModelAnswer, type ModelAsk } from "./llm";
export * from "./meaning";
export * from "./palette";
export { ParseCache, cacheKey } from "./cache";

import { parseQuery, type ParseOptions } from "./parse";
import { placesLoaded } from "../directory-fields/places";
import { ParseCache, cacheKey } from "./cache";
import type { ParseResult } from "./types";

const shared = new ParseCache<ParseResult>(500);

/** parseQuery with a cache (the same words on the same page read the same way). */
export function parseCached(text: string, opts: ParseOptions & { vocabVersion?: string }): ParseResult {
  // A reading made before the place list loaded can't have read "near X": it isn't reused once the list is there.
  const key = cacheKey(opts.page, text, `${opts.vocabVersion ?? ""}|${placesLoaded() ? "p" : ""}`);
  const hit = shared.get(key);
  if (hit) return hit;
  const r = parseQuery(text, opts);
  shared.set(key, r);
  return r;
}
