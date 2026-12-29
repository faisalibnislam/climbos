// Marketing critics and the business brief for programs. The public API and the remote MCP server both run on this. Nobody outside climbOS is told the brief or the private background of a review: only that a brief was read.
import "server-only";
import { createHash } from "node:crypto";
import { BRIEF, CRITICS, CRITICS_NOTE, criticOf, hostOf, MOST_PART, MOST_SEATS, LEAST_SEATS, materialOf, suggestCritics, webAddress, REVIEW_MOST, type Advice, type Compared, type CriticReply, type OwnCritic, type ReviewAsk, type ReviewMaterial, type Take, type TextForm } from "@climbos/engine";
import type { Result } from "@climbos/cloud/client";
import { DRAFT_AS, draftCost, startDraft } from "./brief";
import { cloud, CloudError, site } from "./cloud";
import { askOne, ownOf, readAsk as checked, reviewAgain, reviewCost, startReview } from "./critics";
import type { Who } from "./api";

export const all = (w: Who) => ({ token: w.token, team: null });
export const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** Whole credits of an amount where 1 is 100 of them, rounded up. */
export const credits = (n: number) => Math.ceil(Math.round(n * 1e6) / 1e4);
type Known = { id: string; name: string; title: string };
/** `own` are the team's own critics that it may be, as they were in that review. */
const named = (id: string, own: readonly Known[] = []) => { const c = criticOf(id) ?? own.find((x) => x.id === id); return { id, name: c?.title ?? id, /** The made-up name climbOS or the team gave them. */ person: c?.name ?? null }; };
const MARK_OUT = { done: "done", later: "later", no: "not_for_us" } as const, MARK_IN = { done: "done", later: "later", not_for_us: "no" } as const;
export const STATUS = { new: "running", working: "running", done: "finished", stopped: "stopped" } as const;

type Line = Result<"web", "reviews.list">["reviews"][number];
const shape = (r: Pick<Line, "uuid" | "title" | "kind" | "host" | "project" | "status" | "seats" | "createdAt" | "points" | "own"> & { first: string | null; answered: number }) => ({
  id: r.uuid, name: r.title, kind: r.kind, project: r.host === null ? null : { id: r.host, name: r.project ?? r.host }, status: STATUS[r.status], critics: r.seats.map((s) => named(s, r.own)), critics_who_answered: r.answered, /** The first thing to do, once it has finished. */ do_first: r.first, /** How many changes it asks for, and how many are done, for later or not for them. Null for an older review that nobody has marked. */ changes: r.points && { all: r.points.of, done: r.points.done, later: r.points.later, not_for_us: r.points.no },
  created_at: new Date(r.createdAt).toISOString(), /** For someone signed in to the team. */ url: `${site()}/app/critics/reviews/${r.uuid}`,
});
/** climbOS's eight, and then those that the team made. */
export async function critics(w: Who) { const line = (c: Pick<OwnCritic, "id" | "title" | "name" | "lens"> | (typeof CRITICS)[number], own: boolean) => ({ id: c.id, name: c.title, person: c.name, looks_at: c.lens, /** The team made this one. */ own }); return [...CRITICS.map((c) => line(c, false)), ...(await cloud("ownCritics.list", all(w))).map((c) => line(c, true))]; }

