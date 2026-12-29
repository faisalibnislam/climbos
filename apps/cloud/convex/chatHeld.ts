// Work of climbOS that waits while a chat app does it on the person's own plan: a desk tool's result, the draft of a business brief, a review by the marketing critics, or a question to one of them. What waits says so with `job`, and the job says what waits for it with `holds`.
// The two begin and end together, here. Nothing runs out of time by itself, since a laptop may be closed for a day, and nothing goes on for credits unless somebody asks for that.
import { deskOf } from "@climbos/engine/desk-parts";
import type { Infer } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { atLeast, type Role } from "./access";
import { fail } from "./lib";
import type { heldBy } from "./schema";

type Ctx = QueryCtx | MutationCtx;
export type Holds = Infer<typeof heldBy>;
/** A hold that ends with its job and not with the clock. */
const WITH_JOB = Number.MAX_SAFE_INTEGER;
/** Whatever waits: whose it is now and until when, the chat app that does it, and its job. */
export type Waits = { hold?: { id: string; until: number }; chat?: string; job?: string };

/** A question to a critic, as it stands with its review. Without an answer it is being answered: by whoever has its hold, until then at the latest. */
export type Question = Waits & { id: string; critic: string; point?: number; question: string; answer?: string; by?: string; at: number; /** Of one that climbOS answers. */ until?: number };
const reviewOf = (ctx: Ctx, uuid: string) => ctx.db.query("reviews").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique();
/** `id` is what a job calls a question: its review's id, a colon and its own. */
async function questionsOf(ctx: Ctx, team: Id<"teams">, id: string) {
  const [uuid = "", own] = id.split(":"), r = await reviewOf(ctx, uuid), part = r && r.team === team ? await ctx.db.query("reviewParts").withIndex("by_review", (q) => q.eq("review", r._id).eq("key", "questions")).unique() : null, all = part ? (JSON.parse(part.body) as Question[]) : [];
  return { part, all, q: all.find((x) => x.id === own && x.answer === undefined) ?? null };
}
const rowOf = async (ctx: Ctx, team: Id<"teams">, h: Holds) => {
  const row = h.what === "work" ? await ctx.db.query("works").withIndex("by_uuid", (q) => q.eq("uuid", h.id)).unique() : h.what === "review" ? await reviewOf(ctx, h.id) : await ctx.db.query("briefs").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", h.id)).unique();
  return row && row.team === team ? row : null;
};
/** The job begins: whoever took the work with `hold` gives it over to the job. Returns what Spending calls the work. */
export async function handTo(ctx: MutationCtx, team: Id<"teams">, h: Holds, hold: string, job: string): Promise<NonNullable<Doc<"chatJobs">["act"]>> {
  const mine = (w: Waits) => Boolean(w.chat) && w.hold?.id === hold && w.hold.until > Date.now(), now = { job, hold: { id: job, until: WITH_JOB } }, gone = () => fail("gone", "This is being done another way now.");
  if (h.what === "asked") {
    const { part, all, q } = await questionsOf(ctx, team, h.id);
    if (!part || !q || !mine(q)) return gone();
    await ctx.db.patch(part._id, { body: JSON.stringify(all.map((x) => (x === q ? { ...q, ...now } : x))) });
    return "critics";
  }
  const row = await rowOf(ctx, team, h);
  if (!row || !mine(row)) return gone();
  await ctx.db.patch(row._id, now);
  return "tool" in row ? deskOf(row.tool).act : "critics";
}
/** The job ended without a result: what waited for it stops, and somebody can try again. A review that has its advice stays done, and a question goes, so that it doesn't count. With a result it was given that before, and nothing is left to do. */
export async function letGo(ctx: MutationCtx, j: Doc<"chatJobs">, error?: string) {
  if (!j.holds) return;
  if (j.holds.what === "asked") { const { part, all, q } = await questionsOf(ctx, j.team, j.holds.id); if (part && q?.job === j.uuid) await ctx.db.patch(part._id, { body: JSON.stringify(all.filter((x) => x !== q)) }); return; }
  const row = await rowOf(ctx, j.team, j.holds);
  if (!row || row.hold?.id !== j.uuid) return;
  await ctx.db.patch(row._id, { hold: undefined, job: undefined, error: error?.slice(0, 400), ...("status" in row && row.status !== "done" ? { status: "stopped" as const } : {}) });
}
/** What stays of a job that ended: what it was about, and none of the words. Those are in the result, and go when that is deleted. */
export const emptied = (j: Doc<"chatJobs">): Partial<Doc<"chatJobs">> => (j.holds ? { input: JSON.stringify({ kind: j.kind, id: j.holds.id }), answers: "{}" } : {});

const byId = async (ctx: Ctx, uuid: string) => { const j = await ctx.db.query("chatJobs").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).unique(); return j && (j.status === "waiting" || j.status === "working") ? j : null; };
const openJob = async (ctx: Ctx, row: Waits | null) => (row?.job && row.hold?.id === row.job ? await byId(ctx, row.job) : null);
/** What waited has its result, kept with this hold: then its job is done, in the same step, so that neither is ever left without the other. */
export async function jobDone(ctx: MutationCtx, hold: string) {
  const j = await byId(ctx, hold);
  if (j) await ctx.db.patch(j._id, { ...emptied(j), status: "done", result: "{}", question: undefined, answering: undefined, updatedAt: Date.now() });
}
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
