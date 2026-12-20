// Standing instructions: what the assistant does by itself, every day, week or month.
// Each go gets a key of its own that lasts minutes and can do only what a connected app can. It spends at most its limit.
// What sends, shares, deletes or changes the team is never done without a person; the web server refuses it and says so in the answer.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { acting, caller, membership } from "./access";
import { DAY, env, fail, MINUTE, randomToken, sha256, text } from "./lib";
import { send } from "./mail";
import { DOLLAR } from "./money";
import { next } from "./schedules";

const MOST = 20, WORK = 10 * MINUTE, OVER = ["finished", "failed", "interrupted"];
const every = v.union(v.literal("day"), v.literal("week"), v.literal("month"));
const site = () => (process.env.SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const after = (o: Pick<Doc<"standing">, "every" | "nextAt">, now: number) => (o.every === "day" ? o.nextAt + Math.max(1, Math.floor((now - o.nextAt) / DAY) + 1) * DAY : next({ every: o.every, nextAt: o.nextAt }, now));
const amount = (n: number) => { if (!Number.isFinite(n) || n < 0.1 * DOLLAR || n > 100 * DOLLAR) fail("invalid", "Use a limit from $0.10 to $100."); return Math.round(n); };

export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await acting(ctx, args.token, args.team);
    const rows = await ctx.db.query("standing").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST);
    return await Promise.all(rows.map(async (o) => ({
      id: o._id as string, text: o.text, every: o.every, on: o.on, nextAt: o.nextAt, limit: o.limit, problem: o.problem ?? null, by: (await ctx.db.get(o.by))?.name ?? "",
      goes: (await ctx.db.query("goes").withIndex("by_order", (q) => q.eq("order", o._id)).order("desc").take(5)).map((g) => ({ id: g._id as string, status: g.status, at: g.at, answer: g.answer, spent: g.spent, waits: g.waits ?? null })),
    })));
  },
});
export const create = internalMutation({
  args: { token: v.string(), team: v.id("teams"), text: v.string(), every, firstAt: v.number(), limit: v.number() },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team), now = Date.now();
    if ((await ctx.db.query("standing").withIndex("by_team", (q) => q.eq("team", team._id)).take(MOST)).length >= MOST) fail("invalid", `A team can have ${MOST} standing instructions. Delete one first.`);
    if (!Number.isFinite(args.firstAt)) fail("invalid", "Choose when it starts.");
    return (await ctx.db.insert("standing", { team: team._id, by: user._id, text: text(args.text, "The instruction", 2000), every: args.every, nextAt: Math.min(now + 32 * DAY, Math.max(now, args.firstAt)), on: true, limit: amount(args.limit), createdAt: now })) as string;
  },
});
async function own(ctx: MutationCtx, token: string, team: Id<"teams">, id: string) {
  const who = await acting(ctx, token, team), key = ctx.db.normalizeId("standing", id), o = key && (await ctx.db.get(key));
  if (!o || o.team !== who.team._id) fail("not_found", "That instruction doesn’t exist.");
  // It acts with its author's permissions, so only they and the team's admins may change or start it.
  if (o.by !== who.user._id && who.role === "member") fail("forbidden", "Only the person who wrote this instruction, an admin or the owner can change it.");
  return { o, user: who.user };
}
export const change = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string(), on: v.optional(v.boolean()), limit: v.optional(v.number()), /** Does it once now. */ now: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { o } = await own(ctx, args.token, args.team, args.id);
    if (args.limit !== undefined) await ctx.db.patch(o._id, { limit: amount(args.limit) });
    if (args.on !== undefined) await ctx.db.patch(o._id, { on: args.on, problem: undefined, nextAt: args.on ? after(o, Date.now()) : o.nextAt });
    if (args.now && !(await begin(ctx, (await ctx.db.get(o._id))!))) fail("invalid", "It is still working on the last go.");
  },
});
async function erase(ctx: MutationCtx, o: Doc<"standing">) {
  for (const g of await ctx.db.query("goes").withIndex("by_order", (q) => q.eq("order", o._id)).take(200)) await ctx.db.delete(g._id);
  await ctx.db.delete(o._id);
}
export const remove = internalMutation({ args: { token: v.string(), team: v.id("teams"), id: v.string() }, handler: async (ctx, args) => await erase(ctx, (await own(ctx, args.token, args.team, args.id)).o) });
export async function eraseOrders(ctx: MutationCtx, team: Id<"teams">) { for (const o of await ctx.db.query("standing").withIndex("by_team", (q) => q.eq("team", team)).take(MOST)) await erase(ctx, o); }

async function begin(ctx: MutationCtx, o: Doc<"standing">) {
  const goes = await ctx.db.query("goes").withIndex("by_order", (q) => q.eq("order", o._id)).order("desc").take(60);
  if (goes[0] && (goes[0].status === "working" || goes[0].status === "waiting")) return false;
  for (const old of goes.slice(29)) await ctx.db.delete(old._id);
  const now = Date.now(), go = await ctx.db.insert("goes", { order: o._id, team: o.team, status: "working", messages: "[]", spent: 0, limit: o.limit, steps: 0, answer: "", at: now, until: now + WORK });
  await ctx.scheduler.runAfter(0, internal.standing.wake, { go });
  return true;
}
/** Starts what is due, and gives up on what got lost. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const o of await ctx.db.query("standing").withIndex("by_next", (q) => q.eq("on", true).lte("nextAt", now)).take(50)) { await ctx.db.patch(o._id, { nextAt: after(o, now) }); await begin(ctx, o); }
    for (const g of await ctx.db.query("goes").withIndex("by_status", (q) => q.eq("status", "working").lt("until", now)).take(50)) await end(ctx, g, "failed", "It was cut off before it finished.");
    for (const g of await ctx.db.query("goes").withIndex("by_status", (q) => q.eq("status", "waiting").lt("until", now)).take(50)) await resume(ctx, g);
  },
});
async function resume(ctx: MutationCtx, g: Doc<"goes">) {
  await ctx.db.patch(g._id, { status: "working", waits: undefined, until: Date.now() + WORK });
  await ctx.scheduler.runAfter(0, internal.standing.wake, { go: g._id });
}
/** A test finished, stopped or paused: whoever waits for it goes on. */
export async function note(ctx: MutationCtx, uuid: string) { for (const g of await ctx.db.query("goes").withIndex("by_waits", (q) => q.eq("waits", uuid)).take(20)) if (g.status === "waiting") await resume(ctx, g); }

