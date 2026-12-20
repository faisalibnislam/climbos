// Where automations meet segments and sending, which have their own files. Nothing else here knows how those work.
import type { Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { docOf, PLAIN, type EmailDoc } from "./campaign/letter";
import { changer, rowOf } from "./campaign/members";
import { segmentOf, watch } from "./segments";

/** One email for one person. `key` stays the same when it's tried again, so the same email never goes out twice. */
export type One = { team: Id<"teams">; key: string; person: string; email: string; subject: string; /** An EmailDoc, or undefined when `text` is a plain letter. */ doc?: unknown; text?: string; from?: string; topic?: string; /** The person's fields as text, for the {{fields}}. */ texts: Record<string, string>; by: Id<"users">; automation: Id<"automations">; name: string; run: Id<"automationRuns">; chain: number };
export type Sent = { sent: true } | { skipped: string } | { later: number | undefined; why: string } | { failed: string };
/**
 * SEAM: not available yet. Campaigns send to a whole segment; sending one email to one person isn't there.
 * Called inside a mutation, after `mayEmail` and the limit for each person said yes. It should queue the email and answer at once.
 */
export async function sendOne(_ctx: MutationCtx, _m: One): Promise<Sent> { return { failed: "Sending email from an automation isn’t available yet." }; }
/** Why this team can't send yet, or null when it can. */
export async function cantSend(_ctx: QueryCtx | MutationCtx, _team: Id<"teams">): Promise<string | null> { return "Sending email from an automation isn’t available yet."; }

export async function isIn(ctx: QueryCtx | MutationCtx, team: Id<"teams">, segment: string, person: string) { const s = await segmentOf(ctx, team, segment); return Boolean((await ctx.db.query("segmentPeople").withIndex("by_person", (q) => q.eq("segment", s._id).eq("person", person)).unique())?.in); }
/** Out of a live segment they stay out, whatever its filter says. */
export async function takeOut(ctx: MutationCtx, team: Id<"teams">, segment: string, person: string) {
  const s = await segmentOf(ctx, team, segment), r = await rowOf(ctx, s._id, person);
  if (!r?.in) return;
  const c = changer(ctx, s);
  await c.place(r, s.kind === "fixed" ? { drop: true } : { hand: "out" }); await c.done();
}
/** A segment says who joins and leaves only while someone listens, and can't be deleted while it's used. */
export async function listen(ctx: MutationCtx, team: Id<"teams">, automation: string, before: string[], now: string[]) {
  for (const s of new Set([...before, ...now])) {
    const id = ctx.db.normalizeId("segments", s), row = id && (await ctx.db.get(id)), on = now.includes(s);
    if (row && row.team === team && !row.deletedAt && row.watchers.includes(automation) !== on) await watch(ctx, team, s, automation, on);
  }
}
/** A plain letter as the email editor's own document. */
export const letterOf = (m: { doc?: unknown; text?: string }): EmailDoc => (m.doc ? docOf(m.doc) : null) ?? { ...PLAIN, blocks: [{ id: "a", type: "text", lines: (m.text ?? "").split(/\r?\n/).map((l) => ({ spans: [{ text: l }] })) }] };
