// The desk tools on the web server: starts one, fetches what it reads, asks Claude and keeps the result in the backend. What a tool does itself stands in server/desks. Nothing of a visitor test is read here.
import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import { z } from "zod";
import type { Args, Result } from "@climbos/cloud/client";
import { inCredit } from "@climbos/cloud/money";
import { briefTold, ClaudeError, deskOf, readyDesk, DESK, type PageOptions, type WorkTool } from "@climbos/engine";
import { cloud, CloudError } from "./cloud";
import { LONGEST, mayStart, short, SORRY, teamOf } from "./critics";
import { type Held, type HeldInputs, modelBy, NOT_YOURS } from "./chat-held";
import { copy } from "./desks/copy";
import type { AnyDesk, Given, Made } from "./desks/desk";
import { search } from "./desks/search";
import { voice } from "./desks/voice";
import { lost } from "./lost";
import { gateway } from "./people";
import { brandOf } from "./report";

/** One line for each tool. A tool is shown once `ready` says so in the engine's desk-parts.ts, and a test checks that both agree. */
export const DESKS: Partial<Record<WorkTool, AnyDesk>> = {
  voice,
  copy,
  search,
};

type Team = Args<"web", "desk.get">["team"];
type Who = { token: string; team: Team };
/** The names of the tools that are there to be used. */
export const readyTools = () => DESK.filter((d) => d.ready).map((d) => d.id);
/** The desk of a tool that is there to be used, or a refusal that names those that are. */
export function deskFor(tool: unknown): { tool: WorkTool; desk: AnyDesk } {
  const id = readyDesk(tool)?.id, desk = id && DESKS[id];
  if (!desk) throw new CloudError("invalid", `tool: use ${readyTools().join(", ")}.`);
  return { tool: id, desk };
}

export type StartWork = { team: Team; /** The form's own, so that a second press makes no second one. */ uuid: string; tool: unknown; ask: unknown; /** A project's key or a new name, unless the tool knows the website itself. */ project?: string; /** False leaves the project’s business brief out. */ brief?: boolean; /** A chat app on the person’s Mac does it, for no credit. */ chat?: string; /** For a program: what keeps it from beginning, such as no credit, is thrown. The app shows it on the result’s own page. */ strict?: boolean };
export async function startWork(token: string, p: StartWork) {
  const { tool, desk } = deskFor(p.tool), who = { token, team: p.team }, got = desk.read(p.ask && typeof p.ask === "object" && !Array.isArray(p.ask) ? (p.ask as Given) : {}), uuid = z.uuid().parse(p.uuid);
  await mayStart(who, "this");
  const host = got.host ?? (p.project ? (await cloud("projects.named", { ...who, project: String(p.project).slice(0, 200) })).host : undefined);
  // As it is now: the result keeps these words, whatever becomes of the brief.
  const brief = desk.brief && host && p.brief !== false ? await briefOf(who, host) : "";
  await cloud("desk.create", { ...who, uuid, tool, title: short(got.title, 100), ask: JSON.stringify({ ...got.ask, ...(brief ? { brief } : {}) }), ...(got.material === undefined ? {} : { material: JSON.stringify(got.material) }), ...(host ? { host } : {}), ...(p.chat ? { chat: p.chat } : {}) });
  // Taken before the answer, so that nobody is told of a stopped one while it goes on again.
  const hold = randomUUID();
  let mine = false;
  try { mine = await cloud("desk.claim", { ...who, uuid, hold, ...(p.chat ? { chat: p.chat } : {}) }); } catch (e) {
    if (!(e instanceof CloudError)) lost("desk", e);
    await cloud("desk.refuse", { ...who, uuid, error: e instanceof CloudError ? e.message : SORRY }).catch((x: unknown) => lost("desk", x));
    if (p.strict) throw e;
  }
  if (mine) after(() => runWork(who, uuid, hold, p.chat));
  return { uuid };
}
/** The brief belongs to Marketing critics. While that is closed for a team, the desk tools work without it. */
async function briefOf(who: Who, host: string): Promise<string> { try { return briefTold((await cloud("briefs.get", { ...who, host })).brief); } catch (e) { if (e instanceof CloudError && e.code === "forbidden") return ""; throw e; } }
/** Another try of one that stopped, by climbOS or with `chat` by that chat app. What a chat app was doing goes on for credits only with `credit`, which says that somebody chose so. */
export async function workAgain(token: string, p: { team: Team; uuid: string; chat?: string; credit?: boolean }) {
  const who = { token, team: p.team }, uuid = String(p.uuid), hold = randomUUID();
  await mayStart(who, "this");
  // Taken before the answer, so that the page finds it at work and hears at once why it can't go on.
  if (await cloud("desk.claim", { ...who, uuid, hold, ...(p.chat ? { chat: p.chat } : p.credit ? { credit: true } : {}) })) after(() => runWork(who, uuid, hold, p.chat));
}
/** What one will likely take, where 1 is 100 credits. */
export async function workCost(token: string, p: { team: Team; tool: unknown; letters: number }) {
  const { desk } = deskFor(p.tool), { use } = await teamOf(token, p.team), e = desk.cost(use, z.number().min(0).max(1_000_000).parse(p.letters));
  return inCredit(e.dollars, e.requests);
}

