// What the New test forms hold for an application, a portfolio, a message, an invitation and a fundraiser: why a test can't start yet, what is sent when it does,
// and the form for testing one again. No React here. A CV has the form of a document (doc-draft.ts) and a speech that of a text (writing-draft.ts).
import { isEverydayType, kindFor, siteAsOf, webAddress, type Setup, type Subject, type SubjectType } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import { EMAILS } from "@climbos/cloud/uploads";
import type { Draft, DraftFile, DraftSubject } from "@/screens/app";
import { everydayFields, everydayTrouble, visitAs, visitTrouble } from "./everyday-words";
import { ADDRESS } from "./more-words";
import { addressWhy, oneLine } from "./subject-lines";

/** Whether this type has its form here. */
export const hasEverydayForm = (type?: SubjectType) => isEverydayType(type) && type !== "cv" && type !== "speech";
/** Whether it is met in an inbox, as its form says. */
export const byMail = (s: DraftSubject) => kindFor({ type: s.type, fields: s.fields }).inbox !== undefined;
/** Whether a fundraiser is given as a link. Until something is chosen it is, since most stand on the web already. */
export const byLink = (s: DraftSubject) => s.type === "portfolio" || (s.type === "fundraiser" && (s.fields?.from ? s.fields.from === "link" : !s.files.length && !s.text.trim()));
/** The files the way it is met can use: an email's own, or the pictures of a card. The others are kept for when it is changed back. */
export const usedFiles = (s: DraftSubject): DraftFile[] => (s.type === "message" && !byMail(s) ? [] : byLink(s) ? [] : s.files.filter((f) => EMAILS.includes(f.mime) === byMail(s)));

/** Why such a test can't start yet, or null: one thing at a time, in the order the form asks. */
export function everydayWhy(d: Draft): string | null {
  const s = d.type && d.subject?.type === d.type && hasEverydayForm(d.type) ? d.subject : undefined;
  if (!s) return null;
  if (byLink(s)) return visitTrouble({ type: s.type, link: s.link }) ?? (webAddress(s.link ?? "") ? null : s.link?.trim() ? "Check the address." : "Type the fundraiser’s address.");
  const files = usedFiles(s), mail = byMail(s), fields = s.fields ?? {}, { from: _, ...said } = fields;
  if (files.some((f) => f.refused)) return "Remove the files that can’t be used.";
  if (files.some((f) => f.error)) return "Try the failed uploads again, or remove them.";
  const trouble = everydayTrouble({ type: s.type, text: s.text, files, fields: mail ? said : everydayFields(said, ["form", "fromName", "to"], (t) => t.trim()) });
  if (trouble) return trouble;
  if (mail) {
    if (!s.title.trim()) return "Add the subject line.";
    const address = fields.fromAddress?.trim() ?? "";
    if (!address) return "Type the address this email is sent from.";
    if (!ADDRESS.test(address)) return addressWhy(s.type);
    if (!s.text.trim() && !files.length) return "Paste the email or add an .eml or .html file.";
    if ((s.text.trim() ? 1 : 0) + files.length > 1) return "Add one email: an .eml or .html file, or pasted text.";
  }
  return files.some((f) => !f.id) ? "Wait for the files to finish uploading." : null;
}

export type EverydayStart = { url: string; quick?: true; subject: { type: DraftSubject["type"]; title: string; text?: string; link?: string; files: string[]; fields: Record<string, string> } };
const MAIL = ["preview", "fromName", "fromAddress", "role", "form", "inbox", "to"], PAGE = ["form", "fromName", "to"];
/** The parts of tests.start such a test adds. What was typed for another way to meet it stays here. */
export function everydayStart(d: Draft & { subject: DraftSubject }): EverydayStart {
  const s = d.subject, quick = d.kind === "quick" || undefined, given = s.fields ?? {};
  if (byLink(s)) return { url: d.address, quick, subject: { type: s.type, title: "", link: webAddress(s.link ?? "") ?? s.link!.trim(), files: [], fields: {} } };
  const mail = byMail(s), text = s.text.trim(), files = usedFiles(s), names = mail ? MAIL.filter((k) => (s.type === "application" ? !["form", "inbox", "to"].includes(k) : k !== "role" && (k !== "inbox" || s.type === "message"))) : s.type === "fundraiser" ? [] : PAGE;
  // Nobody reads the name of a message or a card, so it is called by how it starts.
  const title = mail ? s.title.trim() : oneLine(text.replace(/^#+\s*/, "").split("\n")[0] ?? "") || files[0]?.name || "";
  return { url: d.address, quick, subject: { type: s.type, title: cut(title, mail ? 200 : 80), ...(text ? { text } : {}), files: files.flatMap((f) => (f.id ? [f.id] : [])), fields: { ...everydayFields(given, names, oneLine), ...(mail && text ? { format: "text" } : {}) } } };
}
/** "Test again" of something typed: the form with what was typed and the same files. */
export function everydayAgain(s: Subject): DraftSubject {
  const { brand: _brand, seed: _seed, format: _format, ...fields } = s.fields, mail = kindFor(s).inbox !== undefined;
  return { type: s.type, title: mail ? s.title : "", text: s.text ?? "", files: s.files.filter((f) => !f.source).map((f): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1 })), fields: s.type === "fundraiser" ? { ...fields, from: "text" } : fields };
}
/** The same of a visit to a website that is something to whoever opens it. Null for a plain website. */
export const visitAgain = (s: Pick<Setup, "siteAs" | "url">): Pick<Draft, "type" | "subject"> | null => {
  const type = siteAsOf(s.siteAs);
  return type ? { type, subject: { type, title: "", text: "", files: [], link: s.url, fields: {} } } : null;
};
/** The website a portfolio or a fundraiser stands on, where its test is kept. */
export const visitSite = (s: DraftSubject | undefined): string | null => (s && byLink(s) && visitAs(s) ? s.link! : null);
