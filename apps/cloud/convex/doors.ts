// Who may use the API and the MCP server: nobody until climbOS's owner opens them, for one team or for every team. So is the Design council. Marketing critics and the desk tools are open to all until they close them.
import { DESK, type WorkTool } from "@climbos/engine/desk-parts";
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { note, platformOwner, staff } from "./access";
import { fail } from "./lib";
import { workTool } from "./schema";

type Ctx = QueryCtx | MutationCtx;
export const door = v.union(v.literal("api"), v.literal("mcp"), v.literal("critics"), v.literal("council"), workTool);
export type Door = "api" | "mcp" | "critics" | "council" | WorkTool;
export type Doors = Record<Door, boolean>;
const title = (id: WorkTool) => DESK.find((d) => d.id === id)!.title;
/** What each is called in a sentence. */
const NAME: Record<Door, string> = { api: "the API", mcp: "the MCP server", critics: "the marketing critics", council: "the Design council", voice: title("voice"), copy: title("copy"), search: title("search") };
/** One answer for each of them. */
const each = <T>(of: (d: Door) => T): Record<Door, T> => ({ api: of("api"), mcp: of("mcp"), critics: of("critics"), council: of("council"), voice: of("voice"), copy: of("copy"), search: of("search") });
/** What nobody has before the owner opens it. */
const SHUT: readonly Door[] = ["api", "mcp", "council"];
/** The main switches. The API, the MCP server and the Design council are off until someone turns them on. The other tools are a part of climbOS like any other, so each is on until someone turns it off. */
export async function mainDoors(ctx: Ctx): Promise<Doors> { const all = (await ctx.db.query("settings").first())?.doors; return each((d) => (SHUT.includes(d) ? all?.[d] === true : all?.[d] !== false)); }
/** What this team may use: what is open to everyone, and what is open to it. */
export async function doorsOf(ctx: Ctx, team: Doc<"teams">): Promise<Doors> { const all = await mainDoors(ctx); return each((d) => all[d] || team.doors?.[d] === true); }
/** The tools a team has besides visitor tests, for its switcher. One that isn't there to be used yet is left out, whatever its door says. */
export async function toolsOf(ctx: Ctx, team: Doc<"teams">): Promise<("critics" | "council" | WorkTool)[]> { const open = await doorsOf(ctx, team); return [...(open.critics ? ["critics" as const] : []), ...(open.council ? ["council" as const] : []), ...DESK.filter((d) => d.ready && open[d.id]).map((d) => d.id)]; }
/** Refuses a team that hasn't been let in. Its keys stay, and work once it is. */
export async function through(ctx: Ctx, team: Doc<"teams">, by: "api" | "mcp" | "either") {
  const open = await doorsOf(ctx, team);
  if (by === "either" ? !open.api && !open.mcp : !open[by]) fail("forbidden", `The ${by === "mcp" ? "MCP server" : "API"} isn’t open for this team yet.`);
}

export const setAll = internalMutation({
  args: { token: v.string(), door, open: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await platformOwner(ctx, args.token), row = await ctx.db.query("settings").first(), next = { doors: { ...row?.doors, [args.door]: args.open }, by: user._id, updatedAt: Date.now() };
    if (row) await ctx.db.patch(row._id, next); else await ctx.db.insert("settings", next);
    await note(ctx, `climbOS staff (${user.email}) ${args.open ? "opened" : "closed"} ${NAME[args.door]} ${args.open ? "to every team" : "to teams without access of their own"}`, { user: user._id });
    return null;
  },
});
export const setTeam = internalMutation({
  args: { token: v.string(), team: v.id("teams"), door, open: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => {
    const { user } = await platformOwner(ctx, args.token), team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) return fail("not_found", "That team doesn’t exist.");
    await ctx.db.patch(team._id, { doors: { ...team.doors, [args.door]: args.open } });
    await note(ctx, `climbOS staff (${user.email}) turned ${NAME[args.door]} ${args.open ? "on" : "off"} for this team`, { team: team._id });
    return null;
  },
});
/** The main switches, and every team that has access of its own, a key or a connected app. */
export const list = internalQuery({
  args: { token: v.string() },
  returns: v.object({ all: v.object(each(() => v.boolean())), teams: v.array(v.object({ id: v.id("teams"), name: v.string(), /** Its owner's address, to tell teams of one name apart. */ owner: v.string(), ...each(() => v.boolean()), keys: v.number(), apps: v.number(), usedAt: v.union(v.number(), v.null()) })) }),
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const keys = await ctx.db.query("apiKeys").take(1000), /* Used ones end within days, so those that still work come first. */ grants = (await ctx.db.query("oauthGrants").withIndex("by_expiry", (q) => q.gt("expiresAt", Date.now())).order("desc").take(2000)).filter((g) => g.kind === "refresh" && !g.used && g.expiresAt > Date.now()), ids = new Set([...keys.map((k) => k.team), ...grants.map((g) => g.team)]);
    for (const t of [...(await ctx.db.query("teams").withIndex("by_api", (q) => q.eq("doors.api", true)).take(1000)), ...(await ctx.db.query("teams").withIndex("by_mcp", (q) => q.eq("doors.mcp", true)).take(1000)), ...(await ctx.db.query("teams").withIndex("by_critics", (q) => q.eq("doors.critics", true)).take(1000)), ...(await ctx.db.query("teams").withIndex("by_council", (q) => q.eq("doors.council", true)).take(1000)),
      ...(await ctx.db.query("teams").withIndex("by_voice", (q) => q.eq("doors.voice", true)).take(1000)), ...(await ctx.db.query("teams").withIndex("by_copy", (q) => q.eq("doors.copy", true)).take(1000)), ...(await ctx.db.query("teams").withIndex("by_search", (q) => q.eq("doors.search", true)).take(1000))]) ids.add(t._id);
    const teams = [];
    for (const id of ids) {
      const t = await ctx.db.get(id), own = keys.filter((k) => k.team === id);
      if (t && !t.deletedAt) teams.push({ id: t._id, name: t.name, owner: (await ctx.db.get(t.owner))?.email ?? "", ...each((d) => t.doors?.[d] === true), keys: own.length, apps: grants.filter((g) => g.team === id).length, usedAt: own.reduce<number | null>((n, k) => (k.usedAt ? Math.max(n ?? 0, k.usedAt) : n), null) });
    }
    return { all: await mainDoors(ctx), teams: teams.sort((a, b) => a.name.localeCompare(b.name)) };
  },
});
