import type { ProfileField, SourcedItem } from "./types";

// Quotes: every value cites a short snippet that is in its page's text. These
// helpers cut a snippet around a match and check that a model's quote is
// really in the text (case, spacing and quote marks ignored).

export const MAX_QUOTE = 180;

/** Text compared loosely: lowercased, accents kept, quotes and dashes unified, spaces collapsed. */
export function looseText(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’‚‛`´]/g, "'")
    .replace(/[“”„‟«»]/g, '"')
    .replace(/[‐‑‒–—―]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

/** A snippet of `line` around [start, end), at most MAX_QUOTE characters, cut on word boundaries. */
export function snippet(line: string, start = 0, end = line.length): string {
  const text = line.replace(/\s+/g, " ").trim();
  if (text.length <= MAX_QUOTE) return text;
  const mid = Math.floor((start + end) / 2);
  let a = Math.max(0, mid - Math.floor(MAX_QUOTE / 2));
  let b = Math.min(text.length, a + MAX_QUOTE);
  a = Math.max(0, b - MAX_QUOTE);
  if (a > 0) a = text.indexOf(" ", a) + 1 || a;
  if (b < text.length) b = text.lastIndexOf(" ", b) > a ? text.lastIndexOf(" ", b) : b;
  return text.slice(a, b).trim();
}

/**
 * The line of `lines` that holds `quote` (loosely), as written on the page, or null. Short quotes (under 3
 * words or 12 characters) don't count: they could be anywhere.
 */
export function findQuote(lines: readonly string[], quote: string): string | null {
  const q = looseText(quote).replace(/^["'\s.…]+|["'\s.…]+$/g, "");
  if (q.length < 12 || q.split(" ").length < 3) return null;
  for (const l of lines) {
    const t = looseText(l);
    const i = t.indexOf(q);
    if (i >= 0) return snippet(l.replace(/\s+/g, " ").trim(), i, i + q.length);
  }
  // A quote across two lines.
  for (let k = 0; k + 1 < lines.length; k++) {
    const joined = `${lines[k]} ${lines[k + 1]}`;
    const i = looseText(joined).indexOf(q);
    if (i >= 0) return snippet(joined.replace(/\s+/g, " ").trim(), i, i + q.length);
  }
  return null;
}

/** True when the value or its quote is present: a sourced item has a URL, a quote and a value. */
export function isSourced(i: Partial<SourcedItem> | null | undefined): i is SourcedItem {
  return !!i && typeof i.value === "string" && i.value.trim().length > 0 && typeof i.url === "string" && /^https?:\/\//.test(i.url) && typeof i.quote === "string" && i.quote.trim().length > 0;
}

/** A field with only its sourced items, or null when none is left (no field without a source). */
export function sourcedField(f: ProfileField | null | undefined): ProfileField | null {
  if (!f) return null;
  const items = f.items.filter(isSourced).map((i) => ({ value: i.value.trim(), url: i.url, quote: i.quote.trim().slice(0, MAX_QUOTE + 20) }));
  return items.length ? { ...f, items } : null;
}

/** Items without repeats (by value, loosely), first one kept. */
export function uniqueItems(items: readonly SourcedItem[]): SourcedItem[] {
  const seen = new Set<string>();
  return items.filter((i) => {
    const k = looseText(i.value);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Strips emails and phone numbers from a quote (job posts can carry a recruiter's). */
export function scrubQuote(s: string): string {
  return s.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]").replace(/\+?\d[\d ()/.-]{7,}\d/g, "[phone]");
}
