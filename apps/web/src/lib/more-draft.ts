// What the New test forms hold for a sequence, a listing, a video, an AI answer, a brand voice and support replies, and for a translated page: why a test
// can't start yet, what is sent when it does, and the form for testing one again. No React here. The sentences are the server's own (more-words.ts).
// A product email uses the email form (new-test-email.tsx).
import { exchangesText, hostOf, isMore, isVideo, languages, linesOf, piecesOf, piecesText, readExchanges, readSeries, reads, webAddress, words, type Exchange, type Persona, type Piece, type Subject, type SubjectType } from "@climbos/engine";
import { cut } from "@climbos/cloud/cut";
import type { Draft, DraftFile, DraftSubject } from "@/screens/app";
import { ADDRESS, BAD_SENDER, kept, moreTrouble, NO_SENDER, noReaders, noSubject } from "./more-words";
import { sameVersions } from "./same-versions";
import { LETTERS, versionsOf } from "./social-draft";
import { oneLine } from "./subject-lines";

/** Whether this type has one of the forms here. */
export const hasMoreForm = (type?: SubjectType) => isMore(type) && type !== "productEmail";
const field = (s: DraftSubject, name: string) => (s.fields?.[name] ?? "").trim();
const good = (s: DraftSubject) => s.files.filter((f) => !f.refused);

// A sequence's emails, in the order they are sent. The days belong to the places, so moving an email never makes them go down.
export const isHtml = (f: Pick<DraftFile, "mime">) => f.mime === "text/html";
export const emailsOf = good;
/** The day each email arrives. A place nobody gave a day is two days after the one before. */
export const daysOf = (s: DraftSubject): number[] => readSeries({ type: "sequence", title: "", files: emailsOf(s).map((f) => ({ name: f.name, mime: f.mime, size: f.size, asset: f.key })), fields: { gaps: s.fields?.gaps ?? "" } }).gaps;
/** The days with one changed: never before the email ahead of it, and those after it move up when they would be earlier. */
export function withDay(s: DraftSubject, n: number, day: number): string {
  const days = daysOf(s);
  days[n] = Math.max(Math.round(day), days[n - 1] ?? 0);
  for (let i = n + 1; i < days.length; i++) days[i] = Math.max(days[i]!, days[i - 1]!);
  return days.join(",");
}
/** The files with an email moved up (-1) or down (1). */
export function moved(s: DraftSubject, n: number, by: 1 | -1): DraftFile[] {
  const all = [...emailsOf(s)], to = n + by;
  if (!all[n] || !all[to]) return s.files;
  [all[n], all[to]] = [all[to]!, all[n]!];
  return [...all, ...s.files.filter((f) => f.refused)];
}
/** The days once an email is taken out. The others keep theirs, counted from the new first one. */
export function withoutEmail(s: DraftSubject, key: string): string {
  const at = emailsOf(s).findIndex((f) => f.key === key), days = daysOf(s).filter((_, i) => i !== at);
  return days.map((d) => d - days[0]!).join(",");
}

// Pieces and exchanges are cards while they are typed, kept in one field of the form's own that is never sent.
type Card = { brandVoice: Piece; support: Exchange };
const EMPTY = { brandVoice: { title: "", text: "" }, support: { asked: "", reply: "" } } as const;
/** The cards of a brand voice or support form: what was typed, or what an earlier test held, and at least the empty ones to start from. */
export function cardsOf<T extends keyof Card>(s: DraftSubject & { type: T }): Card[T][];
export function cardsOf(s: DraftSubject): (Piece | Exchange)[];
export function cardsOf(s: DraftSubject): (Piece | Exchange)[] {
  const kept = s.fields?.cards, all: (Piece | Exchange)[] = kept ? (JSON.parse(kept) as (Piece | Exchange)[]) : s.type === "support" ? readExchanges(s.text).exchanges : piecesOf(s.text);
  const least = s.type === "support" ? 1 : 2, empty = EMPTY[s.type === "support" ? "support" : "brandVoice"];
  return all.length < least ? [...all, ...Array.from({ length: least - all.length }, () => ({ ...empty }))] : all;
}
export const emptyCard = <T extends keyof Card>(type: T): Card[T] => ({ ...EMPTY[type] }) as Card[T];

/** The exchanges somebody has begun to fill in. One left empty in between counts, so the numbers stay those of the cards. */
export const begunOf = (s: DraftSubject): Exchange[] => { const all = cardsOf(s) as Exchange[], last = all.findLastIndex((x) => words(x.asked) || words(x.reply)); return all.slice(0, last + 1); };

