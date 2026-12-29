// AI work done by a chat app on the person's own plan, through the Mac app's local MCP server. Each kind runs the very code
// the API path runs, with a brain that only ever gives back answers the chat app submitted (`replay`). climbOS never calls
// Claude here, and nothing is charged: Spending shows the work as a $0 line "On <chat app>".
import { cut } from "@climbos/cloud/cut";
import { fitsTraffic } from "@climbos/cloud/traffic";
import "server-only";
import { randomUUID } from "node:crypto";
import { Analyst, askVisitor, batches, ClaudeError, isComplete, jobMore, jobPart, jobParts, languages, groupLine, jobQuestion, onDevices, replay, replyFor, translate, withFaces, WrongAnswer, type Answers, type Brain, type Persona, type Reply, type Request, type Shape, type SubjectType } from "@climbos/engine";
import type { Args } from "@climbos/cloud/client";
import { briefByChat } from "./brief";
import { heldId, type Held, type HeldInput } from "./chat-held";
import { cloud, CloudError } from "./cloud";
import { askEveryone, askLabel, MOST_ROUNDS } from "./ask-all";
import { plan as planSearch, rank as rankSearch } from "./ask";
import { looseFindings, MATCH_LABEL, matchFindings } from "./match";
import { assemble, readPeople } from "./tests";
import { textsOf } from "./report";
import { subjectAsk } from "./rewrite";
import { adAsk } from "./rewrite-ad";
import { socialAsk } from "./rewrite-social";
import { askSuggested, keepSuggested, readFor, suggestLabel, type SuggestAsk, type Suggested } from "./suggest";
import { goOn, sayOrDecide } from "./assistant";
import { FROM_NOTES, gatherEvidence, MOST_PASTED, type Notes } from "./evidence";
import { askedByChat, reviewByChat } from "./critics";
import { fitPeople, kindArgs, testType } from "./people";
import { lost } from "./lost";
import { workByChat } from "./works";

type Team = Args<"web", "teams.get">["team"];
export type Who = { token: string; team: Team };
/** The work that waits in climbOS for its chat app. Another kind is one more line here, one in chat-held.ts and one in the backend's chatHeld.ts. */
const held = (kind: string) => (kind === "work" ? workByChat : kind === "brief" ? briefByChat : kind === "review" ? reviewByChat : kind === "asked" ? askedByChat : null) as Held<HeldInput> | null;
export type JobInput =
  | HeldInput
  | {
    kind: "visitors"; audience: string; count: number; /** Add to this group; without it a new group is made. */ set?: string; name?: string;
    /** Customer notes as given: read, cleaned and turned into `evidence` before the job is stored. */ notes?: Notes;
    /** The cleaned notes, kept only while the job runs. */ evidence?: string; /** The one line the group keeps about them. */ basedOn?: string;
    /** The type of test they are for, when it isn't a website. */ type?: SubjectType;
    /** The team's traffic a new group is written for, as `fitsTraffic` checks it, and the group's description. */ traffic?: string; about?: string;
  }
  | { kind: "describe"; set: string; /** The type of test they are for, when it isn't a website. */ type?: SubjectType }
  | { kind: "ask"; uuid: string; visit: string; question: string }
  | { kind: "askAll"; uuid: string; question: string }
  | { kind: "search"; query: string; today: string }
  | { kind: "match"; study: string }
  | ({ kind: "suggest" } & SuggestAsk)
  | { kind: "translate"; uuid: string; language: string }
  | { kind: "rewrite"; what: Rewritten; uuid: string; finding: string; /** Options written before, to write others than. */ before?: unknown[] }
  | { kind: "assistant"; chat: string; page: string; /** The Mac app said it plays Page tests. */ macPages?: boolean; /** The Mac app said it plays newsletter and cold email tests. */ macEmails?: boolean; /** The Mac app said it plays search ad tests. */ macAds?: boolean; /** And social ad, post, banner, profile and prototype tests. */ macSocial?: boolean; /** And document tests. */ macDocs?: boolean; /** And the types in MORE. */ macMore?: boolean; /** And people who use a screen reader. */ macScreenReader?: boolean };
