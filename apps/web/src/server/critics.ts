// Marketing critics on the web server: starts a review, reads its page, asks the critics and keeps each answer in the backend. Nothing of a visitor test is read here.
import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import sharp from "sharp";
import { z } from "zod";
import { cut } from "@climbos/cloud/cut";
import type { Args, Result } from "@climbos/cloud/client";
import { inCredit } from "@climbos/cloud/money";
import { addPages, askCritic, briefTold, ClaudeError, cleanSeats, compareReviews, criticsHtml, estimateAsking, estimateReview, hostOf, isPrivate, LEAST_SEATS, materialOf, MOST_ABOUT, MOST_QUESTION, MOST_REVIEWED, MOST_SEATS, repliesTo, replyKey, replyTo, review, REVIEW_MOST, shortAddress, webAddress, type Advice, type Brain, type Before, type Compared, type CriticId, type CriticReply, type PageRead, type Review, type ReviewAsk, type ReviewMaterial, type ModelUse, type OwnCritic, type Take } from "@climbos/engine";
import { type Held, type HeldInputs, modelsBy, NOT_YOURS } from "./chat-held";
import { cloud, CloudError } from "./cloud";
import { readBy } from "./look";
import { lost } from "./lost";
import faces from "./critic-faces.json";
import { gateway } from "./people";
import { brandOf } from "./report";

type Team = Args<"web", "reviews.get">["team"];
type Who = { token: string; team: Team };
/** The team and its models. A program's token has a team of its own, so it sends none. */
export async function teamOf(token: string, team: Team): Promise<{ team: string; use: ModelUse }> { return token.startsWith("cos_") ? await cloud("models.ofTeam", { token, team }) : { team: team!, use: (await cloud("teams.get", { token, team: team! })).use }; }
/** The longest one run may take, a little under what the server allows, so that it can still say that it stopped. */
export const LONGEST = 280_000;
/** What a page usually has, for the price before it is read. */
const USUAL = { letters: 6000, shots: 5 };

