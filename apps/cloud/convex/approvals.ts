// What waits for someone's yes. Campaigns and automations keep their own requests and give the yes themselves (see there). This only gathers them, for Home and the assistant.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalQuery, type QueryCtx } from "./_generated/server";
import { caller, membership } from "./access";
import { namesOf } from "./happenings";

export type Waiting = {
  kind: "campaign" | "automation"; id: string; title: string; /** Who asked, and when. */ by: string; mine: boolean; at: number; note: string;
  /** Who was asked. Any admin may answer. */ of: string | null; /** Campaigns: how many would get it, as last counted. Null when nobody counted yet. */ people: number | null;
  /** Whether the one looking may say yes. Others can take their own request back. */ canApprove: boolean;
};
type Asked = { by: Id<"users">; of?: Id<"users">; note: string; at: number };

/** Admins see every request, members their own. The oldest first, at most 20 of each kind. */
export async function waiting(ctx: QueryCtx, team: Id<"teams">, user: Id<"users"> | undefined): Promise<Waiting[]> {
  const role = user && (await membership(ctx, user, team))?.role, boss = role === "owner" || role === "admin", found: { kind: Waiting["kind"]; id: string; title: string; ask: Asked; people: number | null }[] = [];
  for (const c of await ctx.db.query("campaigns").withIndex("by_state", (q) => q.eq("team", team).eq("state", "asked")).take(20)) if (c.ask) found.push({ kind: "campaign", id: c._id, title: c.name || c.subject, ask: c.ask, people: await reach(ctx, c) });
  for (const a of (await ctx.db.query("automations").withIndex("by_team", (q) => q.eq("team", team)).take(300)).filter((x) => x.state === "asked" && !x.gone).slice(0, 20)) if (a.ask) found.push({ kind: "automation", id: a._id, title: a.name, ask: a.ask, people: null });
  const list = found.filter((x) => boss || !user || x.ask.by === user).sort((x, y) => x.ask.at - y.ask.at), names = await namesOf(ctx, list.flatMap((x) => [x.ask.by, x.ask.of]));
  return list.map(({ ask, ...x }) => ({ ...x, by: names.get(ask.by) ?? "Someone who left", mine: ask.by === user, at: ask.at, note: ask.note, of: ask.of ? (names.get(ask.of) ?? null) : null, canApprove: boss }));
}
/** Those in the segment who may get email, before topics and double sends are taken off. The review page has the exact number. */
async function reach(ctx: QueryCtx, c: Doc<"campaigns">) { const s = c.segment && (await ctx.db.get(c.segment)); return s ? (s.tally.may ?? null) : null; }

export const list = internalQuery({ args: { token: v.string(), team: v.union(v.id("teams"), v.null()) }, handler: async (ctx, a) => { const { team, user } = await caller(ctx, a.token, a.team, "crm:read"); return await waiting(ctx, team._id, user?._id); } });