type Kind = JobInput["kind"];
/** Work whose result goes where the person asked for it, and that nothing in climbOS holds a place for. */
type Loose = Exclude<JobInput, HeldInput>;
/** Whose words "Fix and test again" writes anew: an email's subject line, a search ad's, or a post's. */
type Rewritten = "subject" | "ad" | "social";
const ASKS = { subject: subjectAsk, ad: adAsk, social: socialAsk }, WROTE: Record<Rewritten, string> = { subject: "Wrote subject lines", ad: "Wrote ad headlines", social: "Wrote post text" };
const MOST_PEOPLE = 50;
/** The longest answer a chat app may submit at once, as JSON. The biggest real one, 50 written visitors, is well under it. */
export const MOST_ANSWER = 200_000;
/** The same for work that waits in climbOS, which is asked up to three times and keeps every answer until it is done. */
const MOST_HELD = 60_000;

/** Stops the conversation at Claude's next turn: the chat app takes that turn. */
export class Waiting extends Error { constructor(public request: Request) { super("Waiting for the chat app"); this.name = "Waiting"; } }
/** The assistant's turns: the submitted reply first, then a stop at the next turn. */
const once = (reply: Reply | null): Brain => {
  let given = reply;
  return { send: async (request) => { if (given) { const r = given; given = null; return { ...r, model: request.model }; } throw new Waiting(request); } };
};

/** What a kind of work does with the chat app's answers. Reads only; `apply` keeps the result where the API path keeps it. */
async function work(who: Who, input: Loose, brain: Brain, signal: AbortSignal): Promise<unknown> {
  const at = { token: who.token, team: who.team };
  switch (input.kind) {
    case "visitors": {
      const { use } = await cloud("teams.get", at);
      return fitPeople(await new Analyst(brain, use.people, signal).people(input.audience || FROM_NOTES, input.count, randomUUID, input.evidence, ...kindArgs(input.type)));
    }
    case "describe": {
      const set = (await cloud("runs.sets", at)).find((s) => s.id === input.set);
      if (!set) throw new CloudError("not_found", "That group doesn’t exist.");
      const { use } = await cloud("teams.get", at);
      return await new Analyst(brain, use.people, signal).describe(readPeople(set.people), ...kindArgs(input.type));
    }
    case "ask": {
      const which = { ...at, uuid: input.uuid }, [stored, before, { use }] = await Promise.all([cloud("runs.get", which), cloud("afterwards.questions", which), cloud("teams.get", at)]);
      const run = assemble(stored), visit = run.visits.find((v) => v.id === input.visit);
      if (!visit || !isComplete(visit)) throw new CloudError("invalid", "This visitor didn’t finish the visit, so there is nobody to ask.");
      return await askVisitor(brain, use.questions, run, visit, before.filter((q) => q.visit === visit.id).map((q) => ({ question: q.question, answer: q.answer })), input.question, signal);
    }
    case "askAll": {
      const which = { ...at, uuid: input.uuid }, [stored, before, { use }] = await Promise.all([cloud("runs.get", which), cloud("afterwards.questions", which), cloud("teams.get", at)]);
      return await askEveryone(brain, use.questions, assemble(stored), before, input.question, signal);
    }
    case "search": {
      const plan = await planSearch(brain, input.query, input.today, signal), found = await cloud("search.candidates", { ...at, team: at.team!, ...plan });
      return { plan, ...(await rankSearch(brain, input.query, found.items, signal)), scanned: found.scanned, considered: found.items.length };
    }
    case "match": {
      const study = await cloud("studies.get", { ...at, uuid: input.study });
      const parts = await Promise.all(study.audiences.filter((x) => x.test?.status === "finished").map(async (x) => ({ uuid: x.run, run: assemble(await cloud("runs.get", { ...at, uuid: x.run })) })));
      return await matchFindings(brain, looseFindings(parts), signal);
    }
    case "suggest": return await askSuggested({ ...at, signal }, input, brain);
    case "translate": {
      const { missing } = await textsOf(at, input.uuid, input.language), { use } = await cloud("teams.get", at), words: Record<string, string> = {};
      // One piece after the other: a chat app answers one question at a time.
      for (const b of batches(missing)) Object.assign(words, await translate(brain, use.translate, b, input.language, signal));
      return words;
    }
    case "rewrite": return await (await ASKS[input.what](at, input.uuid, input.finding)).write(brain, (input.before ?? null) as never, signal);
    case "assistant": throw new Error("The assistant keeps its own turns.");
  }
}

