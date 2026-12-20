// Who is in a segment, and the counts that go with it. Every change of a member goes through `place`, so the counts are always right.
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { addressOf } from "../consent";
import { happen } from "../happenings";
import { normEmail } from "../lib";

type Row = Doc<"segmentPeople">;
export type Seen = { person: string; email: string; name: string; blank: string[] };
/** What one member adds to the counts. */
const marks = (r: Pick<Row, "in" | "why" | "off" | "blank"> | null) => (!r?.in ? [] : r.why ? ["all", `why:${r.why}`] : ["all", "may", ...r.off.map((t) => `off:${t}`), ...r.blank.map((f) => `blank:${f}`)]);

export async function reason(ctx: MutationCtx, team: Id<"teams">, email: string) {
  const a = email ? await addressOf(ctx, team, email) : null;
  const why = !email ? "none" : a?.dead ? "dead" : !a || a.state === "unknown" ? "unknown" : a.state === "stopped" ? "stopped" : "";
  return { why, off: why ? [] : (a?.without ?? []).slice(0, 50) };
}

/** Changes members of one segment and, at the end, its counts and history. */
export function changer(ctx: MutationCtx, s: Doc<"segments">) {
  const add: Record<string, number> = {}, now = Date.now(), told = s.watchers.length > 0 && s.asOf !== undefined;
  const count = (r: Parameters<typeof marks>[0], by: number) => { for (const m of marks(r)) add[m] = (add[m] ?? 0) + by; };
  return {
    /** `seen` brings new values from the CRM. A row nobody needs any more is deleted. */
    async place(old: Row | null, change: { seen?: Seen; rule?: boolean; hand?: "in" | "out" | null; gone?: boolean; drop?: boolean }) {
      const person = old?.person ?? change.seen!.person, rule = change.rule ?? old?.rule ?? false, hand = change.hand === null ? undefined : (change.hand ?? old?.hand), gone = change.gone ?? (change.seen ? false : (old?.gone ?? false)), inside = !change.drop && !gone && (hand === "in" || (rule && hand !== "out"));
      const email = change.seen ? normEmail(change.seen.email) : (old?.email ?? ""), next = { person, email, name: (change.seen?.name ?? old?.name ?? "").slice(0, 200), blank: change.seen?.blank ?? old?.blank ?? [], in: inside, rule, hand, gone: gone || undefined, ...(await reason(ctx, s.team, email)), at: old && old.in === inside ? old.at : now };
      count(old, -1);
      if (change.drop || (!rule && !hand)) { if (old) await ctx.db.delete(old._id); }
      else {
        count(next, 1);
        if (!old) await ctx.db.insert("segmentPeople", { team: s.team, segment: s._id, ...next });
        else if ((Object.keys(next) as (keyof typeof next)[]).some((k) => JSON.stringify(old[k]) !== JSON.stringify(next[k]))) await ctx.db.patch(old._id, next);
      }
      if (told && (old?.in ?? false) !== inside) await happen(ctx, s.team, { kind: inside ? "segment.joined" : "segment.left", title: `${inside ? "Joined" : "Left"} ${s.name}`, key: `segment:${s._id}:${person}:${inside ? "in" : "out"}:${now}`, person, email: email || undefined, about: s._id });
    },
    async done() {
      const fresh = await ctx.db.get(s._id);
      if (!fresh || !Object.values(add).some(Boolean)) return;
      const tally = { ...fresh.tally };
      for (const [k, n] of Object.entries(add)) { const x = (tally[k] ?? 0) + n; if (x > 0) tally[k] = x; else delete tally[k]; }
      await ctx.db.patch(s._id, { tally });
    },
  };
}
export const rowOf = async (ctx: MutationCtx, segment: Id<"segments">, person: string) => await ctx.db.query("segmentPeople").withIndex("by_person", (q) => q.eq("segment", segment).eq("person", person)).unique();

/** What an address agreed to has changed, so the segments it is in count it differently. */
export async function felt(ctx: MutationCtx, team: Id<"teams">, email: string) {
  for (const r of await ctx.db.query("segmentPeople").withIndex("by_email", (q) => q.eq("team", team).eq("email", normEmail(email))).take(100)) {
    const s = await ctx.db.get(r.segment);
    if (!s || s.deletedAt) continue;
    const c = changer(ctx, s);
    await c.place(r, {});
    await c.done();
  }
}
