// What an email address agreed to. Nothing that counts as marketing is sent without `mayEmail` saying yes at the moment of sending.
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, member, note } from "./access";
import { felt } from "./campaign/members";
import { happen } from "./happenings";
import { csv } from "@climbos/crm/sheet";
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
export async function choose(ctx: MutationCtx, team: Id<"teams">, email: string, state: State, source: string, who: { by?: Id<"users">; person?: string; themself?: boolean; /** What it came from, such as a campaign. */ about?: string; data?: Record<string, unknown> }) {
  const id = await meet(ctx, team, email, source, who.person), a = (await ctx.db.get(id))!;
  if (a.state === state && !(who.themself && a.dead === "complained")) return id;
  if (a.state === "stopped" && !who.themself) fail("invalid", `${a.email} asked to get no more email. Only they can change that, from the link in an email or a form.`);
  const at = Date.now();
  await ctx.db.patch(id, { state, source, by: who.by, at, ...(who.themself && state === "agreed" && a.dead === "complained" ? { dead: undefined } : {}) });
  await felt(ctx, team, a.email);
  if (state !== "unknown") await happen(ctx, team, { kind: state === "agreed" ? "email.agreed" : "email.stopped", title: state === "agreed" ? "Agreed to get email" : "Stopped all email", key: `consent:${id}:${at}`, email: a.email, person: a.person ?? who.person, data: { ...who.data, source }, by: who.by, about: who.about });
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
    const { team, user } = await acting(ctx, args.token, args.team, args.state === "agreed" ? "admin" : "member", "crm:write"), source = text(args.source, "How they agreed", 200);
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

// Topics, the postal address and the stop list

/** The team's row for sending, made when it's first needed. */
export const mailingOf = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">) => await ctx.db.query("mailings").withIndex("by_team", (q) => q.eq("team", team)).unique();
export async function mailingFor(ctx: MutationCtx, team: Id<"teams">) {
  return (await mailingOf(ctx, team)) ?? (await ctx.db.get(await ctx.db.insert("mailings", { team, postal: "", addresses: [], look: Number.MAX_SAFE_INTEGER, since: Date.now(), sent: 0, bounced: 0, complained: 0 })))!;
}
const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, write = { token: v.string(), team: v.id("teams") }, MOST_TOPICS = 20;
export const topicsOf = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">) => await ctx.db.query("topics").withIndex("by_team", (q) => q.eq("team", team)).take(MOST_TOPICS);
export async function topicOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) { const known = ctx.db.normalizeId("topics", id), t = known && (await ctx.db.get(known)); if (!t || t.team !== team) fail("not_found", "That topic isn’t there any more."); return t; }

