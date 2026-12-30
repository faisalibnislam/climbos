import { cut } from "./cut";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, limit, member, membership, note, person, proved, roleIn, staff, type Role } from "./access";
import { pictureOf } from "./pictures";
import { cancelWaiting } from "./runs";
import { DAY, fail, HOUR, isEmail, normEmail, seal, text } from "./lib";
import { button, letter, p, small } from "./letters";
import { send } from "./mail";
import { modelsOf, signUpOpen } from "./models";
import { DOLLAR } from "./money";
import { forgetSender } from "./senders";
import { forget } from "./signIns";
import { forget as forgetConnections } from "./connections";
import { forgetOrigins } from "./origins";
import { forgetBell } from "./comments";
import { clear, eraseBody, room } from "./bodies";
import { erasePanels, forgetMemories } from "./panels";
import { endIfEmpty, keepStudyTalk } from "./studyEnd";
import { doorsOf } from "./doors";
import { eraseCopies } from "./copies";
import { eraseTeam as eraseReviews } from "./reviews";
import { eraseWorks } from "./works";
import { endAccessBy } from "./appAccess";
import { forgetLinks } from "./listen";
import { brandingOf, filesOf, withDrawn } from "./looks";
import { drawn } from "./schema";
import { eraseSome } from "./askFiles";
import { eraseAsset } from "./workFiles";
import { tally } from "./days";

const grantable = v.union(v.literal("admin"), v.literal("member"), v.literal("viewer"));
/** Admins set roles below admin; only the owner makes or changes admins. */
function mayGrant(mine: Role, theirs: Role | null, next: Role) {
  if (theirs === "owner") fail("forbidden", "Hand the team over to change the owner.");
  if (mine !== "owner" && (next === "admin" || theirs === "admin")) fail("forbidden", "Only the owner can make or change admins.");
}
const SITE = () => process.env.SITE_URL ?? "https://climbos.app";

export async function createTeam(ctx: MutationCtx, owner: Id<"users">, name: string) {
  const now = Date.now();
  const team = await ctx.db.insert("teams", {
    name: text(name, "The team’s name", 60), owner, balance: 0, held: 0, createdAt: now, updatedAt: now,
    defaults: { spendLimit: 20 * DOLLAR, visitorCount: 10, parallel: 3 },
  });
  await ctx.db.insert("members", { team, user: owner, role: "owner", joinedAt: now });
  await tally(ctx, { teams: 1 });
  return team;
}

/** Automatic top-up charges the card of the owner who turned it on, so it ends when the team changes hands. An order on its way is kept, or its payment would be lost. */
const endTopUp = (team: Doc<"teams">) => (team.topUp?.on ? { topUp: { ...team.topUp, on: false, problem: undefined, payUrl: undefined } } : {});
/** A team staff made for someone becomes theirs when they join it, and the staff member who made it leaves. */
export async function giveTeam(ctx: MutationCtx, teamId: Id<"teams">, user: Id<"users">) {
  const team = await ctx.db.get(teamId);
  if (!team || team.owner === user) return;
  await ctx.db.patch(team._id, { owner: user, ...endTopUp(team) });
  const old = await membership(ctx, team.owner, team._id);
  if (old) await ctx.db.delete(old._id);
  await forgetConnections(ctx, team._id, team.owner);
  await note(ctx, "Took over the team made for them", { team: team._id, user });
}

/** The invitation email. Names come from people, so links and line breaks stay out of it. */
export async function inviteMail(ctx: MutationCtx, email: string, from: string, teamName: string, owns: boolean) {
  const plain = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/(https?:\/\/|www\.)\S*/gi, "").replace(/\./g, " ");
  const what = owns ? `${plain(from)} made the team “${plain(teamName)}” for you on climbOS. You’ll be its owner.` : `${plain(from)} invited you to join the team “${plain(teamName)}” on climbOS.`;
  await send(ctx, email, owns ? "Your climbOS team is ready" : "You’re invited to a climbOS team", `${what}\n\nOpen ${SITE()}/sign-in and continue with Google, or choose “Set your password” if you’re new, using this email address.\n\nThe invitation ends in 14 days.`, { html: letter({ title: owns ? "Your team is ready" : "You’re invited", art: "people", peek: what, body: p(what) + button(owns ? "Open your team" : "Join the team", `${SITE()}/sign-in`) + small("Continue with Google, or choose “Set your password” if you’re new, using this email address. The invitation ends in 14 days.") }) });
}

