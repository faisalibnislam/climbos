// Site access: the key a website's owner made for climbOS, so that its firewall lets the visits in. It is as good as a password for that website, so it is sealed, never sent back to anybody,
// and handed only to whoever plays a test of the team's own website or reads a page of it. Never a way around a check: without a key from whoever runs the site there is none.
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { atLeast, limit, member, membership, note } from "./access";
import { DAY, fail, HOUR, normHost, randomToken, seal, unseal } from "./lib";
import { button, letter, p } from "./letters";
import { send } from "./mail";
import { isNamed } from "./namedRules";
import { goodSignature, HEADER } from "./passRules";
import { isCompetitor } from "./projects";
import { site } from "./schedules";

/** How long before a key ends somebody is told. */
export const SOON = 7 * DAY;
export type Key = { host: string; headers: Record<string, string> };
type Ctx = QueryCtx | MutationCtx;
const bound = (r: { team: Id<"teams">; host: string; at: string }) => `pass:${r.team}:${r.host}:${r.at}`;
const of = (ctx: Ctx, team: Id<"teams">, host: string) => ctx.db.query("passes").withIndex("by_team_host", (q) => q.eq("team", team).eq("host", normHost(host))).unique();
export const hasPass = async (ctx: Ctx, team: Id<"teams">, host: string) => (await of(ctx, team, host)) !== null;
const which = { token: v.string(), team: v.id("teams"), /** The website's project. */ host: v.string() };

/** That there is one, never what it is. */
export const get = internalQuery({
  args: which,
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "viewer"), row = await of(ctx, team._id, args.host);
    return row && { kind: row.kind, at: row.at, by: (await ctx.db.get(row.by))?.name ?? "", savedAt: row.savedAt, endsAt: row.endsAt ?? null, tried: row.tried ?? null };
  },
});

/** Keeps a key for one address of a website: with or without "www.", as its owner made it. */
async function keep(ctx: MutationCtx, args: { token: string; team: Id<"teams">; host: string; at: string }, kind: Doc<"passes">["kind"], headers: Record<string, string>, endsAt: number | null) {
  const { team, user } = await member(ctx, args.token, args.team, "admin"), host = normHost(args.host), at = args.at.trim().toLowerCase();
  if (!host || host.length > 253 || isNamed(host)) fail("invalid", "Choose a website first.");
  if (normHost(at) !== host) fail("invalid", `The address has to be ${host} or www.${host}.`);
  if (await isCompetitor(ctx, team._id, host)) fail("invalid", "Your team only watches this website. Access is for websites of your own.");
  await limit(ctx, `pass:${team._id}`, 60, HOUR, "That was changed many times. Try again in an hour.");
  const row = await of(ctx, team._id, host), kept = { at, kind, sealed: await seal(JSON.stringify(headers), bound({ team: team._id, host, at })), endsAt: endsAt ?? undefined, by: user._id, savedAt: Date.now(), warnedAt: undefined, tried: undefined };
  if (row) await ctx.db.patch(row._id, kept); else await ctx.db.insert("passes", { team: team._id, host, ...kept });
  await note(ctx, `Set climbOS’s access to ${at}`, { team: team._id, user: user._id });
}
export const setShopify = internalMutation({
  args: { ...which, at: v.string(), input: v.string(), signature: v.string(), agent: v.string() }, returns: v.null(),
  handler: async (ctx, { input, signature, agent, ...args }) => {
    const good = goodSignature({ input, signature, agent }, Date.now());
    if ("problem" in good) return fail("invalid", good.problem);
    await keep(ctx, args, "shopify", good.headers, good.endsAt);
    return null;
  },
});
/** Makes up a key for a rule in the website's own firewall. This is the only time it is shown. */
export const make = internalMutation({
  args: { ...which, at: v.string() }, returns: v.object({ name: v.string(), value: v.string() }),
  handler: async (ctx, args) => { const value = randomToken(32); await keep(ctx, args, "header", { [HEADER]: value }, null); return { name: HEADER, value }; },
});
export const remove = internalMutation({
  args: which, returns: v.null(),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), row = await of(ctx, team._id, args.host);
    if (row) { await ctx.db.delete(row._id); await note(ctx, `Removed climbOS’s access to ${row.at}`, { team: team._id, user: user._id }); }
    return null;
  },
});

