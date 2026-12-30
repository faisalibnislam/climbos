// The Design council on the web server: starts a review, has its page opened or its flow walked, asks the members and keeps each answer in the backend as it comes. Nothing of a visitor test or of the marketing critics is read here.
// One request may work for five minutes, and a flow alone can take four. So a run is handed from one request to the next (`handOn`), and only one of them has the review at any time.
import "server-only";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { z } from "zod";
import type { Args, Result } from "@climbos/cloud/client";
import { cut } from "@climbos/cloud/cut";
import { inCredit } from "@climbos/cloud/money";
import { askMember, briefTold, type Brain, ClaudeError, cleanMembers, compareCouncil, councilHtml, councilWhat, counsel, COUNCIL_MOST, type CouncilAsk, type CouncilNews, type CouncilPost, type CouncilReview, estimateAsking, estimateCouncil, fixText, hostOf, LEAST_MEMBERS, memberOf, MOST_ASKED_CRITIC, MOST_MEMBERS, perVisitor, placeTakes, POST_PLACES, type PostPlace, postWords, shortAddress, Unanswered, USUAL_VISIT, webAddress } from "@climbos/engine";
import { isNamed } from "@climbos/cloud/named";
import { cloud, CloudError, env, site } from "./cloud";
import { fitting, fromPage, fromPictures, fromWalk, type Gathered, type Picture, withOthers } from "./council-material";
import { lookAt, type Payer, walk } from "./council-reader";
import { lost } from "./lost";
import { memberFace } from "./panel-page";
import { fetched, LONGEST, open, several, short, SORRY, siteOf, stored, twice } from "./panel-run";
import { type Act, gateway } from "./people";
import { brandOf } from "./report";

type Team = Args<"web", "council.get">["team"];
type Who = { token: string; team: Team };
type Which = Who & { uuid: string };
type Row = Result<"web", "council.get">;

// What is asked