/** Off until climbOS staff turn it on for the team or for its owner. */
export async function fixesAllowed(ctx: QueryCtx | MutationCtx, team: Doc<"teams">) {
  return Boolean(team.fixesAllowed || (await ctx.db.get(team.owner))?.fixesAllowed);
}
/** Whether climbOS staff let this team use its own Anthropic key, for the team itself or through its owner. */
export async function customKeyAllowed(ctx: QueryCtx | MutationCtx, team: Doc<"teams">) {
  return Boolean(team.customKeyAllowed || (await ctx.db.get(team.owner))?.customKeyAllowed);
}

/** Who pays for what this person does in the team: its own Anthropic key, climbOS, or its credit. Staff choose climbOS for a team or a person. */
export async function payer(ctx: QueryCtx | MutationCtx, team: Doc<"teams">, user: Id<"users"> | undefined, /** Its own key is Claude's, so it pays for nobody else. */ claude = true): Promise<"key" | "climbos" | "credit"> {
  if (claude && team.customKey && (await customKeyAllowed(ctx, team))) return "key";
  return team.house || (user && (await ctx.db.get(user))?.house) ? "climbos" : "credit";
}

/** While climbOS is invite only, staff make the teams. While sign-up is open, anyone may. */
export const create = internalMutation({
  args: { token: v.string(), name: v.string() },
  handler: async (ctx, { token, name }) => {
    const { user } = (await signUpOpen(ctx)) ? await person(ctx, token) : await staff(ctx, token), most = user.staff ? 10 : 3;
    await limit(ctx, `team:${user._id}`, most, DAY, `You’ve made ${most} teams today. Try again tomorrow.`);
    const id = await createTeam(ctx, user._id, name);
    await ctx.db.patch(user._id, { lastTeam: id });
    return id;
  },
});

export const get = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team, role, user } = await member(ctx, args.token, args.team, "viewer");
    const people = [];
    for (const m of await ctx.db.query("members").withIndex("by_team", (q) => q.eq("team", team._id)).take(500)) {
      const u = await ctx.db.get(m.user);
      if (u) people.push({ id: u._id, name: u.name, email: u.email, role: m.role, you: u._id === user._id, picture: pictureOf(u) });
    }
    const invites = !atLeast(role, "admin") ? [] : (await ctx.db.query("invites").withIndex("by_team", (q) => q.eq("team", team._id)).take(200))
      .filter((i) => i.expiresAt > Date.now()).map((i) => ({ id: i._id, email: i.email, role: i.role, expiresAt: i.expiresAt }));
    const allowed = await customKeyAllowed(ctx, team), b = team.branding;
    return {
      id: team._id, name: team.name, role, balance: team.balance, held: team.held, defaults: team.defaults, people, invites,
      ...(await modelsOf(ctx, team)), pays: await payer(ctx, team, user._id),
      customKey: { allowed, tail: allowed ? (team.customKey?.tail ?? null) : null },
      branding: b ? { on: b.on, company: b.company, color: b.color, website: b.website, footer: b.footer, logo: b.logo ? await ctx.storage.getUrl(b.logo) : null } : null, // the rest is in looks.get
      picture: team.picture ? await ctx.storage.getUrl(team.picture) : null,
      domain: team.domain ?? null, /** Whether it may use the API and the MCP server. */ doors: await doorsOf(ctx, team),
      fixes: (await fixesAllowed(ctx, team)) ? (await ctx.db.query("trackers").withIndex("by_team", (q) => q.eq("team", team._id)).take(20)).map((t) => ({ id: t._id, kind: t.kind, label: t.label })) : null,
    };
  },
});

export const rename = internalMutation({
  args: { token: v.string(), team: v.id("teams"), name: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    await ctx.db.patch(team._id, { name: text(args.name, "The team’s name", 60), updatedAt: Date.now() });
  },
});

