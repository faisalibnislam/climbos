// climbOS staff only. Every function checks `staff`, and every change is written down.
// Staff do support work; keys, limits, who pays and large amounts of credit belong to the platform owner (`platformOwner`).
import { button, letter, p, small } from "./letters";
import { send } from "./mail";
import { v } from "convex/values";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ownersTeam } from "./localMcp";
import { isPlatformOwner, membership, note, onlyOwner, platformOwner, provedStaff, staff, STAFF_GRANT_MOST } from "./access";
import { budget, some } from "./bodies";
import { forgetSender } from "./senders";
import { forget } from "./signIns";
import { forget as forgetConnections } from "./connections";
import { forgetOrigins } from "./origins";
import { pictureOf } from "./pictures";
import { post, selling } from "./credits";
import { DAY, fail, isEmail, normEmail, randomToken, text } from "./lib";
import { createTeam, inviteMail } from "./teams";
import { CREDIT } from "./money";
import type { Doc, Id } from "./_generated/dataModel";
import { between, dayOf, spans, spentBy } from "./days";
import { calledAll } from "./named";

/** What is running, and what Claude cost in the last 30 days: by job, and the teams that cost most this month. */
export const overview = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const owner = isPlatformOwner((await staff(ctx, token)).user.email), now = budget(4_000_000), line = budget(4_000_000);
    const running = await some(now, ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "running")), 200);
    const queued = await some(line, ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", "cloud").eq("status", "queued")), 200);
    const counts = { running: running.length, queued: queued.length, /** There are more than these two counts say. */ more: now.more || line.more };
    // What climbOS pays is for the platform owner's eyes.
    if (!owner) return { ...counts, money: null };
    const sum = await between(ctx, ...spans(30).now), most = await ctx.db.query("spends").withIndex("by_cost", (q) => q.eq("period", dayOf(Date.now()).slice(0, 7))).order("desc").take(10);
    return { ...counts, money: { jobs: sum.jobs, teams: await Promise.all(most.map(async (m) => ({ id: m.team, name: (await ctx.db.get(m.team))?.name ?? "Deleted team", cost: m.cost }))), free: sum.free, cost: sum.cost, server: sum.server, tests: sum.tests, charge: sum.used } };
  },
});

/** Polar's fee on what came in, in cents: 5% and 50 cents an order. */
const fees = (d: { paid: number; orders: number }) => Math.round(d.paid * 0.05) + 50 * d.orders;
const moneyOf = (d: Awaited<ReturnType<typeof between>>) => ({ paid: d.paid, refunded: d.refunded, fees: fees(d), cost: d.cost, server: d.server, free: d.free, /** In micro-dollars, like the costs. */ profit: Math.round((d.paid - d.refunded - fees(d)) * 10_000 - d.cost - d.server) });
/** The last days beside the same number before them. Money is for the platform owner. */
export const totals = internalQuery({
  args: { token: v.string(), days: v.number() },
  handler: async (ctx, args) => {
    const owner = isPlatformOwner((await staff(ctx, args.token)).user.email), n = Math.max(1, Math.min(180, Math.round(args.days))), span = spans(n), [now, before] = [await between(ctx, ...span.now), await between(ctx, ...span.before)];
    const counted = (d: typeof now) => ({ people: d.people, teams: d.teams, tests: d.tests, sold: d.sold, used: d.used });
    return { days: n, now: counted(now), before: counted(before), money: owner ? { now: moneyOf(now), before: moneyOf(before) } : null };
  },
});

/** Each of the last days by itself, oldest first, for the charts. A day without anything is there too. */
export const daily = internalQuery({
  args: { token: v.string(), days: v.number() },
  handler: async (ctx, args) => {
    const owner = isPlatformOwner((await staff(ctx, args.token)).user.email), n = Math.max(1, Math.min(90, Math.round(args.days))), today = Date.now(), all: { day: string; tests: number; people: number; money: { paid: number; cost: number; server: number } | null }[] = [];
    const rows = await ctx.db.query("days").withIndex("by_day", (q) => q.gte("day", dayOf(today - (n - 1) * DAY))).take(n * 9 + 9);
    for (let i = n - 1; i >= 0; i--) {
      const day = dayOf(today - i * DAY), its = rows.filter((r) => r.day === day), sum = (k: "tests" | "people" | "paid" | "cost" | "server") => its.reduce((x, r) => x + r[k], 0);
      all.push({ day, tests: sum("tests"), people: sum("people"), money: owner ? { paid: sum("paid"), cost: sum("cost"), server: sum("server") } : null });
    }
    return all;
  },
});

