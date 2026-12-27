// Starting a test of a quick look, an idea, a price list or a shelf. The person's browser made its pictures small and drew the shelf, and stored each as a file of its own.
// That browser is a stranger's, so the server reads all of it again and measures the pictures itself: what they cost follows their size. Nothing here is paid for.
import "server-only";
import { isPicture, MOST_CLOSE, readShelf, type Subject, type SubjectFile } from "@climbos/engine";
import { closePicture, MOST_PICTURE, shelfPicture } from "@climbos/cloud/uploads";
import { CLOSE, fieldsSent, formsOf, IDEA_SIDE, ideasForm, ideaTrouble, isIdeas, isTyped, LOOK_SIDE, partsOf, SHELF, versionsIn, type Given } from "@/lib/idea-words";
import { sameVersions } from "@/lib/same-versions";
import { oneLine } from "@/lib/subject-lines";
import { CloudError } from "./cloud";
import { filesOf, readFiles, scenePicture, type Here, type Size } from "./files";
import type { Shape } from "./social-start";
import type { Work } from "./writing-start";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
const unread = (why: string) => bad(`The shelf can’t be read: ${why}`);
const ORDERS = 6;
/** The pictures of a shelf are found by their names, so each has to be there once, and nothing else may be: whatever else is in it would be shown to people, and nobody was told. */
function checkShelf(subject: Subject, files: SubjectFile[], sizes: Size[]) {
  const names = new Set(files.map((f) => f.name)), { things } = readShelf(subject), whole = Array.from({ length: ORDERS }, (_, i) => shelfPicture(i + 1)), known = new Set([...whole, ...things.flatMap((t) => Array.from({ length: MOST_CLOSE }, (_, i) => closePicture(t.id, i + 1)))]);
  if (names.size !== files.length || files.some((f) => !known.has(f.name))) unread("there is something in it that climbOS didn’t make.");
  // Without any picture it is told in words, which everybody gets anyway.
  if (files.length && whole.some((n) => !names.has(n))) unread("one of its six pictures is missing.");
  files.forEach((f, i) => { const most = whole.includes(f.name) ? SHELF : CLOSE, { width, height } = sizes[i]!; if (width > most.width || height > most.height) unread("one of its pictures is too large."); });
}
/** One of them as it was asked for, checked against its own files. */
async function ideaOf(here: Here, { s, ids, text }: Shape): Promise<Work> {
  const type = s.type as Subject["type"], given = s.fields ?? {};
  if (!isIdeas(type)) return bad("Choose what to test.");
  const form = ideasForm({ type, fields: given }), typed = isTyped(form), files = await filesOf(here, ids), title = oneLine(s.title ?? "").slice(0, 200), g: Given = { type, title: typed ? title || oneLine(text ?? "") : title, text: typed ? oneLine(text || title) : /* A logo, a poster or a screen is only its picture. */ type === "look" ? "" : text ?? "", pictures: type === "shelf" ? 0 : files.length, fields: given };
  if (typed && files.length) return bad(`A ${form} is typed, so leave the picture out.`);
  if (files.some((f) => !isPicture(f.mime))) return bad("Use a PNG, JPEG, WebP or GIF picture.");
  const why = ideaTrouble(g);
  if (why) return bad(why);
  if (files.some((f) => f.size > MOST_PICTURE)) return bad(`A picture can be ${MOST_PICTURE / 1_000_000} MB at most.`);
  const bytes = await readFiles(here, files), sizes = files.map((f, i) => scenePicture(f, bytes[i]!)), subject: Subject = { type, title: g.title, ...(g.text ? { text: g.text } : {}), files, fields: fieldsSent(g) };
  if (type === "shelf") checkShelf(subject, files, sizes);
  else { const most = type === "look" ? LOOK_SIDE : IDEA_SIDE; if (sizes.some((x) => Math.max(x.width, x.height) > most)) return bad(`The picture is too large. It can be ${most.toLocaleString("en-US")} pixels at most.`); }
  return { subject, form, parts: partsOf(subject, type === "shelf" ? [] : sizes), looks: false };
}
/** What the versions of one share: who knows it as what, and what stands around it. */
const SHARED: Record<string, { fields: string[]; why: string }> = {
  look: { fields: ["what"], why: "Every version must be the same thing." }, idea: { fields: ["about", "currency", "per"], why: "Every version must be asked about in the same way." }, shelf: { fields: ["what", "rivals"], why: "Every version must stand among the same things." },
};
/** What a test is of, or every version of it. The first one's trouble is told first, whichever was read soonest. */
export async function ideasOf(here: Here, shapes: Shape[]): Promise<Work[]> {
  const first = shapes[0]!, forms = shapes.map(({ s }) => ideasForm({ type: s.type as Subject["type"], fields: s.fields }));
  if (new Set(forms).size > 1 && shapes.every(({ s }) => formsOf(first.s.type as Given["type"]).includes(ideasForm({ type: s.type as Subject["type"], fields: s.fields })))) return bad("Every version must be the same kind of thing.");
  if (shapes.length > 1 && !versionsIn(first.s.type, forms[0]!)) return bad("Only looks, ideas, prices and packages can be compared as versions.");
  const got = (await Promise.allSettled(shapes.map((s) => ideaOf(here, s)))).map((r) => { if (r.status === "rejected") throw r.reason; return r.value; }), { fields, why } = SHARED[got[0]!.subject.type]!;
  if (got.some((w) => fields.some((k) => w.subject.fields[k] !== got[0]!.subject.fields[k]))) return bad(why);
  // What people get decides, so another file name doesn't make a version different.
  const seen = got.map((w) => JSON.stringify([w.subject.title, w.subject.text, w.subject.fields, w.subject.files.map((f) => f.size)]));
  const same = sameVersions(seen);
  return same ? bad(same) : got;
}
