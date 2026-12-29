// What the New test forms hold for a deck, a proposal, a one-pager and a job post: why a test can't start yet, what is sent when it does,
// and the form for testing one again. No React here. The sentences are the server's own (doc-words.ts). A press release is an email (new-test-email.tsx).
import { DOCX, docScene, FORMS, isPicture, JOB_HOURS, JOB_WHERE, KINDS, MOST_SHEETS, PPTX, readJob, textDoc, webAddress, words, type Setup, type Subject, type SubjectType } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import type { Draft, DraftFile, DraftSubject } from "@/screens/app";
import { cutNote, docTrouble, isPaper } from "./doc-words";

/** Whether this type has one of the forms here. */
export const hasDocForm = (type: SubjectType) => docScene(type) !== undefined;
const field = (s: DraftSubject, name: string) => (s.fields?.[name] ?? "").trim();
/** Whether a proposal or one-pager is pasted. The form keeps a file put aside, and the other way round. */
export const byText = (s: DraftSubject) => (s.type === "proposal" || s.type === "onePager" || s.type === "cv") && (field(s, "from") ? field(s, "from") === "text" : !s.files.length && s.text.trim() !== "");
const filesOf = (s: DraftSubject) => (s.type === "jobPost" || byText(s) ? [] : s.files);
const textOf = (s: DraftSubject) => (s.type === "jobPost" || byText(s) ? s.text.trim() : "");

/** The file a document test shows, or none when its text is pasted. */
export const fileOf = (s: DraftSubject): DraftFile | undefined => (isPaper(s.type) ? filesOf(s).find((f) => !f.refused) : undefined);

/** What people search for: what was typed, or until then the job in the title, as the server reads it. */
export function searchedFor(s: DraftSubject): string {
  const { term: typed, ...fields } = s.fields ?? {};
  return typed ?? readJob({ type: "jobPost", title: s.title, files: [], fields } as Subject).term;
}
/** What is chosen in a row of choices. The first one shows as chosen until another is, so it is also what is sent. */
export const chosenOf = <T extends string>(s: DraftSubject, name: string, all: readonly T[]): T => all.find((x) => x === field(s, name)) ?? all[0]!;
/** The same for a row that starts with “Not said”: what was chosen, or "". */
export const saidOf = <T extends string>(s: DraftSubject, name: string, all: readonly T[]): T | "" => all.find((x) => x === field(s, name)) ?? "";

function fieldsOf(s: DraftSubject): Record<string, string> {
  const fields: Record<string, string> = s.type === "cv" ? { role: field(s, "role"), ad: field(s, "ad"), seed: field(s, "seed") } : s.type === "jobPost"
    ? { company: field(s, "company"), place: field(s, "place"), pay: field(s, "pay"), /* Nothing is sent that nobody said. */ where: saidOf(s, "where", JOB_WHERE), hours: saidOf(s, "hours", JOB_HOURS), term: searchedFor(s).trim(), wanted: field(s, "wanted"), seed: field(s, "seed"), boardOf: field(s, "boardOf") }
    : { sender: field(s, "sender"), ...(s.type === "onePager" ? { form: chosenOf(s, "form", FORMS), points: field(s, "points") } : {}), seed: field(s, "seed") };
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v));
}

/** Why such a test can't start yet, or null: one thing at a time, waiting for the upload last, so the rest can be typed meanwhile. */
export function docWhy(d: Draft): string | null {
  const s = d.type && d.subject?.type === d.type && hasDocForm(d.type) ? d.subject : undefined;
  if (!s) return null;
  const files = filesOf(s);
  if (files.some((f) => f.refused)) return "Remove the files that can’t be used.";
  if (files.some((f) => f.error)) return "Try the failed uploads again, or remove them.";
  const trouble = docTrouble({ type: s.type, title: s.title, text: textOf(s), files, fields: fieldsOf(s) });
  if (trouble) return trouble;
  if (!words(s.title)) return `Type a name for this ${KINDS[s.type]!.noun}.`;
  return files.some((f) => !f.id) ? "Wait for the files to finish uploading." : null;
}

/** Said under a PowerPoint or Word file, which people see as words and pictures. */
export const NO_DESIGN = "People will see its words and pictures without the design. For the real look, export a PDF.";
/** What to know about what was added, before anyone pays: that its design is left out, and that its last pages may be. */
export function docNotes(s: DraftSubject): string[] {
  const text = textOf(s), file = filesOf(s).find((f) => !f.refused);
  if (!file && !text) return [];
  // How many pages a file has is only known once the server has read it.
  const total = !file ? textDoc(text).total : isPicture(file.mime) ? 1 : null, cutOff = cutNote(s.type, total);
  return [...(file && (file.mime === PPTX || file.mime === DOCX) ? [NO_DESIGN] : []), ...(cutOff ? [cutOff] : [])];
}
export { MOST_SHEETS };

export type DocStart = { url: string; quick?: true; subject: { type: DraftSubject["type"]; title: string; text?: string; files: string[]; fields: Record<string, string> } };
/** The parts of tests.start such a test adds. */
export function docStart(d: Draft & { subject: DraftSubject }): DocStart {
  const s = d.subject, text = textOf(s);
  return { url: d.address, quick: d.kind === "quick" || undefined, subject: { type: s.type, title: cut(s.title.trim(), 200), ...(text ? { text } : {}), files: filesOf(s).flatMap((f) => (f.id ? [f.id] : [])), fields: fieldsOf(s) } };
}

/** What climbOS adds when such a test starts. The person typed the rest. `seed` stays, so a job post is met in the same places. */
const ADDED = ["brand", "board", "boardBy", "boardOf", "clock"];
/** "Test again": the form with what was typed and the same file. A job post names the earlier test (`uuid`), so it is met among the same other posts. */
export function docAgain(s: Subject, uuid?: string): DraftSubject {
  const fields = Object.fromEntries(Object.entries(s.fields).filter(([k]) => !ADDED.includes(k)));
  const files = isPaper(s.type) ? s.files.map((f): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1 })) : [];
  return { type: s.type, title: s.title, text: s.text ?? "", files, fields: { ...fields, ...(s.type === "jobPost" && uuid ? { boardOf: uuid } : {}) } };
}
