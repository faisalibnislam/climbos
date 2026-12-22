// What a team pastes or uploads about its real customers, made safe to show Claude: email addresses, phone numbers and
// links that carry a query string (often an id or a token) are taken out, and the rest is cut to a size Claude reads well.
import { cutUnits } from "./post.ts";

/** The most of it Claude reads. */
export const MOST_EVIDENCE = 60_000;
const GONE = "[removed]";

// Every part has a limit, so a long run of letters with no space costs little to check.
const LINK = /\b(?:https?:\/\/|www\.)[^\s<>"'()?]{0,2048}\?[^\s<>"'()]{1,2048}/giu;
const EMAIL = /[\p{L}\p{N}._%+-]{1,64}@[\p{L}\p{N}-]{1,63}(?:\.[\p{L}\p{N}-]{1,63}){1,8}/gu;
// Digits with the usual separators. Only spaces and tabs join them, so numbers on separate lines stay apart.
const PHONE = /(?<![\p{L}\p{N}+(])\+?\(?\d[\d \t().-]{5,40}\d(?![\p{L}\p{N}])/gu;
/** Numbers that look like a phone number but are dates or spans of years. */
const NOT_A_PHONE = [/^\d{4}[-.]\d{1,2}[-.]\d{1,2}$/, /^\d{1,2}[-.]\d{1,2}[-.]\d{2,4}$/, /^(?:19|20)\d\d[ \t]*-[ \t]*(?:19|20)\d\d$/];

/** Cut at the last space before the limit; text without spaces, such as Chinese, is cut at the limit itself. */
const clip = (t: string) => { const cut = t.slice(0, MOST_EVIDENCE + 1).replace(/\s+\S*$/u, ""); return cut.length <= MOST_EVIDENCE ? cut : cutUnits(t, MOST_EVIDENCE); };

/** The text without contact details, clipped at a word. `removed` counts what was taken out. */
export function cleanEvidence(text: string): { text: string; removed: number } {
  let removed = 0;
  const take = () => { removed++; return GONE; };
  const cleaned = text.replace(LINK, take).replace(EMAIL, take).replace(PHONE, (m) => {
    const digits = m.replace(/\D/g, "").length;
    return digits < 7 || digits > 15 || NOT_A_PHONE.some((r) => r.test(m)) ? m : take();
  }).trim();
  return { text: cleaned.length <= MOST_EVIDENCE ? cleaned : clip(cleaned), removed };
}
