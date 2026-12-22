// A folder for each client: its tests, its schedules and who gets the reports by email.
import { budget, some } from "./bodies";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, limit, member } from "./access";
import { DAY, fail, isEmail, normEmail, randomToken, text } from "./lib";
import { send } from "./mail";
import { letter } from "./schedules";
import { linkOf, shareOf } from "./shares";

const MOST = 5;

export async function folderOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) {
  const known = ctx.db.normalizeId("folders", id), folder = known && (await ctx.db.get(known));
  if (!folder || folder.team !== team) fail("not_found", "That folder doesn’t exist.");
  return folder;
}

export const list = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "runs:read");
    const folders = await ctx.db.query("folders").withIndex("by_team", (q) => q.eq("team", team._id)).take(300);
    return await Promise.all(folders.sort((a, b) => a.name.localeCompare(b.name)).map(async (f) => ({
      id: f._id as string, name: f.name, send: f.send, replyTo: (await ctx.db.get(f.by))?.email ?? "",
      clients: (await ctx.db.query("clients").withIndex("by_folder", (q) => q.eq("folder", f._id)).take(MOST)).map((c) => ({ email: c.email, stopped: Boolean(c.stopped) })),
    })));
  },
});

/** Makes a folder, or changes what is given. */
export const save = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.optional(v.string()), name: v.optional(v.string()), send: v.optional(v.boolean()), clients: v.optional(v.array(v.string())) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team);
    if (args.id === undefined) {
      if ((await ctx.db.query("folders").withIndex("by_team", (q) => q.eq("team", team._id)).take(300)).length >= 300) fail("invalid", "A team can have 300 folders.");
      return (await ctx.db.insert("folders", { team: team._id, name: text(args.name ?? "", "The name", 80), send: false, by: user._id, createdAt: Date.now() })) as string;
    }
    const folder = await folderOf(ctx, team._id, args.id);
    if (args.name !== undefined) await ctx.db.patch(folder._id, { name: text(args.name, "The name", 80) });
    if (args.send !== undefined) await ctx.db.patch(folder._id, { send: args.send, by: user._id });
    if (args.clients) {
      const wanted = [...new Set(args.clients.map(normEmail).filter(Boolean))];
      if (wanted.length > MOST) fail("invalid", `A folder can send to ${MOST} addresses.`);
      for (const e of wanted) if (!isEmail(e)) fail("invalid", `${e} isn’t an email address.`);
      const now = await ctx.db.query("clients").withIndex("by_folder", (q) => q.eq("folder", folder._id)).take(50);
      for (const c of now) if (!wanted.includes(c.email)) await ctx.db.delete(c._id);
      for (const email of wanted) if (!now.some((c) => c.email === email)) await ctx.db.insert("clients", { folder: folder._id, team: team._id, email, token: randomToken(24) });
    }
    return folder._id as string;
  },
});

/** Deletes the folder. Its tests and schedules stay in the team. */
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), folder = await folderOf(ctx, team._id, args.id);
    for (const c of await ctx.db.query("clients").withIndex("by_folder", (q) => q.eq("folder", folder._id)).take(50)) await ctx.db.delete(c._id);
    for (const p of await ctx.db.query("portals").withIndex("by_folder", (q) => q.eq("folder", folder._id)).take(10)) await ctx.db.delete(p._id);
    for (const s of await ctx.db.query("schedules").withIndex("by_folder", (q) => q.eq("folder", folder._id)).take(500)) await ctx.db.patch(s._id, { folder: undefined });
    for (const p of await ctx.db.query("projects").withIndex("by_folder", (q) => q.eq("folder", folder._id)).take(1000)) await ctx.db.patch(p._id, { folder: undefined, updatedAt: Date.now() });
    // A dead folder id on a very old test does no harm: lists only show folders that exist.
    for (const r of await some(budget(4_000_000), ctx.db.query("runs").withIndex("by_folder", (q) => q.eq("folder", folder._id)), 500)) await ctx.db.patch(r._id, { folder: undefined, updatedAt: Date.now() });
    await ctx.db.delete(folder._id);
  },
});

const html = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const line = (s: string) => s.replace(/\s+/g, " ").trim();

