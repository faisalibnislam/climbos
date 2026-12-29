// What starting a test for a job or for everyday life asks for, shared by the server, which refuses with these sentences, and the New test form, which shows them before the start.
// A CV is a document (doc-words.ts) and a speech a text met part by part (writing-words.ts), so only what is their own stands here.
import { graphemes, kindFor, siteAsOf, words, type SiteAs, type SubjectType } from "@climbos/engine";

/** The longest message, the longest line on who gets something or which job it is, and the longest job ad, in characters. */
export const MOST_MESSAGE = 5000, MOST_TO = 200, MOST_AD = 20_000;
export const NO_EVERYDAY = "This Mac’s climbOS app can’t play this type of test yet. Update it, or run the test on climbOS servers.";
export const NO_TASK_EVERYDAY = "This type of test has no task. Leave it out.";
/** What each of them may be told beyond its text. What an email may be told besides is the server's to say. */
export const OWN_FIELDS: Partial<Record<string, readonly string[]>> = { application: ["role"], message: ["form", "inbox", "to"], invitation: ["form", "to"], speech: ["fromName", "to"], cv: ["role", "ad"] };
/** Those of something shown on a page of its own: a message on a phone, a card, a fundraiser. */
const ON_PAGE: Partial<Record<string, readonly string[]>> = { message: ["form", "fromName", "to"], invitation: ["form", "fromName", "to"], fundraiser: [] };
export type EverydayAsked = { type: string; text?: string; link?: string; files: readonly unknown[]; fields: Record<string, string | undefined> };

/** Whether this is a visit to a website that is something to whoever opens it: a portfolio always, a fundraiser when it is given as a link. */
export function visitAs(s: { type: string; text?: string; link?: string; files?: readonly unknown[] } | undefined): SiteAs | null {
  const as = siteAsOf(s?.type);
  return !as || (as === "fundraiser" && !s!.link?.trim()) ? null : as;
}
/** Why such a visit can't start, but for whether its address is one. */
export const visitTrouble = (s: { type: string; text?: string; link?: string; files?: readonly unknown[] }): string | null =>
  s.type === "portfolio" && !s.link?.trim() ? "Type the portfolio’s address." : s.text?.trim() || s.files?.length ? (s.type === "portfolio" ? "A portfolio is opened at its address. Leave out text and files." : "Add the fundraiser’s address or its text and pictures, not both.") : null;

const FORMS: Partial<Record<string, readonly string[]>> = { message: ["phone", "email"], invitation: ["email", "card"] };
/** Why a message, an invitation, a fundraiser or an application can't start, by what is its own, or null. What an email needs is asked apart. */
export function everydayTrouble({ type, text, link, files, fields }: EverydayAsked): string | null {
  const forms = FORMS[type], email = Boolean(kindFor({ type: type as SubjectType, fields: fields as Record<string, string> }).inbox);
  if (forms && fields.form && !forms.includes(fields.form)) return `form: use ${forms.join(" or ")}.`;
  if (type === "message" && fields.inbox && fields.inbox !== "personal" && fields.inbox !== "work") return "inbox: use personal or work.";
  if (graphemes((fields.to ?? "").trim()) > MOST_TO) return "Say who it is for in 200 characters or fewer.";
  if (graphemes((fields.role ?? "").trim()) > MOST_TO) return "Name the job in 200 characters or fewer.";
  if (email || !Object.hasOwn(ON_PAGE, type)) return null;
  const known = ON_PAGE[type]!, other = Object.keys(fields).find((k) => !known.includes(k) && k !== "brand" && k !== "seed" && k !== "named");
  if (other) return known.length ? `This test can’t use ${other}. Use ${known.join(", ")}.` : `This test can’t use ${other}.`;
  if (type === "message") {
    if (files.length || link) return "A message is its text. Leave out files and links.";
    if (!words(text ?? "")) return "Type or paste the message.";
    return graphemes(text!.trim()) > MOST_MESSAGE ? "The message is over 5,000 characters." : null;
  }
  if (link) return "A card is its picture or its text. Leave out the link.";
  return !words(text ?? "") && !files.length ? (type === "invitation" ? "Add a picture of the card or type its text." : "Add the fundraiser’s address, or its text or a picture.") : null;
}
/** The fields of such a test as they are kept: each on one line, and nothing empty. */
export const everydayFields = (fields: Record<string, string | undefined>, names: readonly string[], line: (t: string) => string): Record<string, string> => Object.fromEntries(names.map((k) => [k, line(fields[k] ?? "")]).filter(([, v]) => v));
