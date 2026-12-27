// What the New test form for a quick look, an idea or a shelf holds and sends: why a test can't start yet, what its estimate is asked for, and the pictures a start stores.
import { readShelf, type PricePer, type ReadPart, type Subject } from "@climbos/engine";
import type { Draft, DraftSubject, TeamId } from "@/screens/app";
import { fieldsSent, ideasForm, ideaTrouble, isIdeas, isTyped, onlySeen, partsOf, type AnyForm, type Given, type IdeaKind } from "./idea-words";
import { picturesOf, type Held, type Pic } from "./ideas";
import type { Pictures } from "./shelf-picture";
import { sameVersions } from "./same-versions";
import { LETTERS, versionsOf } from "./social-draft";
import { uploadAsset } from "./uploads";

/** What a version takes over from the first: it is asked about in the same words and stands among the same things. */
const SHARED = ["form", "what", "about", "currency", "per", "rivals"];
/** Whether an idea is shown in pictures, for as long as the form says so. What was typed stays, for the way back. */
export const byPictures = (s: Pick<DraftSubject, "type" | "fields">) => s.type === "idea" && s.fields?.by === "pictures";
/** Everybody answers in the money they use at home. */
export const OWN_MONEY = "own";
/** What a price is for until somebody chooses: one kind for everybody, since ten answers in four kinds give no range. A price list that speaks of months is asked about by the month. Empty where each says for themselves. */
export const perOf = (d: Pick<Draft, "subject" | "versions">): PricePer | "" => {
  const s = d.subject!, monthly = ideasForm(s) === "pricing" && !byPictures(s) && [s, ...versionsOf(d as Draft)].some((v) => /\bmonth(?:s|ly)?\b|\/\s?mo\b/i.test(v.text));
  return (s.fields?.per as PricePer | "" | undefined) ?? (monthly ? "month" : "once");
};
/** One version as it stands in the form. */
export type Version = { given: Given; form: AnyForm; held: Held; own: Pic[]; key: string | undefined; raw: Record<string, string> };
/** What is being prepared and its versions, or nothing when the form shows something else. */
export function versionsIn(d: Draft): Version[] {
  const first = d.subject;
  if (!first || !isIdeas(d.type) || first.type !== d.type) return [];
  const type = d.type, form = ideasForm(first), typed = isTyped(form);
  return [first, ...versionsOf(d)].map((v) => {
    const shared = Object.fromEntries(SHARED.flatMap((k) => (first.fields?.[k] ? [[k, first.fields[k]!]] : []))), raw: Record<string, string> = { ...v.fields, ...shared, form, /* Prices are asked in dollars until another money is chosen: mixed groups seldom give five answers in one of their own. */ ...(type === "idea" ? { currency: shared.currency === OWN_MONEY ? "" : shared.currency ?? "USD", per: perOf(d) } : {}), /* What was typed of rivals stays while the made-up ones are chosen. */ ...(type === "shelf" && first.fields?.others !== "own" ? { rivals: "" } : {}), /* In pictures each version may be something else. */ ...(type === "idea" && v.fields?.what ? { what: v.fields.what } : {}), ...(type === "look" && !v.fields?.name && first.fields?.name ? { name: first.fields.name } : {}) };
    const held = picturesOf(v.work), pictures = type === "look" ? !typed : type === "idea" ? byPictures(first) : false, own = pictures || type === "shelf" ? held.at.own ?? [] : [], text = type === "look" ? (typed ? v.text.trim() : "") : pictures ? "" : v.text.trim();
    const { form: _, ...kept } = fieldsSent({ type, fields: raw }), title = type === "look" ? (typed ? text : kept.name || own[0]?.name || "") : v.title.trim();
    return { given: { type, title: title.slice(0, 200), text, pictures: own.length, fields: { form, ...kept } }, form, held, own, key: v.work, raw };
  });
}
/** Why it can't start yet, or null: one thing at a time. */
export function ideasWhy(d: Draft): string | null {
  const all = versionsIn(d);
  for (const [n, v] of all.entries()) { const why = v.held.opening ? "Opening the picture." : ideaTrouble({ ...v.given, fields: { ...v.given.fields, /* A name that is still missing has to be said. */ ...(v.raw.rivals ? { rivals: v.raw.rivals } : {}), ...(v.raw.rating ? { rating: v.raw.rating } : {}) } }); if (why) return all.length > 1 ? `Version ${LETTERS[n]}: ${why}` : why; }
  const seen = all.map((v) => JSON.stringify([v.given.title, v.given.text, v.given.fields, Object.entries(v.held.at).filter(([k]) => k === "own" || k === "close").map(([k, x]) => [k, x.map((p) => [p.width, p.height, p.blob.size])])]));
  return sameVersions(seen);
}
/** Whether anybody who is blind has nothing to go by in one of the versions, so they are left out of all. An idea is no picture before there is one: most are typed. */
export const unseenIn = (d: Draft): boolean => versionsIn(d).some((v) => onlySeen(v.given) && (v.given.type !== "idea" || v.own.length > 0));
const subjectOf = ({ given: { type, title, text, fields } }: Version): Subject => ({ type, title, ...(text ? { text } : {}), files: [], fields });
/** Bytes of text. A few hundred make no difference to an estimate. */
const STEP = 250;
/** What the server needs to say what this takes. Null until every version is there. */
export function ideasCost(d: Draft): { type: IdeaKind; form: string; looks: boolean; works: ReadPart[][] } | null {
  const all = versionsIn(d);
  if (!all.length || all.some((v) => v.held.opening || ideaTrouble(v.given))) return null;
  // Rounded up, so not every letter that is typed asks the server again.
  const round = (n: number) => Math.ceil(n / STEP) * STEP;
  return { type: all[0]!.given.type, form: all[0]!.form, looks: false, works: all.map((v) => partsOf(subjectOf(v), v.given.type === "shelf" ? [] : v.own).map((p) => ({ bytes: round(p.bytes), ...(p.own ? { own: round(p.own) } : {}) }))) };
}
/** What fits which people, in words. Rivals are other people's names, and stay out of it. */
export const wordsOfIdeas = (s: DraftSubject): string[] => { const { rivals: _, currency: _c, per: _p, ...fields } = fieldsSent({ type: s.type as IdeaKind, fields: s.fields ?? {} }); return [s.title.trim(), s.text.trim(), ...Object.values(fields)]; };

