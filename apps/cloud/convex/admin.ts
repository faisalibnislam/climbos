// climbOS staff only. Every function checks `staff`, and every change is written down.
// Staff do support work; keys, limits, who pays and large amounts of credit belong to the platform owner (`platformOwner`).
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { ownersTeam } from "./localMcp";
import { isPlatformOwner, membership, note, platformOwner, provedStaff, staff, STAFF_GRANT_MOST } from "./access";
import { budget, some } from "./bodies";
import { forget } from "./signIns";
import { forget as forgetConnections } from "./connections";
import { forgetOrigins } from "./origins";
import { pictureOf } from "./pictures";
import { post } from "./credits";
import { DAY, fail, isEmail, normEmail, randomToken, text } from "./lib";
import { createTeam, inviteMail } from "./teams";
import { CREDIT } from "./money";
import type { Doc, Id } from "./_generated/dataModel";

export const overview = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const owner = isPlatformOwner((await staff(ctx, token)).user.email), since = Date.now() - 30 * DAY;
    const usage = await ctx.db.query("usage").withIndex("by_time", (q) => q.gt("at", since)).order("desc").take(8000);
    const own = usage.filter((u) => !u.customKey);
    const now = budget(4_000_000), line = budget(4_000_000);
    const running = await some(now, ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "running")), 200);
    const queued = await some(line, ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "queued")), 200);
    // What each job and each team cost at Anthropic, on climbOS's own key.
    const claude = own.filter((u) => u.model !== "email"), jobs: Record<string, { cost: number; calls: number }> = {}, teams = new Map<Doc<"teams">["_id"], number>();
    for (const u of claude) { const j = (jobs[u.job ?? "other"] ??= { cost: 0, calls: 0 }); j.cost += u.cost; j.calls++; teams.set(u.team, (teams.get(u.team) ?? 0) + u.cost); }
    const most = [...teams].sort((a, b) => b[1] - a[1]).slice(0, 10);
    const counts = { calls: usage.length, partial: usage.length === 8000, running: running.length, queued: queued.length, /** There are more than these two counts say. */ more: now.more || line.more };
    // What climbOS pays is for the platform owner's eyes.
    if (!owner) return { ...counts, money: null };
    return { ...counts, money: {
      jobs, teams: await Promise.all(most.map(async ([id, cost]) => ({ id, name: (await ctx.db.get(id))?.name ?? "Deleted team", cost }))),
      free: own.filter((u) => u.house).reduce((n, u) => n + u.cost, 0),
      cost: own.reduce((n, u) => n + u.cost, 0), charge: own.reduce((n, u) => n + u.charge, 0),
    } };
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
      users: users.map((u) => ({ id: u._id, email: u.email, name: u.name, picture: pictureOf(u), staff: u.staff, suspended: Boolean(u.suspended), customKeyAllowed: Boolean(u.customKeyAllowed), fixesAllowed: Boolean(u.fixesAllowed), house: Boolean(u.house), createdAt: u.createdAt })),
      teams: await Promise.all([...teams.values()].filter((t) => !t.deletedAt).map(async (t) => ({
        id: t._id, name: t.name, owner: (await ctx.db.get(t.owner))?.email ?? "", balance: t.balance, customKeyAllowed: Boolean(t.customKeyAllowed), fixesAllowed: Boolean(t.fixesAllowed), house: Boolean(t.house), hasKey: Boolean(t.customKey), /** One of the owner's own teams, which have the Mac app. */ mac: await ownersTeam(ctx, t),
      }))),
    };
  },
});

export const allowCustomKey = internalMutation({
  args: { token: v.string(), team: v.optional(v.id("teams")), user: v.optional(v.id("users")), allowed: v.boolean() },
  handler: async (ctx, args) => {
    const me = await platformOwner(ctx, args.token);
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

/** climbOS pays for a team, or for the tests a person starts, instead of their credit. */
export const payFor = internalMutation({
  args: { token: v.string(), team: v.optional(v.id("teams")), user: v.optional(v.id("users")), on: v.boolean() },
  handler: async (ctx, args) => {
    const me = await platformOwner(ctx, args.token), what = `climbOS staff (${me.user.email}) chose that ${args.on ? "climbOS pays" : "credit pays"} for tests`, house = args.on || undefined;
    if (args.team) { await ctx.db.patch(args.team, { house }); await note(ctx, what, { team: args.team }); }
    if (args.user) { await ctx.db.patch(args.user, { house }); await note(ctx, what, { user: args.user }); }
  },
});

/** Gives or takes credit by hand, such as to make up for a problem. */
export const grant = internalMutation({
  args: { token: v.string(), team: v.id("teams"), credits: v.number(), reason: v.string() },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token);
    const amount = Math.round(args.credits) * CREDIT, most = grantMost(me.user.email);
    if (!amount || Math.abs(amount) > most * CREDIT) fail("invalid", `Give or take up to ${most.toLocaleString("en-US")} credits.`);
    await post(ctx, { team: args.team, ref: `grant:${randomToken(12)}`, kind: "grant", amount, note: text(args.reason, "The reason", 200), by: me.user._id });
    await note(ctx, `climbOS staff (${me.user.email}) changed the credit by ${Math.round(args.credits).toLocaleString("en-US")} credits`, { team: args.team });
  },
});

/** The platform owner may give up to 100,000 credits at once; other staff up to STAFF_GRANT_MOST. */
const grantMost = (email: string) => (isPlatformOwner(email) ? 100_000 : STAFF_GRANT_MOST);
/** Staff can't act on the platform owner's own account. */
async function notOwner(ctx: MutationCtx, me: Doc<"users">, id: Id<"users">) {
  const them = await ctx.db.get(id);
  if (them && isPlatformOwner(them.email) && !isPlatformOwner(me.email)) fail("forbidden", "Only the platform owner can change this account.");
}

export const suspend = internalMutation({
  args: { token: v.string(), user: v.id("users"), suspended: v.boolean() },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token);
    if (args.user === me.user._id) fail("invalid", "You can’t suspend yourself.");
    await notOwner(ctx, me.user, args.user);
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
    await notOwner(ctx, me.user, args.user);
    await ctx.db.patch(args.user, { totp: undefined, totpStep: undefined, recovery: [] });
    for (const s of await ctx.db.query("sessions").withIndex("by_user", (q) => q.eq("user", args.user)).take(200)) await ctx.db.delete(s._id);
    await note(ctx, `${me.user.email} reset the authenticator app`, { user: args.user });
  },
});

