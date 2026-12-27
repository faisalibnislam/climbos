// What New test and the web server both know of a written work: its limits, what its files are called, and the sentences that refuse one. No React here.
import { countWords, KINDS, MOST_IN_PIECE, MOST_LETTERS_IN_PIECE, tooLong, WORK_FORMS, workFormOf, type Subject, type SubjectType, type WritingForm } from "@climbos/engine";

export type WritingType = keyof typeof WORK_FORMS;
/** Whether a type is a work read part by part. */
export const isWriting = (type?: string): type is WritingType => type !== undefined && Object.hasOwn(WORK_FORMS, type);
/** The form of a work, or the type's first one when it names none it knows. */
export const formOf = (s: { type: SubjectType; fields?: Record<string, string> }): WritingForm => { const all: readonly string[] = WORK_FORMS[s.type as WritingType], f = s.fields?.form; return (f && all.includes(f) ? f : all[0]) as WritingForm; };
/** The kind of a work in this form. */
export const kindOfWork = (type: WritingType, form: string) => { const kind = KINDS[type]!; return kind.as?.({ type, title: "", files: [], fields: { form } }) ?? kind; };

/** What its files are called. The pictures of the first look are named in the work itself (`Material.first`), so they keep these names. */
export const WORK_FILE = "material.json", COVER_FILE = "cover.jpg", lookFile = (n: number) => `first-${n + 1}.jpg`;
/** The most orders a first look is drawn in. */
export const ORDERS = 6;
/** The longest title, line under it and genre a test is told. */
export const MOST_TITLE = 200, MOST_LINE = 300, MOST_GENRE = 60;

export const NO_WORK = "Add the text to test.", SAME_WORKS = "Make the versions different.";
/** The longest text a chat app reads: more doesn't stay whole in one chat, beside everybody's answers. */
export const MOST_BY_CHAT = 40_000;
export const TOO_LONG_FOR_CHAT = (words: number) => `A chat app reads up to ${MOST_BY_CHAT.toLocaleString("en-US")} words, and this text has ${words.toLocaleString("en-US")}. Let climbOS’s own Claude read it, on credits.`;
/** How long a work is, and why it can't be tested, or null. Asked of the parts that people will read, which put together are the text. The page asks while it is written, and the server again when it starts. */
export function workTrouble(parts: readonly { text: string }[], type: WritingType, form: string): { words: number; why: string | null } {
  const text = parts.map((p) => p.text).join(""), words = countWords(text), as = workFormOf({ type, fields: { form } })!, most = kindOfWork(type, form).reads!.steps;
  if (!words) return { words, why: NO_WORK };
  const why = tooLong(words, as, text.length) ?? (parts.length > most ? `This text comes to ${parts.length} parts and a test takes up to ${most}, so use a shorter piece of it.` : null);
  return { words, why };
}
/** Whether no part is larger than one step may be. The page lays them out itself, so only a work made some other way isn't. */
export const fairParts = (parts: readonly { text: string }[]) => parts.every((p) => p.text.length <= MOST_LETTERS_IN_PIECE && countWords(p.text) <= MOST_IN_PIECE);
/** How long a text is for an estimate. */
export const bytesOf = (text: string) => new TextEncoder().encode(text).length;
export type WorkSubject = Pick<Subject, "type" | "title" | "files" | "fields">;
