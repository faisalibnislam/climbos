// Search check on the web server: the runner looks at the website, the engine judges what it saw, and Claude asks what buyers ask. The business brief only helps to write a missing answer.
import "server-only";
import { z } from "zod";
import { checkSite, estimateWork, hostOf, isPrivate, SEARCH_TYPICAL, searchHtml, searchTold, type SearchAsk, type SearchBody, type SiteSeen, webAddress } from "@climbos/engine";
import { CloudError } from "../cloud";
import { readBy } from "../look";
import { desk, type Made } from "./desk";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
/** "shop.example/offer": what it is called until somebody renames it. */
const name = (url: string) => `${hostOf(url).replace(/^www\./, "")}${new URL(url).pathname.replace(/\/$/, "")}`;
const work = (m: Made<SearchAsk, SiteSeen, SearchBody>) => ({ title: m.title, url: m.ask.url, body: m.body, date: m.date });
/** The website is released apart from the runner, and an older one doesn't have this check. */
const LATER = "Search check isn’t ready yet. Try again later.";
async function look(team: string, url: string, until: AbortSignal): Promise<SiteSeen> {
  let seen: SiteSeen;
  try { seen = await readBy<SiteSeen>({ url, team }, "The website couldn’t be read. Try again in a minute.", until, "site"); } catch (e) { throw e instanceof CloudError && e.code === "not_found" ? new CloudError("server", LATER) : e; }
  if (!Array.isArray(seen.pages)) throw new CloudError("server", LATER);
  return seen;
}

export const search = desk<SearchAsk & { brief?: string }, SiteSeen, SearchBody>({
  read(given) {
    const url = (typeof given.url === "string" && given.url.length <= 2000 && webAddress(given.url.toWellFormed())) || bad("Give the web address to check, such as example.com.");
    if (isPrivate(url)) bad("That address is only reachable from your own computer or network. climbOS can only read pages that are open to the internet.");
    return { ask: { url }, title: name(url), host: hostOf(url).replace(/^www\./, "") };
  },
  label: (ask) => `Checked ${name(ask.url)} for search`,
  // Nobody knows how long the pages are before they are read, so the price is that of five usual ones.
  letters: (_, seen) => (seen ? seen.pages.reduce((n, p) => n + p.text.length, 0) : SEARCH_TYPICAL.letters),
  cost: (use, letters) => ({ dollars: estimateWork(use.report, { letters, output: SEARCH_TYPICAL.output }), requests: 1 }),
  gather: (ask, signal, team) => look(team, ask.url, signal),
  run: ({ brain, use, ask, material, signal, now }) => checkSite(brain, use.report, material, ask.brief ?? "", signal, now),
  first: (body) => body.do_first,
  html: (m, o) => searchHtml(work(m), o),
  told: (m) => searchTold(work(m)),
  brief: true,
  says: "search reads up to five pages of a website and says what keeps search engines and AI assistants from reaching or reading them, with a fix for each fault, and which questions of buyers the pages answer or leave open. Send its address as url. It has no score, and never promise the person a place in search results or in an assistant’s answers because of it",
  fields: { url: z.string().max(2000).optional().describe("For a tool that reads a website, such as search: the web address") },
});