/** Keeps a finished job's result where the API path keeps it. Returns what the person and the chat app see. */
async function apply(who: Who, uuid: string, input: Loose, value: unknown): Promise<{ result: unknown; text: string }> {
  const at = { token: who.token, team: who.team };
  switch (input.kind) {
    case "visitors": {
      const shape = input.traffic && !input.set ? (JSON.parse(input.traffic) as Shape) : null, fresh = shape ? onDevices(value as Persona[], shape) : (value as Persona[]), all = await cloud("runs.sets", at), into = input.set ? all.find((s) => s.id === input.set) : undefined;
      const people = withFaces([...(into ? readPeople(into.people) : []), ...fresh].slice(0, MOST_PEOPLE)), /* The job’s own id, so work that arrives twice stays one group. */ id = into?.id ?? uuid, name = into?.name || cut(input.name ?? "", 60) || "New group";
      await cloud("runs.saveSet", { ...at, id, name, people: JSON.stringify(people), count: people.length, ...(input.basedOn ? { basedOn: input.basedOn } : {}), /* New people weren’t matched to the group’s traffic. */ ...(into ? { traffic: "" } : input.about ? { about: input.about } : {}),
        ...(shape ? { traffic: input.traffic, basedOn: groupLine(people, shape), about: input.about ?? "" } : {}) });
      return { result: { set: id, name, added: fresh.length }, text: `Wrote ${fresh.length} visitors into “${name}” in climbOS.` };
    }
    case "describe": {
      const set = (await cloud("runs.sets", at)).find((s) => s.id === input.set);
      if (set) await cloud("runs.saveSet", { ...at, id: set.id, name: set.name, about: String(value), people: set.people, count: set.count });
      return { result: { about: value }, text: "The group’s description is saved in climbOS." };
    }
    case "ask":
      await cloud("afterwards.answered", { ...at, uuid: input.uuid, visit: input.visit, question: input.question, answer: String(value) });
      return { result: { answer: value }, text: "The visitor’s answer is in climbOS." };
    case "askAll": {
      const all = value as { visit: string; answer?: string; error?: string }[], answers = all.flatMap((x) => (x.answer ? [{ visit: x.visit, answer: x.answer }] : []));
      if (answers.length) await cloud("afterwards.answeredMany", { ...at, uuid: input.uuid, question: input.question, batch: randomUUID(), answers });
      return { result: { answers, failed: all.length - answers.length }, text: `${answers.length} visitors answered. Their answers are in climbOS.` };
    }
    case "search": return { result: value, text: "The search results are in climbOS." };
    case "match":
      await cloud("studies.saveMatching", { ...at, uuid: input.study, groups: value as string[][] });
      return { result: { groups: value }, text: "The audiences’ findings are matched in climbOS." };
    case "suggest": return { result: await keepSuggested(at, input, value as Suggested), text: "The suggested groups are in climbOS." };
    case "translate": {
      const key = `language:${input.language}`, kept = await cloud("afterwards.text", { ...at, uuid: input.uuid, key });
      await cloud("afterwards.keep", { ...at, uuid: input.uuid, key, body: JSON.stringify({ ...parse<Record<string, string>>(kept, {}), ...(value as Record<string, string>) }) });
      return { result: { ready: true }, text: "The translated report is in climbOS." };
    }
    case "rewrite": return { result: { options: value }, text: "The new words are in climbOS, for the person to change and test." };
    case "assistant": return { result: value, text: "The assistant’s answer is in climbOS." };
  }
}

