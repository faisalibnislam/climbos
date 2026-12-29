// Which project a test of something typed goes to. New test chooses by itself and says where, in one quiet line (screens/saved-in.tsx).
import { FIRST_PROJECT, isNamed } from "@climbos/cloud/named";
import { hostOf, webAddress } from "@climbos/engine";
import type { Answer } from "@/lib/call";
import type { Draft } from "@/screens/app";
import { visitSite } from "./everyday-draft";

export type Known = Answer<"projects.names">;
/** `project` is what the server is sent: a website, a key, or the name of a new project. `site` is the website, when it is one. */
export type Home = { project: string; name: string; site: string | null };
const atSite = (address: string | undefined): Home | null => { const url = webAddress(address ?? ""), host = url && hostOf(url); return host ? { project: host, name: host, site: host } : null; };
/** A project by its key, its website or its name. Null for a key that is gone. */
function read(project: string | null | undefined, { names }: Known): Home | null {
  const typed = project?.trim();
  if (!typed) return null;
  const found = names.find((n) => n.host === typed || n.name.toLowerCase() === typed.toLowerCase());
  if (found) return { project: found.host, name: found.name, site: null };
  return isNamed(typed) ? null : (atSite(typed) ?? { project: typed, name: typed, site: null });
}
/** When the team's projects can't be read, a test still starts: where it goes is then only what the form says. */
export const NO_PROJECTS: Known = { names: [], last: { any: null, types: [] } };
/** The project of the test in the form: the one chosen, else by itself. Null until the team's projects are known. */
export function homeOf(d: Draft, known: Known | undefined): Home | null {
  // A portfolio or a fundraiser on the web is a visit to that website, and kept with its other tests.
  const there = atSite(visitSite(d.subject?.type === d.type ? d.subject : undefined) ?? undefined);
  if (there) return there;
  if (!known) return atSite(d.project);
  const chosen = read(d.project, known), fields = d.subject?.fields;
  if (chosen) return chosen;
  const usual = read(known.last.types.find((t) => t.type === d.type)?.host, known) ?? atSite(d.address) ?? read(known.last.any, known) ?? { project: FIRST_PROJECT, name: FIRST_PROJECT, site: null };
  // An ad speaks for the website it opens, and an AI answer for the brand's own.
  const opens = atSite(fields?.finalUrl || fields?.website);
  return opens && usual.site !== opens.site && !opens.site!.endsWith(`.${usual.site}`) ? opens : usual;
}
/** The website a typed test speaks for: its project's, or the one typed when none was chosen. Null when it speaks for none. */
export const siteOf = (d: Pick<Draft, "address" | "project">): string | null => atSite(d.project ?? d.address)?.site ?? null;
/** What a page about one project puts in the form before it opens New test. */
export const startIn = (host: string): Pick<Draft, "address" | "project"> => ({ address: isNamed(host) ? "" : `https://${host}`, project: host });
/** The projects to choose from: the team's own, as the sidebar lists them, then names without a test yet. */
export function projectsFor(sites: { host: string; project: string | null; archived: boolean; competitor: boolean }[], known: Known | undefined): { host: string; name: string }[] {
  const own = sites.filter((s) => !s.archived && !s.competitor).map((s) => ({ host: s.host, name: s.project ?? s.host }));
  return [...own, ...(known?.names ?? []).filter((n) => !sites.some((s) => s.host === n.host))];
}
