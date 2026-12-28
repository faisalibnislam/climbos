// Messages to other services when a test finishes, pauses or fails. Signed as Standard Webhooks.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { member, note } from "./access";
import { connected } from "./appAccess";
import { bytes, fail, seal, signWebhook, unseal } from "./lib";
import { webhookEvent } from "./schema";

const TRIES = [0, 10, 60, 600, 3600, 6 * 3600]; // seconds

/** A team's own webhooks, 10 at most, and those that its connections for audit requests set for themselves, one each for 20. */
const allOf = (ctx: QueryCtx | MutationCtx, team: Id<"teams">) => ctx.db.query("webhooks").withIndex("by_team", (q) => q.eq("team", team)).take(50);
export const ownOf = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">) => (await allOf(ctx, team)).filter((w) => !w.intake);
/** Whether a webhook gets messages now. A team's own always does; a connection's own only while that connection works. */
async function awake(ctx: QueryCtx | MutationCtx, w: Doc<"webhooks">) {
  const intake = w.intake && (await ctx.db.get(w.intake));
  return !w.intake || Boolean(intake && (await connected(ctx, intake)));
}
/** The webhooks that hear of something: the team's own, and for an audit request that of its own connection, never another's. */
async function hearing(ctx: QueryCtx | MutationCtx, team: Id<"teams">, event: Doc<"deliveries">["event"], intake?: Id<"intakes">) {
  const out = [];
  for (const w of await allOf(ctx, team)) if (w.events.includes(event) && (!w.intake || w.intake === intake) && (await awake(ctx, w))) out.push(w);
  return out;
}
/** Whether anybody listens for this about a connection's requests. */
export const listens = async (ctx: QueryCtx | MutationCtx, intake: Doc<"intakes">, event: Doc<"deliveries">["event"]) => (await hearing(ctx, intake.team, event, intake._id)).length > 0;
export const newSecret = () => `whsec_${btoa(String.fromCharCode(...bytes(32)))}`;

export async function announce(ctx: MutationCtx, team: Id<"teams">, event: Doc<"deliveries">["event"], data: object, /** The audit request it is about. */ ask?: Id<"asks">) {
  for (const w of await hearing(ctx, team, event, ask && (await ctx.db.get(ask))?.intake)) {
    const id = await ctx.db.insert("deliveries", { webhook: w._id, team, event, body: JSON.stringify({ type: event, timestamp: new Date().toISOString(), data }), tries: 0, status: "waiting", at: Date.now(), ...(ask ? { ask } : {}) });
    await ctx.scheduler.runAfter(0, internal.hooks.deliver, { id });
  }
}

/** A secret stored before they were sealed. It is sealed the first time it is used. */
const isPlain = (secret: string) => secret.startsWith("whsec_");
/** Only public https addresses by name. Convex's own network blocks private ones as well. */
export function checkUrl(value: string): string {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return fail("invalid", "That isn’t a web address."); }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) fail("invalid", "Use an https address without a port or password.");
  const h = url.hostname.toLowerCase();
  if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/.test(h) || /\.(local|internal|localhost|test|home|lan)$/.test(h)) fail("invalid", "Use a public address.");
  return url.toString();
}

export const add = internalMutation({
  args: { token: v.string(), team: v.id("teams"), url: v.string(), events: v.array(webhookEvent) },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin");
    if (!args.events.length) fail("invalid", "Choose at least one event.");
    if ((await ownOf(ctx, team._id)).length >= 10) fail("invalid", "A team can have 10 webhooks.");
    const secret = newSecret();
    await ctx.db.insert("webhooks", { team: team._id, url: checkUrl(args.url), secret: await seal(secret, team._id), events: [...new Set(args.events)], by: user._id, createdAt: Date.now() });
    await note(ctx, "Added a webhook", { team: team._id, user: user._id });
    return { secret };
  },
});
export const remove = internalMutation({
  args: { token: v.string(), team: v.id("teams"), id: v.id("webhooks") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    const w = await ctx.db.get(args.id);
    if (w?.team === team._id) await ctx.db.delete(w._id);
  },
});
export const list = internalQuery({
  args: { token: v.string(), team: v.id("teams") },
  handler: async (ctx, args) => {
    const { team } = await member(ctx, args.token, args.team, "admin");
    // A connection's own stands with that connection, under Audit requests.
    const rows = await ownOf(ctx, team._id);
    return await Promise.all(rows.map(async (w) => {
      const last = await ctx.db.query("deliveries").withIndex("by_webhook", (q) => q.eq("webhook", w._id)).order("desc").first();
      return { id: w._id, url: w.url, events: w.events, last: last ? { status: last.status, answer: last.answer ?? null, at: last.at } : null };
    }));
  },
});

export const take = internalMutation({
  args: { id: v.id("deliveries") },
  handler: async (ctx, { id }) => {
    const d = await ctx.db.get(id), w = d ? await ctx.db.get(d.webhook) : null;
    if (!d || !w || d.status !== "waiting" || !(await awake(ctx, w))) return null;
    await ctx.db.patch(id, { tries: d.tries + 1 });
    if (isPlain(w.secret)) await ctx.db.patch(w._id, { secret: await seal(w.secret, w.team) });
    return { url: w.url, secret: isPlain(w.secret) ? w.secret : await unseal(w.secret, w.team), body: d.body, tries: d.tries + 1 };
  },
});
export const mark = internalMutation({
  args: { id: v.id("deliveries"), status: v.union(v.literal("waiting"), v.literal("sent"), v.literal("failed")), answer: v.string() },
  handler: async (ctx, { id, ...change }) => { if (await ctx.db.get(id)) await ctx.db.patch(id, change); },
});
export const deliver = internalAction({
  args: { id: v.id("deliveries") },
  handler: async (ctx, { id }) => {
    const d = await ctx.runMutation(internal.hooks.take, { id });
    if (!d) return;
    const at = Math.floor(Date.now() / 1000);
    let answer = "No answer", ok = false;
    try {
      const r = await fetch(d.url, {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000), body: d.body,
        headers: { "content-type": "application/json", "user-agent": "climbOS-Webhooks/1", "webhook-id": id, "webhook-timestamp": String(at), "webhook-signature": await signWebhook(d.secret, id, at, d.body) },
      });
      ok = r.ok;
      answer = `HTTP ${r.status}`;
    } catch { /* no answer */ }
    const again = !ok && d.tries < TRIES.length;
    await ctx.runMutation(internal.hooks.mark, { id, status: ok ? "sent" : again ? "waiting" : "failed", answer });
    if (again) await ctx.scheduler.runAfter(TRIES[d.tries]! * 1000, internal.hooks.deliver, { id });
  },
});
