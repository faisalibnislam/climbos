// The team's link to its own Twenty. Every part that reads or changes people, companies, deals, tasks or notes opens the CRM here.
import { connect as dial, CrmError, type Crm } from "@climbos/crm";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx } from "./_generated/server";
import { acting, caller, limit, member, note } from "./access";
import { env, fail, HOUR, randomToken, seal, unseal } from "./lib";

/** Says the CRM's own problem to the person. Anything else is a mistake of ours and passes through. */
export async function told<T>(work: Promise<T>): Promise<T> { try { return await work; } catch (e) { if (e instanceof CrmError) fail(`crm_${e.code}`, e.message); throw e; } }
const wrapped = (crm: Crm): Crm => new Proxy(crm, { get: (c, k) => { const f = c[k as keyof Crm] as unknown; return typeof f === "function" ? (...a: unknown[]) => told((f as (...a: unknown[]) => Promise<unknown>).apply(c, a)) : f; } });

/** The team's CRM, for work that already knows who is asking. */
export async function openCrm(ctx: ActionCtx, team: Id<"teams">): Promise<Crm> {
  const l = await ctx.runQuery(internal.crmLink.load, { team });
  if (!l) fail("no_crm", "Connect the CRM first. An admin does this in Settings.");
  return wrapped(dial(l.url, await unseal(l.sealed, `crm:${team}`)));
}
/** Checks who is asking, then opens the CRM. `write` is for changes: people and connected apps, never plain API keys. */
export async function enter(ctx: ActionCtx, a: { token: string; team: Id<"teams"> | null }, write: boolean): Promise<{ crm: Crm; team: Id<"teams">; user: Id<"users"> | undefined }> {
  const who: { team: Id<"teams">; user?: Id<"users"> } = await ctx.runMutation(internal.crmLink.who, { token: a.token, team: a.team, write });
  return { crm: await openCrm(ctx, who.team), team: who.team, user: who.user };
}

export const load = internalQuery({ args: { team: v.id("teams") }, handler: async (ctx, { team }) => { const l = await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", team)).first(); return l && { id: l._id, url: l.url, sealed: l.sealed, secret: l.secret, hook: l.hook }; } });
export const who = internalMutation({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()), write: v.boolean(), admin: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    if (a.write && !a.team) fail("invalid", "Choose a team.");
    const { team, user } = a.admin ? await member(ctx, a.token, a.team!, "admin") : a.write ? await acting(ctx, a.token, a.team!, "member", "crm:write") : await caller(ctx, a.token, a.team, "crm:read");
    await limit(ctx, `crm${a.admin ? "Admin" : ""}:${team._id}:${user?._id ?? "key"}`, a.admin ? 30 : 3000, HOUR, "That’s a lot of requests. Wait a few minutes, then try again.");
    return { team: team._id, user: user?._id };
  },
});

export const status = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), l = await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", team._id)).first();
    return l && { url: l.url, tail: l.tail, since: l.createdAt, live: Boolean(l.hook), checkedAt: l.checkedAt ?? null, problem: l.problem ?? null };
  },
});
export const keep = internalMutation({
  args: { team: v.id("teams"), by: v.id("users"), url: v.string(), sealed: v.string(), tail: v.string(), secret: v.string(), hook: v.optional(v.string()) },
  handler: async (ctx, a) => {
    for (const old of await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", a.team)).take(10)) await ctx.db.delete(old._id);
    await ctx.db.insert("crms", { ...a, createdAt: Date.now(), checkedAt: Date.now() });
    await note(ctx, "crm.connected", { team: a.team, user: a.by });
  },
});
export const mark = internalMutation({ args: { team: v.id("teams"), problem: v.optional(v.string()) }, handler: async (ctx, a) => { const l = await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", a.team)).first(); if (l) await ctx.db.patch(l._id, { checkedAt: Date.now(), problem: a.problem }); } });
export const drop = internalMutation({
  args: { team: v.id("teams"), by: v.id("users") },
  handler: async (ctx, a) => { for (const l of await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", a.team)).take(10)) await ctx.db.delete(l._id); await note(ctx, "crm.disconnected", { team: a.team, user: a.by }); },
});

/** Its own server over https, or this computer while developing. */
function serverUrl(value: string) {
  let u: URL;
  try { u = new URL(value.trim()); } catch { fail("invalid", "Type the CRM’s full address, such as https://crm.example.com."); }
  const here = (u.hostname === "localhost" || u.hostname === "127.0.0.1") && process.env.ALLOW_LOCAL_CRM === "yes";
  if (u.username || u.password || (u.protocol !== "https:" && !here) || (!here && (!u.hostname.includes(".") || /^[\d.]+$/.test(u.hostname) || u.hostname.startsWith("[") || /\.(local|internal|localhost)$/.test(u.hostname)))) fail("invalid", "The address needs to start with https:// and be reachable from the internet.");
  return u.origin;
}
/** Checks the key, adds the few fields climbOS needs and asks Twenty to tell us about changes. */
export const connect = internalAction({
  args: { token: v.string(), team: v.id("teams"), url: v.string(), key: v.string() },
  handler: async (ctx, a): Promise<{ name: string; live: boolean }> => {
    const { user } = await ctx.runMutation(internal.crmLink.who, { token: a.token, team: a.team, write: true, admin: true }), url = serverUrl(a.url), key = a.key.trim();
    if (!/^[\x21-\x7e]{20,4000}$/.test(key)) fail("invalid", "Paste the API key on its own.");
    const crm = wrapped(dial(url, key)), { name } = await crm.check(), secret = randomToken();
    await crm.prepare();
    const old = await ctx.runQuery(internal.crmLink.load, { team: a.team });
    if (old?.hook) await unseal(old.sealed, `crm:${a.team}`).then((k) => dial(old.url, k).hush(old.hook!)).catch(() => null);
    // Without the webhook everything works, but changes made inside Twenty show up only when a page is opened.
    const hook = await crm.listen(`${env("CONVEX_SITE_URL")}/in/crm/${a.team}`, secret).catch(() => undefined);
    await ctx.runMutation(internal.crmLink.keep, { team: a.team, by: user!, url, sealed: await seal(key, `crm:${a.team}`), tail: key.slice(-4), secret, hook });
    return { name, live: Boolean(hook) };
  },
});
export const disconnect = internalAction({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, a): Promise<null> => {
    const { user } = await ctx.runMutation(internal.crmLink.who, { token: a.token, team: a.team, write: true, admin: true }), l = await ctx.runQuery(internal.crmLink.load, { team: a.team });
    if (l?.hook) await openCrm(ctx, a.team).then((c) => c.hush(l.hook!)).catch(() => null);
    await ctx.runMutation(internal.crmLink.drop, { team: a.team, by: user! });
    return null;
  },
});
export const check = internalAction({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, a): Promise<{ ok: boolean; message: string }> => {
    const { crm, team } = await enter(ctx, a, false);
    const problem = await crm.check().then(() => undefined, (e) => { const d = (e as { data?: string | { message: string } }).data; return (typeof d === "string" ? (JSON.parse(d) as { message: string }) : d)?.message ?? "The CRM didn’t answer."; });
    await ctx.runMutation(internal.crmLink.mark, { team, problem });
    return { ok: !problem, message: problem ?? "The CRM answers and the key works." };
  },
});
