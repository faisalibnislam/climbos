// Cutting a text to a length. No Convex functions here: the website uses it too.

/** Not every place this runs is sure to have it, and a missing one mustn't stop the backend from loading. */
const characters = typeof Intl === "object" && typeof Intl.Segmenter === "function" ? new Intl.Segmenter("en", { granularity: "grapheme" }) : null;
/** The start of a text, at most `most` long as code counts it, without cutting a character a person sees in two: an emoji, joined or not, or a letter with its accents. */
export function cut(s: string, most: number): string {
  if (s.length <= most) return s;
  if (!characters) return s.slice(0, most).replace(/[\ud800-\udbff]$/, "").replace(/\u200d$/, "");
  let end = 0;
  for (const { index, segment } of characters.segment(s)) { if (index + segment.length > most) break; end = index + segment.length; }
  return s.slice(0, end);
}
