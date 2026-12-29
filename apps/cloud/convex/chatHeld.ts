// Work of climbOS that waits while a chat app does it on the person's own plan: a desk tool's result, or the draft of a business brief. Its row says so with `job`, and the job says what waits for it with `holds`.
// The two begin and end together, here. Nothing runs out of time by itself, since a laptop may be closed for a day, and nothing goes on for credits unless somebody asks for that.
import { deskOf } from "@climbos/engine/desk-parts";
import type { Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { atLeast, type Role } from "./access";
import { fail } from "./lib";
import type { heldBy } from "./schema";

export type Holds = Infer<typeof heldBy>;
/** A hold that ends with its job and not with the clock. */
const WITH_JOB = Number.MAX_SAFE_INTEGER;

const rowOf = (ctx: QueryCtx | MutationCtx, team: Id<"teams">, h: Holds) => (h.what === "work" ? ctx.db.query("works").withIndex("by_uuid", (q) => q.eq("uuid", h.id)).unique() : ctx.db.query("briefs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", h.id)).unique());
/** The job begins: whoever took the work with `hold` gives it over to the job. Returns what Spending calls the work. */
export async function handTo(ctx: MutationCtx, team: Id<"teams">, h: Holds, hold: string, job: string): Promise<NonNullable<Doc<"chatJobs">["act"]>> {
  const row = await rowOf(ctx, team, h);
  if (!row || row.team !== team || !row.chat || row.hold?.id !== hold || row.hold.until <= Date.now()) return fail("gone", "This is being done another way now.");
  await ctx.db.patch(row._id, { job, hold: { id: job, until: WITH_JOB } });
  return "tool" in row ? deskOf(row.tool).act : "critics";
}
/** The job ended without a result: what waited for it stops, and somebody can try again. With a result it was given that before, and nothing is left to do. */
export async function letGo(ctx: MutationCtx, j: Doc<"chatJobs">, error?: string) {
  const row = j.holds && (await rowOf(ctx, j.team, j.holds));
  if (!row || row.team !== j.team || row.hold?.id !== j.uuid) return;
  await ctx.db.patch(row._id, { hold: undefined, job: undefined, error: error?.slice(0, 400), ...("tool" in row ? { status: "stopped" as const } : {}) });
}
/** What stays of a job that ended: what it was about, and none of the words. Those are in the result, and go when that is deleted. */
export const emptied = (j: Doc<"chatJobs">): Partial<Doc<"chatJobs">> => (j.holds ? { input: JSON.stringify({ kind: j.kind, id: j.holds.id }), answers: "{}" } : {});

type Waits = { hold?: { id: string; until: number }; job?: string };
const openJob = async (ctx: QueryCtx | MutationCtx, row: Waits | null) => { const { job, hold } = row ?? {}; const j = job && hold?.id === job ? await ctx.db.query("chatJobs").withIndex("by_uuid", (q) => q.eq("uuid", job)).unique() : null; return j && (j.status === "waiting" || j.status === "working") ? j : null; };
/** Ends the job something waits for, when that is deleted or somebody stops it. */
export async function endJob(ctx: MutationCtx, row: Waits | null) {
  const j = await openJob(ctx, row);
  if (j) await ctx.db.patch(j._id, { ...emptied(j), status: "cancelled", question: undefined, answering: undefined, updatedAt: Date.now() });
}
type Someone = { user?: Doc<"users">; role: Role };
const mayStop = (m: Someone, j: Doc<"chatJobs">) => atLeast(m.role, "admin") || (j.by === m.user?._id && atLeast(m.role, "member"));
/** The job something waits for, as its page shows it, or null. */
export async function jobFor(ctx: QueryCtx, m: Someone, row: Waits | null) {
  const j = await openJob(ctx, row);
  if (!j) return null;
  const by = await ctx.db.get(j.by);
  return { uuid: j.uuid, mine: j.by === m.user?._id, by: by?.name || by?.email || null, mayStop: mayStop(m, j) };
}
/** Stops what waits for a job, from the Mac app or a browser. What waits for none, or not any more, is left as it is. False then. */
export async function halt(ctx: MutationCtx, m: Someone, row: Waits | null): Promise<boolean> {
  const j = await openJob(ctx, row);
  if (!j) return false;
  if (!mayStop(m, j)) fail("forbidden", "Only the person who started this, or an admin, can stop it.");
  await letGo(ctx, j); await endJob(ctx, row);
  return true;
}