export const setDefaults = internalMutation({
  args: {
    token: v.string(), team: v.id("teams"),
    defaults: v.object({ spendLimit: v.number(), visitorCount: v.number(), parallel: v.number() }),
  },
  handler: async (ctx, { token, team: id, defaults: d }) => {
    const { team } = await member(ctx, token, id, "admin");
    const whole = (n: number, low: number, high: number) => Math.min(high, Math.max(low, Math.round(n)));
    await ctx.db.patch(team._id, {
      updatedAt: Date.now(),
      defaults: { ...d, spendLimit: whole(d.spendLimit, DOLLAR, 500 * DOLLAR), visitorCount: whole(d.visitorCount, 1, 50), parallel: whole(d.parallel, 1, 6) },
    });
  },
});

// People

export const invite = internalMutation({
  args: { token: v.string(), team: v.id("teams"), email: v.string(), role: grantable },
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team, "admin");
    mayGrant(role, null, args.role);
    const email = normEmail(args.email);
    if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
    await limit(ctx, `invite:${team._id}`, 50, DAY, "This team has sent 50 invitations today. Try again tomorrow.");
    await limit(ctx, `invite-to:${email}`, 5, HOUR);
    // Anyone may have an account while sign-up is open, so someone nobody has given or sold credit can't send mail to many strangers.
    const known = user.staff || team.house || !(await signUpOpen(ctx)) || Boolean(await ctx.db.query("ledger").withIndex("by_team", (q) => q.eq("team", team._id)).first()), most = known ? 100 : 10;
    await limit(ctx, `invite-by:${user._id}`, most, DAY, `You’ve sent ${most} invitations today. Try again tomorrow.`);
    const existing = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", email)).unique();
    if (existing && (await membership(ctx, existing._id, team._id))) fail("invalid", "That person is in the team already.");
    const old = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", email)).take(50)).filter((i) => i.team === team._id);
    for (const i of old) await ctx.db.delete(i._id);
    const now = Date.now();
    await ctx.db.insert("invites", { team: team._id, email, role: args.role, invitedBy: user._id, createdAt: now, expiresAt: now + 14 * DAY });
    await note(ctx, `Invited ${email} as ${args.role}`, { team: team._id, user: user._id });
    await inviteMail(ctx, email, user.name, team.name, false);
  },
});
export const cancelInvite = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("invites") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    const i = await ctx.db.get(args.id);
    if (i?.team === team._id) await ctx.db.delete(i._id);
  },
});
export const answerInvite = internalMutation({
  args: { token: v.string(), id: v.id("invites"), accept: v.boolean() },
  handler: async (ctx, args) => {
    const { user } = await person(ctx, args.token);
    const i = await ctx.db.get(args.id);
    if (!i || i.email !== user.email || i.expiresAt < Date.now()) fail("not_found", "That invitation has ended.");
    await ctx.db.delete(i._id);
    if (!args.accept) return null;
    const team = await ctx.db.get(i.team);
    if (!team || team.deletedAt) fail("not_found", "That team was deleted.");
    if (!(await membership(ctx, user._id, i.team))) await ctx.db.insert("members", { team: i.team, user: user._id, role: i.role, joinedAt: Date.now() });
    if (i.role === "owner") await giveTeam(ctx, team._id, user._id);
    await ctx.db.patch(user._id, { lastTeam: i.team });
    await note(ctx, "Joined the team", { team: i.team, user: user._id });
    return i.team;
  },
});

/** Why the waiting test of someone's competitor watch ends when they leave. */
export const MAKER_LEFT = "The person who set up the watch left the team";
/** What someone could only make as an admin ends with that: keys that work without them, apps they let hand in audit requests, and invitations nobody has answered. The team's history says which. */
async function endAdminWork(ctx: MutationCtx, team: Id<"teams">, user: Id<"users">) {
  await endAccessBy(ctx, team, user);
  for (const k of await ctx.db.query("apiKeys").withIndex("by_team", (q) => q.eq("team", team)).take(200)) if (k.by === user) { await ctx.db.delete(k._id); await note(ctx, `The API key “${k.name}” ended with its maker’s access`, { team }); }
  for (const i of await ctx.db.query("invites").withIndex("by_team", (q) => q.eq("team", team)).take(500)) if (i.invitedBy === user) await ctx.db.delete(i._id);
}
export async function drop(ctx: MutationCtx, team: Id<"teams">, user: Id<"users">) {
  await endAdminWork(ctx, team, user);
  const m = await membership(ctx, user, team);
  if (m) await ctx.db.delete(m._id);
  await cancelWaiting(ctx, team, { by: user }, MAKER_LEFT);
  await forget(ctx, team, user);
  await forgetConnections(ctx, team, user);
  await forgetBell(ctx, team, user);
  for (const k of await ctx.db.query("savedSearches").withIndex("by_user", (q) => q.eq("user", user).eq("team", team)).take(100)) await ctx.db.delete(k._id);
  // Apps the person connected to this team stop working too.
  // Used ones open nothing and go by themselves, so they never stand in front of one that works.
  for await (const g of ctx.db.query("oauthGrants").withIndex("by_user", (q) => q.eq("user", user))) if (g.team === team && !g.used) await ctx.db.delete(g._id);
}

