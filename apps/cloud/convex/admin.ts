// climbOS staff only. Every function checks `staff`, and every change is written down.
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { note, provedStaff, staff } from "./access";
import { post } from "./credits";
import { DAY, fail, normEmail, randomToken, text } from "./lib";
import { DOLLAR } from "./money";

export const overview = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await staff(ctx, token);
    const since = Date.now() - 30 * DAY;
    const usage = await ctx.db.query("usage").withIndex("by_time", (q) => q.gt("at", since)).order("desc").take(8000);
    const own = usage.filter((u) => !u.customKey);
    const running = await ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "running")).take(200);
    const queued = await ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "queued")).take(200);
    return {
      calls: usage.length, partial: usage.length === 8000, cost: own.reduce((n, u) => n + u.cost, 0), charge: own.reduce((n, u) => n + u.charge, 0),
      running: running.length, queued: queued.length,
    };
  },
});

/** Finds people by email and teams by name. */
export const search = internalQuery({
  args: { token: v.string(), text: v.string() },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const q = args.text.trim();
    const email = normEmail(q);
    const users = q ? await ctx.db.query("users").withIndex("by_email", (x) => x.gte("email", email).lt("email", `${email}\uffff`)).take(20) : await ctx.db.query("users").order("desc").take(20);
    const named = q ? await ctx.db.query("teams").withSearchIndex("by_name", (x) => x.search("name", q)).take(20) : [];
    const teams = new Map(named.map((t) => [t._id, t]));
    for (const u of users) for (const t of await ctx.db.query("teams").withIndex("by_owner", (x) => x.eq("owner", u._id)).take(10)) teams.set(t._id, t);
    return {
      users: users.map((u) => ({ id: u._id, email: u.email, name: u.name, staff: u.staff, suspended: Boolean(u.suspended), customKeyAllowed: Boolean(u.customKeyAllowed), fixesAllowed: Boolean(u.fixesAllowed), createdAt: u.createdAt })),
      teams: await Promise.all([...teams.values()].filter((t) => !t.deletedAt).map(async (t) => ({
        id: t._id, name: t.name, owner: (await ctx.db.get(t.owner))?.email ?? "", balance: t.balance, customKeyAllowed: Boolean(t.customKeyAllowed), fixesAllowed: Boolean(t.fixesAllowed), hasKey: Boolean(t.customKey),
      }))),
    };
  },
});

export const allowCustomKey = internalMutation({
  args: { token: v.string(), team: v.optional(v.id("teams")), user: v.optional(v.id("users")), allowed: v.boolean() },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token);
    const what = `climbOS staff (${me.user.email}) turned their own API key and models ${args.allowed ? "on" : "off"}`;
    if (args.team) { await ctx.db.patch(args.team, { customKeyAllowed: args.allowed }); await note(ctx, what, { team: args.team }); }
    if (args.user) { await ctx.db.patch(args.user, { customKeyAllowed: args.allowed }); await note(ctx, what, { user: args.user }); }
  },
});
export const allowFixes = internalMutation({
  args: { token: v.string(), team: v.optional(v.id("teams")), user: v.optional(v.id("users")), allowed: v.boolean() },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token);
    const what = `climbOS staff (${me.user.email}) turned “Send the fix” ${args.allowed ? "on" : "off"}`;
    if (args.team) { await ctx.db.patch(args.team, { fixesAllowed: args.allowed }); await note(ctx, what, { team: args.team }); }
    if (args.user) { await ctx.db.patch(args.user, { fixesAllowed: args.allowed }); await note(ctx, what, { user: args.user }); }
  },
});

/** Gives or takes credit by hand, such as to make up for a problem. */
export const grant = internalMutation({
  args: { token: v.string(), team: v.id("teams"), dollars: v.number(), reason: v.string() },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token);
    const amount = Math.round(args.dollars * DOLLAR);
    if (!amount || Math.abs(amount) > 1000 * DOLLAR) fail("invalid", "Use an amount up to $1,000.");
    await post(ctx, { team: args.team, ref: `grant:${randomToken(12)}`, kind: "grant", amount, note: text(args.reason, "The reason", 200), by: me.user._id });
    await note(ctx, `climbOS staff (${me.user.email}) changed the credit by $${args.dollars}`, { team: args.team });
  },
});

export const suspend = internalMutation({
  args: { token: v.string(), user: v.id("users"), suspended: v.boolean() },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token);
    if (args.user === me.user._id) fail("invalid", "You can’t suspend yourself.");
    await ctx.db.patch(args.user, { suspended: args.suspended });
    if (args.suspended) for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", args.user)).take(200)) await ctx.db.delete(s._id);
    await note(ctx, `${me.user.email} ${args.suspended ? "suspended" : "restored"} the account`, { user: args.user });
  },
});

/** For someone who lost both their authenticator and their recovery codes, after staff have checked who they are. */
export const resetSecond = internalMutation({
  args: { token: v.string(), user: v.id("users") },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token);
    await ctx.db.patch(args.user, { totp: undefined, totpStep: undefined, recovery: [] });
    for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", args.user)).take(200)) await ctx.db.delete(s._id);
    await note(ctx, `${me.user.email} reset the authenticator app`, { user: args.user });
  },
});
