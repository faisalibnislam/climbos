// Where a test belongs. A website test belongs to its website. Anything else belongs to a project: a website, or only a name such as "Job search".
import "server-only";
import { FIRST_PROJECT, isNamed } from "@climbos/cloud/named";
import { hostOf, webAddress } from "@climbos/engine";
import { visitAs, visitTrouble } from "@/lib/everyday-words";
import { cloud, CloudError } from "./cloud";
import type { StartInput, Who } from "./tests";

const bad = (message: string): never => { throw new CloudError("invalid", message); };
export const NO_ADDRESS = "A website test needs the website’s address.";
/**
 * A portfolio, and a fundraiser given as a link, is a visit to that website, so it belongs to the website and is checked as any other is.
 * A fundraiser mostly stands on a platform that isn't the team's, so it is visited politely: as its robots.txt asks, and with no form sent.
 */
export function visited(input: StartInput): StartInput {
  const as = visitAs(input.subject);
  if (!as) return input.subject?.type === "portfolio" ? bad(visitTrouble(input.subject)!) : input;
  const { subject, project: _, ...rest } = input, trouble = visitTrouble(subject!) ?? (input.versions?.length ? "Compare one with another from its report." : null);
  return trouble ? bad(trouble) : { ...rest, url: subject!.link!, siteAs: as, ...(as === "fundraiser" ? { polite: true } : {}) };
}
/**
 * The same input with its project looked up, so `url` is a website's address or a project's key. A project named for the first time is made here;
 * with neither a project nor an address, the test goes where the last one of its type went.
 */
export async function homed(who: Pick<Who, "token" | "team">, asIs: StartInput): Promise<StartInput> {
  const { project, ...input } = visited(asIs);
  const at = { token: who.token, team: who.team }, asked = project?.trim() ?? "";
  if (!input.subject) return asked && !input.url?.trim() ? (webAddress(asked) ? { ...input, url: asked } : bad(NO_ADDRESS)) : input;
  if (asked) return { ...input, url: webAddress(asked) ? asked : (await cloud("projects.named", { ...at, project: asked })).host };
  if (input.url?.trim()) return input;
  const { last } = await cloud("projects.names", at), to = last.types.find((t) => t.type === input.subject!.type)?.host ?? last.any;
  return { ...input, url: to ? (isNamed(to) ? to : `https://${to}`) : (await cloud("projects.named", { ...at, project: FIRST_PROJECT })).host };
}
/** The host tests are kept under: a website's, or the key of a project that is only a name. */
export const homeOf = (url: string) => (isNamed(url) ? url : hostOf(url));
/** The website a typed test speaks for, or "" when its project is only a name. */
export function brandAt(url: string | undefined): string {
  if (isNamed(url ?? "")) return "";
  const site = webAddress(url ?? "");
  if (!site) return bad("That isn’t a web address.");
  return hostOf(site);
}
