// From Copy desk to a visitor test: New test with the text filled in. The two tools know nothing of each other, so only the text goes over: not the brief, the aim, the reasons or the project.
import { subjectOf, type CopyForm } from "@climbos/engine";
import { blank, type Draft, type DraftSubject } from "@/screens/app";
import { pickType } from "./pick-type";

/** The types of test that take a pasted text of this kind. */
export const COPY_TESTS: Record<CopyForm, readonly DraftSubject["type"][]> = { email: ["newsletter", "coldEmail", "productEmail"], ad: ["socialAd"], post: ["socialPost"], page: ["page"], other: ["page", "onePager"] };
/** The form of New test with this text. An email's subject line has a field of its own there: `subject` is one that was chosen for a text without any. */
export function testOf(type: DraftSubject["type"], form: CopyForm, text: string, subject: string | null): Draft {
  const line = form === "email" ? subjectOf(text) : null;
  return { ...pickType(blank(), type), subject: { type, title: line?.words ?? subject ?? "", text: line?.body ?? text, files: [], ...(type === "onePager" ? { fields: { from: "text" } } : {}) } };
}