/** Runs one that was taken with this hold, or with `chat` reads what it is about and hands it to that chat app. */
async function runWork(who: Who, uuid: string, hold: string, chat?: string): Promise<void> {
  const which = { ...who, uuid }, mine = { ...which, hold };
  try {
    const signal = AbortSignal.timeout(LONGEST), [stored, { use, team }] = await Promise.all([cloud("desk.get", which), teamOf(who.token, who.team)]), { desk } = deskFor(stored.tool), ask = JSON.parse(stored.ask) as { brief?: string };
    let material: unknown = stored.material === null ? undefined : JSON.parse(stored.material);
    if (material === undefined && desk.gather) { material = await desk.gather(ask, signal, team); await cloud("desk.keepMaterial", { ...mine, material: JSON.stringify(material) }); }
    // Loaded here, since it runs the desks itself.
    if (chat) return void (await (await import("./chat-jobs")).handOver({ token: who.token, team: who.team! }, { kind: "work", uuid }, chat, { label: desk.label(ask, material), hold }));
    const body = await desk.run({ brain: gateway(who.token, team, { id: `work:${uuid}`, label: desk.label(ask, material), kind: deskOf(stored.tool).act }), use, ask, material, signal, now: stored.createdAt }), end = () => cloud("desk.finish", { ...mine, body: JSON.stringify(body), first: desk.first(body) });
    // It is paid for, so it is offered twice.
    await end().catch(async (e: unknown) => { if (e instanceof CloudError && e.code !== "server") throw e; await new Promise((go) => setTimeout(go, 500)); await end(); });
  } catch (e) {
    const known = e instanceof CloudError || e instanceof ClaudeError, late = e instanceof DOMException && e.name === "TimeoutError";
    if (!known && !late) lost("desk", e);
    // Deleted or taken over meanwhile: then there is nobody to tell.
    await cloud("desk.stop", { ...mine, error: known ? (e as Error).message : late ? "This took too long. Try again." : SORRY }).catch(() => undefined);
  }
}

/** The same work, done by a chat app: its answers are played into the desk, which checks them as it checks Claude’s. */
export const workByChat: Held<HeldInputs["work"]> = {
  async run({ who, input, job, brain, signal }) {
    const [s, { use }] = await Promise.all([cloud("desk.get", { ...who, uuid: input.uuid }), teamOf(who.token, who.team)]);
    if (s.job?.uuid !== job || s.material === null) throw new CloudError("gone", NOT_YOURS);
    return await deskFor(s.tool).desk.run({ brain, use, ask: JSON.parse(s.ask) as { brief?: string }, material: JSON.parse(s.material), signal, now: s.createdAt });
  },
  async keep({ who, input, job, value, app }) {
    const { tool } = await cloud("desk.get", { ...who, uuid: input.uuid });
    await cloud("desk.finish", { ...who, uuid: input.uuid, hold: job, body: JSON.stringify(value), first: deskFor(tool).desk.first(value), chat: app });
    return `The result is in climbOS, under ${deskOf(tool).title}.`;
  },
};

type Stored = Pick<Result<"web", "desk.get">, "tool" | "title" | "ask" | "material" | "body" | "choices" | "createdAt" | "chat">;
/** A finished one with its desk, or null while there is no result. */
export function madeOf(s: Stored): { desk: AnyDesk; made: Made<{ brief?: string }, unknown, unknown> } | null {
  const desk = DESKS[s.tool];
  return desk && s.body !== null ? { desk, made: { title: s.title, ask: JSON.parse(s.ask) as { brief?: string }, material: JSON.parse(s.material ?? "null"), body: JSON.parse(s.body), choices: JSON.parse(s.choices ?? "null"), date: s.createdAt } } : null;
}
/** Its page, for a shared link. */
export const workPage = (s: Stored, o: PageOptions): string | null => { const m = madeOf(s); return m && m.desk.html(m.made, { ...o, model: modelBy(s.chat) }); };
/** A finished one as a file, with the team's branding. */
export async function exportWork(who: Who, uuid: string, o: { pdf: boolean; timeZone?: string }) {
  const [s, brand] = await Promise.all([cloud("desk.get", { ...who, uuid }), cloud("shares.brand", { ...who, report: true }).then(brandOf)]), html = s.status === "done" ? workPage(s, { brand, ...o }) : null;
  if (html === null) throw new CloudError("invalid", "There is a file once this is done.");
  return { html, title: s.title, /** For the file's name. */ what: deskOf(s.tool).title.toLowerCase().replaceAll(" ", "-") };
}