/** What a kind of job is called in Spending, and about how many questions it takes. */
async function describeJob(who: Who, input: Loose): Promise<{ label: string; steps: number }> {
  switch (input.kind) {
    case "visitors": return { label: `Created ${input.count === 1 ? "1 visitor" : `${input.count} visitors`}`, steps: 1 };
    case "describe": return { label: "Described a visitor group", steps: 1 };
    case "ask": return { label: "Asked a visitor a question", steps: 1 };
    case "askAll": {
      const run = assemble(await cloud("runs.get", { token: who.token, team: who.team, uuid: input.uuid })), count = run.visits.filter(isComplete).length;
      if (!count) throw new CloudError("invalid", "Nobody finished this test, so there is nobody to ask.");
      return { label: askLabel(count, input.question), steps: count };
    }
    case "search": return { label: `Searched: ${input.query.length > 70 ? `${cut(input.query, 70)}…` : input.query}`, steps: 2 };
    case "match": return { label: MATCH_LABEL, steps: 1 };
    case "suggest": return { label: suggestLabel(input), steps: 1 };
    case "translate": {
      const { missing } = await textsOf({ token: who.token, team: who.team }, input.uuid, input.language);
      if (!missing.length) throw new CloudError("invalid", "The report is ready in this language already.");
      return { label: `Translated a report into ${languages.find((l) => l.id === input.language)!.title}`, steps: batches(missing).length };
    }
    // Everything the chat app would be asked for in vain is refused here.
    case "rewrite": await ASKS[input.what](who, input.uuid, input.finding); return { label: WROTE[input.what], steps: 1 };
    case "assistant": return { label: "Asked the assistant", steps: 1 };
  }
}

/** Checks what was asked for, in the same limits as the API path. */
export function readInput(raw: unknown): Loose {
  const i = (raw ?? {}) as Record<string, unknown>, str = (v: unknown, most: number, name: string) => {
    const t = typeof v === "string" ? v.trim() : "";
    if (!t) throw new CloudError("invalid", `Type ${name}.`);
    if (t.length > most) throw new CloudError("invalid", `Keep ${name} under ${most} characters.`);
    return t;
  };
  switch (i.kind as Loose["kind"]) {
    case "visitors": {
      const count = Number(i.count);
      if (!Number.isInteger(count) || count < 1 || count > MOST_PEOPLE) throw new CloudError("invalid", "Write 1 to 50 visitors.");
      const notes = readNotes(i.notes, i.files);
      // With customer notes the description may be left empty: the people are like the customers in them.
      const audience = notes && !(typeof i.audience === "string" && i.audience.trim()) ? "" : str(i.audience, 2000, "who the visitors are");
      if (i.traffic !== undefined && !fitsTraffic(String(i.traffic))) throw new CloudError("invalid", "That traffic summary can’t be read.");
      return { kind: "visitors", audience, count, ...(i.traffic ? { traffic: String(i.traffic) } : {}), ...(i.traffic || i.about ? { about: cut(String(i.about ?? "").trim(), 200) } : {}), ...(i.set ? { set: String(i.set).slice(0, 64) } : {}), ...(i.name ? { name: cut(String(i.name), 60) } : {}), ...(notes ? { notes } : {}), ...typeOf(i.type) };
    }
    case "describe": return { kind: "describe", set: str(i.set, 64, "the group"), ...typeOf(i.type) };
    case "ask": return { kind: "ask", uuid: str(i.uuid, 64, "the test"), visit: str(i.visit, 64, "the visitor"), question: str(i.question, 500, "a question") };
    case "askAll": return { kind: "askAll", uuid: str(i.uuid, 64, "the test"), question: str(i.question, 500, "a question") };
    case "search": return { kind: "search", query: str(i.query, 300, "what you’re looking for"), today: new Date().toISOString().slice(0, 10) };
    case "match": return { kind: "match", study: str(i.study, 64, "the audience test") };
    case "suggest": {
      const type = i.type === "website" ? "website" as const : testType(i.type), text = (v: unknown, most: number) => (typeof v === "string" ? { v: v.slice(0, most) } : null), url = text(i.url, 2000), words = text(i.words, 20_000), about = text(i.about, 300);
      if (!type) throw new CloudError("invalid", "climbOS can’t suggest anyone for that.");
      return { kind: "suggest", host: str(i.host, 300, "what is tested"), type, ...(url ? { url: url.v } : {}), ...(words ? { words: words.v } : {}), ...(about ? { about: about.v } : {}), ...(i.again === true ? { again: true } : {}) };
    }
    case "translate": return { kind: "translate", uuid: str(i.uuid, 64, "the test"), language: str(i.language, 10, "a language") };
    case "rewrite": {
      const what = (["subject", "ad", "social"] as const).find((x) => x === i.what);
      if (!what) throw new CloudError("invalid", "climbOS can’t rewrite that.");
      return { kind: "rewrite", what, uuid: str(i.uuid, 64, "the test"), finding: str(i.finding, 64, "the finding"), ...(Array.isArray(i.before) && JSON.stringify(i.before).length < 50_000 ? { before: i.before.slice(0, 2) } : {}) };
    }
    case "assistant": return { kind: "assistant", chat: str(i.chat, 64, "the chat"), page: String(i.page ?? "/app").slice(0, 300), ...(i.macPages === true ? { macPages: true } : {}), ...(i.macEmails === true ? { macEmails: true } : {}), ...(i.macAds === true ? { macAds: true } : {}), ...(i.macSocial === true ? { macSocial: true } : {}), ...(i.macDocs === true ? { macDocs: true } : {}), ...(i.macMore === true ? { macMore: true } : {}), ...(i.macScreenReader === true ? { macScreenReader: true } : {}) };
    default: throw new CloudError("invalid", "climbOS can’t hand that to a chat app.");
  }
}