/** The text such a test sends. */
function textOf(s: DraftSubject): string {
  if (s.type === "brandVoice") return piecesText((cardsOf(s) as Piece[]).flatMap((p, i) => (words(p.text) ? [{ title: p.title.trim() || `Piece ${i + 1}`, text: p.text }] : [])));
  if (s.type === "support") return exchangesText(kept(begunOf(s), field(s, "company")));
  return s.type === "appListing" || s.type === "youtube" ? s.text.trim() : "";
}
/** The files in the order the server takes them: the icon or the thumbnail first. */
function filesOf(s: DraftSubject): DraftFile[] {
  const all = good(s);
  if (s.type === "appListing") return [...all.filter((f) => f.icon), ...all.filter((f) => !f.icon)];
  if (s.type === "youtube") return [...all.filter((f) => !isVideo(f.mime)), ...all.filter((f) => isVideo(f.mime))];
  return s.type === "sequence" ? all : [];
}
/** What each type sends besides its title, text and files. Anything else a form holds, such as the address of a page it read, stays in the browser. */
const SENT: Partial<Record<SubjectType, string[]>> = {
  sequence: ["fromName", "fromAddress"], appListing: ["subtitle", "maker", "category", "price", "term", "shelfOf"], youtube: ["channel", "topic", "length", "captions", "shelfOf"],
  aiAnswer: ["category", "rivals"], brandVoice: ["company", "rules", "never"], support: ["company", "rules", "never"],
};
const LISTS = ["rivals", "rules", "never"];
function fieldsOf(s: DraftSubject): Record<string, string> {
  const typed = Object.fromEntries([...(SENT[s.type] ?? []), "seed"].map((k) => [k, LISTS.includes(k) ? linesOf(s.fields?.[k] ?? "").join("\n") : field(s, k)]).filter(([, v]) => v));
  if (s.type === "support") return { ...typed, from: field(s, "from") === "bot" ? "bot" : "person" };
  if (s.type === "appListing") { const icon = good(s).find((f) => f.icon)?.id; return { ...typed, ...(icon ? { icon } : {}) }; }
  if (s.type !== "sequence") return typed;
  const subjects = emailsOf(s).map((f) => (isHtml(f) ? oneLine(f.subject ?? "") : ""));
  return { ...typed, gaps: daysOf(s).join(","), inbox: field(s, "inbox") === "work" ? "work" : "personal", ...(subjects.some(Boolean) ? { subjects: subjects.join("\n") } : {}) };
}

/** What is wrong with one version's own words and files, in the server's order. */
function contentWhy(s: DraftSubject, people?: number): string | null {
  if (s.files.some((f) => f.refused)) return "Remove the files that can’t be used.";
  if (s.files.some((f) => f.error)) return "Try the failed uploads again, or remove them.";
  const untold = s.type === "brandVoice" && (cardsOf(s) as Piece[]).find((p) => p.title.trim() && !words(p.text));
  if (untold) return `“${cut(untold.title.trim(), 60)}” has no text. Paste it, or remove the piece.`;
  // Without an icon the first screenshot would become one.
  const files = filesOf(s), given = s.type === "appListing" && !files.some((f) => f.icon) ? [] : files;
  return moreTrouble({ type: s.type, title: s.title, text: textOf(s), files: given, fields: fieldsOf(s), people });
}
/** Why a sequence's emails can't be sent yet, once there are enough of them. */
function senderWhy(s: DraftSubject): string | null {
  const typed = field(s, "fromAddress");
  for (const f of emailsOf(s)) {
    if (f.looking) continue;
    if (isHtml(f) && !oneLine(f.subject ?? "")) return noSubject(cut(f.name, 60), true);
    // An .eml that hasn't been read here, as in a test that is started again, is the server's to check.
    const from = typed || (isHtml(f) ? "" : f.from);
    if (from === "") return NO_SENDER;
    if (from !== undefined && !ADDRESS.test(from)) return BAD_SENDER;
  }
  return null;
}
const own = (d: Draft) => (d.type && d.subject?.type === d.type && hasMoreForm(d.type) ? d.subject : undefined);
/** Why a test of one of these types can't start yet, or null: one thing at a time, in the server's order, waiting for uploads last. `people` is how many take part. */
export function moreWhy(d: Draft, people?: number): string | null {
  const s = own(d);
  if (!s) return null;
  const more = versionsOf(d), all = [s, ...more.map((v) => versionOf(v, s))];
  for (const [n, v] of all.entries()) { const why = contentWhy(v, people); if (why) return more.length ? `Version ${LETTERS[n]}: ${why}` : why; }
  const sender = s.type === "sequence" ? senderWhy(s) : null;
  if (sender) return sender;
  const same = sameVersions(all.map((v) => JSON.stringify([v.title.trim(), filesOf(v).map((f) => f.id ?? f.key)])));
  if (same) return same;
  if (d.campaign && !webAddress(d.address)) return "Type the website this is for.";
  return all.some((v) => filesOf(v).some((f) => !f.id)) ? "Wait for the files to finish uploading." : null;
}