const said = (most: number, what: string) => z.string().trim().max(most, `Keep ${what} under ${most.toLocaleString("en-US")} characters.`);
const address = z.string().trim().max(COUNCIL_MOST.address, "That address is too long."), some = z.array(address).max(20).optional();
const common = {
  about: z.object({ who: said(COUNCIL_MOST.who, "who it is for"), task: said(COUNCIL_MOST.task, "what they come to do") }), freedom: z.enum(["keep", "bolder"]).default("keep"), rivals: some, draft: z.boolean().optional(),
  /** Somebody's own words, or empty to leave the business brief out. Without it the brief of the project goes along. */ background: said(COUNCIL_MOST.background, "the background").optional(),
};
const asks = z.discriminatedUnion("kind", [
  z.object({ ...common, kind: z.literal("page"), url: address, pages: some }),
  z.object({ ...common, kind: z.literal("flow"), url: address, task: said(COUNCIL_MOST.task, "the task").min(1, "Say what the guide should try to do.") }),
  z.object({ ...common, kind: z.literal("pictures"), of: z.enum(["app", "website", "logo", "brand", "social", "ad", "other"]),
    /** Of a post or an ad: where people see it, and the words that go with the pictures. */ post: z.object({ where: z.custom<PostPlace>((x) => POST_PLACES.some((p) => p.id === x), "Choose where people see it."), text: said(COUNCIL_MOST.text, "the text").default(""), headline: said(COUNCIL_MOST.headline, "the headline").optional(), button: said(COUNCIL_MOST.button, "the button").optional() }).optional() }),
  z.object({ ...common, kind: z.literal("prototype"), url: address, device: z.enum(["phone", "desktop"]) }),
]);
/** What was asked, checked and with whole addresses. `pictures` is how many files came with it. What it has besides is left out. */
export function readCouncilAsk(given: unknown, pictures = 0): CouncilAsk {
  const got = asks.safeParse(given);
  if (!got.success) throw new CloudError("invalid", got.error.issues[0]?.message ?? "Choose what to review.");
  const { rivals: wanted, draft, background, ...a } = got.data, mine = a.kind === "pictures" ? null : open(a.url);
  if (a.kind === "pictures" && !pictures) throw new CloudError("invalid", "Add a picture to review.");
  if (pictures > COUNCIL_MOST.pictures) throw new CloudError("invalid", `Add up to ${COUNCIL_MOST.pictures} pictures.`);
  if (a.kind !== "pictures" && pictures) throw new CloudError("invalid", "Pictures are a review of their own.");
  const rivals = several(wanted, COUNCIL_MOST.rivals, `Add up to ${COUNCIL_MOST.rivals} rivals.`), more = { ...(rivals.length ? { rivals } : {}), ...(draft ? { draft } : {}), /* Empty is kept too: it says that somebody left the brief out. */ ...(background === undefined ? {} : { background }) };
  if (mine && a.kind !== "prototype" && rivals.some((x) => siteOf(x) === siteOf(mine))) throw new CloudError("invalid", `${siteOf(mine)} is the website under review. Add a rival’s address.`);
  if (a.kind === "pictures") { const { post, of, ...rest } = a; return { ...rest, of, count: pictures, ...(post && (of === "social" || of === "ad") ? { post: postOf(of, post) } : {}), ...more }; }
  if (a.kind !== "page") return { ...a, url: mine!, ...more };
  const pages = several(a.pages, COUNCIL_MOST.pages, `Add up to ${COUNCIL_MOST.pages} more pages.`, [mine!]), other = pages.find((x) => hostOf(x) !== hostOf(mine!)), { pages: _, ...rest } = a;
  if (other) throw new CloudError("invalid", `${shortAddress(other)} isn’t on ${hostOf(mine!)}. Add pages of the same website.`);
  return { ...rest, url: mine!, ...(pages.length ? { pages } : {}), ...more };
}
/** The words of a post or an ad, without those that were left empty. Only an ad has a headline and a button. */
function postOf(of: "social" | "ad", { where, text, headline, button }: CouncilPost): CouncilPost {
  if (!placeTakes(of, where)) throw new CloudError("invalid", "Choose where people see it.");
  return { where, text, ...(of === "ad" && headline ? { headline } : {}), ...(of === "ad" && button ? { button } : {}) };
}
/** What a review is called until somebody renames it. */
const titleOf = (a: CouncilAsk) => (a.kind === "page" ? shortAddress(a.url).replace(/^www\./, "") : a.kind === "flow" ? `${siteOf(a.url)}: ${a.task.replace(/\s+/g, " ")}` : councilWhat(a));
/** What it is of, for Spending. What somebody typed stays out of it. */
const subject = (a: CouncilAsk) => (a.kind === "page" ? short(titleOf(a), 80) : a.kind === "flow" ? `a flow on ${short(siteOf(a.url), 60)}` : a.kind === "prototype" ? "a prototype" : { app: "an app in pictures", website: "a website in pictures", logo: "a logo", brand: "a brand", social: "a social media post", ad: "an ad", other: "pictures" }[a.of]);
const actOf = (uuid: string, r: Pick<CouncilReview, "ask" | "members">): Act => ({ id: `council:${uuid}`, label: `Design review of ${subject(r.ask)} with ${r.members.length} members`, kind: "council" });

/** The team, for somebody who may start something and whose team has the council. Asked before anything is made for them. */
async function mayUse(who: Who) {
  const t = await cloud("teams.get", who);
  if (t.role === "viewer") throw new CloudError("forbidden", "Viewers can’t start reviews. Ask a member to do it.");
  if (!t.doors.council) throw new CloudError("forbidden", "The Design council isn’t open for this team yet.");
  return t;
}
/** The project it goes to: its website, or for what has none the one that was chosen: a project's key, a website, or a name, which makes a new one. */
async function projectOf(who: Who, ask: CouncilAsk, chosen: string | undefined): Promise<string | undefined> {
  if (ask.kind === "page" || ask.kind === "flow") return siteOf(ask.url);
  const typed = chosen?.trim().slice(0, 200);
  if (!typed) return undefined;
  const url = !isNamed(typed) && /^[^\s]+\.[^\s]+$/.test(typed) ? webAddress(typed) : null;
  return url ? siteOf(url) : (await cloud("projects.named", { ...who, project: typed })).host;
}
/** The project's business brief as it is now. It belongs to Marketing critics, and while that is closed for a team the council works without it. */
async function briefOf(who: Who, host: string | undefined): Promise<string> { if (!host) return ""; try { return cut(briefTold((await cloud("briefs.get", { ...who, host })).brief), COUNCIL_MOST.background); } catch (e) { if (e instanceof CloudError && e.code === "forbidden") return ""; throw e; } }