async function end(ctx: MutationCtx, g: Doc<"goes">, status: "finished" | "failed", answer: string) {
  await ctx.db.patch(g._id, { status, answer: answer.slice(0, 8000), messages: "[]", waits: undefined });
  const o = await ctx.db.get(g.order), by = o && (await ctx.db.get(o.by));
  if (!o || !by) return;
  await ctx.db.patch(o._id, { problem: status === "failed" ? answer.slice(0, 500) : undefined });
  await send(ctx, by.email, status === "finished" ? "Your climbOS assistant finished" : "Your climbOS assistant couldn’t finish", `You asked: ${o.text}\n\n${answer}\n\nSee it in climbOS: ${site()}/app/assistant`);
}

/** The key for one go: what a connected app gets, for the author, for 15 minutes. Null when the author may no longer act here. */
export const open = internalMutation({
  args: { go: v.id("goes") },
  handler: async (ctx, args) => {
    const g = await ctx.db.get(args.go), o = g && (await ctx.db.get(g.order)), user = o && (await ctx.db.get(o.by)), team = g && (await ctx.db.get(g.team));
    if (!g || !o || g.status !== "working") return null;
    if (!user || user.suspended || !team || team.deletedAt || !(await membership(ctx, user._id, g.team))) { await ctx.db.patch(o._id, { on: false }); await end(ctx, g, "failed", "The person who wrote it is no longer in this team, so it was switched off."); return null; }
    const token = `cos_at_${randomToken()}`, now = Date.now();
    await ctx.db.insert("oauthGrants", { kind: "access", hash: await sha256(token), client: "climbos-assistant", user: user._id, team: g.team, scopes: ["runs:read", "runs:write", "branding:read", "emails:read", "emails:write", "workspace:write", "crm:read", "crm:write"], family: randomToken(16), createdAt: now, expiresAt: now + 15 * MINUTE });
    return token;
  },
});
export const wake = internalAction({
  args: { go: v.id("goes") },
  handler: async (ctx, { go }) => {
    const token = await ctx.runMutation(internal.standing.open, { go });
    if (!token) return;
    // The web server saves after each step, so a lost connection here loses nothing.
    const r = await fetch(`${site()}/api/assistant/work`, { method: "POST", headers: { authorization: `Bearer ${env("WEB_SECRET")}`, "content-type": "application/json" }, body: JSON.stringify({ go, token }) }).catch(() => null);
    if (!r || (r.status >= 400 && r.status < 500)) await ctx.runMutation(internal.standing.lost, { go });
  },
});
export const lost = internalMutation({ args: { go: v.id("goes") }, handler: async (ctx, args) => { const g = await ctx.db.get(args.go); if (g?.status === "working" && g.steps === 0) await end(ctx, g, "failed", "climbOS couldn’t start it. It will try again next time."); } });

async function mine(ctx: MutationCtx, token: string, id: string) {
  const { team } = await caller(ctx, token, null, "workspace:write"), key = ctx.db.normalizeId("goes", id), g = key && (await ctx.db.get(key));
  if (!g || g.team !== team._id) fail("not_found", "That go doesn’t exist.");
  return g;
}
export const load = internalMutation({
  args: { token: v.string(), go: v.string() },
  handler: async (ctx, args) => { const g = await mine(ctx, args.token, args.go), o = (await ctx.db.get(g.order))!; return { team: g.team, status: g.status, messages: g.messages, at: g.at, spent: g.spent, limit: g.limit, steps: g.steps, text: o.text, every: o.every, by: (await ctx.db.get(o.by))?.name ?? "" }; },
});
/** After every step. Answers false when the instruction was deleted meanwhile. */
export const keep = internalMutation({
  args: { token: v.string(), go: v.string(), messages: v.string(), spent: v.number(), steps: v.number(), waits: v.optional(v.string()), end: v.optional(v.object({ ok: v.boolean(), answer: v.string() })) },
  handler: async (ctx, args) => {
    const g = await mine(ctx, args.token, args.go), now = Date.now();
    if (g.status !== "working") return false;
    if (args.messages.length > 800_000) { await end(ctx, g, "failed", "It became too long to finish in one go. Split it into two instructions."); return false; }
    await ctx.db.patch(g._id, { messages: args.messages, spent: Math.round(args.spent), steps: args.steps, until: now + WORK });
    const fresh = (await ctx.db.get(g._id))!;
    if (args.end) { await end(ctx, fresh, args.end.ok ? "finished" : "failed", args.end.answer); return false; }
    if (args.waits) {
      const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.waits!)).unique();
      if (!run || run.team !== g.team || run.deletedAt || OVER.includes(run.status) || run.status === "paused") await resume(ctx, fresh);
      else await ctx.db.patch(g._id, { status: "waiting", waits: args.waits, until: now + DAY });
      return false;
    }
    return true;
  },
});