export const setRole = internalMutation({
  args: { token: v.string(), team: v.id("teams"), user: v.id("users"), role: grantable },
  handler: async (ctx, args) => {
    const { team, user, role } = await member(ctx, args.token, args.team, "admin");
    const m = await membership(ctx, args.user, team._id);
    if (!m) fail("not_found", "That person isn’t in the team.");
    mayGrant(role, m.role, args.role);
    await ctx.db.patch(m._id, { role: args.role });
    if (!atLeast(args.role, "admin")) await endAdminWork(ctx, team._id, args.user);
    // A Viewer sees no connected account, so theirs end. A Member keeps what they connected.
    if (args.role === "viewer") await forgetConnections(ctx, team._id, args.user);
    await note(ctx, `Made ${(await ctx.db.get(args.user))?.email} ${args.role}`, { team: team._id, user: user._id });
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), user: v.id("users") },
  handler: async (ctx, args) => {
    const me = await person(ctx, args.token);
    const leaving = args.user === me.user._id;
    const { team, role } = await roleIn(ctx, me.user, args.team, leaving ? "viewer" : "admin");
    if (args.user === team.owner) fail("forbidden", leaving ? "Hand the team over before you leave it." : "The owner can’t be removed.");
    if (!leaving && role !== "owner" && (await membership(ctx, args.user, team._id))?.role === "admin") fail("forbidden", "Only the owner can remove an admin.");
    await drop(ctx, team._id, args.user);
    await note(ctx, leaving ? "Left the team" : `Removed ${(await ctx.db.get(args.user))?.email}`, { team: team._id, user: me.user._id });
  },
});
export const handOver = internalMutation({
  args: { token: v.string(), team: v.id("teams"), user: v.id("users") },
  handler: async (ctx, args) => {
    await proved(ctx, args.token);
    const { team, user } = await member(ctx, args.token, args.team, "owner");
    const next = await membership(ctx, args.user, team._id), mine = await membership(ctx, user._id, team._id);
    if (!next || !mine || args.user === user._id) fail("not_found", "Choose someone else in the team.");
    await ctx.db.patch(next._id, { role: "owner" });
    await ctx.db.patch(mine._id, { role: "admin" });
    await ctx.db.patch(team._id, { owner: args.user, ...endTopUp(team) });
    await note(ctx, `Handed the team to ${(await ctx.db.get(args.user))?.email}`, { team: team._id, user: user._id });
  },
});

/** Hides the team at once. A daily job erases its data after 30 days. */
export const destroy = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    await proved(ctx, args.token);
    const { team, user } = await member(ctx, args.token, args.team, "owner");
    await ctx.db.patch(team._id, { deletedAt: Date.now(), domain: undefined, customKey: undefined });
    await forgetSender(ctx, team);
    await forget(ctx, team._id);
    await forgetConnections(ctx, team._id);
    await forgetOrigins(ctx, { team: team._id });
    await note(ctx, "Deleted the team", { team: team._id, user: user._id });
  },
});

// A custom Anthropic key

export const setCustomKey = internalMutation({
  args: { token: v.string(), team: v.id("teams"), key: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    await proved(ctx, args.token);
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    if (args.key === null) await ctx.db.patch(team._id, { customKey: undefined });
    else {
      if (!(await customKeyAllowed(ctx, team))) fail("forbidden", "This team uses climbOS credits.");
      const key = args.key.trim();
      if (!/^sk-ant-[\w-]{20,200}$/.test(key)) fail("invalid", "That isn’t an Anthropic API key.");
      await ctx.db.patch(team._id, { customKey: { sealed: await seal(key, team._id), tail: key.slice(-4), addedAt: Date.now() } });
    }
    await note(ctx, args.key === null ? "Removed the custom Anthropic key" : "Added a custom Anthropic key", { team: team._id, user: user._id });
  },
});