export type StartCouncil = { team: Team; /** The form's own, so that a second press makes no second review. */ uuid: string; ask: unknown; members: string[]; /** For what is no website: a project's key, its website or a new name. */ host?: string; /** The ids of the team's own uploads. */ pictures?: string[]; /** The finished review it comes after, from `council.next`. */ follows?: string; title?: string };
export async function startCouncil(token: string, p: StartCouncil): Promise<{ uuid: string }> {
  const who = { token, team: p.team }, files = Array.isArray(p.pictures) ? p.pictures.map(String) : [], ask = readCouncilAsk(p.ask, files.length), asked = Array.isArray(p.members) ? p.members.map(String) : [], members = cleanMembers(asked), uuid = z.uuid().parse(p.uuid), typed = (p.ask as { background?: unknown }).background;
  if (!members || members.length > MOST_MEMBERS || asked.some((m) => !memberOf(m))) throw new CloudError("invalid", `Choose ${LEAST_MEMBERS} to ${MOST_MEMBERS} members.`);
  await mayUse(who);
  const host = await projectOf(who, ask, typeof p.host === "string" ? p.host : undefined), brief = typed === undefined ? await briefOf(who, host) : "";
  // The review keeps these words, whatever becomes of the brief. `brief` says that nobody typed them, so that the next one reads the brief anew.
  await cloud("council.create", { ...who, uuid, title: short(typeof p.title === "string" && p.title.trim() ? p.title.trim() : titleOf(ask), 100), kind: ask.kind, ask: JSON.stringify({ ...ask, ...(brief ? { background: brief, brief: true } : {}) }), members, ...(host ? { host } : {}), ...(files.length ? { pictures: files as never } : {}), ...(p.follows ? { follows: String(p.follows).slice(0, 64) } : {}) });
  // Taken before the answer, so that nobody is told of a stopped review while it goes on again.
  const hold = randomUUID();
  let mine = false;
  try { mine = await cloud("council.claim", { ...who, uuid, hold }); } catch (e) {
    if (!(e instanceof CloudError)) lost("council", e);
    await cloud("council.refuse", { ...who, uuid, error: e instanceof CloudError ? e.message : SORRY }).catch((x: unknown) => lost("council", x));
  }
  if (mine) after(() => runCouncil({ ...who, uuid }, hold));
  return { uuid };
}
/** Another try of one that stopped, or of what was still to come after the conclusion: only whoever and whatever is missing. `without` ends it with those who have answered. */
export async function councilAgain(token: string, p: { team: Team; uuid: string; without?: boolean }): Promise<void> {
  const which = { token, team: p.team, uuid: String(p.uuid) }, hold = randomUUID();
  await mayUse({ token, team: p.team });
  if (await cloud("council.claim", { ...which, hold, ...(p.without === true ? { without: true } : {}) })) after(() => runCouncil(which, hold));
}

// Running one

/** How old a request may be for the members to be asked in it, how often one looks whether somebody stopped the review, and how many requests one run may take. */
const FRESH = 60_000, LOOKS = 5000, LEGS = 6, /** How many of them may wait for the runner. */ LATER = 3;
/** How long the next request may take to say that it has the review, and how long a ticket to it is good for. */
const SAYS = 10_000, GOOD = 60_000;
type Ticket = Which & { hold: string; leg: number; until: number };
const markOf = (body: string) => createHmac("sha256", env("WEB_SECRET")).update(`council-go:${body}`).digest("base64url");
/** Hands a run to a request of its own at climbOS's address, which has its full time again. False when nobody took it, and then whoever had it still has it. */
async function handOn(mine: Which & { hold: string }, leg: number): Promise<boolean> {
  if (leg >= LEGS) return false;
  const body = JSON.stringify({ token: mine.token, team: mine.team, uuid: mine.uuid, hold: mine.hold, leg: leg + 1, until: Date.now() + GOOD } satisfies Ticket), r = await fetch(`${site()}/api/council/go`, { method: "POST", headers: { "content-type": "application/json", "x-climbos-mark": markOf(body) }, body, signal: AbortSignal.timeout(SAYS), redirect: "error" }).catch(() => null);
  if (r?.ok) return true;
  // It may have been taken all the same, with an answer that got lost.
  return !(await cloud("council.running", mine).catch(() => true));
}
const ticket = z.object({ token: z.string().min(1), team: z.string().min(1), uuid: z.string().min(1), hold: z.string().min(1), leg: z.number().int().min(1).max(LEGS), until: z.number() });
/** Takes a run over, for a ticket that this very server wrote. Only one can: the review's hold changes with it. */
export async function takeOver(body: string, mark: string): Promise<"no" | "gone" | "taken"> {
  const right = Buffer.from(markOf(body)), given = Buffer.from(mark);
  if (right.length !== given.length || !timingSafeEqual(right, given)) return "no";
  let t: Ticket;
  try { t = ticket.parse(JSON.parse(body)) as Ticket; } catch { return "no"; }
  if (t.until < Date.now()) return "no";
  const which = { token: t.token, team: t.team, uuid: t.uuid }, next = randomUUID();
  try { await cloud("council.onward", { ...which, hold: t.hold, next }); } catch (e) { if (e instanceof CloudError) return "gone"; throw e; }
  after(() => runCouncil(which, next, t.leg));
  return "taken";
}
/** Codes that end it for everybody. What else goes wrong with one member doesn't touch the others. */
const ENDS_ALL = new Set(["credit", "month", "limit", "signed_out", "second_step", "forbidden", "suspended", "not_found", "slow_down", "claude_down", "claude_busy", "too_large", "gone"]);
/** How long one answer is waited for: until its first word and in all, in milliseconds. Somebody who has been silent for a good while when this request ends (`ends`) is given up a moment before, or the next one would wait for them all over again. */
const QUIET = 150_000, WHOLE = 240_000, GOOD_WHILE = 90_000, MOMENT = 10_000;
const patience = (ends: number) => { const left = ends - Date.now() - MOMENT; return { quiet: left < GOOD_WHILE ? QUIET : Math.min(QUIET, left), all: WHOLE }; };
/** The gateway, whose refusals the engine takes for what they are: without credit nobody else is asked. */
const payingBrain = (who: Who, act: Act, ends: number): Brain => { const brain = gateway(who.token, who.team, act, () => patience(ends)); return { send: async (request, signal) => { try { return await brain.send(request, signal); } catch (e) { if (e instanceof CloudError && ENDS_ALL.has(e.code)) throw new ClaudeError(e.message, { stopsRun: true }); throw e; } } }; };
/** Whether another try may help one member. */
const passes = (e: unknown) => (e instanceof ClaudeError && !(e instanceof Unanswered) && !e.stopsRun && !e.needs) || (e instanceof CloudError && !ENDS_ALL.has(e.code) && e.code !== "invalid");