/** A version of a video: its own title and thumbnail. The video, its captions, the channel and the description are the first one's. */
const versionOf = (v: DraftSubject, first: DraftSubject): DraftSubject => ({ ...first, title: v.title, files: [...v.files.filter((f) => f.refused || !isVideo(f.mime)), ...first.files.filter((f) => !f.refused && isVideo(f.mime))] });
export type MoreSent = { type: DraftSubject["type"]; title: string; text?: string; files: string[]; fields: Record<string, string> };
export type MoreStart = { url: string; quick?: true; subject: MoreSent; versions?: MoreSent[] };
function sentOf(s: DraftSubject): MoreSent {
  const text = textOf(s);
  return { type: s.type, title: cut((s.title.trim() || field(s, "company")).trim(), 200), ...(text ? { text } : {}), files: filesOf(s).flatMap((f) => (f.id ? [f.id] : [])), fields: fieldsOf(s) };
}
/** The parts of tests.start such a test adds. */
export function moreStart(d: Draft & { subject: DraftSubject }): MoreStart {
  const s = d.subject, more = versionsOf(d);
  return { url: d.address, quick: d.kind === "quick" || undefined, subject: sentOf(s), ...(more.length ? { versions: more.map((v) => sentOf(versionOf(v, s))) } : {}) };
}

/** What climbOS adds when such a test starts. The person typed the rest. `seed` stays, so a listing is met in the same places. */
const ADDED = ["brand", "host", "shelf", "shelfBy", "shelfOf", "sizes", "seconds", "videoSize", "icon", "subjects", "order"];
/** "Test again": the form with what was typed and the same files. A listing or a video names the earlier test (`uuid`), so it is met among the same others. */
export function moreAgain(s: Subject, uuid?: string): DraftSubject {
  const fields = Object.fromEntries(Object.entries(s.fields).filter(([k]) => !ADDED.includes(k))), { subjects } = readSeries(s);
  const files = s.files.filter((f) => !f.source).map((f, i): DraftFile => ({ key: f.asset, id: f.asset, name: f.name, mime: f.mime, size: f.size, progress: 1, ...(s.type === "appListing" && f.name === s.fields.icon ? { icon: true as const } : {}), ...(s.type === "sequence" && isHtml(f) ? { subject: subjects[i] ?? "" } : {}) }));
  return { type: s.type as DraftSubject["type"], title: s.title, text: s.text ?? "", files, fields: { ...fields, ...(uuid && (s.type === "appListing" || s.type === "youtube") ? { shelfOf: uuid } : {}) } };
}

// A store page that was read.
export type PageRead = { name: string; subtitle: string; maker: string; category: string; price: string; text: string; icon: string | null; shots: string[] };
/** The listing being written, also while another type is shown. */
export const listingOf = (d: Draft) => (d.subject?.type === "appListing" ? d.subject : d.others?.appListing);
/**
 * The draft's change once a store page is read: every part it gave, for the person to check, but never over a field that changed since `before`, the listing when the reading began.
 * The pictures are only listed. `filled`: some field was. `kept`: one was left as typed meanwhile. No `part` when there is no listing any more.
 */
export function readInto(now: Draft, got: PageRead, before: DraftSubject): { part: Partial<Draft> | null; filled?: true; kept: boolean } {
  const s = listingOf(now);
  if (!s) return { part: null, kept: false };
  const gave = Object.entries({ title: got.name.trim(), text: got.text.trim(), subtitle: got.subtitle, maker: got.maker, category: got.category, price: got.price }).filter(([, v]) => v.trim());
  const typed = (of: DraftSubject, k: string) => (k === "title" || k === "text" ? of[k] : (of.fields?.[k] ?? "")), free = gave.filter(([k]) => typed(s, k) === typed(before, k));
  const { title = s.title, text = s.text, ...found } = Object.fromEntries(free);
  const subject: DraftSubject = { ...s, title, text, fields: { ...s.fields, ...found, pictures: JSON.stringify([got.icon, ...got.shots].filter(Boolean)) } };
  return { part: now.subject === s ? { subject } : { others: { ...now.others, appListing: subject } }, ...(free.length ? { filled: true as const } : {}), kept: free.length < gave.length };
}
/** The addresses of the pictures a read page had, for the person to download. Only web addresses, since they come from the page. */
export function picturesRead(s: DraftSubject): string[] {
  const all = s.fields?.pictures ? (JSON.parse(s.fields.pictures) as string[]) : [];
  return all.filter((a) => /^https?:\/\//i.test(a));
}

// A translated page.
export const languageOf = (id: string) => languages.find((l) => l.id === id);
export const readersOf = (people: Persona[], language: string) => people.filter((p) => reads(p, language));
/** What the website form says about a translation, or null when it isn't one. Only one website can be one. */
export const translatedOf = (d: Draft) => ((d.type ?? "website") === "website" && (d.kind === "full" || d.kind === "quick") ? d.translated : undefined);
/** Why a translated page can't be tested yet, or null. `groups` hold only the people who read it. */
export function translatedWhy(d: Draft, groups: { people: Persona[] }[]): string | null {
  const t = translatedOf(d);
  if (!t) return null;
  if (!t.language) return "Choose the language of the page.";
  if (groups.some((g) => !g.people.length)) return noReaders(t.language);
  return t.from.trim() && !webAddress(t.from) ? "Check the address of the original." : null;
}

// A test added to a competitor watch.
/** The watch this test belongs to, while its website is the one watched. */
export const watchOf = (d: Draft) => { const site = webAddress(d.address); return d.watch && site && hostOf(site) === d.watch.host ? d.watch : undefined; };