/** Emails the report to a folder's clients, under the team's own name and look when it has them. Returns how many. */
export async function mailReport(ctx: MutationCtx, folder: Doc<"folders">, run: Doc<"runs">) {
  const clients = (await ctx.db.query("clients").withIndex("by_folder", (q) => q.eq("folder", folder._id)).take(MOST)).filter((c) => !c.stopped);
  const team = await ctx.db.get(folder.team), from = await ctx.db.get(folder.by);
  if (!clients.length || !team || !from) return 0;
  for (const _ of clients) await limit(ctx, `mail:${team._id}`, 100, DAY, "This team has emailed 100 reports today. Try again tomorrow.");
  const brand = team.branding?.on ? team.branding : null, name = brand?.company || team.name, color = brand && /^#[0-9a-f]{6}$/i.test(brand.color) ? brand.color : "#4d6043", site = process.env.SITE_URL ?? "https://climbos.app";
  const link = linkOf(team, await shareOf(ctx, run, folder.by)), grade = run.score === undefined ? "" : `Grade ${letter(run.score)}, ${Math.round(run.score)} of 100`, headline = line(run.headline ?? "");
  for (const c of clients) {
    // A team's own address also answers for this link, so the email names nobody else.
    const stop = `${team.domain?.verified ? `https://${team.domain.host}` : site}/stop/${c.token}`;
    await send(ctx, c.email, `Website report for ${run.host}`, [`${name} has a new report on ${run.host}.`, "", ...(grade ? [grade] : []), ...(headline ? [headline] : []), "", `Read it: ${link}`, "", "The visitors in this report are simulated.", "", `Stop these emails: ${stop}`].join("\n"), {
      name, replyTo: from.email,
      html: `<!doctype html><html><body style="margin:0;background:#f4f5f1;padding:28px 12px;font:15px/1.5 -apple-system,'Segoe UI',Roboto,Arial,sans-serif;color:#161815"><div style="max-width:520px;margin:auto;background:#fff;border-radius:12px;padding:28px"><p style="margin:0 0 18px;font-weight:600">${html(name)}</p><h1 style="font-size:21px;line-height:1.3;margin:0 0 6px">Website report for ${html(run.host)}</h1>${grade ? `<p style="margin:0 0 14px;color:#62635f">${grade}</p>` : ""}${headline ? `<p style="margin:0 0 20px">${html(headline)}</p>` : ""}<p style="margin:0 0 22px"><a href="${html(link)}" style="display:inline-block;background:${color};color:#fff;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:10px">Read the report</a></p><p style="margin:0;font-size:13px;color:#62635f">The visitors in this report are simulated. <a href="${html(stop)}" style="color:#62635f">Stop these emails</a></p></div></body></html>`,
    });
  }
  return clients.length;
}

/** Sends a finished report to its folder's clients now. */
export const sendReport = internalMutation({
  args: { token: v.string(), team: v.id("teams"), uuid: v.string() },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team), run = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", args.uuid)).unique();
    if (!run || run.team !== team._id || run.deletedAt) fail("not_found", "That test doesn’t exist.");
    if (run.status !== "finished") fail("invalid", "The report is ready when the test has finished.");
    const folder = run.folder ? await ctx.db.get(run.folder) : null;
    if (!folder) fail("invalid", "Put the test in a folder first.");
    const sent = await mailReport(ctx, folder, run);
    if (!sent) fail("invalid", "Nobody in this folder gets emails. Add an address first.");
    return sent;
  },
});

// The link at the foot of those emails. Opening it shows a page with a button; mail programs that open links change nothing.
export const mailing = internalQuery({
  args: { client: v.string() },
  handler: async (ctx, args) => {
    const c = await ctx.db.query("clients").withIndex("by_token", (q) => q.eq("token", args.client)).unique(), team = c && (await ctx.db.get(c.team));
    return c && team ? { from: (team.branding?.on && team.branding.company) || team.name, stopped: Boolean(c.stopped) } : null;
  },
});
export const stopMail = internalMutation({
  args: { client: v.string() },
  handler: async (ctx, args) => { const c = await ctx.db.query("clients").withIndex("by_token", (q) => q.eq("token", args.client)).unique(); if (c) await ctx.db.patch(c._id, { stopped: true }); },
});