/** Runs a review that was taken with this hold, or what is left of one. `leg` counts the requests it has taken. */
export async function runCouncil(which: Which, hold: string, leg = 0): Promise<void> {
  const mine = { ...which, hold }, began = Date.now(), halted = new AbortController(), signal = AbortSignal.any([AbortSignal.timeout(LONGEST), halted.signal]);
  let kept = 0;
  // Somebody may stop or delete it. Then what is being asked ends at once, and only what Claude has written is paid.
  let watch: ReturnType<typeof setInterval> | undefined;
  const watches = () => { watch = setInterval(() => void cloud("council.running", mine).then((on) => { if (!on) halted.abort(); }, () => undefined), LOOKS); };
  /** Nobody looks meanwhile: once the next request has it, this one no longer does. */
  const passOn = async () => { clearInterval(watch); if (await handOn(mine, leg)) return true; watches(); return false; };
  watches();
  try {
    const { use } = await cloud("teams.get", { token: which.token, team: which.team }), look = () => cloud("council.get", { ...which, things: true });
    let row = await look();
    const act = actOf(which.uuid, row.review), asked = { row, mine, signal, by: { token: which.token, act } };
    while (!row.read) {
      try { if (row.review.ask.kind === "flow" && row.walked.length < 2) await walkBoth({ ...asked, row }, row.walked, leg); else await gather({ ...asked, row }); } catch (e) {
        if (!(e instanceof Later)) throw e;
        if (leg < LATER && (await passOn())) return;
        throw e.why;
      }
      // The members get a request of their own when this one has used up much of its time.
      if (Date.now() - began > FRESH && (await passOn())) return;
      row = await look();
    }
    await judge({ row, mine, signal, use, brain: payingBrain(which, act, began + LONGEST), heard: () => { kept++; } });
  } catch (e) {
    if (halted.signal.aborted) return;
    const known = e instanceof CloudError || e instanceof ClaudeError, late = signal.aborted;
    // Out of time and not out of answers: the next request asks whoever is left.
    if (late && kept && (await passOn())) return;
    if (!known && !late) lost("council", e);
    // Deleted or taken over meanwhile: then there is nobody to tell.
    await cloud("council.broke", { ...mine, error: late ? "This took too long. What the council has said is kept, so try again." : known ? (e as Error).message : SORRY }).catch(() => undefined);
  } finally { clearInterval(watch); }
}
type Going = { row: Row; mine: Which & { hold: string }; signal: AbortSignal; by: Payer };
/** Stores pictures, in their order. */
const storeAll = async (mine: Going["mine"], pictures: readonly Picture[], signal: AbortSignal) => await Promise.all(pictures.map(async ({ name, jpeg, things }) => ({ name, file: (await stored(await cloud("council.uploadUrl", mine), await fitting(jpeg), signal)) as never, ...(things ? { things } : {}) })));
const ON = { desktop: "a computer", phone: "a phone" } as const;
/** Answers of the runner that stay as they are, however often it is asked: the page doesn't open, or turns climbOS away. */
const STAYS = new Set(["closed", "refused", "invalid"]);
/** How long one waits before a busy runner is asked again, in milliseconds. Together they leave the rest of a request long enough for a whole walk. */
const WAITS = [5000, 10_000, 20_000];
/** Asks again while the runner has no free place. All teams share the few it has. */
async function patiently<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let n = 0; ; n++) try { return await work(); } catch (e) {
    if (!(e instanceof CloudError) || e.code !== "busy" || n >= WAITS.length) throw e;
    await new Promise((go) => setTimeout(go, WAITS[n])); signal.throwIfAborted();
  }
}
/** Something that the next request may get, since it has all its time again. */
class Later extends Error { constructor(readonly why: CloudError) { super(why.message); } }
/** Steps from which on a walk that was cut short is judged as far as it got. Before that there is little to see, and walking anew costs little. */
const ENOUGH = 3;
/**
 * Has a guide walk the flow on the devices that are missing, on both at once. Each way is kept as soon as it is there. One that can't be walked at all is said in the review, and with both of them there is nothing to look at.
 * Whatever passes, such as a team without credit, is never kept as if the design had failed: it stops the review with the reason, and another try walks only what is missing.
 */
