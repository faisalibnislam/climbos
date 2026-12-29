// Starting a deck, proposal, one-pager or job post test, in two steps. `docChecked` refuses what can't be tested, and reads the team's own file to see that it is
// what it says. `docWritten` then asks for the other posts on a job post's site, the one paid call, which can't stop a start. A press release starts as an email (tests.ts).
import "server-only";
import { brandAt } from "./home";
import { randomBytes } from "node:crypto";
import { constants, inflateRawSync } from "node:zlib";
import { cutText, hostOf, isOffice, isPicture, KINDS, MOST_SHEETS, PDF, readJob, textDoc, untimed, webAddress, type JobAd, type Subject, type SubjectFile } from "@climbos/engine";
import { boardOf, fitBoard, HIDDEN_SLIDE, isPdf, officeInfo, officeRefusal, SLIDE, zipParts, type ZipPart } from "@climbos/scenes";
import { cutNote, docTrouble, isPaper } from "@/lib/doc-words";
import { oneLine } from "@/lib/subject-lines";
import { keptSoon, type Kept } from "./ad-start";
import { SECONDS, writtenBoard } from "./board";
import { cloud, CloudError } from "./cloud";
import { filesOf, readFiles, scenePicture, type Here } from "./files";
import type { Shape } from "./social-start";
import type { StartInput } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** What each test may be told. `brand`, `board`, `boardBy` and `clock` are set here when it starts. */
const CV = ["role", "ad", "seed"], PAPER = ["sender", "form", "points", "seed"], JOB = ["company", "place", "pay", "where", "hours", "term", "wanted", "seed", "boardOf"];
const list = (all: string[]) => `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`;

/** How much of a packed slide is unpacked to read its first tag, and the most that may become: a file from someone nobody knows can grow to gigabytes. */
const SLIDE_START = 2048, SLIDE_GROWN = 256 * 1024;
/** The first letters of a slide, or nothing when they can't be unpacked. */
function startOf(bytes: Uint8Array, p: ZipPart): string {
  const packed = bytes.subarray(p.at, p.at + Math.min(p.packed, SLIDE_START));
  try { return new TextDecoder().decode(p.method === 0 ? packed : inflateRawSync(packed, { finishFlush: constants.Z_SYNC_FLUSH, maxOutputLength: SLIDE_GROWN })); } catch { return ""; }
}
/** How many slides or pages a file shows, or null when only opening it would tell. Slides their owner hid don't count. A PDF that packs its pages away doesn't say, and nor does a Word file. */
export function sheetsIn(bytes: Uint8Array, mime: string): number | null {
  if (isPicture(mime)) return 1;
  if (mime !== PDF) return officeInfo(bytes)?.kind === "pptx" ? zipParts(bytes)!.filter((p) => SLIDE.test(p.name) && !HIDDEN_SLIDE.test(startOf(bytes, p))).length : null;
  const text = new TextDecoder("latin1").decode(bytes), pages = text.match(/\/Type\s*\/Page(?![A-Za-z])/g)?.length ?? 0;
  // A PDF saved again keeps its old pages in the file, so more than are shown is only a maybe.
  return /\/ObjStm\b/.test(text) || !pages || pages > MOST_SHEETS ? null : pages;
}
/** Refuses a file that isn't what its name and type say, by its own bytes: an old or locked one, one with macros, a plain zip, or no document at all. */
function checkedFile(type: Subject["type"], file: SubjectFile, bytes: Uint8Array): void {
  if (isPicture(file.mime)) { scenePicture(file, bytes); return; }
  const refused = isOffice(file.mime) ? officeRefusal(bytes, file.name, type === "deck" ? "pptx" : "docx") : isPdf(bytes) ? null : `${cutText(file.name, 60)} isn’t a PDF climbOS can read.`;
  if (refused) return bad(refused);
}

/** The subject with every check, which cost nothing, and what to say when its last pages won't be shown. */
export async function docChecked(here: Here, input: Pick<StartInput, "url">, { s, ids, text }: Shape, o: { seed?: string } = {}): Promise<{ subject: Subject; note?: string }> {
  const type = s.type as Subject["type"], kind = KINDS[type]!, given = s.fields ?? {}, known = type === "cv" ? CV : isPaper(type) ? PAPER : JOB;
  const unknown = Object.keys(given).find((k) => !known.includes(k));
  if (unknown) return bad(`A ${kind.noun} test can’t use ${unknown}. Use ${list(known)}.`);
  if (given.seed !== undefined && !/^[0-9a-f]{8}$/.test(given.seed)) return bad("seed: use 8 hex digits, such as 0a1b2c3d.");
  const brand = brandAt(input.url);
  const files = await filesOf(here, ids), trouble = docTrouble({ type, title: s.title, text, link: s.link, files, fields: given });
  if (trouble) return bad(trouble);
  let total: number | null = 1;
  if (files.length) {
    const [bytes] = await readFiles(here, files);
    checkedFile(type, files[0]!, bytes!);
    total = sheetsIn(bytes!, files[0]!.mime);
  } else if (isPaper(type)) total = textDoc(text ?? "").total;
  const line = (name: string) => oneLine(given[name] ?? ""), block = (name: string) => (given[name] ?? "").trim();
  const fields: Record<string, string> = type === "cv" ? { role: line("role"), ad: block("ad") } : isPaper(type) ? { sender: line("sender"), form: line("form"), points: block("points"), ...(type === "onePager" ? untimed(line("form")) : {}) }
    : { company: line("company"), place: line("place"), pay: line("pay"), where: line("where"), hours: line("hours"), term: line("term"), wanted: block("wanted") };
  const note = cutNote(type, total);
  return {
    subject: { type, title: oneLine(s.title ?? ""), ...(text ? { text } : {}), files, fields: { ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v)), seed: o.seed ?? given.seed ?? randomBytes(4).toString("hex"), brand } },
    ...(note ? { note } : {}),
  };
}