/** Whether each part climbOS stands on works, as far as can be told without asking it. Nothing here costs anything or leaves climbOS. */
export const health = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await staff(ctx, token);
    const s = await ctx.db.query("settings").first(), google = await ctx.db.query("outages").first(), runner = lastSeen((await ctx.db.query("limits").withIndex("by_key", (q) => q.eq("key", "runners")).unique())?.page);
    const mail = await ctx.db.query("outbox").take(50), broken = await ctx.db.query("alerts").withIndex("by_open", (q) => q.eq("done", undefined)).order("desc").take(50);
    const last = await ctx.db.query("days").withIndex("by_day", (q) => q.gte("day", dayOf(Date.now() - DAY))).take(20);
    return {
      claude: { key: Boolean(s?.key), /** Requests answered yesterday and today. */ calls: last.reduce((n, d) => n + d.calls, 0) }, google: { key: Boolean(s?.listen?.key), restsUntil: google?.until ?? null },
      /** When a server that plays tests was last heard of. It sleeps while there is nothing to do. */ runner: runner || null, mail: { set: Boolean(process.env.RESEND_API_KEY) && process.env.MAIL !== "off", waiting: mail.length, stuck: mail.filter((m) => m.tries > 2).length },
      payments: selling(), signUp: Boolean(s?.openSignUp), breaking: broken.filter((b) => b.kind === "tests").length,
    };
  },
});
const lastSeen = (page: string | undefined) => { try { return Math.max(0, ...Object.values(JSON.parse(page ?? "{}") as Record<string, number>)); } catch { return 0; } };

const STATES = { going: ["running", "queued", "paused"], broken: ["failed", "interrupted"] } as const;
/** Tests of every team, newest first: those going on, those that broke, or all. What each cost is for the platform owner. */
export const tests = internalQuery({
  args: { token: v.string(), which: v.union(v.literal("all"), v.literal("going"), v.literal("broken")), before: v.union(v.number(), v.null()) },
  handler: async (ctx, args) => {
    const owner = isPlatformOwner((await staff(ctx, args.token)).user.email), room = budget(4_000_000), MOST = 30, until = args.before ?? Number.MAX_SAFE_INTEGER;
    const found = args.which === "all" ? await some(room, ctx.db.query("runs").withIndex("by_creation_time", (q) => q.lt("_creationTime", until)).order("desc"), MOST)
      : (await Promise.all((["cloud", "mac"] as const).flatMap((place) => STATES[args.which as "going" | "broken"].map((status) => some(room, ctx.db.query("runs").withIndex("by_status", (q) => q.eq("place", place).eq("status", status)).order("desc"), 100))))).flat().filter((r) => r._creationTime < until).sort((a, b) => b._creationTime - a._creationTime).slice(0, MOST);
    const teams = new Map<Id<"teams">, string>(); for (const id of new Set(found.map((r) => r.team))) teams.set(id, (await ctx.db.get(id))?.name ?? "Deleted team");
    return {
      rows: found.filter((r) => !r.deletedAt).map((r) => ({ id: r._id, team: r.team, teamName: teams.get(r.team)!, host: r.host, subject: r.subject ?? null, title: r.name ?? r.title ?? null, status: r.status, stage: r.stage ?? null, pause: r.pause ?? null, place: r.place, source: r.source, chat: r.chat ?? null, kind: r.kind ?? "full", visitors: r.visitors, done: r.done, attempts: r.attempts, at: r.date, ended: r.updatedAt, cost: owner ? r.cost ?? null : null })),
      next: found.length === MOST ? found.at(-1)!._creationTime : null,
    };
  },
});