const about = z.string().trim().max(MOST_ABOUT, `Keep the background under ${MOST_ABOUT.toLocaleString("en-US")} characters.`).optional().transform((t) => t || undefined);
const typed = z.string().trim().max(REVIEW_MOST.address, "That address is too long."), some = z.array(typed).max(20).optional(), one = typed.optional();
const asks = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("page"), url: typed, pages: some, rivals: some, about }),
  z.object({ kind: z.literal("text"), form: z.enum(["email", "ad", "post", "other"]), text: z.string().trim().min(1, "Paste the text to review.").max(MOST_REVIEWED, `Keep the text under ${MOST_REVIEWED.toLocaleString("en-US")} characters.`), leadsTo: one, rivals: some, about }),
  z.object({ kind: z.literal("picture"), form: z.enum(["ad", "post", "other"]), text: z.string().trim().max(MOST_REVIEWED, `Keep the text under ${MOST_REVIEWED.toLocaleString("en-US")} characters.`).optional(), leadsTo: one, rivals: some, about }),
  z.object({ kind: z.literal("question"), question: z.string().trim().min(1, "Type a question.").max(MOST_QUESTION, `Keep the question under ${MOST_QUESTION} characters.`), rivals: some, about }),
]);
/** An address that anybody can open, whole. `which` names it when there are several. */
function open(typed: string, which = false): string {
  const url = webAddress(typed);
  if (!url) throw new CloudError("invalid", which ? `“${short(typed, 60)}” isn’t a web address.` : "That isn’t a web address.");
  if (isPrivate(url)) throw new CloudError("invalid", "That address is only reachable from your own computer or network. climbOS can only read pages that are open to the internet.");
  return url;
}
const same = (url: string) => { const u = new URL(url); return `${hostOf(url)}${u.pathname.replace(/\/$/, "")}${u.search}`; };
/** Several addresses, each once and none of `but`. Empty lines of the form are passed over. */
function several(given: readonly string[] | undefined, most: number, many: string, but: readonly string[] = []): string[] {
  const seen = new Set(but.map(same)), out = (given ?? []).filter(Boolean).map((x) => open(x, true)).filter((x) => { const key = same(x); return !seen.has(key) && seen.add(key); });
  if (out.length > most) throw new CloudError("invalid", many);
  return out;
}
/** What was asked, checked and with whole addresses. `pictures` is how many files came with it. */
export function readAsk(given: unknown, pictures = 0): ReviewAsk {
  const got = asks.safeParse(given);
  if (!got.success) throw new CloudError("invalid", got.error.issues[0]?.message ?? "Choose what to review.");
  const { rivals: wanted, ...a } = got.data, mine = a.kind === "page" ? open(a.url) : a.kind !== "question" && a.leadsTo ? open(a.leadsTo, true) : null;
  if (a.kind === "picture" && !pictures) throw new CloudError("invalid", "Add a picture to review.");
  if (a.kind === "picture" && pictures > REVIEW_MOST.pictures) throw new CloudError("invalid", `Add up to ${REVIEW_MOST.pictures} pictures.`);
  if (a.kind !== "picture" && pictures) throw new CloudError("invalid", "Pictures are a review of their own.");
  const rivals = several(wanted, REVIEW_MOST.rivals, `Add up to ${REVIEW_MOST.rivals} rivals.`), more = rivals.length ? { rivals } : {};
  if (mine && rivals.some((x) => hostOf(x) === hostOf(mine))) throw new CloudError("invalid", `${hostOf(mine)} is the website under review. Add a rival’s address.`);
  if (a.kind === "question") return { ...a, ...more };
  if (a.kind !== "page") { const { leadsTo: _, text, ...rest } = a, leads = mine ? { leadsTo: mine } : {}; return rest.kind === "text" ? { ...rest, text: text!, ...leads, ...more } : { ...rest, count: pictures, ...(text ? { text } : {}), ...leads, ...more }; }
  const pages = several(a.pages, REVIEW_MOST.pages, `Add up to ${REVIEW_MOST.pages} more pages.`, [mine!]), other = pages.find((x) => hostOf(x) !== hostOf(mine!));
  if (other) throw new CloudError("invalid", `${shortAddress(other)} isn’t on ${hostOf(mine!)}. Add pages of the same website.`);
  const { pages: _, ...rest } = a;
  return { ...rest, url: mine!, ...(pages.length ? { pages } : {}), ...more };
}
/** The pages besides the one it is about: more of the same site, or the one a text or a picture leads to. */
const pagesBeside = (a: ReviewAsk) => (a.kind === "page" ? a.pages ?? [] : a.kind !== "question" && a.leadsTo ? [a.leadsTo] : []);
/** What a review is called until somebody renames it. */
const titleOf = (a: ReviewAsk) => (a.kind === "page" ? `${hostOf(a.url).replace(/^www\./, "")}${new URL(a.url).pathname.replace(/\/$/, "")}` : a.kind === "picture" && !a.text ? { ad: "Ad in pictures", post: "Post in pictures", other: "Pictures" }[a.form] : (a.kind === "question" ? a.question : a.text!).replace(/\s+/g, " ").trim());
export const short = (t: string, most: number) => (t.length > most ? `${cut(t, most - 1).trimEnd()}…` : t);
const WHAT = { email: "an email", ad: "an ad", post: "a post", other: "a text" } as const;
/** The line in Spending. The words of a text stay out of it. */
const label = (a: ReviewAsk, critics: number) => `Reviewed ${a.kind === "page" ? short(titleOf(a), 80) : a.kind === "text" ? WHAT[a.form] : a.kind === "picture" ? (a.form === "other" ? "pictures" : WHAT[a.form]) : "a question"} with ${critics} critics`;

