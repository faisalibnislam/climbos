// Saved views: a filter, a sort and a set of columns with a name. A person's own, or shared with the team.
import { v } from "convex/values";
import type { Filter } from "@climbos/crm";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { acting, caller } from "./access";
import { filterOf } from "./crm";
import { fail, text } from "./lib";
import { recordKind } from "./tables/shared";

const shape = (w: Doc<"views">, me: string | undefined, admin: boolean) => ({ id: w._id, kind: w.kind, name: w.name, layout: w.layout, filter: JSON.parse(w.filter) as Filter, sort: w.sort ?? null, columns: w.columns, shared: w.shared, mine: w.by === me, canChange: w.by === me || (w.shared && admin) });

/** The team's shared views and the person's own, by name. */
export const list = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()), kind: v.optional(recordKind) },
  handler: async (ctx, a) => {
    const { team, user } = await caller(ctx, a.token, a.team, "crm:read"), m = user && (await ctx.db.query("members").withIndex("by_team_user", (q) => q.eq("team", team._id).eq("user", user._id)).unique());
    const rows = await ctx.db.query("views").withIndex("by_team", (q) => a.kind ? q.eq("team", team._id).eq("kind", a.kind) : q.eq("team", team._id)).take(1000);
    return rows.filter((w) => w.shared || w.by === user?._id).sort((x, y) => x.name.localeCompare(y.name)).map((w) => shape(w, user?._id, m ? m.role !== "member" : false));
  },
});
/** Makes a view, or changes the parts given of the one with this id. A shared view is changed by whoever made it or an admin. */
export const save = internalMutation({
  args: {
    token: v.string(), team: v.id("teams"), id: v.optional(v.id("views")), kind: v.optional(recordKind), name: v.optional(v.string()), layout: v.optional(v.union(v.literal("table"), v.literal("board"))),
    filter: v.optional(v.any()), sort: v.optional(v.union(v.object({ field: v.string(), down: v.boolean() }), v.null())), columns: v.optional(v.array(v.string())), shared: v.optional(v.boolean()),
  },
  handler: async (ctx, a): Promise<Id<"views">> => {
    const { team, user, role } = await acting(ctx, a.token, a.team, "member", "crm:write");
    if (a.columns && (a.columns.length > 200 || a.columns.some((c) => c.length > 100))) fail("invalid", "That’s too many columns.");
    const part = {
      ...(a.name === undefined ? {} : { name: text(a.name, "The name", 80) }), ...(a.layout ? { layout: a.layout } : {}), ...(a.filter === undefined ? {} : { filter: JSON.stringify(filterOf(a.filter)) }),
      ...(a.sort === undefined ? {} : { sort: a.sort ?? undefined }), ...(a.columns ? { columns: a.columns } : {}), ...(a.shared === undefined ? {} : { shared: a.shared }), at: Date.now(),
    };
    if (a.id) {
      const w = await ctx.db.get(a.id);
      if (!w || w.team !== team._id || (!w.shared && w.by !== user._id)) fail("not_found", "That view doesn’t exist.");
      if (w.by !== user._id && role === "member") fail("forbidden", "Only an admin or the person who made this view can change it for the team.");
      // Taking someone else's view back would hide it from everyone but them.
      if (w.by !== user._id && a.shared === false) fail("forbidden", "Only the person who made this view can stop sharing it.");
      await ctx.db.patch(w._id, part);
      return w._id;
    }
    if (!a.kind || part.name === undefined) fail("invalid", "Give the view a name.");
    if ((await ctx.db.query("views").withIndex("by_team", (q) => q.eq("team", team._id)).take(1000)).length >= 1000) fail("invalid", "The team has 1,000 views. Delete some first.");
    return await ctx.db.insert("views", { layout: "table", filter: JSON.stringify(filterOf(undefined)), columns: [], shared: false, ...part, name: part.name, kind: a.kind, team: team._id, by: user._id });
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("views") },
  handler: async (ctx, a) => {
    const { team, user, role } = await acting(ctx, a.token, a.team, "member", "crm:write"), w = await ctx.db.get(a.id);
    if (!w || w.team !== team._id || (!w.shared && w.by !== user._id)) fail("not_found", "That view doesn’t exist.");
    if (w.by !== user._id && role === "member") fail("forbidden", "Only an admin or the person who made this view can delete it.");
    await ctx.db.delete(w._id);
    return null;
  },
});
