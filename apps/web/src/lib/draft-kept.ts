"use client";
// The form of New test when its page is loaded again: all of it but the texts, films and pictures that this browser's database keeps (works.ts), for this tab and until the tab is closed.
import { startable } from "@climbos/engine";
import { blank, type Draft, type DraftFile, type DraftSubject } from "@/screens/app";
import { isIdeas } from "./idea-words";
import { isMedia } from "./media-words";
import { draftPlace, hasLeft } from "./works-kept";
import { isWriting } from "./writing-words";

/** `link` is what the page was opened with, but for its step: what it asks for is in the form already. */
type Kept = { at: number; link: string; draft: Draft };
/** climbOS throws a file away that no test used for a day. */
const DAY = 24 * 60 * 60 * 1000;
/** Types whose text and pictures are in the database. Only which of its forms was shown is kept here, and the rest is asked for there. */
const inDatabase = (type: DraftSubject["type"]) => isWriting(type) || isMedia(type) || isIdeas(type);
const bare = (s: DraftSubject): DraftSubject => (inDatabase(s.type) ? { type: s.type, title: "", text: "", files: [], ...(s.fields?.form ? { fields: { form: s.fields.form } } : {}) } : s);

export function keepDraft(user: string, team: string, link: string, d: Draft) {
  const place = draftPlace(user, team), others = Object.fromEntries(Object.entries(d.others ?? {}).filter(([type]) => !inDatabase(type as DraftSubject["type"])));
  if (hasLeft(`${user}:`)) return;
  const kept: Kept = { at: Date.now(), link, draft: { ...d, subject: d.subject && bare(d.subject), others: Object.keys(others).length ? others : undefined, versions: d.versions?.filter((v) => !inDatabase(v.type)) } };
  // One that doesn't fit any more would come back as it was before, which is worse than not at all.
  try { sessionStorage.setItem(place, JSON.stringify(kept)); } catch { try { sessionStorage.removeItem(place); } catch { /* a browser that keeps nothing */ } }
}
/** A file climbOS doesn't have. The browser forgets a chosen file with the page, so only the person can choose it again. */
function fileAgain(f: DraftFile, old: boolean): DraftFile {
  // One that was being read for its blanks is read on the test server.
  if (f.refused || (f.id && !old)) { const { reading: _, ...known } = f; return known; }
  return { key: f.key, name: f.name, mime: f.mime, size: f.size, progress: 0, refused: true, error: `Choose this file again. ${f.id ? "It was kept for a day." : "It hadn’t arrived when the page was loaded again."}` };
}
/** The form as it was when the page was loaded again, and the link it was opened with. */
export function keptDraft(user: string, team: string): Pick<Kept, "link" | "draft"> | null {
  try {
    const { at, link, draft: d } = JSON.parse(sessionStorage.getItem(draftPlace(user, team))!) as Kept;
    if (d.type && d.type !== "website" && !startable(d.type)) return null;
    // Those of a test that is started again belong to the first one, and stay as long as it does.
    const old = !d.again && Date.now() - at > DAY, whole = (s: DraftSubject): DraftSubject => ({ ...s, files: s.files.map((f) => fileAgain(f, old)) });
    return { link, draft: { ...blank(), ...d, reloaded: true, ...(d.subject ? { subject: whole(d.subject) } : {}), ...(d.others ? { others: Object.fromEntries(Object.entries(d.others).map(([type, s]) => [type, whole(s)])) } : {}), ...(d.versions ? { versions: d.versions.map(whole) } : {}) } };
  } catch { return null; }
}