/** The backend says the same of a program. */
export async function mayStart(who: Who, what = "reviews") { if (who.team && (await cloud("teams.get", { token: who.token, team: who.team })).role === "viewer") throw new CloudError("forbidden", `Viewers can’t start ${what}. Ask a member to do it.`); }
/** The team's own critics among these, as they are now. Nobody is looked up when only climbOS's eight are asked. */
export async function ownOf(who: Who, seats: readonly string[]): Promise<OwnCritic[]> { return seats.some((s) => s.startsWith("own")) ? (await cloud("ownCritics.list", who)).filter((c) => seats.includes(c.id)) : []; }
export type StartReview = { team: Team; /** The form's own, so that a second press makes no second review. */ uuid: string; ask: unknown; /** The team's own uploads, for a review of pictures. */ pictures?: string[]; seats: string[]; /** A project's key or a new name, for what isn't a page. */ project?: string; /** False leaves the project’s business brief out. */ brief?: boolean; /** The finished review it comes after: this one says what became of its points. */ follows?: string; /** A chat app on the person’s Mac does it, for no credit. */ chat?: string; /** For a program: what keeps it from beginning, such as no credit, is thrown. The app shows it on the review’s own page. */ strict?: boolean };
export async function startReview(token: string, p: StartReview) {
  const who = { token, team: p.team }, files = Array.isArray(p.pictures) ? p.pictures.map(String) : [], ask = readAsk(p.ask, files.length), asked = Array.isArray(p.seats) ? p.seats.map(String) : [], made = await ownOf(who, asked), seats = cleanSeats(asked, made);
  if (asked.some((s) => s.startsWith("own") && !made.some((c) => c.id === s))) throw new CloudError("not_found", "One of your own critics was deleted. Choose again who reviews it.");
  if (!seats) throw new CloudError("invalid", `Choose ${LEAST_SEATS} to ${MOST_SEATS} critics.`);
  await mayStart(who);
  const host = ask.kind === "page" ? hostOf(ask.url).replace(/^www\./, "") : p.project ? (await cloud("projects.named", { ...who, project: String(p.project).slice(0, 200) })).host : undefined, uuid = z.uuid().parse(p.uuid);
  // As it is now: the review keeps these words, whatever becomes of the brief.
  const brief = host && p.brief !== false ? briefTold((await cloud("briefs.get", { ...who, host })).brief) : "";
  await cloud("reviews.create", { ...who, uuid, title: short(titleOf(ask), 100), kind: ask.kind, ask: JSON.stringify({ ...ask, ...(brief ? { brief } : {}), /* The review keeps them as they are now. */ ...(made.length ? { own: made } : {}) }), seats, ...(host ? { host } : {}), ...(files.length ? { pictures: files as never } : {}), ...(p.follows ? { follows: String(p.follows).slice(0, 64) } : {}), ...(p.chat ? { chat: p.chat } : {}) });
  // Taken before the answer, so that nobody is told of a stopped review while it goes on again.
  const hold = randomUUID();
  let mine = false;
  try { mine = await cloud("reviews.claim", { ...who, uuid, hold, ...(p.chat ? { chat: p.chat } : {}) }); } catch (e) {
    if (!(e instanceof CloudError)) lost("review", e);
    await cloud("reviews.refuse", { ...who, uuid, error: e instanceof CloudError ? e.message : SORRY }).catch((x: unknown) => lost("review", x));
    if (p.strict) throw e;
  }
  if (mine) after(() => runReview(who, uuid, hold, p.chat));
  return { uuid };
}
/** Another try of one that stopped, or of what was still to come after the advice. `without` leaves out whoever hasn't answered.
 * With `chat` that chat app does it. What a chat app was doing goes on for credits only with `credit`, which says that somebody chose so. */
export async function reviewAgain(token: string, p: { team: Team; uuid: string; without?: boolean; chat?: string; credit?: boolean }) {
  const who = { token, team: p.team }, which = { ...who, uuid: String(p.uuid) };
  await mayStart(who);
  if (p.without) await cloud("reviews.without", which); else await cloud("reviews.get", which);
  // Taken before the answer, so that the page finds it at work and hears at once why it can't go on.
  const hold = randomUUID();
  if (await cloud("reviews.claim", { ...which, hold, ...(p.chat ? { chat: p.chat } : p.credit ? { credit: true } : {}) })) after(() => runReview(who, which.uuid, hold, p.chat));
}

