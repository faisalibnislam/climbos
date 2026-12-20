// What an email address agreed to. Nothing that counts as marketing is sent without `mayEmail` saying yes at the moment of sending.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller } from "./access";
import { happen } from "./happenings";
import { fail, isEmail, normEmail, randomToken, text } from "./lib";
import { consent } from "./tables/shared";

type State = "agreed" | "unknown" | "stopped";
export const addressOf = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">, email: string) =>
  await ctx.db.query("addresses").withIndex("by_email", (q) => q.eq("team", team).eq("email", normEmail(email))).unique();

/** Makes sure the address is known, without changing what it agreed to. */
export async function meet(ctx: MutationCtx, team: Id<"teams">, email: string, source: string, person?: string) {
  const e = normEmail(email);
  if (!isEmail(e)) fail("invalid", `${email} isn’t an email address.`);
  const known = await addressOf(ctx, team, e);
  if (known) { if (person && known.person !== person) await ctx.db.patch(known._id, { person }); return known._id; }
  return await ctx.db.insert("addresses", { team, email: e, person, state: "unknown", source, at: Date.now(), without: [], token: randomToken(24) });
}

/** Records a choice. Someone who stopped only comes back by their own action: pass `themself`. */
export async function choose(ctx: MutationCtx, team: Id<"teams">, email: string, state: State, source: string, who: { by?: Id<"users">; person?: string; themself?: boolean }) {
  const id = await meet(ctx, team, email, source, who.person), a = (await ctx.db.get(id))!;
  if (a.state === state) return id;
  if (a.state === "stopped" && !who.themself) fail("invalid", `${a.email} asked to get no more email. Only they can change that, from the link in an email or a form.`);
  const at = Date.now();
  await ctx.db.patch(id, { state, source, by: who.by, at });
  if (state !== "unknown") await happen(ctx, team, { kind: state === "agreed" ? "email.agreed" : "email.stopped", title: state === "agreed" ? "Agreed to get email" : "Stopped all email", key: `consent:${id}:${at}`, email: a.email, person: a.person ?? who.person, data: { source }, by: who.by });
  return id;
}

/** Why this address can't get marketing email about this topic, or null when it can. */
export async function mayEmail(ctx: QueryCtx | MutationCtx, team: Id<"teams">, email: string, topic?: string): Promise<null | "dead" | "stopped" | "unknown" | "topic"> {
  const a = await addressOf(ctx, team, email);
  return !a || (a.state === "unknown" && !a.dead) ? "unknown" : a.dead ? "dead" : a.state === "stopped" ? "stopped" : topic && a.without.includes(topic) ? "topic" : null;
}

export const set = internalMutation({
  args: { token: v.string(), team: v.id("teams"), emails: v.array(v.string()), state: consent, /** How they agreed, such as "Signed the form at our booth". */ source: v.string(), person: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), source = text(args.source, "How they agreed", 200);
    if (args.emails.length > 500) fail("invalid", "Change 500 addresses at a time.");
    let stopped = 0;
    for (const e of args.emails) {
      const known = await addressOf(ctx, team._id, e);
      if (known?.state === "stopped" && args.state !== "stopped") { stopped++; continue; }
      await choose(ctx, team._id, e, args.state, source, { by: user._id, person: args.person });
    }
    return { changed: args.emails.length - stopped, stopped };
  },
});
export const get = internalQuery({
  args: { token: v.string(), team: v.union(v.id("teams"), v.null()), emails: v.array(v.string()) },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "crm:read");
    return await Promise.all(args.emails.slice(0, 200).map(async (email) => { const a = await addressOf(ctx, team._id, email); return { email: normEmail(email), state: a?.state ?? ("unknown" as const), source: a?.source ?? "", at: a?.at ?? null, without: a?.without ?? [], dead: a?.dead ?? null }; }));
  },
});