/** The type of test people are for, kept only when climbOS knows it and it isn't a website. */
const typeOf = (t: unknown): { type?: SubjectType } => { const type = testType(t); return type ? { type } : {}; };

/** Pasted customer notes and uploaded note files, in the API path's limits. */
export function readNotes(text: unknown, files: unknown): Notes | undefined {
  const t = typeof text === "string" ? text.trim() : "", ids = Array.isArray(files) ? [...new Set(files.filter((f): f is string => typeof f === "string" && /^[\w-]{1,64}$/.test(f)))] : [];
  if (t.length > MOST_PASTED) throw new CloudError("invalid", "Keep the pasted notes under 200,000 characters.");
  if (ids.length > 10) throw new CloudError("invalid", "Add at most 10 files of notes.");
  return t || ids.length ? { ...(t ? { text: t } : {}), ...(ids.length ? { files: ids } : {}) } : undefined;
}

const getJob = (who: Who, uuid: string) => cloud("localMcp.get", { ...who, uuid });
/** What a chat app wrote for "Fix and test again". Only this person's own job, done, and for this very finding. */
export async function rewrittenBy<O>(who: Who, uuid: string, of: { what: Rewritten; uuid: string; finding: string }): Promise<O[]> {
  const j = await getJob(who, uuid), input = parse<Partial<Extract<JobInput, { kind: "rewrite" }>>>(j.input, {}), { options } = parse<{ options?: O[] }>(j.result, {});
  if (j.kind !== "rewrite" || input.what !== of.what || input.uuid !== of.uuid || input.finding !== of.finding) throw new CloudError("invalid", "That was written for something else.");
  if (j.status !== "done" || !options?.length) throw new CloudError("invalid", `${j.app} hasn’t finished writing these.`);
  return options;
}
const parse = <T>(s: string | null, fallback: T): T => { try { return s ? (JSON.parse(s) as T) : fallback; } catch { return fallback; } };

/**
 * Runs the work as far as the answers go, then keeps either the next question or the result.
 * `answers` already holds the new answer, checked against its question.
 */
async function advance(who: Who, uuid: string, input: JobInput, answers: Answers, step: number, reply: Reply | null, app?: string) {
  if (input.kind === "assistant") {
    try {
      const said = await goOn({ ...who, signal: new AbortController().signal, brain: once(reply), chat: app ?? "Chat app", queue: queueFor(who, app), macPages: input.macPages === true, macEmails: input.macEmails === true, macAds: input.macAds === true, macSocial: input.macSocial === true, macDocs: input.macDocs === true, macMore: input.macMore === true, macScreenReader: input.macScreenReader === true }, input.chat, input.page);
      const { result, text } = await apply(who, uuid, input, { go: said.go, pending: said.pending ?? null });
      return { saved: await cloud("localMcp.save", { ...who, uuid, answers: "{}", step, result: JSON.stringify(result), ...(app ? { app } : {}) }), text };
    } catch (e) {
      if (!(e instanceof Waiting)) throw e;
      return { saved: await cloud("localMcp.save", { ...who, uuid, answers: "{}", step, question: JSON.stringify(e.request), ...(app ? { app } : {}) }), text: null };
    }
  }
  const by = held(input.kind);
  if (by) return await advanceHeld(who, uuid, input as HeldInput, by, answers, step, app);
  const r = await replay(answers, (brain, signal) => work(who, input as Loose, brain, signal));
  if (!r.done) return { saved: await cloud("localMcp.save", { ...who, uuid, answers: JSON.stringify(answers), step, question: JSON.stringify(r.request), ...(app ? { app } : {}) }), text: null };
  const { result, text } = await apply(who, uuid, input as Loose, r.value);
  return { saved: await cloud("localMcp.save", { ...who, uuid, answers: JSON.stringify(answers), step, result: JSON.stringify(result), ...(app ? { app } : {}) }), text };
}

