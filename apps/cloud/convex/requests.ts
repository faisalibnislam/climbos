// Asking for an invitation on the website while climbOS is invite only. The answer never tells whether an address is known.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { limit, limitDay, note, platformOwners, provedStaff, staff } from "./access";
import { DAY, fail, HOUR, isEmail, MINUTE, normEmail, randomToken, sha256 } from "./lib";
import { button, letter, p } from "./letters";
import { send } from "./mail";

export const KEPT = 365 * DAY;
/** The owner's email waits this long, so it can carry the details people add after their address. */
const WAIT = 5 * MINUTE;
const A_DAY = 300;
const line = (s: string | undefined, most: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, most) || undefined;

export const ask = internalMutation({
  args: { email: v.string(), ip: v.string() },
  handler: async (ctx, args) => {
    const email = normEmail(args.email), key = randomToken(24);
    if (!isEmail(email)) fail("invalid", "That isn’t an email address.");
    await limit(ctx, `request-ip:${args.ip}`, 10, HOUR);
    const old = await ctx.db.query("requests").withIndex("by_email", (q) => q.eq("email", email)).first();
    // Someone else could type this address, so a second request never opens the details of the first.
    if (old) return { key };
    await limitDay(ctx, "requests", A_DAY, "climbOS can’t take more requests today. Try again tomorrow.");
    const id = await ctx.db.insert("requests", { email, key: await sha256(key), createdAt: Date.now() });
    await ctx.scheduler.runAfter(WAIT, internal.requests.tell, { id });
    return { key };
  },
});
export const add = internalMutation({
  args: { email: v.string(), key: v.string(), site: v.optional(v.string()), wants: v.optional(v.string()), ip: v.string() },
  handler: async (ctx, args) => {
    await limit(ctx, `request-ip:${args.ip}`, 10, HOUR);
    const row = await ctx.db.query("requests").withIndex("by_email", (q) => q.eq("email", normEmail(args.email))).first();
    if (row?.key && row.key === (await sha256(args.key))) await ctx.db.patch(row._id, { key: undefined, site: line(args.site, 200), wants: line(args.wants, 500) });
  },
});
export const tell = internalMutation({
  args: { id: v.id("requests") },
  handler: async (ctx, { id }) => {
    const r = await ctx.db.get(id);
    if (!r) return;
    const said = [r.email, r.site && `Website: ${r.site}`, r.wants && `Wants to test: ${r.wants}`].filter(Boolean).join("\n"), link = `${process.env.SITE_URL ?? "https://climbos.app"}/app/admin`;
    for (const to of platformOwners()) await send(ctx, to, "Someone asked for a climbOS invitation", `${said}\n\nInvite them in Admin, under Invites: ${link}`, { replyTo: r.email, html: letter({ title: "Someone wants in", art: "people", peek: r.email, body: p(said) + button("Open Admin", link) }) });
  },
});

/** Everyone still waiting, with whether they have an account or an open invitation by now. */
export const list = internalQuery({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    await staff(ctx, token);
    const now = Date.now(), rows = await ctx.db.query("requests").withIndex("by_time").order("desc").take(200);
    return await Promise.all(rows.map(async (r) => {
      const account = await ctx.db.query("users").withIndex("by_email", (q) => q.eq("email", r.email)).first();
      const open = (await ctx.db.query("invites").withIndex("by_email", (q) => q.eq("email", r.email)).take(20)).some((i) => i.expiresAt > now);
      return { id: r._id, email: r.email, site: r.site ?? "", wants: r.wants ?? "", createdAt: r.createdAt, has: account ? ("account" as const) : open ? ("invite" as const) : null };
    }));
  },
});
export const remove = internalMutation({
  args: { token: v.string(), id: v.id("requests") },
  handler: async (ctx, args) => {
    const me = await provedStaff(ctx, args.token), r = await ctx.db.get(args.id);
    if (!r) return;
    await ctx.db.delete(r._id);
    await note(ctx, `climbOS staff (${me.user.email}) removed the request from ${r.email}`, {});
  },
});
