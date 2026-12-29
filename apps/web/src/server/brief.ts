// Drafts the business brief of a project from its website. The backend puts the draft over what is there, so what somebody typed meanwhile stays.
import "server-only";
import { randomUUID } from "node:crypto";
import { after } from "next/server";
import type { Args } from "@climbos/cloud/client";
import { inCredit } from "@climbos/cloud/money";
import { BRIEF_PAGES, BRIEF_TOKENS, briefPages, draftBrief, estimateText, type SitePage } from "@climbos/engine";
import { cloud, CloudError } from "./cloud";
import { readBy } from "./look";
import { lost } from "./lost";
import { type Held, type HeldInputs, NOT_YOURS } from "./chat-held";
import { teamOf } from "./critics";
import { act, gateway, plainly } from "./people";

const SORRY = "The website couldn’t be read. Try again in a minute.";
/** The longest reading and writing may take together, a little under what the server allows, so that the place is always given back. */
const LONGEST = 280_000;
const read = async (team: string, host: string, until: AbortSignal) => (await readBy<{ pages: SitePage[] }>({ url: `https://${host}`, pages: BRIEF_PAGES, team }, SORRY, until)).pages;
/** A project is kept without "www.", and some websites only answer with it. */
async function pagesOf(team: string, host: string, until: AbortSignal): Promise<SitePage[]> {
  try { return await read(team, host, until); } catch (e) {
    if (!(e instanceof CloudError) || !["closed", "refused"].includes(e.code) || host.startsWith("www.")) throw e;
    return await read(team, `www.${host}`, until).catch(() => { throw e; });
  }
}

type Where = { team: Team; host: string };
type Team = Args<"web", "briefs.get">["team"];
/** Said to a program while the website is being read. */
export const DRAFT_AS = "climbOS is reading the website and writing the draft, which takes up to two minutes. Read the brief again then. Lines somebody wrote stay as they are.";
/** What a draft will likely take, where 1 is 100 credits. */
export async function draftCost(token: string, team: Team) { const { use } = await teamOf(token, team); return inCredit(estimateText(use.prepare, BRIEF_TOKENS.input, BRIEF_TOKENS.output)); }
/** Takes the brief, or says why it can't be drafted now. */
async function take(token: string, p: Where, chat?: string) {
  const which = { token, ...p };
  if (!(await cloud("briefs.get", which)).website) throw new CloudError("invalid", "This project has no website to read. Fill the brief in yourself.");
  const hold = randomUUID();
  if (!(await cloud("briefs.begin", { ...which, hold, ...(chat ? { chat } : {}) }))) throw new CloudError("busy", "Somebody in your team is drafting this brief now.");
  return hold;
}
async function run(token: string, p: Where, hold: string, chat?: string) {
  const which = { token, ...p };
  try {
    const { team, use } = await teamOf(token, p.team), until = AbortSignal.timeout(LONGEST), pages = await pagesOf(team, p.host, until), label = `Drafted the brief of ${p.host}`;
    // Loaded here, since it runs the draft itself. The pages go with it, so that every try is about the same words.
    if (chat) return void (await (await import("./chat-jobs")).handOver({ token, team: p.team! }, { kind: "brief", host: p.host, pages: briefPages(pages) }, chat, { label, hold }));
    const draft = await plainly(() => draftBrief(gateway(token, team, act("critics", label)), use.prepare, pages, until));
    await cloud("briefs.keep", { ...which, hold, draft: JSON.stringify(draft) });
  } catch (e) {
    const why = e instanceof Error && e.name === "TimeoutError" ? new CloudError("server", "The draft took too long. Try again in a minute.") : e;
    await cloud("briefs.release", { ...which, hold, error: why instanceof CloudError ? why.message : "climbOS had a problem. Try again in a minute." }).catch(() => undefined);
    throw why;
  }
}
/** Begins a draft and answers at once. What becomes of it stands in the brief. With `chat` that chat app writes it, once the website has been read. */
export async function startDraft(token: string, p: Where, chat?: string) {
  const hold = await take(token, p, chat);
  after(() => run(token, p, hold, chat).catch((e: unknown) => { if (!(e instanceof CloudError)) lost("brief", e); }));
}
/** The same draft, written by a chat app. */
export const briefByChat: Held<HeldInputs["brief"]> = {
  async run({ who, input, job, brain, signal }) {
    const [b, { use }] = await Promise.all([cloud("briefs.get", { ...who, host: input.host }), teamOf(who.token, who.team)]);
    if (b.job?.uuid !== job) throw new CloudError("gone", NOT_YOURS);
    return await draftBrief(brain, use.prepare, input.pages, signal);
  },
  async keep({ who, input, job, value }) { await cloud("briefs.keep", { ...who, host: input.host, hold: job, draft: JSON.stringify(value) }); return `The draft is in the business brief of ${input.host} in climbOS. Lines somebody wrote stay as they are.`; },
};
/** Without `go`: what a draft will likely take, where 1 is 100 credits. */
export async function draftFor(token: string, p: Where & { go: boolean; chat?: string }) {
  const at = { team: p.team, host: p.host };
  if (!p.go) { if (!(await cloud("briefs.get", { token, ...at })).website) throw new CloudError("invalid", "This project has no website to read. Fill the brief in yourself."); return { cost: await draftCost(token, p.team) }; }
  if (p.chat) await startDraft(token, at, p.chat); else await run(token, at, await take(token, at));
  return await cloud("briefs.get", { token, ...at });
}