/** What was changed, by whom, newest first, 50 at a time. */
export const activity = internalQuery({
  args: { token: v.string(), who: v.union(v.literal("all"), v.literal("staff")), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const page = await ctx.db.query("audit").withIndex("by_time").order("desc").paginate({ cursor: args.cursor, numItems: PAGE });
    const rows = await Promise.all(page.page.filter((a) => args.who === "all" || /^(climbOS staff|The platform owner) \(/.test(a.what)).map(async (a) => ({ id: a._id, what: a.what, at: a.at, team: a.team ? { id: a.team, name: (await ctx.db.get(a.team))?.name ?? "Deleted team" } : null, person: a.user ? (await ctx.db.get(a.user))?.email ?? "Deleted person" : null })));
    return { rows, next: page.isDone ? null : page.continueCursor };
  },
});

const userRow = (u: Doc<"users">) => ({ id: u._id, email: u.email, name: u.name, picture: pictureOf(u), staff: u.staff, suspended: Boolean(u.suspended), customKeyAllowed: Boolean(u.customKeyAllowed), fixesAllowed: Boolean(u.fixesAllowed), house: Boolean(u.house), twoFactor: Boolean(u.totp), createdAt: u.createdAt });
const teamRow = async (ctx: QueryCtx, t: Doc<"teams">) => ({
  id: t._id, name: t.name, owner: (await ctx.db.get(t.owner))?.email ?? "", balance: t.balance, customKeyAllowed: Boolean(t.customKeyAllowed), fixesAllowed: Boolean(t.fixesAllowed), house: Boolean(t.house), hasKey: Boolean(t.customKey), createdAt: t.createdAt, /** One of the owner's own teams, which have the Mac app. */ mac: await ownersTeam(ctx, t),
});
const PAGE = 50;
type Listed = { people: ReturnType<typeof userRow>[]; teams: Awaited<ReturnType<typeof teamRow>>[] };
/** Everyone, or every team, newest first, 50 at a time. `next` is where the following page starts, or null after the last. */
export const page = internalQuery({
  args: { token: v.string(), what: v.union(v.literal("people"), v.literal("teams")), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const at = { cursor: args.cursor, numItems: PAGE }, people = args.what === "people" ? await ctx.db.query("users").order("desc").paginate(at) : null, teams = people ? null : await ctx.db.query("teams").order("desc").paginate(at), found = (people ?? teams)!;
    const rows: Listed["people"] | Listed["teams"] = people ? people.page.map(userRow) : await Promise.all(teams!.page.filter((t) => !t.deletedAt).map((t) => teamRow(ctx, t)));
    return { rows, next: found.isDone ? null : found.continueCursor };
  },
});

/** Finds people by email or name, and teams by name, by who owns them or by a website they tested. */
export const search = internalQuery({
  args: { token: v.string(), text: v.string() },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const q = args.text.trim().slice(0, 200);
    if (!q) return { users: [], teams: [] };
    const email = normEmail(q), site = /^[^\s@]+\.[^\s@]{2,}$/.test(q) ? q.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#:]/)[0]! : null;
    const users = new Map((await ctx.db.query("users").withIndex("by_email", (x) => x.gte("email", email).lt("email", `${email}\uffff`)).take(20)).map((u) => [u._id, u]));
    if (!q.includes("@") && !site) for (const u of await ctx.db.query("users").withSearchIndex("by_name", (x) => x.search("name", q)).take(20)) users.set(u._id, u);
    const teams = new Map((site ? [] : await ctx.db.query("teams").withSearchIndex("by_name", (x) => x.search("name", q)).take(20)).map((t) => [t._id, t]));
    for (const id of users.keys()) for (const t of await ctx.db.query("teams").withIndex("by_owner", (x) => x.eq("owner", id)).take(10)) teams.set(t._id, t);
    if (site) for (const r of await some(budget(4_000_000), ctx.db.query("runs").withIndex("by_host", (x) => x.eq("host", site)).order("desc"), 200)) if (!teams.has(r.team) && teams.size < 20) { const t = await ctx.db.get(r.team); if (t) teams.set(t._id, t); }
    return { users: [...users.values()].map(userRow), teams: await Promise.all([...teams.values()].filter((t) => !t.deletedAt).map((t) => teamRow(ctx, t))) };
  },
});

/** One team: its people, credits, purchases and latest tests. Reports need an invitation, so only what a test was about is here. */
export const team = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const owner = isPlatformOwner((await staff(ctx, args.token)).user.email), t = await ctx.db.get(args.team);
    if (!t || t.deletedAt) fail("not_found", "That team doesn’t exist.");
    const members = await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", t._id)).take(101), people = [];
    for (const m of members.slice(0, 100)) { const u = await ctx.db.get(m.user); if (u) people.push({ ...userRow(u), role: m.role }); }
    const orders = await ctx.db.query("orders").withIndex("by_team", (q) => q.eq("team", t._id)).order("desc").take(30), entries = await ctx.db.query("ledger").withIndex("by_team", (q) => q.eq("team", t._id)).order("desc").take(30);
    const runs = await some(budget(4_000_000), ctx.db.query("runs").withIndex("by_team_date", (q) => q.eq("team", t._id).eq("deletedAt", undefined)).order("desc"), 30), names = await calledAll(ctx, t._id, runs.map((r) => r.host)), spent = await spentBy(ctx, t._id, dayOf(Date.now()).slice(0, 7));
    return {
      ...(await teamRow(ctx, t)), held: t.held, month: { used: spent?.used ?? 0, cost: owner ? (spent?.cost ?? 0) : null },
      topUp: t.topUp ? { on: t.topUp.on, pack: t.topUp.pack, problem: t.topUp.problem ?? null } : null,
      people, morePeople: members.length > 100,
      orders: orders.map((o) => ({ id: o._id, at: o.at, price: o.price ?? null, paid: o.paid, refunded: o.refunded, credit: o.credit, auto: Boolean(o.auto) })),
      entries: entries.map((e) => ({ id: e._id, at: e.at, kind: e.kind, amount: e.amount, note: e.note })),
      tests: runs.map((r) => ({ id: r._id, at: r.date, about: names(r.host), type: r.subject ?? "website", status: r.status, visitors: r.visitors, used: r.charged })),
    };
  },
});

