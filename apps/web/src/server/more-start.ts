// Starting an app listing, video, AI answer, brand voice or support test, in two steps. `moreChecked` refuses what can't be tested, reading only the team's own files.
// `moreWritten` then asks for the other apps or videos around a listing or a video, the one paid call, which can't stop a start. A sequence and a product email start as emails (tests.ts).
import "server-only";
import { brandAt } from "./home";
import { randomBytes } from "node:crypto";
import { exchangesText, hostOf, isPicture, isVideo, KINDS, MIXED, piecesOf, piecesText, readClip, readExchanges, readListing, rulesOf, webAddress, words, type Subject, type SubjectFile } from "@climbos/engine";
import { fitShelf, shelfOf, type Look } from "@climbos/scenes";
import { moreTrouble } from "@/lib/more-words";
import { oneLine } from "@/lib/subject-lines";
import { keptSoon, type Kept } from "./ad-start";
import { cloud, CloudError } from "./cloud";
import { apart, filesOf, type Here } from "./files";
import { SECONDS, writtenShelf } from "./shelf";
import { measured, type Shape } from "./social-start";
import type { StartInput } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
type MoreType = "appListing" | "youtube" | "aiAnswer" | "brandVoice" | "support";
/** What each test may be told, a line each. `brand`, `host`, `shelf`, `shelfBy`, `order` and what the files measure are set here when it starts. */
const LINES: Record<MoreType, string[]> = { appListing: ["subtitle", "maker", "category", "price", "term", "icon"], youtube: ["channel", "topic", "length"], aiAnswer: ["category", "website"], brandVoice: ["company"], support: ["company", "from"] };
/** And what may be longer than a line. */
const BLOCKS: Record<MoreType, string[]> = { appListing: [], youtube: ["captions"], aiAnswer: ["rivals"], brandVoice: ["rules", "never"], support: ["rules", "never"] };
const list = (all: string[]) => `${all.slice(0, -1).join(", ")} or ${all.at(-1)}`;
/** Which shelf a type is met on, or null for one without. */
export const lookOf = (type?: string): Look | null => (type === "appListing" ? "apps" : type === "youtube" ? "videos" : null);

/** The subject with every check, which cost nothing. Its files are the team's own, and their bytes are what they should be. */
export async function moreChecked(here: Here, input: Pick<StartInput, "url">, { s, ids, text }: Shape, o: { chat?: boolean; seed?: string } = {}): Promise<Subject> {
  const type = s.type as MoreType, kind = KINDS[type]!, look = lookOf(type), given = s.fields ?? {}, known = [...LINES[type], ...BLOCKS[type], "seed", ...(look ? ["shelfOf"] : [])];
  const unknown = Object.keys(given).find((k) => !known.includes(k));
  if (unknown) return bad(`${/^[aeiou]/i.test(kind.noun) ? "An" : "A"} ${kind.noun} test can’t use ${unknown}. Use ${list(known)}.`);
  if (given.seed !== undefined && !/^[0-9a-f]{8}$/.test(given.seed)) return bad("seed: use 8 hex digits, such as 0a1b2c3d.");
  const brand = brandAt(input.url);
  const asked = { type, title: s.title, text, link: s.link, fields: given, chat: o.chat }, early = moreTrouble({ ...asked, files: ids.map(() => ({})) });
  if (early) return bad(early);
  let files: SubjectFile[] = [], sized: Record<string, string> = {}, stored = text, icon = "";
  if (look) {
    files = await filesOf(here, ids);
    const trouble = moreTrouble({ ...asked, files });
    if (trouble) return bad(trouble);
    files = apart(files);
    if (look === "apps") {
      const named = given.icon?.trim();
      // By id too: two uploads can share a name, and then one of them is renamed. The first picture is the icon when nobody said which.
      icon = (named ? files.find((f) => f.asset === named) ?? files.find((f) => f.name === named) ?? bad("icon: name one of the uploaded pictures.") : files[0]!).name;
    } else files = [...files.filter((f) => isPicture(f.mime)), ...files.filter((f) => isVideo(f.mime))];
    // Refuses a picture that can't be shown, which would stand out as a grey box, and a video that is too long or can't be read.
    sized = await measured(here, files);
  }
  // Written the engine's way, so each reader gets the words as they were typed, whatever they look like.
  if (type === "brandVoice") stored = piecesText(piecesOf(text ?? "").filter((p) => words(p.text) > 0));
  if (type === "support") stored = exchangesText(readExchanges(text ?? "").exchanges);
  // An AI answer can name the brand's website without the test belonging to it.
  const named = given.website?.trim() ? webAddress(given.website) : null;
  if (given.website?.trim() && !named) return bad("Check your website’s address.");
  const host = named ? hostOf(named) : brand, { rules, never } = rulesOf({ type, title: "", files: [], fields: given });
  const line = Object.fromEntries(LINES[type].map((k) => [k, oneLine(given[k] ?? "")])), block = Object.fromEntries(BLOCKS[type].map((k) => [k, k === "rules" ? rules.join("\n") : k === "never" ? never.join("\n") : (given[k] ?? "").trim()]));
  const fields: Record<string, string> = { ...line, ...block, ...(icon ? { icon } : {}), ...(type === "aiAnswer" ? { host } : {}), ...(type === "support" && !line.from ? { from: "person" } : {}), ...(type === "brandVoice" ? MIXED : {}) };
  return {
    type, title: oneLine(s.title ?? "") || line.company || host, ...(stored ? { text: stored } : {}), files,
    fields: { ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v)), ...sized, seed: o.seed ?? given.seed ?? randomBytes(4).toString("hex"), brand: host },
  };
}

