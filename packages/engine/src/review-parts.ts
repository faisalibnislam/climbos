// What one review by the marketing critics may take, for the form, the web server and the backend alike. Without anything else of the engine, since the backend counts with it.

/** Besides the page itself: more pages of the same site, rivals, and pictures in place of a page, with what one picture may be. */
export const REVIEW_MOST = { pages: 4, rivals: 3, pictures: 4, picture: 10 * 1024 * 1024, address: 2000 } as const;
export const REVIEW_PICTURES = ["image/png", "image/jpeg", "image/webp"];
/** The names of what critics see: S1 and so on for the owner's own screens and pictures, which can prove a point, and R1 to R3 for a rival's page, which never does. At most five screens of the page and one of each other. */
export const REVIEW_SHOT = /^(?:S[1-9]\d?|R[1-3])$/, REVIEW_SHOTS = 5 + REVIEW_MOST.pages + REVIEW_MOST.rivals;

const address = (x: unknown) => typeof x === "string" && x.length <= REVIEW_MOST.address && /^https?:\/\//i.test(x) && URL.canParse(x);
/** Whether what was asked, as it is stored, stays within that. */
export function askFits(ask: string): boolean {
  let a: Record<string, unknown> | null;
  try { a = JSON.parse(ask) as typeof a; } catch { return false; }
  if (!a || typeof a !== "object") return false;
  const all = (x: unknown, most: number) => x === undefined || (Array.isArray(x) && x.length <= most && x.every(address));
  return all(a.pages, REVIEW_MOST.pages) && all(a.rivals, REVIEW_MOST.rivals) && (a.leadsTo === undefined || address(a.leadsTo)) && (a.kind !== "picture" || (Number.isInteger(a.count) && (a.count as number) >= 1 && (a.count as number) <= REVIEW_MOST.pictures));
}

/** What looks like an address and is the name of a file or of a program. */
const NOT_SITES = /\.(?:js|ts|jsx|tsx|css|html?|php|py|pdf|docx?|xlsx?|pptx?|csv|txt|md|zip|png|jpe?g|webp|gif|svg|mp[34]|mov)$/i;
/** The web addresses written in some words, each site once. A name without an address is never turned into one. */
export function addressesIn(words: string): string[] {
  const seen = new Set<string>();
  return [...words.matchAll(/(?<![\p{L}\p{N}@._-])(?:https?:\/\/)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}(?![\p{L}\p{N}@])(?:\/[^\s,;)\]"“”]*)?/giu)].flatMap(([found]) => {
    const at = found.replace(/[.!?:]+$/, ""), full = /^https?:/i.test(at) ? at : `https://${at}`;
    if (!URL.canParse(full)) return [];
    const host = new URL(full).hostname.replace(/^www\./, "");
    if (NOT_SITES.test(host) || seen.has(host)) return [];
    seen.add(host); return [at];
  });
}

// What became of a point, and what the next review of the same thing is told of this one

/** How a team settles a point: it is done, it can wait, or it isn't for them. */
export type MarkAs = "done" | "later" | "no";
export const MARK_NAMES: Record<MarkAs, string> = { done: "Done", later: "Later", no: "Not for us" };
/** The longest note with a mark, in letters. */
export const MOST_NOTE = 500;
/** A mark as it is kept: `by` is a person's id, or nothing when a program made it. */
export type PointMark = { as: MarkAs; note?: string; by?: string; at: number };
/** PointMarks by the name of their point, such as "copy 2". */
export type PointMarks = Record<string, PointMark>;
/** How many "change" points a review has, and how many of them were settled in which way. The rest are open. */
export type PointTally = { of: number; done: number; later: number; no: number };

type Said = { kind?: string; title?: string; do?: string; quote?: string; where?: string };
type Answered = { critic: string; points?: readonly Said[] };
/** The points that ask for a change, each with its name: the critic's id and the number of the point among all of theirs. */
export const changesIn = <P extends Said>(takes: readonly { critic: string; points?: readonly P[] }[]): { ref: string; critic: string; n: number; point: P }[] => takes.flatMap((t) => (t.points ?? []).flatMap((point, i) => (point.kind === "change" ? [{ ref: `${t.critic} ${i + 1}`, critic: t.critic, n: i + 1, point }] : [])));
export function tallyOf(takes: readonly Answered[], marks: Readonly<Record<string, Pick<PointMark, "as">>>): PointTally {
  const refs = changesIn(takes).map((x) => x.ref), n = (as: MarkAs) => refs.filter((r) => marks[r]?.as === as).length;
  return { of: refs.length, done: n("done"), later: n("later"), no: n("no") };
}
export const openOf = (t: PointTally) => t.of - t.done - t.later - t.no;

/** A point the owner said no to. `on` is the page it was about, or nothing for a text, a picture and a question. */
export type Closed = { title: string; do: string; quote: string; on: string };
/** What a review knows of the one it follows. It is copied when it starts, so it holds whatever becomes of that one. */
export type Before = { uuid: string; title: string; date: number; kind: string; points: (Closed & { ref: string; as?: "done" | "later" })[]; /** Never raised again, those of the reviews before it included. */ closed: Closed[] };
/** The most closed points that are carried along, the newest first. */
const MOST_CLOSED = 40;
type Seen = { url?: string; pages?: readonly { id: string; url: string }[] };
export function beforeOf(r: { uuid: string; title: string; date: number; kind: string; takes: readonly Answered[]; material: Seen; marks: PointMarks; before: Before | null }): Before {
  const on = (p: Said) => r.material.pages?.find((x) => x.id === p.where)?.url ?? (p.where && p.where !== "P1" ? "" : r.material.url ?? ""), all = changesIn(r.takes).map(({ ref, point: p }) => ({ ref, title: p.title ?? "", do: p.do ?? "", quote: p.quote ?? "", on: on(p) }));
  const as = (ref: string) => r.marks[ref]?.as, closed = [...all.filter((p) => as(p.ref) === "no").map(({ ref: _, ...p }) => p), ...(r.before?.closed ?? [])];
  return { uuid: r.uuid, title: r.title, date: r.date, kind: r.kind, points: all.filter((p) => as(p.ref) !== "no").map((p) => { const a = as(p.ref); return { ...p, ...(a === "done" || a === "later" ? { as: a } : {}) }; }), closed: closed.filter((c, n) => closed.findIndex((x) => x.title === c.title && x.quote === c.quote && x.on === c.on) === n).slice(0, MOST_CLOSED) };
}
/** An address without what doesn't change the page: "www", the scheme, a last slash and a place on the page. */
export const samePlace = (url: string) => { if (!URL.canParse(url)) return url; const u = new URL(url); return `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/$/, "")}${u.search}`; };
/** The longest question to a critic, in letters, and how many a review may have. */
export const MOST_ASKED_CRITIC = 500, MOST_QUESTIONS = 30;
