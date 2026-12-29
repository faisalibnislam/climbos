// What a project is called wherever climbOS writes about it: a website by its address, any other by its name.
import { itself } from "@climbos/engine/itself";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { cut } from "./cut";
import { fail } from "./lib";
import { isNamed } from "./namedRules";

type Ctx = QueryCtx | MutationCtx;
const rowOf = (ctx: Ctx, team: Id<"teams">, host: string) => ctx.db.query("projects").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", host)).unique();
/** The most projects a team can have a row for, which is what the list of projects reads. What climbOS keeps for itself on a website without a row is left out past it; what a person sets is refused. */
export const MOST_PROJECTS = 1000;
export const NO_PROJECTS_LEFT = `A team can have ${MOST_PROJECTS.toLocaleString("en-US")} projects. Delete one you don’t need first.`;
export const projectsLeft = async (ctx: Ctx, team: Id<"teams">) => MOST_PROJECTS - (await ctx.db.query("projects").withIndex("by_team", (q) => q.eq("team", team)).take(MOST_PROJECTS)).length;
/** The name of a project that is only a name, or null for a website. */
export const nameOf = async (ctx: Ctx, team: Id<"teams">, host: string): Promise<string | null> => (isNamed(host) ? ((await rowOf(ctx, team, host))?.name ?? "Deleted project") : null);
/** The same for many rows at once: each row gets `project`. */
export async function withProject<T extends { host: string }>(ctx: Ctx, team: Id<"teams">, rows: T[]): Promise<(T & { project: string | null })[]> {
  const called = await calledAll(ctx, team, rows.map((r) => r.host));
  return rows.map((r) => ({ ...r, project: isNamed(r.host) ? called(r.host) : null }));
}
/** What to call it in words people read. */
export const calledIn = async (ctx: Ctx, team: Id<"teams">, host: string): Promise<string> => (await nameOf(ctx, team, host)) ?? host;
/** The same for many at once: looks each name up once. */
export async function calledAll(ctx: Ctx, team: Id<"teams">, hosts: Iterable<string>): Promise<(host: string) => string> {
  const names = new Map<string, string>();
  for (const h of new Set(hosts)) if (isNamed(h)) names.set(h, await calledIn(ctx, team, h));
  return (host) => names.get(host) ?? host;
}
/** How it is called when it has no name: “your song”, “the song”, “song”, or “Song” where a line starts with it. */
type Whose = "your" | "the" | "" | "Start";
/** What was tested when it isn't a website: its own name, else the one somebody gave the test, else what it is. */
export function subjectCalled(r: Pick<Doc<"runs">, "subject" | "title" | "name" | "form">, whose: Whose = ""): string {
  const name = (r.title ?? "").replace(/\s+/g, " ").trim() || r.name, what = itself(r.subject ?? "", r.form);
  return cut(name || (whose === "Start" ? what.charAt(0).toUpperCase() + what.slice(1) : `${whose} ${what}`.trim()), 80);
}
/** What a test is called in words people read: a website by its address, anything else as above. Never a project's key. */
export const testCalled = async (ctx: Ctx, r: Doc<"runs">, whose: Whose = ""): Promise<string> => (r.subject ? subjectCalled(r, whose) : cut(await calledIn(ctx, r.team, r.host), 80));
/** Refuses a key that isn't one of the team's projects. */
export async function mustExist(ctx: Ctx, team: Id<"teams">, host: string) {
  if (isNamed(host) && !(await rowOf(ctx, team, host))?.name) fail("not_found", "That project doesn’t exist any more. Choose another.");
}
/** Refuses a project without an address where one is needed. */
export function needsAddress(host: string, what: string) { if (isNamed(host)) fail("invalid", `${what} needs a website. This project is only a name.`); }