type Own = { title: string; by: string };
const ownOf = (s: Subject): Own => ({ title: s.title, by: s.type === "appListing" ? readListing(s).maker : readClip(s).channel });
/** What was searched for, or what the channel is about. */
const termOf = (s: Subject) => (s.type === "appListing" ? readListing(s).term : readClip(s).topic);
/** Whether these can stand around every version that is tested. */
const fits = (shelf: unknown, look: Look, subjects: Subject[]): shelf is string => {
  if (typeof shelf !== "string") return false;
  try { const raw: unknown = JSON.parse(shelf); return subjects.every((s) => fitShelf(raw, look, ownOf(s)) !== null); } catch { return false; }
};
/**
 * What an earlier listing or video test of this team showed around its own, so two are met among the same others in the same places: the search or topic, the seed and
 * the written ones, or none when it used the built-in ones. Null when there is no such test, or it was about something else.
 */
async function earlierShelf(here: Here, uuid: string, look: Look, subjects: Subject[]): Promise<Record<string, string> | null> {
  try {
    const stored = await cloud("runs.get", { token: here.token, team: here.team, uuid }), before = (JSON.parse(stored.body) as { setup: { subject?: Subject } }).setup.subject;
    if (!before || lookOf(before.type) !== look) return null;
    const name = look === "apps" ? "term" : "topic", term = termOf(before), typed = subjects[0]!.fields[name], { shelf, seed } = before.fields;
    if (typed && typed.toLowerCase() !== term.toLowerCase()) return null;
    return !shelf || fits(shelf, look, subjects) ? { ...(term ? { [name]: term } : {}), ...(seed ? { seed } : {}), ...(shelf ? { shelf } : {}) } : null;
  } catch { return null; }
}
/** What an earlier try of this start paid for, when it was for this search: the others, or none when they don't fit. Null when nothing was. A reused Idempotency-Key can bring another test's. */
function keptShelf(kept: string | null | undefined, look: Look, term: string, subjects: Subject[]): { shelf?: string } | null {
  try { const k = JSON.parse(kept ?? "null") as { look?: string; term?: string; shelf?: string } | null; return k?.look !== look || k.term !== term || typeof k.shelf !== "string" ? null : fits(k.shelf, look, subjects) ? { shelf: k.shelf } : {}; } catch { return null; }
}

/** `called`: the others were asked of Claude, so their cost counts. `unread`: `shelfOf` named a test whose others couldn't be used. */
export type MoreStart = { subjects: Subject[]; called: boolean; unread: boolean };
/**
 * The subjects with the other apps or videos around them, the same for every version; any other type as it is. Without a model, or for a chat app, nothing is written.
 * Whatever goes wrong leaves the built-in ones, and it is over within 27 seconds, and keeping them within 3 more.
 */
export async function moreWritten(here: Here & { chat?: string }, subjects: Subject[], o: { model?: string; kept?: Kept; from?: string; /** The seed that was asked for, which wins over the earlier test's. */ seed?: string } = {}): Promise<MoreStart> {
  const first = subjects[0]!, look = lookOf(first.type);
  if (!look) return { subjects, called: false, unread: false };
  const term = termOf(first), from = o.from?.trim(), late = new AbortController(), timer = setTimeout(() => late.abort(new Error("timed out")), SECONDS * 1000);
  const after = new Promise<Record<string, string>>((done) => late.signal.addEventListener("abort", () => done({}), { once: true }));
  let called = false, unread = Boolean(from), keeping: Promise<unknown> | undefined;
  const others = async (): Promise<Record<string, string>> => {
    const earlier = from ? await earlierShelf(here, from, look, subjects) : null;
    if (earlier) { unread = false; return earlier; }
    const again = keptShelf(o.kept?.page, look, term, subjects);
    if (again) return again;
    if (!o.model || here.chat || late.signal.aborted) return {};
    called = true;
    const apps = look === "apps", shelf = await writtenShelf(here, o.model, look, { term, hasSubtitle: apps && Boolean(first.fields.subtitle), hasPrice: apps && Boolean(first.fields.price) }, ownOf(first), late.signal);
    if (typeof shelf !== "string") return {};
    // Kept at once, also when they don't fit, so the same start tried again doesn't pay for others. Not being able to doesn't stop the start.
    keeping = o.kept?.keep(JSON.stringify({ look, term, shelf })).catch(() => {});
    return fits(shelf, look, subjects) ? { shelf } : {};
  };
  try {
    const shown = await Promise.race([others().catch((): Record<string, string> => ({})), after]);
    await keptSoon(keeping);
    const full = subjects.map((s): Subject => ({ ...s, fields: { ...s.fields, ...shown, ...(o.seed ? { seed: o.seed } : {}) } })), written = full.every((s) => shelfOf(s).written);
    return { subjects: full.map((s) => { const { shelf, ...rest } = s.fields; return { ...s, fields: { ...rest, ...(written && shelf ? { shelf } : {}), shelfBy: written ? "written" : "bank" } }; }), called, unread };
  } finally { clearTimeout(timer); }
}
/** Both steps for one subject. */
export async function moreSubject(here: Here & { chat?: string }, input: Pick<StartInput, "url">, shape: Shape, o: { model?: string; seed?: string } = {}): Promise<Subject> {
  const subject = await moreChecked(here, input, shape, { chat: Boolean(here.chat), seed: o.seed });
  return (await moreWritten(here, [subject], { model: o.model, from: shape.s.fields?.shelfOf, seed: o.seed ?? shape.s.fields?.seed })).subjects[0]!;
}