// Invitations from staff: to a team that exists, or to a new team the person will own.

const INVITE_LIFE = 14 * DAY;
export const invite = internalMutation({
  args: { token: v.string(), email: v.string(), team: v.optional(v.id("teams")), role: v.optional(v.union(v.literal("admin"), v.literal("member"), v.literal("viewer"))), newTeam: v.optional(v.string()), credits: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token), email = normEmail(args.email);
    if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
    if ((args.team ? 1 : 0) + (args.newTeam === undefined ? 0 : 1) !== 1) fail("invalid", "Choose a team, or name a new one.");
    const credits = Math.round(args.credits ?? 0);
    const most = grantMost(me.user.email);
    if (!(credits >= 0 && credits <= most)) fail("invalid", `Give up to ${most.toLocaleString("en-US")} credits.`);
    let team = args.team ? await ctx.db.get(args.team) : null;
    if (args.team && (!team || team.deletedAt)) fail("not_found", "That team doesn’t exist.");
    const existing = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    if (team && existing && (await membership(ctx, existing._id, team._id))) fail("invalid", "That person is in the team already.");
    if (!team) team = (await ctx.db.get(await createTeam(ctx, me.user._id, text(args.newTeam ?? "", "The team’s name", 60))))!;
    const role = args.team ? (args.role ?? "member") : "owner";
    for (const i of (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).take(50)).filter((i) => i.team === team._id)) await ctx.db.delete(i._id);
    for (const r of await ctx.db.query("requests").withIndex("by_email", (q) => q.eq("email", email)).take(20)) await ctx.db.delete(r._id);
    const now = Date.now();
    await ctx.db.insert("invites", { team: team._id, email, role, invitedBy: me.user._id, createdAt: now, expiresAt: now + INVITE_LIFE });
    if (credits) await post(ctx, { team: team._id, ref: `grant:${randomToken(12)}`, kind: "grant", amount: credits * CREDIT, note: `Starting credit for ${email}`, by: me.user._id });
    await note(ctx, `climbOS staff (${me.user.email}) invited ${email} as ${role}${credits ? ` with ${credits.toLocaleString("en-US")} credits` : ""}`, { team: team._id });
    await inviteMail(ctx, email, "climbOS", team.name, role === "owner");
    return team._id;
  },
});
/** Every invitation still open, across all teams. */
export const invites = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const rows = await ctx.db.query("invites").order("desc").take(300), now = Date.now(), out = [];
    for (const i of rows) {
      if (i.expiresAt < now) continue;
      const team = await ctx.db.get(i.team), by = await ctx.db.get(i.invitedBy);
      if (!team || team.deletedAt) continue;
      out.push({ id: i._id, email: i.email, role: i.role, team: team.name, teamId: team._id, by: by?.email ?? "", createdAt: i.createdAt, expiresAt: i.expiresAt });
    }
    return out;
  },
});
export const resendInvite = internalMutation({
  args: { token: v.string(), id: v.id("invites") },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token), i = await ctx.db.get(args.id), team = i && (await ctx.db.get(i.team));
    if (!i || !team || team.deletedAt) fail("not_found", "That invitation has ended.");
    await ctx.db.patch(i._id, { expiresAt: Date.now() + INVITE_LIFE });
    await inviteMail(ctx, i.email, i.role === "owner" ? "climbOS" : ((await ctx.db.get(i.invitedBy))?.name || "climbOS"), team.name, i.role === "owner");
    await note(ctx, `climbOS staff (${me.user.email}) sent the invitation to ${i.email} again`, { team: team._id });
  },
});
export const cancelInvite = internalMutation({
  args: { token: v.string(), id: v.id("invites") },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token), i = await ctx.db.get(args.id);
    if (!i) return;
    await ctx.db.delete(i._id);
    await note(ctx, `climbOS staff (${me.user.email}) cancelled the invitation to ${i.email}`, { team: i.team });
  },
});
/** Every team, for choosing where an invitation goes. */
export const teams = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    return (await ctx.db.query("teams").order("desc").take(300)).filter((t) => !t.deletedAt).map((t) => ({ id: t._id, name: t.name }));
  },
});

/** Deletes any team, as its owner could. Only the platform owner. A daily job erases its data after 30 days. */
export const deleteTeam = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const me = await platformOwner(ctx, args.token), team = await ctx.db.get(args.team);
    if (!team || team.deletedAt) fail("not_found", "That team doesn’t exist.");
    await ctx.db.patch(team._id, { deletedAt: Date.now(), domain: undefined, customKey: undefined });
    await forget(ctx, team._id);
    await forgetConnections(ctx, team._id);
    await forgetOrigins(ctx, { team: team._id });
    await note(ctx, `The platform owner (${me.user.email}) deleted the team`, { team: team._id });
  },
});