/**
 * The same for work that waits in climbOS. The job keeps only which question is open: the question itself can hold 60,000 letters, and is made again from the work whenever it is asked for.
 * Answers that can't be used three times in a row end it, so that no chat app goes on for ever on somebody's plan.
 */
async function advanceHeld(who: Who, uuid: string, input: HeldInput, by: Held<HeldInput>, answers: Answers, step: number, app = "Chat app") {
  const kept = { ...who, uuid, answers: JSON.stringify(answers), step, app };
  try {
    const r = await played(who, uuid, input, by, answers, app);
    if (!r.done) return { saved: await cloud("localMcp.save", { ...kept, question: openKey(r.key) }), text: null, request: r.request };
    const text = await by.keep({ who, input, job: uuid, value: r.value, app });
    return { saved: await cloud("localMcp.save", { ...kept, result: "{}" }), text };
  } catch (e) {
    if (!(e instanceof ClaudeError)) throw e;
    // What the work says of itself, unless that is about climbOS's own Claude.
    const error = /Claude/.test(e.message) ? `${app} gave answers that couldn’t be used. Try again.` : e.message;
    return { saved: await cloud("localMcp.save", { ...kept, error }), text: error };
  }
}
/** Plays the answers given so far into the work. Whatever it keeps on the way is kept before this comes back. */
async function played(who: Who, job: string, input: HeldInput, by: Held<HeldInput>, answers: Answers, app: string) {
  const kept: Promise<unknown>[] = [], r = await replay(answers, (brain, signal) => by.run({ who, input, job, brain, signal, app, soon: (p) => { kept.push(p); } }), { exact: true });
  await Promise.all(kept);
  return r;
}
const openKey = (key: string) => JSON.stringify({ key });
/** Hands over work that somebody took with `hold`: from here on the job has it, until it is done or stopped. */
export async function handOver(who: Who, input: HeldInput, app: string, o: { label: string; hold: string; /** About how many questions it takes. */ steps?: number }): Promise<{ error?: string }> {
  const uuid = await cloud("localMcp.create", { ...who, kind: input.kind, label: o.label, app, input: JSON.stringify(input), steps: o.steps ?? 1, holds: { what: input.kind, id: heldId(input), hold: o.hold } });
  try { const { saved, text } = await advance(who, uuid, input, {}, 0, null, app); return saved.status === "failed" && text ? { error: text } : {}; } catch (e) {
    if (!(e instanceof CloudError)) lost("chat job", e);
    const error = e instanceof CloudError ? e.message : "climbOS had a problem. Try again in a minute.";
    await cloud("localMcp.save", { ...who, uuid, answers: "{}", step: 0, error }).catch(() => undefined);
    return { error };
  }
}

/** Lets the assistant, when a chat app plays it, hand its own AI work to the chat app as more jobs. */
const queueFor = (who: Who, app?: string) => async (raw: unknown) => (await queue(who, raw, app ?? "Chat app")).uuid;