async function walkBoth({ row, mine, signal, by }: Going, there: readonly string[], leg: number): Promise<void> {
  const ask = row.review.ask as Extract<CouncilAsk, { kind: "flow" }>, left = (["desktop", "phone"] as const).filter((d) => !there.includes(d)), failed: { device: keyof typeof ON; e: CloudError }[] = [];
  const keep = (device: keyof typeof ON, body: object, shots: Awaited<ReturnType<typeof storeAll>>) => twice(() => cloud("council.keepWalk", { ...mine, device, body: JSON.stringify(body), shots }));
  await Promise.all(left.map(async (device) => {
    let way: ReturnType<typeof fromWalk>;
    try {
      const got = await patiently(() => walk({ url: ask.url, task: ask.task, device, team: mine.team, by }, signal), signal), n = got.shots.length;
      if (!n) throw new CloudError("closed", got.why || "The page didn’t open.");
      if (got.cut && n < ENOUGH && !STAYS.has(got.cut.code)) throw new CloudError(got.cut.code === "busy" ? "server" : got.cut.code, `The guide had to break off on ${ON[device]} after ${n === 1 ? "one step" : `${n} steps`}. ${got.cut.message}`);
      way = fromWalk(device, got.cut ? { ...got, ended: "stuck", why: `climbOS had to break off after step ${n}, which is no fault of the design. ${got.cut.message}` } : got);
    } catch (e) { signal.throwIfAborted(); if (!(e instanceof CloudError)) throw e; failed.push({ device, e }); return; }
    const { pictures, ...body } = way;
    await keep(device, body, await storeAll(mine, pictures, signal));
  }));
  // A page that took too long gets a second try. After that it is the page's own way.
  const passes = failed.filter(({ e }) => !STAYS.has(e.code) && !(e.code === "late" && leg > 0)), now = passes.find(({ e }) => e.code !== "busy" && e.code !== "late");
  if (now) throw now.e;
  if (passes[0]) throw new Later(passes[0].e);
  if (failed.length === 2) throw new CloudError("closed", `The guide couldn’t start, on a computer or on a phone. ${failed[0]!.e.message}`);
  for (const { device, e } of failed) await keep(device, { walk: { device, ended: "stuck", why: `It couldn’t be tried on ${ON[device]}. ${e.message}` }, title: "", shots: [] }, []);
}
/** Gets all that the members look at, but for the ways through a flow, which are there by now. A page beside it that can't be read is named in the material and stops nothing. */
async function gather({ row, mine, signal }: Going): Promise<void> {
  const { ask, material } = row.review, team = mine.team, pages = ask.kind === "page" ? ask.pages ?? [] : [], rivals = ask.rivals ?? [], also = [...pages.map((url) => ({ url })), ...rivals.map((url) => ({ url, rival: true as const }))], late = "The page couldn’t be read. Try again in a minute.";
  let g: Gathered, others: Awaited<ReturnType<typeof lookAt>>["also"] = [];
  if (ask.kind === "page" || ask.kind === "prototype") { const seen = await patiently(() => lookAt({ url: ask.url, also, team, ...(ask.kind === "prototype" ? { prototype: ask.device } : {}) }, late, signal), signal); g = fromPage(seen); others = seen.also; }
  else {
    // One after the other: a flow's rivals come after its walks, and one website is read at a time for each team.
    g = ask.kind === "flow" ? { material: { ...material, url: ask.url, title: material.title }, pictures: [] } : await fromPictures(ask, async (n) => await fetched(await cloud("council.image", { token: mine.token, team, uuid: mine.uuid, name: `U${n}` }), signal));
    // Rivals are a help and no more, so those that are too slow or closed are named and left out. That the runner was busy says nothing about them.
    if (also.length) others = (await patiently(() => lookAt({ also, team }, late, signal), signal).catch((e: unknown) => { signal.throwIfAborted(); if (!(e instanceof CloudError)) throw e; if (e.code === "busy") throw new Later(e); if (e.code !== "late" && !STAYS.has(e.code)) throw e; return { also: also.map((a) => ({ asked: a.url, error: e.message })) }; })).also;
  }
  const whole = withOthers(g, others.slice(0, pages.length), others.slice(pages.length));
  if (!whole.material.shots.length) throw new CloudError("closed", late);
  await cloud("council.keepMaterial", { ...mine, material: JSON.stringify(whole.material), shots: await storeAll(mine, whole.pictures, signal) });
}
/** The pictures of a review by their names. Without one of them the members would be asked about something they can't see. */
async function picturesOf(which: Which, names: readonly string[], signal: AbortSignal): Promise<Map<string, Uint8Array>> {
  return new Map(await Promise.all(names.map(async (name) => { const file = await fetched(await cloud("council.image", { token: which.token, team: which.team, uuid: which.uuid, name }), signal); signal.throwIfAborted(); if (!file) throw new CloudError("server", "A picture couldn’t be read. Try again in a minute."); return [name, file] as const; })));
}
/** What the members are asked about: with what the owner closed in the reviews before this one. */
const counselled = (row: Row) => ({ ask: { ...row.review.ask, ...(row.before?.closed.length ? { closed: row.before.closed } : {}) }, material: row.review.material, before: row.before });
/** Goes on from what a review has: whoever hasn't answered, then the two who disagree, then the conclusion, then what became of the earlier points. Each is kept as it comes. */
async function judge({ row, mine, signal, use, brain, heard }: Pick<Going, "row" | "mine" | "signal"> & { use: Result<"web", "teams.get">["use"]; brain: Brain; heard: () => void }): Promise<void> {
  const r = { ...counselled(row), pictures: await picturesOf(mine, row.shots, signal) }, have = { takes: [...row.review.takes], clash: row.review.clash, replies: [...(row.review.replies ?? [])] }, members = row.without ? have.takes.map((t) => t.member) : row.review.members, away = new Set<string>(row.away);
  const keep = async (news: CouncilNews) => {
    if ("take" in news) { await twice(() => cloud("council.keepTake", { ...mine, member: news.take.member, body: JSON.stringify(news.take) })); have.takes.push(news.take); }
    else if ("away" in news) { await twice(() => cloud("council.leave", { ...mine, member: news.away })); away.add(news.away); return; }
    else if ("clash" in news) { await twice(() => cloud("council.keepClash", { ...mine, body: JSON.stringify(news.clash) })); have.clash = news.clash; }
    else { await twice(() => cloud("council.keepReply", { ...mine, member: news.reply.member, body: JSON.stringify(news.reply) })); have.replies.push(news.reply); }
    heard();
  };
  let takes = have.takes;
  if (row.status !== "done") {
    const meeting = (patient: boolean) => counsel({ ...r, brain, use: { check: use.check!, report: use.report }, members: members.filter((m) => !away.has(m)), have: { ...have, takes: [...have.takes], replies: [...have.replies] }, patient, signal, keep });
    // Somebody who couldn't answer is asked once more. After that it ends with the others, and says who is missing.
    const met = await meeting(true).catch(async (e: unknown) => { if (signal.aborted || !passes(e)) throw e; return await meeting(false); });
    takes = met.takes;
    await twice(() => cloud("council.keepAdvice", { ...mine, body: JSON.stringify(met.advice), first: met.advice.do_first, verdict: met.advice.verdict, ...(row.before ? { left: ["compared" as const] } : {}) })); heard();
  }
  // The review is done by now and can be read, whatever becomes of this.
  if (row.before) { const compared = await compareCouncil(brain, use.report, { ...r, before: row.before }, takes, signal); await twice(() => cloud("council.keepMore", { ...mine, key: "compared", body: JSON.stringify(compared) })); }
}

