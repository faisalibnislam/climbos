// Who may use the API and the MCP server: nobody until climbOS's owner opens them, for one team or for every team. Marketing critics is open to all until they close it.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { note, platformOwner, staff } from "./access";
import { fail } from "./lib";

type Ctx = QueryCtx | MutationCtx;
export const door = v.union(v.literal("api"), v.literal("mcp"), v.literal("critics"));
export type Door = "api" | "mcp" | "critics";
export type Doors = Record<Door, boolean>;
const NAME: Record<Door, string> = { api: "API", mcp: "MCP server", critics: "marketing critics" };
/** The main switches. The API and the MCP server are off until someone turns them on. Marketing critics is a part of climbOS like any other, so it is on until someone turns it off. */
export async function mainDoors(ctx: Ctx): Promise<Doors> { const all = (await ctx.db.query("settings").first())?.doors; return { api: all?.api === true, mcp: all?.mcp === true, critics: all?.critics !== false }; }
/** What this team may use: what is open to everyone, and what is open to it. */
export async function doorsOf(ctx: Ctx, team: Doc<"teams">): Promise<Doors> { const all = await mainDoors(ctx); return { api: all.api || team.doors?.api === true, mcp: all.mcp || team.doors?.mcp === true, critics: all.critics || team.doors?.critics === true }; }
/** Refuses a team that hasn't been let in. Its keys stay, and work once it is. */
export async function through(ctx: Ctx, team: Doc<"teams">, by: "api" | "mcp" | "either") {
  const open = await doorsOf(ctx, team);
  if (by === "either" ? !open.api && !open.mcp : !open[by]) fail("forbidden", `The ${by === "either" ? "API" : NAME[by]} isn’t open for this team yet.`);
}

export const setAll = internalMutation({
  args: { token: v.string(), door, open: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await platformOwner(ctx, args.token), row = await ctx.db.query("settings").first(), next = { doors: { ...row?.doors, [args.door]: args.open }, by: user._id, updatedAt: Date.now() };
    if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("settings", next);
    await note(ctx, `climbOS staff (${user.email}) ${args.open ? "opened" : "closed"} the ${NAME[args.door]} ${args.open ? "to every team" : "to teams without access of their own"}`, { user: user._id });
    return null;
  },
});
export const setTeam = internalMutation({
  args: { token: v.string(), team: v.id("teams"), door, open: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await platformOwner(ctx, args.token), team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) return fail("not_found", "That team doesn’t exist.");
    await ctx.db.patch(team._id, { doors: { ...team.doors, [args.door]: args.open } });
    await note(ctx, `climbOS staff (${user.email}) turned the ${NAME[args.door]} ${args.open ? "on" : "off"} for this team`, { team: team._id });
    return null;
  },
});
/** The main switches, and every team that has access of its own, a key or a connected app. */
export const list = internalQuery({
  args: { token: v.string() },
  returns: v.object({ all: v.object({ api: v.boolean(), mcp: v.boolean(), critics: v.boolean() }), teams: v.array(v.object({ id: v.id("teams"), name: v.string(), /** Its owner's address, to tell teams of one name apart. */ owner: v.string(), api: v.boolean(), mcp: v.boolean(), critics: v.boolean(), keys: v.number(), apps: v.number(), usedAt: v.union(v.number(), v.null()) })) }),
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const keys = await ctx.db.query("apiKeys").take(1000), grants = (await ctx.db.query("oauthGrants").take(2000)).filter((g) => g.kind === "refresh" && !g.used && g.expiresAt > Date.now()), ids = new Set([...keys.map((k) => k.team), ...grants.map((g) => g.team)]);
    for (const t of [...(await ctx.db.query("teams").withIndex("by_api", (q) => q.eq("doors.api", true)).take(1000)), ...(await ctx.db.query("teams").withIndex("by_mcp", (q) => q.eq("doors.mcp", true)).take(1000)), ...(await ctx.db.query("teams").withIndex("by_critics", (q) => q.eq("doors.critics", true)).take(1000))]) ids.add(t._id);
    const teams = [];
    for (const id of ids) {
      const t = await ctx.db.get(id), own = keys.filter((k) => k.team === id);
      if (t && !t.deletedAt) teams.push({ id: t._id, name: t.name, owner: (await ctx.db.get(t.owner))?.email ?? "", api: t.doors?.api === true, mcp: t.doors?.mcp === true, critics: t.doors?.critics === true, keys: own.length, apps: grants.filter((g) => g.team === id).length, usedAt: own.reduce<number | null>((n, k) => (k.usedAt ? Math.max(n ?? 0, k.usedAt) : n), null) });
    }
    return { all: await mainDoors(ctx), teams: teams.sort((a, b) => a.name.localeCompare(b.name)) };
  },
});