/** How many replies there can be: two disagreements with two each. With two or three critics only one is likely, but nobody knows. */
const REPLIES = 4;
/** What a review will likely take, where 1 is 100 credits, and the most it takes when critics disagree and answer each other. */
export async function reviewCost(token: string, p: { team: Team; seats: number; letters: number; page: boolean; /** More pages, the one a text leads to included. */ pages?: number; rivals?: number; pictures?: number; /** It is held against the review before it. */ follows?: boolean }) {
  const { use } = await teamOf(token, p.team), n = z.number().int().min(1).max(MOST_SEATS).parse(p.seats), many = (n: unknown, most: number) => z.number().int().min(0).max(most).parse(n ?? 0), letters = p.page ? USUAL.letters : z.number().min(0).max(100_000).parse(p.letters);
  const said = (replies: number) => { const e = estimateReview(use, { seats: n, letters, shots: p.page ? USUAL.shots : 0, pages: many(p.pages, REVIEW_MOST.pages), rivals: many(p.rivals, REVIEW_MOST.rivals), pictures: many(p.pictures, REVIEW_MOST.pictures), follows: p.follows === true, replies }); return inCredit(e.dollars, e.requests); };
  return { likely: said(0), most: said(REPLIES) };
}

type Seen = { url: string; title: string; text: string; shots: { id: string; device: "desktop" | "phone"; at: "top" | "down"; jpeg: string }[] };
/** The longest side of a picture as critics see it, in pixels. A larger one costs more and shows them nothing more. */
const SIDE = 1568;
/** A picture somebody added, drawn again from its pixels: smaller, on white, and without what a phone writes into a photo. */
async function drawn(bytes: Uint8Array, n: number): Promise<Uint8Array> {
  try {
    const image = sharp(bytes, { limitInputPixels: 40_000_000 }), { format } = await image.metadata();
    if (!["png", "jpeg", "webp"].includes(format)) throw new Error("format");
    return new Uint8Array(await image.rotate().resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 88 }).toBuffer());
  } catch { throw new CloudError("invalid", `Picture ${n} can’t be opened. Save it as a PNG, JPEG or WebP and start again.`); }
}
/**
 * What the critics are given, with its screens by name. The page, its other pages and the rivals are read at once, in one request. One of the others that can't be read is named in the material and stops nothing. When the reader itself has
 * no time, the review stops before anybody was asked: trying again costs nothing.
 */