// Afterwards

/** The longest one question may take. The backend waits a little longer before it can be asked again. */
const TALK = 150_000;
/** The same question about the same thing has the same id, so that a second press, or asking again later, is answered with what is there and paid once. */
const questionId = (...of: unknown[]) => { const h = createHash("sha256").update(JSON.stringify(of)).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export type AskCouncil = { team: Team; uuid: string; member: string; /** The number of the point among all of this member's. */ point?: number; question: string };
/** Asks a member about a finished review and keeps the answer with it. Who asks waits for it; if they leave, it is there when they come back. Null while the same question is being answered already. */
export async function askCouncil(token: string, p: AskCouncil): Promise<{ answer: string | null }> {
  const who = { token, team: p.team }, which = { ...who, uuid: String(p.uuid) }, member = String(p.member), question = String(p.question ?? "").toWellFormed().trim(), point = p.point === undefined ? undefined : z.number().int().min(1).max(20).parse(p.point), id = questionId(which.uuid, member, point ?? null, question.slice(0, MOST_ASKED_CRITIC + 1));
  const taken = await cloud("council.question", { ...which, id, member, question, ...(point === undefined ? {} : { point }) });
  if (taken.state !== "ask") return { answer: taken.answer };
  try {
    const signal = AbortSignal.timeout(TALK), [row, { use }] = await Promise.all([cloud("council.get", { ...which, things: true }), cloud("teams.get", who)]), r = counselled(row);
    const asked = row.questions.flatMap((q) => (q.member === member && q.answer !== null ? [{ question: q.question, answer: q.answer }] : []));
    const answer = await askMember(gateway(token, p.team, { id: `asked:${which.uuid}`, label: `Asked the council about ${subject(r.ask)}`, kind: "council" }), use.check!, { ...r, pictures: await picturesOf(which, row.shots, signal), take: row.review.takes.find((t) => t.member === member)!, ...(point === undefined ? {} : { point }), asked, question }, signal);
    await twice(() => cloud("council.answer", { ...which, id, answer }));
    return { answer };
  } catch (e) {
    await cloud("council.answer", { ...which, id, answer: null }).catch(() => undefined);
    if (e instanceof CloudError) throw e;
    if (e instanceof ClaudeError) throw new CloudError(e.needs ?? "claude", e.message);
    if (e instanceof DOMException && e.name === "TimeoutError") throw new CloudError("server", "This took too long. Ask again in a minute.");
    lost("question to the council", e);
    throw new CloudError("server", SORRY);
  }
}
/** The text for Claude Code or Cursor, for the points with these names, such as "ui 2", or for the whole list. Nobody is asked for it. */
export async function councilFix(token: string, p: { team: Team; uuid: string; points?: string[] }): Promise<{ text: string }> {
  const { review, status } = await cloud("council.get", { token, team: p.team, uuid: String(p.uuid), things: true });
  if (status !== "done") throw new CloudError("invalid", "The review isn’t done yet.");
  const text = fixText(review, Array.isArray(p.points) ? p.points.slice(0, 100).map(String) : undefined);
  if (!text) throw new CloudError("invalid", "Choose a point to change.");
  return { text };
}

// What it takes

/** Whole credits. */
const credits = (dollars: number, requests: number) => Math.max(1, Math.ceil(Math.round(inCredit(dollars, requests) * 1e6) / 1e4));
/** What a usual page, flow and prototype have, for the price before anything is opened: pictures and letters. A guess until real reviews were made. */
const USUAL = { page: { shots: 7, letters: 6000 }, flow: { shots: 16, letters: 0 }, prototype: { shots: 3, letters: 0 } } as const, STEPS = 8, /** Who guides, for every team: the runner's own choice (apps/runner/src/walk.ts), whoever plays its visitors. */ GUIDE = "claude-haiku-5-5";
const form = z.object({ kind: z.enum(["page", "flow", "pictures", "prototype"]).catch("page"), pages: z.array(z.unknown()).catch([]), rivals: z.array(z.unknown()).catch([]), count: z.number().int().min(1).max(COUNCIL_MOST.pictures).catch(1), background: z.string().catch(""), post: z.object({ text: z.string().catch(""), headline: z.string().catch(""), button: z.string().catch("") }).catch({ text: "", headline: "", button: "" }) });
/** What a review will likely take, in whole credits and in seconds, also while the form is half filled. */
export async function councilCost(token: string, p: { team: Team; ask: unknown; members: string[]; /** It is held against the review before it. */ follows?: boolean | string }): Promise<{ credits: number; seconds: [number, number] }> {
  const { use } = await cloud("teams.get", { token, team: p.team }), a = form.parse(p.ask && typeof p.ask === "object" ? p.ask : {}), sit = Array.isArray(p.members) ? new Set(p.members.filter((m) => memberOf(String(m)))).size : 0, members = Math.min(Math.max(sit, LEAST_MEMBERS), MOST_MEMBERS), rivals = Math.min(a.rivals.filter(Boolean).length, COUNCIL_MOST.rivals), pages = a.kind === "page" ? Math.min(a.pages.filter(Boolean).length, COUNCIL_MOST.pages) : 0;
  const usual = a.kind === "pictures" ? { shots: a.count, letters: Math.min(a.post.text.length + a.post.headline.length + a.post.button.length, COUNCIL_MOST.text) } : USUAL[a.kind], follows = Boolean(p.follows), e = estimateCouncil({ check: use.check!, report: use.report }, { members, shots: usual.shots + pages, letters: usual.letters + pages * 4000 + Math.min(a.background.length, COUNCIL_MOST.background), rivals, follows }), way = a.kind === "flow" ? { dollars: 2 * perVisitor(GUIDE, { steps: Math.max(STEPS, USUAL_VISIT) }), requests: 2 * STEPS } : { dollars: 0, requests: 0 };
  // Opening or walking, then one member and the others together, then the two who disagree, then the conclusion.
  const [least, most] = { page: [20, 70], flow: [60, 240], pictures: [5, 20], prototype: [20, 80] }[a.kind] as [number, number], more = rivals + pages;
  return { credits: credits(e.dollars + way.dollars, e.requests + way.requests), seconds: [least + (more ? 10 : 0) + 70 + (follows ? 15 : 0), most + more * 15 + 150 + (members > 5 ? 30 : 0) + (follows ? 40 : 0)] };
}
/** What one question to a member of this review will likely take, in whole credits. */
export async function councilAskCost(token: string, p: { team: Team; uuid: string }): Promise<{ credits: number }> {
  const [{ use }, { review }] = await Promise.all([cloud("teams.get", { token, team: p.team }), cloud("council.get", { token, team: p.team, uuid: String(p.uuid) })]), { shots, text, pages } = review.material;
  // What stands on each picture goes along as a list, which weighs about as much as a page of text.
  return { credits: credits(estimateAsking({ check: use.check! }, { letters: Math.min(text.length, 16_000) + postWords(review.ask).reduce((n, x) => n + x.text.length, 0) + (pages ?? []).reduce((n, x) => n + Math.min(x.text.length, 5000), 0) + shots.length * 2000, shots: shots.length }), 1) };
}

/** The names a picture can have that people may see: the design's own and the rivals'. */
export const SHOWN = /^(?:S[1-9]\d?|R[1-3])$/;
/** Where the browser gets a picture of a review. That address asks who is there each time. */
export function councilImage(p: { team: Team; uuid: string; name: string }): string {
  if (!SHOWN.test(String(p.name)) || !/^[\w-]{1,64}$/.test(String(p.uuid))) throw new CloudError("not_found", "That picture isn’t there.");
  return `/api/council/${p.uuid}/${p.name}?team=${encodeURIComponent(p.team)}`;
}
/** A finished review as a file, with the team's branding and its pictures inside. */
export async function exportCouncil(which: Which, o: { pdf: boolean; timeZone?: string }) {
  const row = await cloud("council.get", which);
  if (row.status !== "done") throw new CloudError("invalid", "The review is ready when the council has decided.");
  const [brand, ...shots] = await Promise.all([cloud("shares.brand", { token: which.token, team: which.team, report: true }).then(brandOf), ...row.shots.filter((name) => name.startsWith("S")).map(async (name) => { const file = await fetched(await cloud("council.image", { ...which, name })); return [name, file ? `data:image/jpeg;base64,${Buffer.from(file).toString("base64")}` : undefined] as const; })]), found = new Map(shots);
  return { html: councilHtml(row.review, { brand, pdf: o.pdf, timeZone: o.timeZone, picture: (id) => found.get(id), face: memberFace }), title: row.title };
}