/** Before the front page is opened once to see whether the key works. The answer is what to open. */
export const beginCheck = internalMutation({
  args: which, returns: v.object({ url: v.string() }),
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), row = await of(ctx, team._id, args.host);
    if (!row) return fail("not_found", "This website has no access set up yet.");
    await limit(ctx, `pass-check:${user._id}`, 20, HOUR, "You’ve checked many times. Try again in an hour.");
    return { url: `https://${row.at}/` };
  },
});
export const tried = internalMutation({
  args: { ...which, got: v.boolean() }, returns: v.null(),
  handler: async (ctx, args) => { const { team } = await member(ctx, args.token, args.team, "admin"), row = await of(ctx, team._id, args.host); if (row) await ctx.db.patch(row._id, { tried: { at: Date.now(), got: args.got } }); return null; },
});

const opened = async (row: Doc<"passes"> | null): Promise<Key | null> => (row ? { host: row.at, headers: JSON.parse(await unseal(row.sealed, bound(row))) as Record<string, string> } : null);
/** The key for whoever plays this test: only for a test of the team's own website, never for a site it said isn't its own, or a competitor's. */
export async function open(ctx: Ctx, run: Doc<"runs">): Promise<Key | null> {
  if (run.subject || run.polite || run.watch || (run.relation === "competitor" && run.side)) return null;
  return await opened(await of(ctx, run.team, run.host));
}
const key = v.union(v.object({ host: v.string(), headers: v.record(v.string(), v.string()) }), v.null());
/**
 * The same for the Mac app's helper, which plays a test with its lease. An older one doesn't ask.
 * There it is in reach of whoever started the test, so that has to be somebody who may set it, now and not only when the test began. Anyone else's test plays without it.
 */
export const leased = internalQuery({
  args: { uuid: v.string(), lease: v.string() }, returns: key,
  handler: async (ctx, args) => {
    const run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || !args.lease || run.lease !== args.lease) return fail("lost_lease", "Another runner has this test.");
    const m = run.by && (await membership(ctx, run.by, run.team));
    return m && atLeast(m.role, "admin") ? await open(ctx, run) : null;
  },
});
/** For the runner when it reads a page for a team, which the web server has checked. */
export const forReader = internalQuery({
  args: { team: v.string(), host: v.string() }, returns: key,
  handler: async (ctx, args) => { const team = ctx.db.normalizeId("teams", args.team); return team && opened(await of(ctx, team, args.host)); },
});

/** Goes with the website when it is deleted. */
export async function dropPass(ctx: MutationCtx, team: Id<"teams">, host: string) { const row = await of(ctx, team, host); if (row) await ctx.db.delete(row._id); }

/** Tells whoever set a key that it ends within a week, once. When they can't change it any more, the owner hears instead. */
export const warn = internalMutation({
  args: {}, returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    for (const row of await ctx.db.query("passes").withIndex("by_end", (q) => q.gt("endsAt", now).lt("endsAt", now + SOON)).take(500)) {
      if (row.warnedAt) continue;
      const team = await ctx.db.get(row.team);
      if (!team || team.deletedAt) continue;
      await ctx.db.patch(row._id, { warnedAt: now });
      const seat = await membership(ctx, row.by, row.team), to = await ctx.db.get(seat && atLeast(seat.role, "admin") ? row.by : team.owner);
      if (!to || to.suspended) continue;
      const day = new Date(row.endsAt!).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }), link = `${site()}/app/projects/${row.host}?access`, title = `climbOS’s access to ${row.host} ends on ${day}`;
      const what = `The signature from Shopify that lets climbOS visit ${row.at} ends on ${day}. After that the store may show visitors a check for robots, and tests end before they start.`, how = "A signature can’t be renewed. Make a new one in Shopify and put it in climbOS. The old one works until its end.";
      await send(ctx, to.email, title, `${what}\n\n${how}\n\n${link}`, { html: letter({ title: "Access to your store ends soon", art: "watch", peek: what, body: p(what) + p(how) + button("Set up new access", link) }) });
    }
    return null;
  },
});