export async function list(w: Who, o: { limit: number; project?: string }) {
  const host = o.project === undefined ? null : await hostNamed(w, o.project);
  return (await cloud("reviews.list", all(w))).reviews.filter((r) => host === null || r.host === host).slice(0, o.limit).map(shape);
}
export async function get(w: Who, uuid: string) {
  const r = await cloud("reviews.get", { ...all(w), uuid }), advice = r.advice ? (JSON.parse(r.advice) as Advice) : null, takes = r.takes.map((t) => JSON.parse(t.body) as Take), ask = JSON.parse(r.ask) as ReviewAsk, m = JSON.parse(r.material ?? "{}") as Partial<ReviewMaterial>;
  const at = (id: string | undefined) => [...(m.pages ?? []), ...(m.rivals ?? [])].find((p) => p.id === id)?.url ?? (id === "P1" ? m.url : undefined) ?? null;
  const marks = Object.entries(r.marks).map(([ref, k]) => { const [critic, n] = ref.split(" "); return { critic, point: Number(n), mark: MARK_OUT[k.as], note: k.note ?? null, at: new Date(k.at).toISOString() }; }), c = r.compared ? (JSON.parse(r.compared) as Compared) : null, named_ = (ref: string) => { const [critic, n] = ref.split(" "); return { critic: critic!, point: Number(n) }; };
  return {
    ...shape({ ...r, first: advice?.do_first ?? null, answered: takes.length }), /** What was reviewed: the page, or the words. */ reviewed: ask.kind === "page" ? ask.url : ask.kind === "question" ? ask.question : ask.text ?? null,
    /** More pages of the same site, the page a text or a picture leads to, and the rivals it was compared with. */ pages: ask.kind === "page" ? ask.pages ?? [] : [], leads_to: ask.kind === "text" || ask.kind === "picture" ? ask.leadsTo ?? null : null, rivals: ask.rivals ?? [], /** Those of them that couldn’t be read, and why. */ not_read: (m.missed ?? []).map(({ url, why }) => ({ url, why })), used_brief: Boolean(ask.brief), /** The review it comes after. */ follows: r.follows?.uuid ?? null, stopped_because: r.status === "stopped" ? r.error : null,
    result: r.status !== "done" || !advice ? null : {
      do_first: advice.do_first, why: advice.why, then: advice.next, disagreements: advice.disagreements.map((d, n) => ({ about: d.topic, sides: [d.first, d.second], settled_by: d.settles, /** What each answered after reading the other. The advice was written before. */ replies: r.replies.flatMap((x) => (JSON.parse(x) as CriticReply | null) ?? []).filter((x) => x.about === n).map((x) => ({ critic: x.critic, changed_mind: x.moved, says: x.says })) })), agree: advice.agree, watch: advice.watch || null,
      critics: takes.map(({ critic, verdict, first, points }) => ({ ...named(critic, r.own), verdict, would_change_first: first, points: points.map((p, n) => ({ ...p, number: n + 1, quote: p.quote || null, screen: p.screen || null, /** How much work it is: hour, day or week. A guess. */ effort: p.effort ?? null, mark: marks.find((k) => k.critic === critic && k.point === n + 1)?.mark ?? null, /** The page the words are on, when there were several. */ where: at(p.where), /** What a rival’s page says, in its own words. */ against: p.against ? { rival: at(p.against.rival), quote: p.against.quote } : null })) })), note: CRITICS_NOTE,
    },
    marks, /** What the team asked the critics afterwards. */ questions: r.questions.filter((q) => q.answer !== null).map((q) => ({ critic: q.critic, point: q.point, question: q.question, answer: q.answer })), /** What became of the review it follows. `status` is running or stopped while something after the advice is missing, and then retry asks for that alone. */
    compared: c && { with: c.uuid, points: c.points.map((p) => ({ ...named_(p.ref), title: p.title, now: p.now === "still" ? "still_there" as const : p.now === "unclear" ? "cannot_tell" as const : p.now, words_now: p.words ?? null, same_as: p.same ? named_(p.same) : null })), new: c.fresh.map(named_) },
    more: { status: r.more === "working" ? "running" as const : r.more === "stopped" ? "stopped" as const : "finished" as const, missing: r.left, stopped_because: r.more === "stopped" ? r.error : null },
  };
}