export const topics = internalQuery({ args: who, handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"); return (await topicsOf(ctx, team._id)).map((t) => ({ id: t._id, name: t.name, about: t.about, first: t.first })); } });
/** `stopped` counts to 10,000. */
export const settings = internalQuery({
  args: who,
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await mailingOf(ctx, team._id); return { postal: m?.postal ?? "", stopped: (await ctx.db.query("addresses").withIndex("by_state", (q) => q.eq("team", team._id).eq("state", "stopped")).take(10_000)).length }; },
});
export const save = internalMutation({
  args: { ...write, postal: v.string() },
  handler: async (ctx, a) => { const { team } = await acting(ctx, a.token, a.team, "admin", "crm:write"), m = await mailingFor(ctx, team._id); await ctx.db.patch(m._id, { postal: text(a.postal, "The postal address", 300, 0).replace(/[^\S\n]+/g, " ") }); return null; },
});
const clean = (a: { name: string; about: string }) => ({ name: text(a.name, "The name", 60), about: text(a.about, "The description", 200, 0) });
export const addTopic = internalMutation({
  args: { ...write, name: v.string(), about: v.string() },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "admin", "crm:write"), all = await topicsOf(ctx, team._id), t = clean(a);
    if (all.length >= MOST_TOPICS) fail("invalid", `A team can have ${MOST_TOPICS} topics.`);
    if (all.some((x) => x.name.toLowerCase() === t.name.toLowerCase())) fail("invalid", "There’s a topic with that name already.");
    return { id: await ctx.db.insert("topics", { team: team._id, ...t, first: !all.length, at: Date.now() }) };
  },
});
/** `first` makes it the one for new people. */
export const changeTopic = internalMutation({
  args: { ...write, id: v.string(), name: v.string(), about: v.string(), first: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "admin", "crm:write"), t = await topicOf(ctx, team._id, a.id), all = await topicsOf(ctx, team._id), next = clean(a);
    if (all.some((x) => x._id !== t._id && x.name.toLowerCase() === next.name.toLowerCase())) fail("invalid", "There’s a topic with that name already.");
    if (a.first) for (const x of all) if (x.first && x._id !== t._id) await ctx.db.patch(x._id, { first: false });
    await ctx.db.patch(t._id, { ...next, ...(a.first ? { first: true } : {}) });
    return null;
  },
});
export const removeTopic = internalMutation({
  args: { ...write, id: v.string() },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "admin", "crm:write"), t = await topicOf(ctx, team._id, a.id), all = await topicsOf(ctx, team._id);
    for (const state of ["draft", "asked", "scheduled", "sending", "paused"] as const) for (const c of await ctx.db.query("campaigns").withIndex("by_state", (q) => q.eq("team", team._id).eq("state", state)).take(500)) if (c.topic === t._id) fail("in_use", `The campaign “${c.name}” uses this topic. Choose another one there first.`);
    await ctx.db.delete(t._id);
    if (t.first) { const next = all.find((x) => x._id !== t._id); if (next) await ctx.db.patch(next._id, { first: true }); }
    await note(ctx, "topic.deleted", { team: team._id, user: user._id });
    return null;
  },
});
/** Turns off one kind of email for someone, such as after a phone call. Only they can turn it on again. */
export const turnOff = internalMutation({
  args: { ...write, emails: v.array(v.string()), topic: v.string() },
  handler: async (ctx, a) => {
    const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), t = await topicOf(ctx, team._id, a.topic);
    if (a.emails.length > 100) fail("invalid", "Change 100 addresses at a time.");
    for (const e of a.emails) { const id = await meet(ctx, team._id, e, "Added in climbOS"), x = (await ctx.db.get(id))!; if (!x.without.includes(t._id)) { await ctx.db.patch(id, { without: [...x.without, t._id] }); await felt(ctx, team._id, x.email); } }
    return null;
  },
});
const day = (at: number) => new Date(at).toISOString();
/** How each person agreed, or the stop list, as CSV, 1,000 at a time. */
export const log = internalQuery({
  args: { ...write, state: consent, cursor: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await member(ctx, a.token, a.team, "admin"), p = await ctx.db.query("addresses").withIndex("by_state", (q) => q.eq("team", team._id).eq("state", a.state)).paginate({ cursor: a.cursor ?? null, numItems: 1000 });
    return { csv: csv([...(a.cursor ? [] : [["Email", "State", "How", "When"]]), ...p.page.map((x) => [x.email, x.dead ?? x.state, x.source, day(x.at)])]), next: p.isDone ? null : p.continueCursor };
  },
});
export const stopList = internalQuery({
  args: { ...who, cursor: v.optional(v.string()) },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), p = await ctx.db.query("addresses").withIndex("by_state", (q) => q.eq("team", team._id).eq("state", "stopped")).order("desc").paginate({ cursor: a.cursor ?? null, numItems: 100 }); return { items: p.page.map((x) => ({ email: x.email, source: x.source, at: x.at })), next: p.isDone ? null : p.continueCursor }; },
});
/** Puts addresses on the stop list. Nobody in the team can take them off. */
export const addStops = internalMutation({
  args: { ...write, emails: v.array(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), all = [...new Set(a.emails.map(normEmail).filter(Boolean))], good = all.filter(isEmail);
    if (all.length > 500) fail("invalid", "Add 500 addresses at a time.");
    for (const e of good) await choose(ctx, team._id, e, "stopped", "Added to the stop list", { by: user._id });
    return { added: good.length, wrong: all.filter((e) => !isEmail(e)).slice(0, 50) };
  },
});