type Sent = { type: IdeaKind; title: string; text?: string; files: string[]; fields: Record<string, string> };
export type IdeasStart = { url: string; subject: Sent; versions?: Sent[] };
/** The pictures of what stands on a shelf, by the letter each thing has there. */
export function shelfPictures(v: Pick<Version, "held" | "raw">, subject: Subject): Record<string, Pictures> {
  const { things } = readShelf(subject), { at } = v.held, own = at.own?.[0], close = at.close ?? [], out: Record<string, Pictures> = {};
  const keys: { key?: string; name?: string }[] = (() => { try { const all: unknown = JSON.parse(v.raw.rivals ?? "[]"); return Array.isArray(all) ? all : []; } catch { return []; } })();
  for (const t of things) {
    const pic = t.own ? own : at[keys.find((k) => k.name?.trim().toLowerCase() === t.name.toLowerCase())?.key ?? ""]?.[0];
    if (pic || (t.own && close.length)) out[t.id] = { ...(pic ? { front: pic.blob } : {}), ...(t.own && close.length ? { close: close.map((p) => p.blob) } : {}) };
  }
  return out;
}
const jpg = (p: Pic, name: string) => new File([p.blob], name, { type: "image/jpeg" });
async function filesOf(v: Version, subject: Subject): Promise<File[]> {
  if (subject.type === "look") return v.own.map((p) => jpg(p, "look.jpg"));
  if (subject.type === "idea") return v.own.map((p, i) => jpg(p, `idea-${i + 1}.jpg`));
  const { drawClose, drawShelf } = await import("./shelf-picture"), s = readShelf(subject), pictures = shelfPictures(v, subject);
  return [...(await drawShelf(s, pictures)), ...(await drawClose(s, pictures))];
}
/** What was stored for a version, so a start that failed for another reason doesn't send everything again. */
const stored = new Map<string, { at: Held["at"]; mark: string; files: string[] }>();
async function store(team: TeamId, v: Version, say: (share: number) => void): Promise<Sent> {
  const subject = subjectOf(v), mark = JSON.stringify([team, subject]), old = v.key ? stored.get(v.key) : undefined, { type, title, text, fields } = v.given, sent = (files: string[]): Sent => ({ type, title, ...(text ? { text } : {}), files, fields });
  if (old && old.at === v.held.at && old.mark === mark) return sent(old.files);
  const files = await filesOf(v, subject), all = files.reduce((n, f) => n + f.size, 0) || 1, gone = files.map(() => 0);
  const ids = await Promise.all(files.map(async (file, i) => (await uploadAsset(team, { file, cancelled: false }, file.type, (share) => { gone[i] = share * file.size; say(gone.reduce((a, b) => a + b, 0) / all); }))!));
  if (v.key) stored.set(v.key, { at: v.held.at, mark, files: ids });
  return sent(ids);
}
/** Draws and stores every version and gives the parts of tests.start such a test adds. Only now does anything leave this computer. `say` hears how much has arrived, from 0 to 1. */
export async function sendIdeas(team: TeamId, d: Draft, say: (share: number) => void): Promise<IdeasStart> {
  const all = versionsIn(d), sent: Sent[] = [];
  for (const [n, v] of all.entries()) sent.push(await store(team, v, (share) => say((n + share) / all.length)));
  say(1);
  const [subject, ...versions] = sent;
  return { url: d.address, subject: subject!, ...(versions.length ? { versions } : {}) };
}
export const forgetSentIdeas = (d: Draft) => { for (const v of versionsIn(d)) if (v.key) stored.delete(v.key); };

/** "Test again": what was typed about it. Its pictures were made for that test and aren't here any more, so the form asks for them. */
export function ideasAgain(s: Subject): DraftSubject {
  const type = s.type as IdeaKind, form = ideasForm(s), fields = fieldsSent({ type, fields: s.fields }), rivals = fields.rivals && JSON.stringify((JSON.parse(fields.rivals) as object[]).map((r, i) => ({ ...r, key: `r${i + 1}` })));
  return { type, title: type === "look" ? "" : s.title, text: s.text ?? (isTyped(form) ? s.title : ""), files: [], fields: { ...fields, ...(rivals ? { rivals, others: "own" } : {}), ...(type === "idea" ? { currency: fields.currency ?? OWN_MONEY, per: fields.per ?? "", ...(s.text ? {} : { by: "pictures" }) } : {}) } };
}