/** What the API and chat apps send to start a review. */
export type AskReview = { url?: unknown; text?: unknown; form?: unknown; question?: unknown; pages?: unknown; leads_to?: unknown; rivals?: unknown; follows?: unknown; background?: unknown; critics?: unknown; project?: unknown; use_brief?: unknown; estimate_only?: unknown };
const FORMS: TextForm[] = ["email", "ad", "post", "other"];
/** The same key makes the same one of its kind. Its id comes from the key and the team, so nothing has to be kept for it. */
export const idFor = (team: string, key: string, what = "review") => { const h = createHash("sha256").update(`${what}:${team}:${key}`).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export const yesNo = (v: unknown, name: string) => { if (v !== undefined && typeof v !== "boolean") bad(`${name}: use true or false.`); return v as boolean | undefined; };
function readAsk(b: AskReview): ReviewAsk {
  const has = [b.url, b.text, b.question].filter((x) => x !== undefined && x !== null);
  if (has.length !== 1 || typeof has[0] !== "string") return bad("Send one of url, text or question.");
  const about = b.background === undefined ? {} : typeof b.background === "string" ? { about: b.background.toWellFormed() } : bad("background: send text.");
  const list = (v: unknown, name: string, most: number) => (v === undefined ? undefined : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : bad(`${name}: send a list of up to ${most} addresses.`));
  const pages = list(b.pages, "pages", REVIEW_MOST.pages), rivals = list(b.rivals, "rivals", REVIEW_MOST.rivals), more = { ...(rivals ? { rivals } : {}), ...about };
  if (pages && typeof b.url !== "string") bad("pages: only with url. For a text, send leads_to.");
  if (b.leads_to !== undefined && typeof b.text !== "string") bad("leads_to: only with text. For a page, send pages.");
  if (b.leads_to !== undefined && typeof b.leads_to !== "string") bad("leads_to: send an address.");
  if (typeof b.url === "string") return { kind: "page", url: webAddress(b.url) ?? b.url, ...(pages ? { pages } : {}), ...more };
  if (typeof b.question === "string") return { kind: "question", question: b.question.toWellFormed(), ...more };
  const form = b.form ?? "other"; if (!FORMS.includes(form as TextForm)) bad("form: use email, ad, post or other.");
  return { kind: "text", form: form as TextForm, text: String(b.text).toWellFormed(), ...(b.leads_to ? { leadsTo: b.leads_to as string } : {}), ...more };
}
export async function start(w: Who, b: AskReview, key?: string) {
  const estimate = yesNo(b.estimate_only, "estimate_only"), brief = yesNo(b.use_brief, "use_brief"), ask = checked(readAsk(b)), wrong = () => bad(`critics: use ${LEAST_SEATS} to ${MOST_SEATS} of ${CRITICS.map((c) => c.id).join(", ")}, or ids of the team’s own critics.`);
  const seats = b.critics === undefined ? suggestCritics(ask) : Array.isArray(b.critics) && b.critics.every((x) => typeof x === "string") ? (b.critics as string[]) : wrong();
  if (seats.length < LEAST_SEATS || seats.length > MOST_SEATS || new Set(seats).size !== seats.length) wrong();
  const own = await ownOf(all(w), seats);
  if (seats.some((s) => !criticOf(s, own))) wrong();
  if (b.project !== undefined && typeof b.project !== "string") bad("project: send a name or an id.");
  if (key && key.length > 200) bad("Idempotency-Key: use at most 200 characters.");
  if (b.follows !== undefined && typeof b.follows !== "string") bad("follows: send the id of a review.");
  const follows = b.follows as string | undefined;
  if (follows !== undefined && (await cloud("reviews.get", { ...all(w), uuid: follows })).status !== "done") bad("follows: that review isn’t finished.");
  const { team } = await cloud("models.ofTeam", all(w));
  if (estimate) return { started: false as const, estimate: await (async () => { const { likely, most } = await reviewCost(w.token, { team: null, seats: seats.length, letters: (ask.kind === "page" ? 0 : materialOf(ask).text.length) + (ask.about?.length ?? 0), page: ask.kind === "page", pages: ask.kind === "page" ? ask.pages?.length : ask.kind === "text" && ask.leadsTo ? 1 : 0, rivals: ask.rivals?.length, follows: follows !== undefined }); return { credits: credits(likely), /** When critics disagree and answer each other. */ up_to: credits(most) }; })() };
  const { uuid } = await startReview(w.token, { team: null, strict: true, uuid: key ? idFor(team, key) : crypto.randomUUID(), ask, seats, ...(b.project ? { project: (b.project as string).toWellFormed() } : {}), ...(brief === undefined ? {} : { brief }), ...(follows ? { follows } : {}) });
  return await get(w, uuid);
}
/** Marks one change of a finished review, or with `mark` null opens it again. */
export async function mark(w: Who, uuid: string, b: { critic?: unknown; point?: unknown; mark?: unknown; note?: unknown }) {
  const { critic, point } = pointOf(b);
  if (b.mark !== null && !Object.hasOwn(MARK_IN, String(b.mark))) bad("mark: use done, later, not_for_us or null.");
  if (b.note !== undefined && typeof b.note !== "string") bad("note: send text.");
  const n = await cloud("reviews.mark", { ...all(w), uuid, critic, point, as: b.mark === null ? null : MARK_IN[b.mark as keyof typeof MARK_IN], ...(b.note === undefined ? {} : { note: (b.note as string).toWellFormed() }) });
  return { critic, point, mark: b.mark as string | null, changes: { all: n.of, done: n.done, later: n.later, not_for_us: n.no } };
}
/** Asks a critic who sat about their answer, or about one point of it. The same key gives the same answer and is paid for once. */
export async function askAbout(w: Who, uuid: string, b: { critic?: unknown; point?: unknown; question?: unknown }, key?: string) {
  if (typeof b.critic !== "string") return bad("critic: send the id of one who sat, such as copy.");
  if (typeof b.question !== "string") return bad("question: send text.");
  if (b.point !== undefined && !Number.isInteger(b.point)) bad("point: send the number of the point.");
  if (key && key.length > 200) bad("Idempotency-Key: use at most 200 characters.");
  const id = key ? idFor((await cloud("models.ofTeam", all(w))).team, key, `ask:${uuid}`) : crypto.randomUUID(), { answer } = await askOne(w.token, { team: null, uuid, id, critic: b.critic, question: b.question, ...(b.point === undefined ? {} : { point: b.point as number }) });
  const own = b.critic.startsWith("own") ? (await cloud("reviews.get", { ...all(w), uuid })).own : [];
  return { critic: named(b.critic, own), question: b.question, /** Null while another request with the same key is still being answered. */ answer, note: CRITICS_NOTE };
}
/** One point by its critic and its number, as get_review gives them. */
function pointOf(b: { critic?: unknown; point?: unknown }) {
  if (typeof b.critic !== "string") return bad("critic: send the id of one who sat, such as copy.");
  if (!Number.isInteger(b.point)) return bad("point: send the number of the point.");
  return { critic: b.critic, point: b.point as number };
}
export async function retry(w: Who, uuid: string, without?: unknown) { await reviewAgain(w.token, { team: null, uuid, without: yesNo(without, "without_missing"), credit: true }); return await get(w, uuid); }
export async function share(w: Who, uuid: string) { const s = await cloud("reviews.share", { ...all(w), uuid, on: true }); return { url: s.host ? `https://${s.host}/${s.share}` : `${site()}/r/${s.share}` }; }
export const unshare = async (w: Who, uuid: string) => { await cloud("reviews.share", { ...all(w), uuid, on: false }); };
export const remove = async (w: Who, uuid: string) => { await cloud("reviews.remove", { ...all(w), uuid }); };

// The business brief

/** The key of a project from its key, its website or its name. A name nobody used is said, and makes nothing. */
export async function hostNamed(w: Who, project: string): Promise<string> {
  const p = project.toWellFormed().trim();
  if (/^~[a-z0-9]{12}$/.test(p)) return p;
  const { names } = await cloud("projects.names", all(w)), found = names.find((n) => n.name.toLowerCase() === p.toLowerCase());
  if (found) return found.host;
  const url = /^[^\s]+\.[^\s]+$/.test(p) ? webAddress(p) : null;
  return url ? hostOf(url).replace(/^www\./, "") : bad("project: use a website or the name of one of your projects.");
}
export const briefs = async (w: Who) => (await cloud("briefs.list", all(w))).map((b) => ({ id: b.host, name: b.name }));
export async function brief(w: Who, project: string) {
  const host = await hostNamed(w, project), b = await cloud("briefs.get", { ...all(w), host });
  return {
    project: host, updated_at: b.updatedAt && new Date(b.updatedAt).toISOString(), /** Its website is being read for a draft. */ drafting: b.drafting, last_draft_failed: b.error, has_website: b.website,
    parts: Object.fromEntries(BRIEF.map((p) => { const l = b.brief[p.id]; return [p.id, { title: p.title, what_belongs_here: p.asks, text: l?.text ?? "", from: l?.from ?? null, website_now_says: l?.suggested ? { text: l.suggested.text, from: l.suggested.from } : null }]; })),
  };
}
export async function write(w: Who, project: string, parts: unknown) {
  const given = parts && typeof parts === "object" && !Array.isArray(parts) ? Object.entries(parts) : [], ids = BRIEF.map((p) => p.id as string);
  if (!given.length || given.some(([k, v]) => !ids.includes(k) || typeof v !== "string")) bad(`parts: send the text of one or more of ${ids.join(", ")}.`);
  // All of it is looked at first, so that nothing is half written.
  if (given.some(([, v]) => (v as string).trim().length > MOST_PART)) bad(`Keep each part to ${MOST_PART} letters.`);
  const host = await hostNamed(w, project);
  for (const [part, text] of given) await cloud("briefs.type", { ...all(w), host, part, text: (text as string).toWellFormed() });
  return await brief(w, host);
}
export async function draft(w: Who, project: string, estimateOnly?: unknown) {
  const host = await hostNamed(w, project);
  if (yesNo(estimateOnly, "estimate_only")) {
    if (!(await cloud("briefs.get", { ...all(w), host })).website) bad("This project has no website to read. Fill the brief in yourself.");
    return { started: false as const, estimate: { credits: credits(await draftCost(w.token, null)) } };
  }
  await startDraft(w.token, { team: null, host });
  return { ...(await brief(w, host)), drafting: true, note: DRAFT_AS };
}
