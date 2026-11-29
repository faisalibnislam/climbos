// Finding links, hashtags and mentions in post text, and measuring it the way
// each network does.

import { RULES, type Network } from "./rules";

export interface Span {
  /** UTF-16 index where it starts. */
  start: number;
  /** UTF-16 index just after it ends. */
  end: number;
  value: string;
}

// A link: http(s)://… or a bare domain with a common ending, like
// acme.com/shop (a short list, so "Node.js" isn't taken for a link). Trailing
// punctuation is not part of it.
const TLDS = "com|org|net|io|co|uk|us|ca|au|nz|ie|de|fr|es|it|nl|app|dev|ai|shop|store|info|biz|me|tv|xyz|online|site|blog|social";
const LINK = new RegExp(
  `\\b(?:https?:\\/\\/[^\\s<>"]+|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\\.)+(?:${TLDS})\\b(?:\\/[^\\s<>"]*)?)`,
  "gi",
);
const TRAILING = /[.,;:!?)\]}'"]+$/;
// Hashtags: # followed by letters, digits or underscores, with at least one letter.
const HASHTAG = /(^|[^\p{L}\p{N}_&/])#([\p{L}\p{N}_]*\p{L}[\p{L}\p{N}_]*)/gu;
// Mentions: @handle, or @handle.bsky.social style domains.
const MENTION = /(^|[^\p{L}\p{N}_@.])@([a-z0-9_](?:[a-z0-9_.-]*[a-z0-9_])?)/giu;

export function findLinks(text: string): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(LINK)) {
    const start = m.index ?? 0;
    // Skip the domain part of an email address.
    if (start > 0 && text[start - 1] === "@") continue;
    const value = m[0].replace(TRAILING, "");
    if (!value.includes(".")) continue;
    out.push({ start, end: start + value.length, value });
  }
  return out;
}

export function findHashtags(text: string): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(HASHTAG)) {
    const start = (m.index ?? 0) + (m[1]?.length ?? 0);
    const value = `#${m[2]}`;
    if (insideLink(text, start)) continue;
    out.push({ start, end: start + value.length, value });
  }
  return out;
}

export function findMentions(text: string): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(MENTION)) {
    const start = (m.index ?? 0) + (m[1]?.length ?? 0);
    const value = `@${m[2]}`.replace(/[.-]+$/, "");
    out.push({ start, end: start + value.length, value });
  }
  return out;
}

function insideLink(text: string, index: number): boolean {
  return findLinks(text).some((l) => index > l.start && index < l.end);
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function graphemes(text: string): string[] {
  return Array.from(segmenter.segment(text), (s) => s.segment);
}

// X counts most Latin, Cyrillic, Greek and similar characters (and some
// punctuation) as 1 and everything else, including emoji, as 2.
function xWeight(grapheme: string): number {
  const cp = grapheme.codePointAt(0) ?? 0;
  if (grapheme.length > 1 && cp > 0xffff) return 2; // emoji and other astral characters
  if (/\p{Extended_Pictographic}/u.test(grapheme)) return 2;
  if (cp <= 0x10ff || (cp >= 0x2000 && cp <= 0x200d) || (cp >= 0x2010 && cp <= 0x201f) || (cp >= 0x2032 && cp <= 0x2037)) return 1;
  return 2;
}

const X_LINK_LENGTH = 23;

/** The length of `text` as `network` counts it. */
export function countLength(text: string, network: Network): number {
  const counting = RULES[network].counting;
  if (counting === "chars") return text.length;
  if (counting === "graphemes") return graphemes(text).length;
  let total = 0;
  let last = 0;
  for (const link of findLinks(text)) {
    for (const g of graphemes(text.slice(last, link.start))) total += xWeight(g);
    total += X_LINK_LENGTH;
    last = link.end;
  }
  for (const g of graphemes(text.slice(last))) total += xWeight(g);
  return total;
}

/** Bytes this string takes as UTF-8 (AT Protocol facets index by bytes). */
export function utf8Length(text: string): number {
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}
