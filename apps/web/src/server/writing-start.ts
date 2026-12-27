// Starting a test of a novel, a script or an article. The person's browser read their file and stored its parts as one JSON file, with the pictures of the first look beside it.
// That browser is a stranger's, so the server reads the work again, counts it itself and refuses what no test could play. Nothing here is paid for.
import "server-only";
import { isPicture, onlyWritten, readMaterial, WORK_FORMS, type Material, type ReadPart, type Subject } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import { MATERIAL } from "@climbos/cloud/uploads";
import { oneLine } from "@/lib/subject-lines";
import { bytesOf, fairParts, formOf, isWriting, kindOfWork, MOST_GENRE, MOST_LINE, MOST_TITLE, NO_WORK, ORDERS, SAME_WORKS, workTrouble } from "@/lib/writing-words";
import { CloudError } from "./cloud";
import { filesOf, readFiles, scenePicture, type Here } from "./files";
import type { Shape } from "./social-start";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
const unread = (why: string) => bad(`This work can’t be read: ${why}`);
/** A subject ready to start, and what an estimate needs to know of its parts. `looks`: its readers first meet it among others. */
export type Work = { subject: Subject; form: string; parts: ReadPart[]; looks: boolean; /** How long something watched or heard is. Somebody has to write it down first, which has a price of its own. */ seconds?: number };

function materialOf(bytes: Uint8Array): Material {
  let json: unknown;
  try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { return unread("it isn’t a file climbOS made."); }
  try { return readMaterial(json); } catch (e) { return bad(e instanceof Error ? e.message : "This work can’t be read."); }
}
/** One work as it was asked for, checked against its own file. */
async function workOf(here: Here, { s, ids }: Shape): Promise<Work> {
  const type = s.type as Subject["type"], given = s.fields ?? {};
  if (!isWriting(type)) return bad(NO_WORK);
  const forms: readonly string[] = WORK_FORMS[type], form = formOf({ type, fields: given });
  if (given.form !== undefined && !forms.includes(given.form)) return bad(`form: use ${forms.slice(0, -1).join(", ")} or ${forms.at(-1)}.`);
  const files = await filesOf(here, ids), own = files.filter((f) => f.mime === MATERIAL);
  if (own.length !== 1 || files.some((f) => f !== own[0] && !isPicture(f.mime))) return bad(NO_WORK);
  const bytes = await readFiles(here, files), read = materialOf(bytes[files.indexOf(own[0]!)]!), m = onlyWritten(read);
  files.forEach((f, i) => { if (isPicture(f.mime)) scenePicture(f, bytes[i]!); });
  // Writing is only words. Anything else in it, such as a picture or a note for some, would be shown to readers and paid for, and nobody was told. The host that plays it leaves it out as well.
  if (m.unit !== "words" || read.pieces.some((p, i) => Object.keys(p).some((k) => !(k in m.pieces[i]!)))) return unread("it isn’t written.");
  const { words, why } = workTrouble(m.pieces, type, form);
  if (why) return bad(why);
  if (!fairParts(m.pieces)) return unread("a part is too long to read in one go.");
  if (m.first && (m.first.orders.length > ORDERS || m.first.orders.some((o) => !files.some((f) => f.name === o.picture && isPicture(f.mime))))) return unread("a picture of its first look is missing.");
  const line = cut(oneLine(given.line ?? ""), MOST_LINE), genre = cut(oneLine(given.genre ?? ""), MOST_GENRE);
  return {
    subject: { type, title: cut(oneLine(s.title ?? ""), MOST_TITLE), files, fields: { form, ...(line ? { line } : {}), ...(genre ? { genre } : {}), words: String(words) } },
    form, parts: m.pieces.map((p) => ({ bytes: bytesOf(p.text) })), looks: Boolean(m.first && kindOfWork(type, form).reads?.first),
  };
}
/** The work of a test, or every version of it. The first one's trouble is told first, whichever was read soonest. */
export async function worksOf(here: Here, shapes: Shape[]): Promise<Work[]> {
  const got = (await Promise.allSettled(shapes.map((s) => workOf(here, s)))).map((r) => { if (r.status === "rejected") throw r.reason; return r.value; });
  if (got.some((w) => w.form !== got[0]!.form)) return bad("Every version must be the same kind of text.");
  // What readers get decides, so another file name doesn't make a version different.
  const seen = got.map((w) => JSON.stringify([w.subject.title, w.subject.fields, w.parts, w.subject.files.map((f) => f.size)]));
  if (new Set(seen).size < seen.length) return bad(SAME_WORKS);
  return got;
}