async function gather(team: string, ask: ReviewAsk, picture: (name: string) => Promise<Uint8Array | null>, signal: AbortSignal): Promise<{ material: ReviewMaterial; jpegs: Map<string, Uint8Array> }> {
  const pages = pagesBeside(ask), rivals = ask.rivals ?? [], also = [...pages.map((url) => ({ url })), ...rivals.map((url) => ({ url, rival: true as const }))], jpegs = new Map<string, Uint8Array>(), bytes = (jpeg: string) => new Uint8Array(Buffer.from(jpeg, "base64"));
  let main: ReviewMaterial, got: PageRead[] = [];
  if (ask.kind === "page") {
    const page = await readBy<Seen & { also?: PageRead[] }>({ url: ask.url, ...(also.length ? { also } : {}), team }, "The page couldn’t be read. Try again in a minute.", signal);
    main = { title: page.title, url: page.url, text: page.text, shots: page.shots.map(({ jpeg: _, ...s }) => s) }; got = page.also ?? [];
    for (const s of page.shots) jpegs.set(s.id, bytes(s.jpeg));
  } else {
    main = materialOf(ask);
    // One after the other: a large picture takes a lot of memory while it is open.
    for (const [n, s] of main.shots.entries()) jpegs.set(s.id, await drawn((await picture(`U${n + 1}`)) ?? new Uint8Array(), n + 1));
    // A runner from before a release knows only pages of one's own and calls this no address.
    if (also.length) got = (await readBy<{ also?: PageRead[] }>({ also, team }, "The pages couldn’t be read. Try again in a minute.", signal).catch((e: unknown) => { if (e instanceof CloudError && e.code === "invalid") return { also: [] }; throw e; })).also ?? [];
  }
  const read = also.map(({ url }, n): PageRead => (got[n]?.asked === url ? got[n]! : { asked: url, error: "climbOS couldn’t read it this time." })), whole = addPages(main, read.slice(0, pages.length), read.slice(pages.length));
  for (const [name, jpeg] of whole.jpegs) jpegs.set(name, bytes(jpeg));
  return { material: whole.material, jpegs };
}
/** Keeps an answer that is paid for, so it is offered twice. */
const twice = (store: () => Promise<unknown>) => store().catch(async (e: unknown) => { if (e instanceof CloudError && e.code !== "server") throw e; await new Promise((go) => setTimeout(go, 500)); await store(); });
/** What was asked, with what the owner closed in the reviews before it. */
const askOf = (s: { ask: string; before: string | null }): ReviewAsk => { const closed = s.before ? (JSON.parse(s.before) as Before).closed : []; return { ...(JSON.parse(s.ask) as ReviewAsk), ...(closed.length ? { closed } : {}) }; };
type Going = { row: Result<"web", "reviews.get">; /** Whoever runs it, with their hold. */ mine: Who & { uuid: string; hold: string; /** The chat app that answers. */ chat?: string }; material: ReviewMaterial; pictures: ReadonlyMap<string, Uint8Array>; brain: Brain; use: ModelUse; signal: AbortSignal; /** Hears of everything that is being kept. */ soon?: (kept: Promise<unknown>) => void };
/** Goes on from what a review has: whoever hasn't answered, then the chair, then the rest. Each answer is kept as it comes. A chat app's answers go through here from the start each time, so it asks the same for the same review. */
async function goOn({ row, mine, material, pictures, brain, use, signal, soon }: Going): Promise<void> {
  const before = row.before ? (JSON.parse(row.before) as Before) : null, ask = askOf(row), keep = (store: () => Promise<unknown>) => { const p = twice(store); soon?.(p); return p; };
  const seats = row.seats as CriticId[], have = row.takes.map((t) => JSON.parse(t.body) as Take), takes = new Map(have.map((t) => [t.critic, t]));
  let left = row.left, advice = row.advice ? (JSON.parse(row.advice) as Advice) : null;
  if (!advice) {
    advice = await review({ brain, use, ask, material, seats, have, pictures, signal, keep: async (t) => { await keep(() => cloud("reviews.keepTake", { ...mine, critic: t.critic, body: JSON.stringify(t) })); takes.set(t.critic, t); } });
    left = [...repliesTo(advice).map((x) => replyKey(x.about, x.critic)), ...(before ? ["compared"] : [])];
    // From here on the review is done and can be read, whatever becomes of the rest.
    await keep(() => cloud("reviews.keepAdvice", { ...mine, body: JSON.stringify(advice), first: advice!.do_first, ...(left.length ? { left } : {}) }));
  }
  const all = seats.flatMap((c) => takes.get(c) ?? []), said = advice;
  // At once, and each kept as it comes. One that fails doesn't stop the others, and only what is missing is asked for again.
  const rest = await Promise.allSettled(left.map(async (key) => {
    const got = key === "compared" ? before && (await compareReviews(brain, use.report, ask, material, all, before, signal)) : await (() => { const x = repliesTo(said).find((x) => replyKey(x.about, x.critic) === key); return x && replyTo(brain, use.check, ask, material, all, said, x.about, x.critic, signal); })();
    await keep(() => cloud("reviews.keepMore", { ...mine, key, body: JSON.stringify(got ?? null) }));
  })), failed = rest.find((x) => x.status === "rejected");
  if (failed) throw failed.reason;
}
/** What a review is called in Spending. */
const lineOf = (row: { ask: string; before: string | null; seats: string[] }) => label(askOf(row), row.seats.length);
/** Runs a review, or goes on with one that stopped, or with `chat` reads what it is about and hands it to that chat app. Whoever comes second, while it runs or after it, does nothing. */
export async function runReview(who: Who, uuid: string, taken?: string, chat?: string): Promise<void> {
  const which = { ...who, uuid }, hold = taken ?? randomUUID(), mine = { ...which, hold };
  if (!taken) try { if (!(await cloud("reviews.claim", mine))) return; } catch (e) {
    // Such as no credit: said where they look, though nothing began.
    if (!(e instanceof CloudError)) lost("review", e);
    return void (await cloud("reviews.refuse", { ...which, error: e instanceof CloudError ? e.message : SORRY }).catch((x: unknown) => lost("review", x)));
  }
  try {
    const signal = AbortSignal.timeout(LONGEST), [stored, { use, team }] = await Promise.all([cloud("reviews.get", which), teamOf(who.token, who.team)]), ask = askOf(stored), pictures = new Map<string, Uint8Array>();
    const picture = async (name: string) => { const url = await cloud("reviews.image", { ...which, name }), r = url ? await fetch(url, { cache: "no-store", signal }).catch(() => null) : null; return r?.ok ? new Uint8Array(await r.arrayBuffer()) : null; };
    let material: ReviewMaterial;
    if (stored.material) {
      material = JSON.parse(stored.material) as ReviewMaterial;
      await Promise.all(stored.shots.map(async (name) => { const jpeg = await picture(name); if (jpeg) pictures.set(name, jpeg); }));
    } else {
      const got = await gather(team, ask, picture, signal), files: { name: string; file: string }[] = [];
      material = got.material;
      await Promise.all([...got.jpegs].map(async ([name, jpeg]) => {
        const sent = await fetch(await cloud("reviews.uploadUrl", mine), { method: "POST", headers: { "content-type": "image/jpeg" }, body: jpeg as never, signal });
        if (!sent.ok) throw new CloudError("server", "The screens couldn’t be saved. Try again in a minute.");
        files.push({ name, file: ((await sent.json()) as { storageId: string }).storageId });
      }));
      // In the order critics see them, whichever arrived first, so that a second try finds the same in Claude's cache.
      for (const [name, jpeg] of got.jpegs) pictures.set(name, jpeg);
      files.sort((a, b) => [...pictures.keys()].indexOf(a.name) - [...pictures.keys()].indexOf(b.name));
      await cloud("reviews.keepPage", { ...mine, material: JSON.stringify(material), shots: files as never });
    }
    // Loaded here, since it runs the review itself.
    if (chat) return void (await (await import("./chat-jobs")).handOver({ token: who.token, team: who.team! }, { kind: "review", uuid }, chat, { label: lineOf(stored), hold, steps: stored.advice ? stored.left.length : stored.seats.length - stored.takes.length + 1 + (stored.before ? 1 : 0) }));
    await goOn({ row: stored, mine, material, pictures, brain: gateway(who.token, team, { id: `review:${uuid}`, label: lineOf(stored), kind: "critics" }), use, signal });
  } catch (e) {
    const known = e instanceof CloudError || e instanceof ClaudeError, late = e instanceof DOMException && e.name === "TimeoutError";
    if (!known && !late) lost("review", e);
    // Deleted or taken over meanwhile: then there is nobody to tell.
    await cloud("reviews.stop", { ...mine, error: known ? (e as Error).message : late ? "This took too long. What the critics have said is kept, so try again." : SORRY }).catch(() => undefined);
  }
}
/** The screens of the reviews a chat app is at, in the order the critics see them. It asks for the same ones with every answer, so the last two reviews' are remembered. */
const seenLately = new Map<string, Promise<Map<string, Uint8Array>>>();
function screensOf(who: Who, row: Pick<Result<"web", "reviews.get">, "uuid" | "shots" | "createdAt">): Promise<Map<string, Uint8Array>> {
  const key = [row.uuid, row.createdAt, ...row.shots].join(), had = seenLately.get(key);
  if (had) return had;
  // Without one of them it would be another question, so then nothing is asked.
  const now = Promise.all(row.shots.map(async (name) => { const url = await cloud("reviews.image", { ...who, uuid: row.uuid, name }), r = url ? await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) }).catch(() => null) : null; if (!r?.ok) throw new CloudError("server", "The screens couldn’t be read. Call next_job again in a minute."); return [name, new Uint8Array(await r.arrayBuffer())] as const; })).then((all) => new Map(all));
  seenLately.set(key, now); now.catch(() => seenLately.delete(key));
  for (const old of [...seenLately.keys()].slice(0, -2)) seenLately.delete(old);
  return now;
}
/** The same review, done by a chat app. */
export const reviewByChat: Held<HeldInputs["review"]> = {
  async run({ who, input, job, brain, signal, app, soon }) {
    const [row, { use }] = await Promise.all([cloud("reviews.get", { ...who, uuid: input.uuid }), teamOf(who.token, who.team)]);
    if (row.job?.uuid !== job || row.material === null) throw new CloudError("gone", NOT_YOURS);
    await goOn({ row, mine: { ...who, uuid: input.uuid, hold: job, chat: app }, material: JSON.parse(row.material) as ReviewMaterial, pictures: await screensOf(who, row), brain, use, signal, soon });
  },
  // Every part was kept as it came, and the last of them ended the job.
  keep: async () => "The review is in climbOS, under Marketing critics.",
};
type Asking = { team: Team; uuid: string; /** The form's own, so that a second press asks nothing twice. */ id: string; critic: string; point?: number; question: string; /** A chat app on the person’s Mac answers. */ chat?: string };
/** The longest one question may take. The backend waits a little longer before it can be asked again. */
const TALK = 150_000;
/** One question about a review, put to its critic. `before` are the ids of the questions it goes on from. */
function talk(o: { row: Result<"web", "reviews.get">; q: { critic: string; point: number | null; question: string }; before: readonly string[]; brain: Brain; use: ModelUse; pictures: ReadonlyMap<string, Uint8Array>; signal: AbortSignal }): Promise<string> {
  const { row, q } = o, r = reviewOf(row);
  const before = o.before.flatMap((id) => { const b = row.questions.find((x) => x.id === id); return b?.answer ? [{ question: b.question, answer: b.answer }] : []; });
  return askCritic(o.brain, o.use.check, { ask: askOf(row), material: r.material, take: r.takes.find((t) => t.critic === q.critic)!, ...(q.point === null ? {} : { point: q.point }), before, question: q.question.trim(), pictures: o.pictures }, o.signal);
}
/** The same question, answered by a chat app. */
export const askedByChat: Held<HeldInputs["asked"]> = {
  async run({ who, input, job, brain, signal }) {
    const [row, { use }] = await Promise.all([cloud("reviews.get", { ...who, uuid: input.uuid }), teamOf(who.token, who.team)]);
    const q = row.questions.find((q) => q.id === input.id);
    if (!q || q.job?.uuid !== job) throw new CloudError("gone", NOT_YOURS);
    return await talk({ row, q, before: input.before, brain, use, pictures: await screensOf(who, row), signal });
  },
  async keep({ who, input, job, value, app }) { await cloud("reviews.answer", { ...who, uuid: input.uuid, id: input.id, answer: String(value), hold: job, chat: app }); return "The answer is in climbOS, with the review."; },
};
/** Asks a critic about a finished review and keeps the answer with it. Who asks waits for it; if they leave, it is there when they come back. */
export async function askOne(token: string, p: Asking): Promise<{ answer: string | null }> {
  const who = { token, team: p.team }, which = { ...who, uuid: String(p.uuid) }, id = z.uuid().parse(p.id), question = String(p.question).toWellFormed(), point = p.point === undefined ? undefined : z.number().int().min(1).max(20).parse(p.point), chat = p.chat, hold = randomUUID();
  const taken = await cloud("reviews.ask", { ...which, id, critic: String(p.critic), question, ...(point === undefined ? {} : { point }), ...(chat ? { chat, hold } : {}) });
  if (taken.state !== "ask") return { answer: taken.answer };
  try {
    const signal = AbortSignal.timeout(TALK), [stored, { use, team }] = await Promise.all([cloud("reviews.get", which), teamOf(who.token, who.team)]), ask = askOf(stored), before = stored.questions.flatMap((q) => (q.critic === p.critic && q.answer !== null && q.id !== id ? [q.id] : [])), line = `Asked critics about ${ask.kind === "page" ? short(titleOf(ask), 80) : ask.kind === "question" ? "a question" : ask.kind === "picture" && ask.form === "other" ? "pictures" : WHAT[ask.form]}`;
    if (chat) { const { error } = await (await import("./chat-jobs")).handOver({ token: who.token, team: who.team! }, { kind: "asked", uuid: which.uuid, id, before }, chat, { label: line, hold }); if (error) throw new CloudError("invalid", error); return { answer: null }; }
    const pictures = new Map<string, Uint8Array>();
    // In the order the critics saw them, so that the next question finds the same in Claude's cache.
    const seen = await Promise.all(stored.shots.map(async (name) => { const url = await cloud("reviews.image", { ...which, name }), got = url ? await fetch(url, { cache: "no-store", signal }).catch(() => null) : null; return [name, got?.ok ? new Uint8Array(await got.arrayBuffer()) : null] as const; }));
    for (const [name, jpeg] of seen) if (jpeg) pictures.set(name, jpeg);
    const answer = await talk({ row: stored, q: { critic: String(p.critic), point: point ?? null, question }, before, brain: gateway(who.token, team, { id: `asked:${which.uuid}`, label: line, kind: "critics" }), use, pictures, signal });
    await twice(() => cloud("reviews.answer", { ...which, id, answer }));
    return { answer };
  } catch (e) {
    await cloud("reviews.answer", { ...which, id, answer: null, ...(chat ? { hold } : {}) }).catch(() => undefined);
    if (e instanceof CloudError) throw e;
    if (e instanceof ClaudeError) throw new CloudError(e.needs ?? "claude", e.message);
    if (e instanceof DOMException && e.name === "TimeoutError") throw new CloudError("server", "This took too long. Ask again in a minute.");
    lost("question to a critic", e);
    throw new CloudError("server", SORRY);
  }
}
/** What one question to a critic of this review will likely take, where 1 is 100 credits. */
export async function askingCost(token: string, p: { team: Team; letters: number; shots: number }) {
  const { use } = await teamOf(token, p.team), many = (n: unknown, most: number) => z.number().int().min(0).max(most).parse(n);
  return inCredit(estimateAsking(use, { letters: many(p.letters, 1_000_000), shots: many(p.shots, 40) }), 1);
}
export const SORRY = "climbOS had a problem. Try again in a minute.";