/** Queues work for the chat app and works out its first question. */
export async function queue(who: Who, raw: unknown, app: string) {
  let input = readInput(raw);
  const { label, steps } = await describeJob(who, input);
  if (input.kind === "visitors" && input.notes) {
    const { notes, ...rest } = input, from = await gatherEvidence(who, notes);
    input = { ...rest, evidence: from.text, basedOn: from.basedOn };
  }
  // Read once, so every piece of the answer is about the same page.
  if (input.kind === "suggest") input = { ...input, read: await readFor(input) };
  if (input.kind === "askAll") {
    const before = await cloud("afterwards.questions", { ...who, uuid: input.uuid });
    if (new Set(before.flatMap((q) => (q.batch ? [q.batch] : []))).size >= MOST_ROUNDS) throw new CloudError("invalid", `This report has had ${MOST_ROUNDS} questions to everyone, the most it can take.`);
  }
  if (input.kind === "match") {
    const claim = await cloud("studies.claimMatching", { ...who, uuid: input.study, again: true });
    if (claim !== "go") throw new CloudError("invalid", claim === "busy" ? "The findings are being matched already." : "The findings are matched already.");
  }
  const uuid = await cloud("localMcp.create", { ...who, kind: input.kind, label, app, input: JSON.stringify(input), steps });
  try { return (await advance(who, uuid, input, {}, 0, null)).saved; }
  catch (e) {
    await cloud("localMcp.save", { ...who, uuid, answers: "{}", step: 0, error: e instanceof Error ? e.message : "That couldn’t start." }).catch(() => {});
    if (input.kind === "match") await cloud("studies.releaseMatching", { ...who, uuid: input.study, paid: false }).catch(() => undefined);
    throw e;
  }
}
/** Starts a conversation turn of the assistant on the chat app: the person's words or their yes or no, then a job for Claude's turn. */
export async function queueAssistant(who: Who, app: string, a: { id: string | null; text?: string; yes?: boolean; asked?: string; page: string; macPages?: boolean; macEmails?: boolean; macAds?: boolean; macSocial?: boolean; macDocs?: boolean; /** And the types in MORE. */ macMore?: boolean; macScreenReader?: boolean }) {
  const w = { ...who, signal: new AbortController().signal, brain: once(null), chat: app, queue: queueFor(who, app), macPages: a.macPages === true, macEmails: a.macEmails === true, macAds: a.macAds === true, macSocial: a.macSocial === true, macDocs: a.macDocs === true, macMore: a.macMore === true, macScreenReader: a.macScreenReader === true };
  const { id, said, waiting: request } = await sayOrDecide(w, a);
  if (!request) return { id, job: null, said }; // nothing for Claude to do
  const uuid = await cloud("localMcp.create", { ...who, kind: "assistant", label: "Asked the assistant", app, input: JSON.stringify({ kind: "assistant", chat: id, page: a.page, ...(a.macPages ? { macPages: true } : {}), ...(a.macEmails ? { macEmails: true } : {}), ...(a.macAds ? { macAds: true } : {}), ...(a.macSocial ? { macSocial: true } : {}), ...(a.macDocs ? { macDocs: true } : {}), ...(a.macMore ? { macMore: true } : {}), ...(a.macScreenReader ? { macScreenReader: true } : {}) }), steps: 1 });
  await cloud("localMcp.save", { ...who, uuid, answers: "{}", step: 0, question: JSON.stringify(request) });
  return { id, job: uuid, said: null };
}

// What the chat app calls, through the Mac app

export type ToolAnswer = { text: string; images?: string[]; isError?: boolean; /** The Mac app should play this test and pass on its first question. */ play?: string };
type Asked = { uuid: string; label: string; step: number; steps: number };
/** One question in words: whole, or the first part of a long one with the way to the next. After an answer, only what is new when it goes on from the question `before`. */
const said = (j: Asked, q: Request, o: { part?: number; before?: Request } = {}): ToolAnswer => {
  const more = o.before && jobMore(q, o.before), parts = more ? [{ text: more, images: [] }] : jobParts(jobQuestion(q)), part = o.part ?? 1, { text, images } = parts[part - 1]!, n = j.step + 1, answer = `Call submit_job with job "${j.uuid}" and question ${n}`;
  return { text: `JOB ${j.uuid}: ${j.label}. Question ${n}${j.steps > 1 ? ` of about ${j.steps}` : ""}.\n\n${parts.length > 1 ? `This question is long, so it comes in ${parts.length} parts. This is part ${part}. Read all of them before you answer.\n\n` : ""}${text}\n\n${part < parts.length ? `${answer}, and with answer {"part": ${part + 1}} to get the next part.` : `${answer}.`}`, images };
};
/** What a chat app hears once a job goes on, is done or has stopped. */
const heard = ({ saved, text, request }: { saved: Asked & { status: string; question: string | null }; text: string | null; request?: Request }, before?: Request): ToolAnswer =>
  saved.status === "done" ? { text: `JOB ${saved.uuid} IS DONE. ${text ?? ""} Call next_job: more work may be waiting.` }
  : saved.status === "failed" ? { text: `JOB ${saved.uuid} STOPPED. ${text ?? ""} Tell the person, and call next_job: more work may be waiting.`, isError: true }
  : said(saved, request ?? parse<Request>(saved.question, null as never), { before });