type Own = { company: string; host: string };
/** The posts in this JSON when they can still stand around the tested one. */
const fits = (board: string | null | undefined, job: JobAd, own: Own): board is string => { try { return fitBoard(JSON.parse(board ?? "null"), job, own) !== null; } catch { return false; } };
/**
 * What an earlier job post test of this team showed around its post, so two posts are met among the same others in the same places: the search, the seed
 * and the written posts, or none when it used the built-in ones. Null when there is no such test, or people searched for something else in it.
 */
async function earlierBoard(here: Here, uuid: string, subject: Subject, own: Own): Promise<Record<string, string> | null> {
  try {
    const stored = await cloud("runs.get", { token: here.token, team: here.team, uuid }), before = (JSON.parse(stored.body) as { setup: { subject?: Subject } }).setup.subject;
    if (before?.type !== "jobPost") return null;
    const { term } = readJob(before), { board, seed } = before.fields, typed = subject.fields.term;
    if (typed && typed.toLowerCase() !== term.toLowerCase()) return null;
    const fields = { term, ...(seed ? { seed } : {}), ...(board ? { board } : {}) };
    return !board || fits(board, readJob({ ...subject, fields: { ...subject.fields, ...fields } }), own) ? fields : null;
  } catch { return null; }
}
/** The posts an earlier try of this start paid for, when they are for this search and still fit. */
function keptBoard(kept: string | null | undefined, job: JobAd, own: Own): string | null {
  try { const { term, board } = JSON.parse(kept ?? "null") as { term: string; board: string }; return term === job.term && fits(board, job, own) ? board : null; } catch { return null; }
}

/** `called`: other posts were asked of Claude, so their cost counts. `unread`: `boardOf` named a test whose posts couldn't be used. */
export type DocStart = { subject: Subject; called: boolean; unread: boolean };
/**
 * The subject with the other posts of a job post's site; any other document as it is. Without a model, or for a chat app, nothing is written.
 * Whatever goes wrong leaves the built-in posts, and it is over within 27 seconds, and keeping the posts within 3 more.
 */
export async function docWritten(here: Here & { chat?: string }, subject: Subject, o: { model?: string; kept?: Kept; from?: string; /** The seed that was asked for, which wins over the earlier test's. */ seed?: string } = {}): Promise<DocStart> {
  if (subject.type !== "jobPost") return { subject, called: false, unread: false };
  const job = readJob(subject), own: Own = { company: job.company, host: subject.fields.brand ?? "" }, from = o.from?.trim();
  const late = new AbortController(), timer = setTimeout(() => late.abort(new Error("timed out")), SECONDS * 1000);
  const after = new Promise<Record<string, string>>((done) => late.signal.addEventListener("abort", () => done({}), { once: true }));
  let called = false, unread = Boolean(from), keeping: Promise<unknown> | undefined;
  const posts = async (): Promise<Record<string, string>> => {
    const earlier = from ? await earlierBoard(here, from, subject, own) : null;
    if (earlier) { unread = false; return earlier; }
    const again = keptBoard(o.kept?.page, job, own);
    if (again) return { board: again };
    if (!o.model || here.chat || late.signal.aborted) return {};
    called = true;
    const board = await writtenBoard(here, o.model, job, own, late.signal);
    if (!fits(board, job, own)) return {};
    // Kept at once, so the same start tried again doesn't pay for others. Not being able to doesn't stop the start.
    keeping = o.kept?.keep(JSON.stringify({ term: job.term, board })).catch(() => {});
    return { board };
  };
  try {
    const shown = await Promise.race([posts().catch((): Record<string, string> => ({})), after]);
    await keptSoon(keeping);
    const { board, ...rest }: Record<string, string> = { ...subject.fields, ...shown, ...(o.seed ? { seed: o.seed } : {}) };
    const full: Subject = { ...subject, fields: { ...rest, ...(board ? { board } : {}) } }, written = boardOf(full).written;
    return { subject: { ...full, fields: { ...(written ? full.fields : rest), boardBy: written ? "written" : "bank" } }, called, unread };
  } finally { clearTimeout(timer); }
}
/** Both steps for one subject. */
export async function docSubject(here: Here & { chat?: string }, input: Pick<StartInput, "url">, shape: Shape, o: { model?: string; seed?: string } = {}): Promise<Subject> {
  const { subject } = await docChecked(here, input, shape, o);
  return (await docWritten(here, subject, { model: o.model, from: shape.s.fields?.boardOf, seed: o.seed ?? shape.s.fields?.seed })).subject;
}
