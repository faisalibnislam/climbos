// What people outside see: the page to stop email or choose it, and the mail app's own unsubscribe button. No sign-in: the long token in an email's link is the proof.
// Opening a link changes nothing, because mail scanners open every link. Only a button, or a mail app's POST, does.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { httpAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { limit } from "./access";
import { felt } from "./campaign/members";
import { choose, mailingOf, topicsOf } from "./consent";
import { fail, HOUR } from "./lib";
import { brandOf, site } from "./sending";

/** The token is the address's own, then a dot and the email it was in. The second part only says which campaign it was. */
async function opened(ctx: QueryCtx | MutationCtx, token: string): Promise<{ a: Doc<"addresses">; team: Doc<"teams">; send: Doc<"sends"> | null } | null> {
  const [own = "", mail] = token.slice(0, 200).split("."), a = own.length >= 20 ? await ctx.db.query("addresses").withIndex("by_token", (q) => q.eq("token", own)).unique() : null, team = a && (await ctx.db.get(a.team));
  if (!a || !team || team.deletedAt) return null;
  const send = mail ? await ctx.db.query("sends").withIndex("by_token", (q) => q.eq("token", mail)).unique() : null;
  return { a, team, send: send?.team === a.team && send.email === a.email ? send : null };
}
async function known(ctx: MutationCtx, token: string, ip: string) {
  const o = await opened(ctx, token);
  // One-click requests come from the mail apps' own servers, so only the pages are counted by network.
  if (ip) await limit(ctx, `prefsIp:${ip.slice(0, 100)}`, 60, HOUR);
  if (!o) fail("not_found", "This link no longer works. Open the newest email from us and use the link at the bottom.");
  await limit(ctx, `prefs:${o.a._id}`, 30, HOUR);
  return o;
}
async function halt(ctx: MutationCtx, o: NonNullable<Awaited<ReturnType<typeof opened>>>, how: string) {
  const c = o.send && (await ctx.db.get(o.send.campaign));
  if (o.a.state !== "stopped") await choose(ctx, o.a.team, o.a.email, "stopped", c ? `${how} in “${c.name}”` : how, { themself: true, about: c?._id });
  if (o.send && c && !o.send.stoppedAt) { await ctx.db.patch(o.send._id, { stoppedAt: Date.now() }); await ctx.db.patch(c._id, { counts: { ...c.counts, stopped: c.counts.stopped + 1 } }); }
}

/** What the page shows, or null for a link that doesn't work. Nothing about the person but the address the link was sent to. */
export const get = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const o = await opened(ctx, token);
    if (!o) return null;
    const { a, team } = o, b = team.branding?.on ? team.branding : null;
    return { email: a.email, stopped: a.state === "stopped", company: brandOf(team), color: b?.color ?? null, logo: b?.logo ? await ctx.storage.getUrl(b.logo) : null, postal: (await mailingOf(ctx, team._id))?.postal ?? "", topics: (await topicsOf(ctx, team._id)).map((t) => ({ id: t._id, name: t.name, about: t.about, on: a.state !== "stopped" && !a.without.includes(t._id) })) };
  },
});
const args = { token: v.string(), /** Of the visitor, from the web server. */ ip: v.string() };
export const stop = internalMutation({ args, handler: async (ctx, a) => { await halt(ctx, await known(ctx, a.token, a.ip), "Unsubscribed from the link"); return null; } });
/** "That was a mistake. Subscribe again." An address that doesn't exist stays unusable. */
export const again = internalMutation({ args, handler: async (ctx, a) => { const o = await known(ctx, a.token, a.ip); await choose(ctx, o.a.team, o.a.email, "agreed", "Subscribed again on the preferences page", { themself: true }); return null; } });
/** The topics that are ticked. None is the same as unsubscribing. */
export const save = internalMutation({
  args: { ...args, on: v.array(v.string()) },
  handler: async (ctx, a) => {
    const o = await known(ctx, a.token, a.ip), topics = await topicsOf(ctx, o.a.team), on = topics.filter((t) => a.on.includes(t._id));
    if (!topics.length) fail("invalid", "There’s nothing to choose here.");
    if (!on.length) { await halt(ctx, o, "Turned everything off on the preferences page, from a link"); return { stopped: true, on: [] as string[] }; }
    await ctx.db.patch(o.a._id, { without: topics.filter((t) => !on.includes(t)).map((t) => t._id) });
    // Ticking boxes after having stopped is a person's own yes. For someone who never agreed they were ticked already, so it isn't.
    if (o.a.state === "stopped") await choose(ctx, o.a.team, o.a.email, "agreed", "Chose email on the preferences page", { themself: true }); else await felt(ctx, o.a.team, o.a.email);
    return { stopped: false, on: on.map((t) => t.name) };
  },
});
const why = v.union(v.literal("often"), v.literal("useless"), v.literal("never"), v.literal("other"));
const WHY = { often: "Too many emails", useless: "Not useful any more", never: "I never signed up", other: "Something else" };
/** Why they left, if they like to say. */
export const reason = internalMutation({ args: { ...args, why }, handler: async (ctx, a) => { const o = await known(ctx, a.token, a.ip); if (o.a.state === "stopped") { const said = `. Said: ${WHY[a.why]}`; await ctx.db.patch(o.a._id, { source: `${o.a.source.replace(/\. Said: .*$/, "")}${said}`.slice(0, 300) }); } return null; } });

/** The mail app's own button: RFC 8058. No page, no cookie, no redirect. */
export const oneClick = internalMutation({ args: { token: v.string() }, returns: v.boolean(), handler: async (ctx, { token }) => { const o = await opened(ctx, token); if (!o) return false; await halt(ctx, o, "Unsubscribed with the mail app’s button"); return true; } });
const tokenIn = (request: Request) => (new URL(request.url).pathname.slice(3).split("/")[0] ?? "").replace(/[^\w.-]/g, "");
export const oneClickDoor = httpAction(async (ctx, request) => {
  const none = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });
  if (Number(request.headers.get("content-length") ?? 0) > 10_000) return none(413);
  const body = (await request.text()).slice(0, 10_000);
  if (!/List-Unsubscribe["=]?[\s\S]{0,10}One-Click/i.test(body)) return none(400);
  return none((await ctx.runMutation(internal.preferences.oneClick, { token: tokenIn(request) })) ? 200 : 404);
});
/** Someone who opens that address in a browser gets the page instead. */
export const pageDoor = httpAction(async (_, request) => new Response(null, { status: 302, headers: { location: `${site()}/u/${tokenIn(request)}`, "cache-control": "no-store" } }));