/** A critic's portrait inside a page that fetches nothing: a PDF, a file or a shared link, on any address. The app's own pages use the larger ones in public/critics. */
export const criticFace = (id: string): string | undefined => { const face = (faces as Record<string, string>)[id]; return face && `data:image/webp;base64,${face}`; };
type Stored = Pick<Result<"web", "reviews.get">, "title" | "ask" | "material" | "advice" | "takes" | "seats" | "createdAt" | "compared" | "replies">;
/** What the backend keeps, as the engine reads it. */
export const reviewOf = (s: Stored): Review => { const ask = JSON.parse(s.ask) as ReviewAsk; return { title: s.title, ask, material: s.material ? (JSON.parse(s.material) as ReviewMaterial) : ask.kind === "page" ? { title: "", text: "", shots: [] } : materialOf(ask), seats: s.seats as CriticId[], takes: s.takes.map((t) => JSON.parse(t.body) as Take), verdict: s.advice ? (JSON.parse(s.advice) as Advice) : null, date: s.createdAt, replies: s.replies.flatMap((x) => (JSON.parse(x) as CriticReply | null) ?? []), compared: s.compared ? (JSON.parse(s.compared) as Compared) : null }; };
/** A finished review as a file, with the team's branding and its screens inside. */
export async function exportReview(who: Who, uuid: string, o: { pdf: boolean; timeZone?: string }) {
  const which = { ...who, uuid }, s = await cloud("reviews.get", which);
  if (s.status !== "done") throw new CloudError("invalid", "The review is ready when every critic has answered.");
  const [brand, ...shots] = await Promise.all([cloud("shares.brand", { ...who, report: true }).then(brandOf), ...s.shots.filter((name) => name.startsWith("S")).map(async (name) => { const url = await cloud("reviews.image", { ...which, name }), r = url ? await fetch(url, { cache: "no-store" }).catch(() => null) : null; return [name, r?.ok ? `data:image/jpeg;base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}` : undefined] as const; })]), found = new Map(shots);
  return { html: criticsHtml(reviewOf(s), { brand, pdf: o.pdf, timeZone: o.timeZone, picture: (id) => found.get(id), face: criticFace, model: modelsBy(s.made) }), title: s.title };
}