// Branding

/** Changes only what is given, so that two people on the page don't undo each other. */
export const setBranding = internalMutation({
  args: { token: v.string(), team: v.id("teams"), on: v.optional(v.boolean()), company: v.optional(v.string()), color: v.optional(v.string()), website: v.optional(v.string()), footer: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin"), was = brandingOf(team), { on = was.on, company = was.company, color = was.color, website = was.website, footer = was.footer } = args;
    if (!/^#[0-9a-f]{6}$/i.test(color)) fail("invalid", "That isn’t a color.");
    if (website && !/^https:\/\/[^\s"'<>]+$/.test(website)) fail("invalid", "The website must start with https://.");
    await ctx.db.patch(team._id, {
      updatedAt: Date.now(), branding: { ...was, on, company: text(company, "The company name", 60, on ? 1 : 0), color: color.toLowerCase(), website: website.slice(0, 200), footer: cut(footer.trim(), 300) },
    });
  },
});
export const logoUploadUrl = internalMutation({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => { await member(ctx, args.token, args.team, "admin"); return await ctx.storage.generateUploadUrl(); },
});
/** The web server checks and re-encodes the picture before it gets here. */
export const setLogo = internalMutation({
  args: { token: v.string(), team: v.id("teams"), logo: v.union(v.id("_storage"), v.null()), drawn: v.optional(v.object(drawn)) },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    const b = brandingOf(team);
    if (b.logo) await ctx.storage.delete(b.logo);
    await ctx.db.patch(team._id, { updatedAt: Date.now(), branding: { ...b, logo: args.logo ?? undefined, drawn: withDrawn(b, "wide", args.logo ? args.drawn : undefined) } });
  },
});

/** The address for shared reports. It counts only after `verified` is set by the web server's DNS check. */
export const setDomain = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.union(v.string(), v.null()) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    if (args.host === null) return void (await ctx.db.patch(team._id, { domain: undefined }));
    const host = args.host.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
    if (!/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,}$/.test(host)) fail("invalid", "Use an address such as reports.example.com.");
    if (host === "climbos.app" || host.endsWith(".climbos.app") || host.endsWith(".vercel.app")) fail("invalid", "Use an address on your own domain.");
    const taken = await ctx.db.query("teams").withIndex("by_domain", (q) => q.eq("domain.host", host)).take(5);
    if (taken.some((t) => t._id !== team._id && t.domain?.verified)) fail("taken", "Another team uses that address.");
    await ctx.db.patch(team._id, { domain: { host, verified: false, checkedAt: 0 } });
    await note(ctx, `Set the report address to ${host}`, { team: team._id, user: user._id });
  },
});
export const markDomain = internalMutation({
  args: { token: v.string(), team: v.id("teams"), host: v.string(), verified: v.boolean() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    if (team.domain?.host !== args.host) return;
    if (args.verified) {
      // Whoever proves control of the address gets it.
      for (const t of await ctx.db.query("teams").withIndex("by_domain", (q) => q.eq("domain.host", args.host)).take(20)) if (t._id !== team._id) await ctx.db.patch(t._id, { domain: undefined });
    }
    await ctx.db.patch(team._id, { domain: { host: args.host, verified: args.verified, checkedAt: Date.now() } });
  },
});

export const history = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    const rows = await ctx.db.query("audit").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(100);
    return await Promise.all(rows.map(async (r) => ({ what: r.what, at: r.at, who: r.user ? ((await ctx.db.get(r.user))?.name ?? "Someone who left") : "climbOS" })));
  },
});