/** What waits for a person, newest first. */
export const needs = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    await staff(ctx, args.token);
    const rows = await ctx.db.query("alerts").withIndex("by_open", (q) => q.eq("done", undefined)).order("desc").take(50), out = [];
    for (const a of rows) { const t = a.team ? await ctx.db.get(a.team) : null; if (!a.team || (t && !t.deletedAt)) out.push({ id: a._id, kind: a.kind, text: a.text, at: a.at, team: t ? { id: t._id, name: t.name } : null }); }
    return out;
  },
});
export const dealtWith = internalMutation({
  args: { token: v.string(), id: v.id("alerts") },
  handler: async (ctx, args) => {
    const me = await staff(ctx, args.token), a = await ctx.db.get(args.id);
    if (a && !a.done) await ctx.db.patch(a._id, { done: Date.now(), by: me.user._id });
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
    const them = await ctx.db.get(args.user);
    if (them) await send(ctx, them.email, "Your climbOS authenticator was reset", `climbOS staff reset the authenticator app of your account. You were signed out everywhere, and signing in no longer takes a code. You can turn two-factor authentication on again in Settings.\n\nIf you didn’t ask for this, change your password now and reply to this email.`, { html: letter({ title: "Your authenticator was reset", art: "key", peek: "You were signed out everywhere.",
      body: p("climbOS staff reset the authenticator app of your account. You were signed out everywhere, and signing in no longer takes a code.") + p("If you didn’t ask for this, change your password now and reply to this email.") + button("Open your sign-in settings", `${site()}/app/settings/account`) + small("You can turn two-factor authentication on again there.") }) });
  },
});

// Invitations from staff: to a team that exists, or to a new team the person will own.

const INVITE_LIFE = 14 * DAY, site = () => process.env.SITE_URL ?? "https://climbos.app";
export const invite = internalMutation({
  args: { token: v.string(), email: v.string(), team: v.optional(v.id("teams")), role: v.optional(v.union(v.literal("admin"), v.literal("member"), v.literal("viewer"))), newTeam: v.optional(v.string()), credits: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token), email = normEmail(args.email);
    if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
    if ((args.team ? 1 : 0) + (args.newTeam === undefined ? 0 : 1) !== 1) fail("invalid", "Choose a team, or name a new one.");
    // Staff see a team's reports only as a member of it, so letting someone in is the team's own to do, or the platform owner's.
    if (args.team && !isPlatformOwner(me.user.email)) fail("forbidden", "Only the platform owner can add people to a team. Ask the team’s owner to invite them.");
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
    const owner = args.team && (await ctx.db.get(team.owner));
    if (owner && owner.email !== email) await send(ctx, owner.email, `climbOS invited someone to ${team.name}`, `climbOS invited ${email} to your team ${team.name} as ${role === "admin" ? "an Admin" : role === "member" ? "a Member" : "a Viewer"}.\n\nIf you didn’t ask for this, reply to this email. You can cancel the invitation under Settings, Team: ${site()}/app/settings/team`, { html: letter({ title: "Someone was invited to your team", art: "people", peek: `${email} was invited to ${team.name}.`,
      body: p(`climbOS invited ${email} to your team ${team.name} as ${role === "admin" ? "an Admin" : role === "member" ? "a Member" : "a Viewer"}.`) + button("See your team", `${site()}/app/settings/team`) + small("You can cancel the invitation there. If you didn’t ask for this, reply to this email.") }) });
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
    await forgetSender(ctx, team);
    await forget(ctx, team._id);
    await forgetConnections(ctx, team._id);
    await forgetOrigins(ctx, { team: team._id });
    await note(ctx, `The platform owner (${me.user.email}) deleted the team`, { team: team._id });
  },
});

/** How the critics do over all teams: how many changes each asked for, how they were settled, and the thumbs. Numbers alone, for the platform owner. */
export const critics = internalQuery({
  args: { token: v.string() },
  returns: v.array(v.object({ critic: v.string(), given: v.number(), done: v.number(), later: v.number(), no: v.number(), up: v.number(), down: v.number() })),
  handler: async (ctx, args) => { await onlyOwner(ctx, args.token); return (await ctx.db.query("criticCounts").take(50)).map(({ _id: _, _creationTime: __, ...row }) => row); },
});
