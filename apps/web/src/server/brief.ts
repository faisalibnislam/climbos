// Drafts the business brief of a project from its website. The backend puts the draft over what is there, so what somebody typed meanwhile stays.
import "server-only";
import { randomUUID } from "node:crypto";
import type { Args } from "@climbos/cloud/client";
import { inCredit } from "@climbos/cloud/money";
import { BRIEF_PAGES, BRIEF_TOKENS, draftBrief, estimateText, type SitePage } from "@climbos/engine";
import { cloud, CloudError } from "./cloud";
import { readBy } from "./look";
import { act, gateway, plainly } from "./people";

const SORRY = "The website couldn’t be read. Try again in a minute.";
/** The longest the writing may take. With the reading it stays under what the server allows. */
const WRITE = 90_000;
const read = async (host: string) => (await readBy<{ pages: SitePage[] }>({ url: `https://${host}`, pages: BRIEF_PAGES }, SORRY)).pages;
/** A project is kept without "www.", and some websites only answer with it. */
async function pagesOf(host: string): Promise<SitePage[]> {
  try { return await read(host); } catch (e) {
    if (!(e instanceof CloudError) || e.code !== "closed" || host.startsWith("www.")) throw e;
    return await read(`www.${host}`).catch(() => { throw e; });
  }
}

/** Without `go`: what a draft will likely take, where 1 is 100 credits. */
export async function draftFor(token: string, p: { team: Args<"web", "briefs.get">["team"]; host: string; go: boolean }) {
  const which = { token, team: p.team, host: p.host }, [now, { use }] = await Promise.all([cloud("briefs.get", which), cloud("teams.get", { token, team: p.team })]);
  if (!now.website) throw new CloudError("invalid", "This project has no website to read. Fill the brief in yourself.");
  if (!p.go) return { cost: inCredit(estimateText(use.prepare, BRIEF_TOKENS.input, BRIEF_TOKENS.output)) };
  const hold = randomUUID();
  if (!(await cloud("briefs.begin", { ...which, hold }))) throw new CloudError("busy", "Somebody in your team is drafting this brief now.");
  try {
    const pages = await pagesOf(p.host), draft = await plainly(() => draftBrief(gateway(token, p.team, act("critics", `Drafted the brief of ${p.host}`)), use.prepare, pages, AbortSignal.timeout(WRITE)));
    await cloud("briefs.keep", { ...which, hold, draft: JSON.stringify(draft) });
  } catch (e) {
    await cloud("briefs.release", { ...which, hold }).catch(() => undefined);
    if (e instanceof Error && e.name === "TimeoutError") throw new CloudError("server", "The draft took too long. Try again in a minute.");
    throw e;
  }
  return await cloud("briefs.get", which);
}