/** Erases teams deleted more than 30 days ago, a piece at a time. */
export const purge = internalMutation({
  args: {},
  handler: async (ctx) => {
    const team = await ctx.db.query("teams").withIndex("by_deleted", (q) => q.gt("deletedAt", 0).lt("deletedAt", Date.now() - 30 * DAY)).first();
    if (!team) return;
    await forgetSender(ctx, team);
    await forgetConnections(ctx, team._id);
    await forgetOrigins(ctx, { team: team._id });
    const run = await ctx.db.query("runs").withIndex("by_team_updated", (q) => q.eq("team", team._id)).first();
    if (run) await eraseRun(ctx, run);
    else if (!(await eraseCopies(ctx, team._id)) && (await eraseReviews(ctx, team._id)) && (await eraseWorks(ctx, team._id)) && (await erasePanels(ctx, team._id)) && (await eraseRows(ctx, team._id))) {
      for (const file of filesOf(team.branding)) await ctx.storage.delete(file);
      if (team.picture) await ctx.storage.delete(team.picture);
      await ctx.db.delete(team._id); // payments and usage stay, without their words: the books need them
      await ctx.scheduler.runAfter(0, internal.credits.unlabel, { team: team._id, cursor: null });
    }
    await ctx.scheduler.runAfter(0, internal.teams.purge, {});
  },
});
/** Everything a team has besides its tests, as much as one step may erase. True once nothing is left, and only then may the team itself go. */
async function eraseRows(ctx: MutationCtx, team: Id<"teams">): Promise<boolean> {
  if (await eraseSome(ctx, team)) return false;
  const left = room();
  for (const table of ["members", "invites", "visitorSets", "apiKeys", "oauthGrants", "webhooks", "folders", "clients", "schedules", "trackers", "studies", "portals", "savedSearches", "channels", "projects", "chats", "chatJobs", "asks", "askInputs", "askMonths", "intakes", "spends", "alerts"] as const)
    if (!(await clear(ctx, left, ctx.db.query(table).withIndex("by_team", (q) => q.eq("team", team))))) return false;
  return (await clear(ctx, left, ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", team))))
    && (await clear(ctx, left, ctx.db.query("notes").withIndex("by_team_host", (q) => q.eq("team", team))))
    && (await clear(ctx, left, ctx.db.query("briefs").withIndex("by_team_host", (q) => q.eq("team", team))))
    && (await clear(ctx, left, ctx.db.query("wordings").withIndex("by_team_kind", (q) => q.eq("team", team))))
    && (await clear(ctx, left, ctx.db.query("hints").withIndex("by_team_host", (q) => q.eq("team", team))))
    && (await clear(ctx, left, ctx.db.query("passes").withIndex("by_team_host", (q) => q.eq("team", team))))
    && (await clear(ctx, left, ctx.db.query("signIns").withIndex("by_team_user", (q) => q.eq("team", team))))
    && (await clear(ctx, left, ctx.db.query("idempotency").withIndex("by_team_key", (q) => q.eq("team", team))));
}

/** Erases a deleted test, as much of it as one step may. Its own row goes last, so whoever calls it finds it again until it is gone. */
export async function eraseRun(ctx: MutationCtx, run: Doc<"runs">) {
  // A study's discussion isn't this test's to erase: it moves to the study's next remaining test first.
  await keepStudyTalk(ctx, run.study);
  const left = room();
  for (const table of ["visits", "texts", "questions", "askRounds", "fixes", "comments", "threads", "notifications", "outcomes", "findingVotes", "shares"] as const)
    if (!(await clear(ctx, left, ctx.db.query(table).withIndex("by_run", (q) => q.eq("run", run._id))))) return;
  for (const i of await ctx.db.query("images").withIndex("by_run", (q) => q.eq("run", run._id)).take(2000)) { await ctx.storage.delete(i.file); await ctx.db.delete(i._id); }
  for (const link of await ctx.db.query("runAssets").withIndex("by_run", (q) => q.eq("run", run._id)).take(200)) { // an hour of film has 134
    await ctx.db.delete(link._id);
    if (await ctx.db.query("runAssets").withIndex("by_asset", (q) => q.eq("asset", link.asset)).first()) continue; // another test still uses it
    const asset = await ctx.db.get(link.asset);
    if (asset) await eraseAsset(ctx, asset);
  }
  await forgetLinks(ctx, run._id);
  // In a step of its own, since this one may have read all it can. A deleted team's problems go with its rows.
  if (run.deletedAt) await ctx.scheduler.runAfter(0, internal.problems.leaveRest, { team: run.team, host: run.host, uuid: run.uuid, cursor: null });
  await forgetMemories(ctx, [run.uuid]);
  await eraseBody(ctx, run._id);
  await ctx.db.delete(run._id);
  await endIfEmpty(ctx, run.study);
}
