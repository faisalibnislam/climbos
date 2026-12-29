// Critics that a team made, beside climbOS's eight. Members and up make and change them. A review takes a copy of those who sit, so it never changes with them.
import { nextColor, OWN_MOST, type OwnCritic, ownLack, tidyOwn } from "@climbos/engine/review-parts";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { bytes, fail } from "./lib";
import { teamOrNone, within } from "./reviews";

const rows = (ctx: QueryCtx | MutationCtx, team: Id<"teams">) => ctx.db.query("ownCritics").withIndex("by_team", (q) => q.eq("team", team)).take(OWN_MOST.critics + 1);
const words = { name: v.string(), title: v.string(), lens: v.string(), asks: v.array(v.string()), holds: v.string() };
export const list = internalQuery({
  args: { token: v.string(), team: teamOrNone },
  handler: async (ctx, args): Promise<OwnCritic[]> => {
    const { team } = await within(ctx, args.token, args.team, "viewer");
    return (await rows(ctx, team._id)).sort((a, b) => a._creationTime - b._creationTime).map((c) => ({ id: c.key as OwnCritic["id"], name: c.name, title: c.title, lens: c.lens, asks: c.asks, holds: c.holds, color: c.color }));
  },
});
/** Makes one, or changes the one with this id. Gives its id. */
export const save = internalMutation({
  args: { token: v.string(), team: teamOrNone, id: v.optional(v.string()), ...words }, returns: v.string(),
  handler: async (ctx, args) => {
    const { team, user } = await within(ctx, args.token, args.team), all = await rows(ctx, team._id), old = args.id === undefined ? undefined : all.find((c) => c.key === args.id);
    if (args.id !== undefined && !old) return fail("not_found", "That critic was deleted.");
    if (args.asks.length > 20) fail("invalid", `Write up to ${OWN_MOST.asks} things they ask.`);
    const c = tidyOwn(args), wrong = ownLack(c, all.filter((x) => x !== old).map((x) => x.name)), now = Date.now();
    if (wrong) fail("invalid", wrong);
    if (old) { await ctx.db.patch(old._id, { ...c, updatedAt: now }); return old.key; }
    if (all.length >= OWN_MOST.critics) fail("invalid", `A team can have ${OWN_MOST.critics} critics of its own. Delete one first.`);
    let key: string;
    // Letters only: the critics' answers name each other by it.
    do key = `own${[...bytes(6)].map((b) => String.fromCharCode(97 + (b % 26))).join("")}`; while (all.some((x) => x.key === key));
    await ctx.db.insert("ownCritics", { team: team._id, key, ...c, color: nextColor(all.map((x) => x.color)), by: user?._id, createdAt: now, updatedAt: now });
    return key;
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: teamOrNone, id: v.string() }, returns: v.null(),
  handler: async (ctx, args) => { const { team } = await within(ctx, args.token, args.team), c = (await rows(ctx, team._id)).find((x) => x.key === args.id); if (c) await ctx.db.delete(c._id); return null; },
});
