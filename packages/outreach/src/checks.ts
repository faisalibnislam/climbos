// Pre-send checks for cold email: what blocks a send, and what only warns.
//
// Adapted from Sellbird (AGPL-3.0, https://github.com/ethanplusai/sellbird,
// Copyright Voyage Studios LLC dba Sellbird; sellbird/gate.py pre_send_check
// and BANNED_PHRASES, email_style.py) and Warmbly's content lint (Apache-2.0,
// https://github.com/warmbly/warmbly, internal/pkg/warmlint/lint.go trigger
// terms). Ported to TypeScript and changed: climbOS blocks only what would
// make an email wrong or unlawful (unfilled merge tags, an empty message, a
// missing postal address or unsubscribe line) and shows the rest as advice in
// the editor.

export type CheckLevel = "block" | "warn";
export type CheckResult = { level: CheckLevel; code: string; message: string };

/** {{ tag }} or {tag} left in the final text (Sellbird's unrendered-tag pattern). */
const UNFILLED = /\{\{\s*[\w.]+\s*(\|[^{}]*)?\}\}|(?<!\{)\{\s*\w+\s*\}(?!\})|\[(first ?name|company|name)\]/i;

/** Sellbird's BANNED_PHRASES (gate.py). */
export const BANNED_PHRASES = [
  "act now", "buy now", "click here", "click below", "limited time", "limited offer", "exclusive deal", "special offer",
  "risk-free", "no obligation", "100% free", "make money", "double your", "guaranteed results", "winner", "congratulations",
  "i hope this finds you well", "hope this email finds you well", "i hope this email finds you", "picture this",
  "what if i told you", "in today's fast-paced world", "game-changer", "game changer", "cutting-edge solution",
  "revolutionize your", "unlock your", "supercharge your", "as an ai", "i'm an ai", "i am an ai", "as a language model",
] as const;

/** Warmbly's trigger words (warmlint), matched as whole words. */
export const TRIGGER_WORDS = [
  "free", "guarantee", "guaranteed", "winner", "congratulations", "cash", "prize", "cheap", "discount", "viagra", "casino",
  "loan", "credit", "bitcoin", "crypto", "urgent", "bonus", "promo", "refinance", "mortgage", "investment", "deal", "sale",
  "income", "earnings", "clearance",
] as const;

const LINK = /\bhttps?:\/\/[^\s<>"')]+/gi;
const HTML_TAG = /<\/?(a|div|p|br|span|img|table|b|i|strong|em|h[1-6]|ul|ol|li)\b[^>]*>/i;

export type PreSendInput = {
  subject: string;
  body: string;
  /** The first email of a sequence (stricter length advice). */
  first: boolean;
  /** Text that must appear in every email (the postal address). */
  postalAddress: string;
  unsubscribeUrl?: string | null;
  /** Links the sender may use without a warning (their own site). */
  ownDomains?: string[];
};

const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;

/** Checks one rendered email. Anything with level "block" must not be sent. */
export function preSendChecks(e: PreSendInput): CheckResult[] {
  const out: CheckResult[] = [];
  const text = `${e.subject}\n${e.body}`;
  if (!e.subject.trim()) out.push({ level: "block", code: "empty_subject", message: "The email has no subject." });
  if (!e.body.trim()) out.push({ level: "block", code: "empty_body", message: "The email has no message." });
  const tag = UNFILLED.exec(text);
  if (tag) out.push({ level: "block", code: "unfilled_tag", message: `A merge field wasn't filled in: ${tag[0]}.` });
  if (e.postalAddress.trim() && !e.body.includes(e.postalAddress.trim())) out.push({ level: "block", code: "no_address", message: "The email doesn't end with your postal address." });
  if (e.unsubscribeUrl && !e.body.includes(e.unsubscribeUrl)) out.push({ level: "block", code: "no_unsubscribe", message: "The email has no way to opt out." });

  const lower = text.toLowerCase();
  const banned = BANNED_PHRASES.filter((p) => lower.includes(p));
  if (banned.length) out.push({ level: "warn", code: "banned_phrase", message: `Spam filters and readers dislike "${banned[0]}".` });
  const triggers = TRIGGER_WORDS.filter((w) => new RegExp(`\\b${w}\\b`, "i").test(text));
  if (triggers.length >= 3) out.push({ level: "warn", code: "trigger_words", message: `Several words spam filters watch for: ${triggers.slice(0, 3).join(", ")}.` });
  if (e.subject.length > 90) out.push({ level: "warn", code: "long_subject", message: "Keep the subject under 90 characters." });
  if (e.subject && e.subject === e.subject.toUpperCase() && /[A-Z]{4}/.test(e.subject)) out.push({ level: "warn", code: "caps_subject", message: "Don't write the subject in capitals." });
  if (/[!?]{2,}/.test(e.subject)) out.push({ level: "warn", code: "punctuation", message: "Avoid stacked punctuation like !! in the subject." });
  // The body without the footer: what the person wrote.
  const own = e.body.split(/\n--\n/)[0] ?? e.body;
  const limit = e.first ? 160 : 120;
  if (words(own) > limit) out.push({ level: "warn", code: "long_body", message: `Short emails get more replies: this one has ${words(own)} words (aim for under ${limit}).` });
  const links = (own.match(LINK) ?? []).filter((l) => !(e.ownDomains ?? []).some((d) => l.toLowerCase().includes(d.toLowerCase())));
  if ((own.match(LINK) ?? []).length > 1) out.push({ level: "warn", code: "links", message: "More than one link makes a cold email look like marketing." });
  else if (links.length && e.first) out.push({ level: "warn", code: "first_link", message: "A link in the first email lowers inbox placement. Save it for a follow-up." });
  if (HTML_TAG.test(own)) out.push({ level: "warn", code: "html", message: "The email is sent as plain text, so HTML tags will show as typed." });
  return out;
}

export const blocks = (r: CheckResult[]) => r.filter((x) => x.level === "block");