/** The question a job has open. That of work that waits in climbOS is made again, and when the work moved on by itself meanwhile, such as after an update, what to say instead. */
async function openOf(who: Who, j: Awaited<ReturnType<typeof getJob>>, app: string): Promise<{ request: Request } | { instead: ToolAnswer }> {
  if (!held(j.kind)) return { request: parse<Request>(j.question, null as never) };
  const by = held(j.kind)!, input = parse<HeldInput>(j.input, null as never), answers = parse<Answers>(j.answers, {});
  // Only looked at, never saved: another chat app's answer may be worked through at this moment.
  const r = await played(who, j.uuid, input, by, answers, app).catch((e: unknown) => { if (e instanceof ClaudeError) return null; throw e; });
  if (r && !r.done && openKey(r.key) === j.question) return { request: r.request };
  await cloud("localMcp.hold", { ...who, uuid: j.uuid, step: j.step });
  return { instead: heard(await advanceHeld(who, j.uuid, input, by, answers, j.step, app)) };
}
/** next_job and submit_job. Errors come back as words the chat app can act on, never as a switch to the paid API. */
export async function chatTool(who: Who, app: string, tool: string, args: Record<string, unknown>, /** The Mac it runs on, and what its app plays. */ here: { mac?: string; plays?: string[] } = {}): Promise<ToolAnswer> {
  try {
    if (tool === "next_job") {
      const n = await cloud("localMcp.next", { ...who, app, ...here });
      if ("test" in n) return { text: `A test of ${n.host} is waiting.`, play: n.test };
      if ("none" in n && n.old) return { text: `A test is waiting, but not for this version of climbOS. Tell the person: ${n.old}` };
      if ("none" in n && n.there) return { text: `A test is waiting, but not for this Mac. Tell the person: ${n.there}` };
      if ("none" in n) return { text: "Nothing is waiting in climbOS. Tell the person what you did, or ask what to test." };
      if (!held(n.job.kind)) return said(n.job, parse<Request>(n.job.question, null as never));
      const open = await openOf(who, await getJob(who, n.job.uuid), app);
      return "instead" in open ? open.instead : said(n.job, open.request);
    }
    if (tool === "submit_job") {
      const uuid = String(args.job ?? ""), j = await getJob(who, uuid).catch(() => { throw new WrongAnswer("There is no job with that id. Call next_job."); });
      if (j.status === "cancelled") return { text: "The person cancelled this job in climbOS. Call next_job.", isError: true };
      if (j.status === "done" || j.status === "failed") return { text: "This job is finished already. Call next_job." };
      if (!j.question) throw new WrongAnswer("This job has no open question. Call next_job.");
      if (Number(args.question) !== j.step + 1) throw new WrongAnswer(`That isn’t the open question. Answer question ${j.step + 1} of job ${uuid}.`);
      if ((JSON.stringify(args.answer ?? null) ?? "").length > (held(j.kind) ? MOST_HELD : MOST_ANSWER)) throw new WrongAnswer("That answer is too long. Keep to what the schema asks for.");
      const open = await openOf(who, j, app);
      if ("instead" in open) return open.instead;
      const q = open.request, part = jobPart(args.answer, jobParts(jobQuestion(q)).length);
      if (part) return said(j, q, { part });
      const reply = replyFor(q, args.answer);
      // Checked first, then held: the same answer sent twice, or by two chat apps at once, counts once.
      const taken = await cloud("localMcp.hold", { ...who, uuid, step: j.step });
      if (taken.question !== j.question) throw new WrongAnswer(`The open question changed. Call next_job.`);
      const answers = { ...parse<Answers>(taken.answers, {}), [jobQuestion(q).key]: reply }, input = parse<JobInput>(taken.input, null as never);
      const now = await advance(who, uuid, input, answers, j.step + 1, reply, app).catch(async (e: unknown) => {
        await cloud("localMcp.save", { ...who, uuid, answers: taken.answers, step: j.step, question: taken.question }).catch(() => {}); // the question stays open
        throw e;
      });
      return heard(now, q);
    }
    return { text: "climbOS doesn’t have that tool.", isError: true };
  } catch (e) {
    if (e instanceof WrongAnswer) return { text: `${e.message} Fix the answer and send it again.`, isError: true };
    if (e instanceof CloudError) return { text: e.message, isError: true };
    lost("chat job", e);
    return { text: "climbOS had a problem with that job. Call next_job to try again.", isError: true };
  }
}
