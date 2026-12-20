// Automations: what people make, turn on and pause. What a step may be is in automationGraph.ts, how runs move in automationRuns.ts, what steps do in automationSteps.ts.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, limit, member, membership, note } from "./access";
import { setClock } from "./automationClock";
import { blank, graph as graphShape, MOST_CHAIN, orderOf, problemsOf, reach, stepWords, tidy, triggerWords, type Graph, type Problem, type Trigger } from "./automationGraph";
import { autoOf, enter, graphOf, isAbout, tellRuns, today, type Auto, type Entry } from "./automationRuns";
import { cantSend, isIn, listen } from "./automationSend";
import { filesOf, type EmailDoc } from "./campaign/letter";
import { picturesOf } from "./sending";
import { bytes, DAY, env, fail, HOUR, MINUTE, randomToken, text } from "./lib";
import { send } from "./mail";
import { happeningKind } from "./tables/shared";

const reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, writer = { token: v.string(), team: v.id("teams") }, MOST = 100;
const link = (id: string, tab = "") => `${(process.env.SITE_URL ?? "https://climbos.app").replace(/\/$/, "")}/app/automations/${id}${tab}`;

// Hearing what happens

/** How many automations led to this. Segments and tests don't say it themselves, so it's looked up. */
async function chainOf(ctx: MutationCtx, h: Doc<"happenings">, d: Record<string, unknown>) {
  if (typeof d.chain === "number") return d.chain;
  let rows: Doc<"automationSteps">[] = [];
  if (h.kind.startsWith("segment.") && h.person) rows = (await ctx.db.query("automationSteps").withIndex("by_sent", (q) => q.eq("team", h.team).eq("person", h.person)).order("desc").take(200)).filter((s) => ["segment", "add", "change", "move"].includes(s.kind) && s.at > h.at - 20 * MINUTE);
  else if ((h.kind === "site.tested" || h.kind.startsWith("problem.")) && typeof d.run === "string") rows = await ctx.db.query("automationSteps").withIndex("by_test", (q) => q.eq("test", d.run as string)).take(1);
  let chain = 0;
  for (const id of new Set(rows.map((s) => s.run))) chain = Math.max(chain, ((await ctx.db.get(id))?.chain ?? -1) + 1);
  return chain;
}
/** Called for everything that happens in a team. It wakes and stops runs, then starts the automations that listen for it. */
export const heard = internalMutation({
  args: { id: v.id("happenings") }, returns: v.null(),
  handler: async (ctx, { id }) => {
    const h = await ctx.db.get(id), d = h && (JSON.parse(h.data) as Record<string, unknown>);
    if (!h || !d || d.earlier) return null;
    if (h.kind === "record.merged" && d.kind === "person" && typeof d.record === "string" && Array.isArray(d.from)) for (const x of d.from as { id: string }[]) await ctx.scheduler.runAfter(0, internal.automationRuns.person, { team: h.team, from: x.id, to: d.record });
    await tellRuns(ctx, h, typeof d.run === "string" ? d.run : undefined);
    const l = await ctx.db.query("automations").withIndex("by_hears", (q) => q.eq("team", h.team).eq("hears", h.kind)).take(MOST);
    if (!l.length) return null;
    const chain = await chainOf(ctx, h, d), who = h.kind.startsWith("deal.") && h.deal ? h.deal : (h.person ?? h.company ?? h.deal ?? h.host ?? h.email);
    if (chain >= MOST_CHAIN || !who) return null;
    for (const a of l) {
      const t = (JSON.parse(a.entry ?? "null") as Entry | null)?.trigger;
      if (t?.kind !== "happening" || d.automation === a._id || (d.import && !t.imports)) continue;
      if (t.details.length && !t.details.some((x) => isAbout(h, x))) continue;
      if (t.fields?.length && !t.fields.some((f) => Array.isArray(d.fields) && d.fields.includes(f))) continue;
      await enter(ctx, a, { key: h.key, who, person: h.person, company: h.company, deal: h.deal, email: h.email, title: h.title, cause: h.title, data: h.kind.startsWith("invoice.") ? { ...d, invoice: h.about } : d, chain });
    }
    return null;
  },
});

// Reading

/** Ids of forms, segments, stages and teammates as people know them. */
async function namesFor(ctx: QueryCtx | MutationCtx, team: Id<"teams">, l: { trigger?: Trigger; steps?: Graph["steps"] }[]) {
  const out: Record<string, string> = {}, ids = new Set<string>();
  for (const g of l) {
    if (g.trigger?.kind === "happening") for (const x of g.trigger.details) ids.add(x);
    if (g.trigger?.kind === "quiet") for (const x of g.trigger.stages) ids.add(x);
    for (const s of g.steps ?? []) { if (s.kind === "segment" && s.segment) ids.add(s.segment); if (s.kind === "move" && s.stage) ids.add(s.stage); if ((s.kind === "task" || s.kind === "tell") && s.for !== "owner") ids.add(s.for); if (s.kind === "hear" && s.detail) ids.add(s.detail); }
  }
  for (const x of [...ids].slice(0, 300)) {
    const seg = ctx.db.normalizeId("segments", x), user = ctx.db.normalizeId("users", x), s = seg && (await ctx.db.get(seg)), u = user && (await ctx.db.get(user)), f = await ctx.db.query("forms").withIndex("by_form", (q) => q.eq("team", team).eq("form", x)).first();
    if (s && s.team === team) out[x] = s.name; else if (u && (await membership(ctx, u._id, team))) out[x] = u.name || u.email; else if (f) out[x] = f.title;
    else if (/^[A-Z][A-Z0-9_]{1,60}$/.test(x)) out[x] = x[0] + x.slice(1).toLowerCase().replace(/_/g, " "); // a stage, such as NEW_LEAD
  }
  return out;
}
/** What only the team's own data can tell: a segment, a teammate or a test that isn't there any more. */
async function gone(ctx: QueryCtx | MutationCtx, team: Id<"teams">, g: Graph): Promise<Problem[]> {
  const out: Problem[] = [], t = g.trigger;
  const segment = async (x: string) => { const id = ctx.db.normalizeId("segments", x), s = id && (await ctx.db.get(id)); return Boolean(s && s.team === team && !s.deletedAt); };
  if (g.segment && !(await segment(g.segment))) out.push({ step: null, text: "The segment that may enter isn’t there any more." });
  if (t.kind === "happening" && t.what?.startsWith("segment.")) {
    if (!t.details.length) out.push({ step: null, text: "Choose which segment." });
    for (const x of t.details) if (!(await segment(x))) out.push({ step: null, text: "The segment that starts it isn’t there any more." });
  }
  for (const s of g.steps) {
    if (s.kind === "segment" && s.segment && !(await segment(s.segment))) out.push({ step: s.id, text: "This segment isn’t there any more." });
    if (s.kind === "hear" && s.what?.startsWith("segment.") && !(s.detail && (await segment(s.detail)))) out.push({ step: s.id, text: "Choose which segment." });
    if ((s.kind === "task" || s.kind === "tell") && s.for && s.for !== "owner") { const u = ctx.db.normalizeId("users", s.for); if (!u || !(await membership(ctx, u, team))) out.push({ step: s.id, text: "The person it’s for isn’t in the team any more." }); }
    if (s.kind === "email" && s.doc) { const files = filesOf(s.doc as EmailDoc), there = await picturesOf(ctx, team, files); if (files.some((f) => !there[f])) out.push({ step: s.id, text: "One of the pictures isn’t there any more." }); }
    if (s.kind === "test" && s.like) { const r = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", s.like!)).unique(); if (!r || r.team !== team || r.deletedAt) out.push({ step: s.id, text: "The test it runs again isn’t there any more." }); else if (r.place !== "cloud" || r.signedIn) out.push({ step: s.id, text: "Only a test of a public website, without a sign-in, can be run again by itself." }); }
  }
  return out;
}
const allProblems = async (ctx: QueryCtx | MutationCtx, team: Id<"teams">, g: Graph) => [...problemsOf(g), ...(await gone(ctx, team, g))];
const segmentsIn = (g: Graph | null) => (!g ? [] : [...(g.trigger.kind === "happening" && g.trigger.what?.startsWith("segment.") ? g.trigger.details : []), ...(g.segment ? [g.segment] : []), ...g.steps.flatMap((s) => (s.kind === "segment" && s.segment ? [s.segment] : s.kind === "hear" && s.what?.startsWith("segment.") && s.detail ? [s.detail] : []))]);
const person = async (ctx: QueryCtx, id: Id<"users"> | undefined) => { const u = id && (await ctx.db.get(id)); return u ? { id: u._id as string, name: u.name || u.email } : null; };
const whole = async (ctx: QueryCtx | MutationCtx, a: Auto) => await ctx.db.query("automationCounts").withIndex("by_step", (q) => q.eq("automation", a._id).eq("step", "*")).unique();

export const list = internalQuery({
  args: reader,
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "crm:read"), l = (await ctx.db.query("automations").withIndex("by_team", (q) => q.eq("team", team._id)).order("desc").take(300)).filter((a) => !a.gone), starts = l.map((a) => JSON.parse(a.starts) as Trigger), names = await namesFor(ctx, team._id, starts.map((trigger) => ({ trigger }))), since = today(Date.now() - 30 * DAY);
    return await Promise.all(l.map(async (a, n) => {
      const days = await ctx.db.query("automationDays").withIndex("by_automation", (q) => q.eq("automation", a._id).gte("day", since)).take(40), all = await whole(ctx, a);
      return { id: a._id as string, name: a.name, state: a.state, when: triggerWords(starts[n]!, names), inside: all?.here ?? 0, finished: days.reduce((x, d) => x + d.finished, 0), emails: days.reduce((x, d) => x + d.emails, 0), lastRun: all?.last ?? null, problem: a.problem ?? null, ask: a.ask ? { by: await person(ctx, a.ask.by), at: a.ask.at } : null, changedAt: a.changedAt };
    }));
  },
});
/** Everything the canvas needs. `here` is how many people are at each step now. */
export const get = internalQuery({
  args: { ...reader, id: v.string() },
  handler: async (ctx, args) => {
    const { team, user, program } = await caller(ctx, args.token, args.team, "crm:read"), a = await autoOf(ctx, team._id, args.id), g = (await graphOf(ctx, a._id, 0))!, names = await namesFor(ctx, team._id, [g]), r = reach(g), m = user && (await membership(ctx, user._id, team._id)), admin = !program && Boolean(m && m.role !== "member");
    const counts = await ctx.db.query("automationCounts").withIndex("by_step", (q) => q.eq("automation", a._id)).take(400), mails = new Map((await ctx.db.query("stepMails").withIndex("by_step", (q) => q.eq("automation", a._id)).take(400)).map((m) => [m.step, { sent: m.sent, delivered: m.delivered, clicked: m.clicked, stopped: m.stopped, bounced: m.bounced, complained: m.complained, failed: m.failed, left: m.left }])), order = orderOf(g);
    return {
      id: a._id as string, name: a.name, state: a.state, rev: a.rev, graph: g, names, /** The draft isn't what is published. */ changed: a.liveRev !== a.rev, version: a.live ?? null, problems: await allProblems(ctx, team._id, g), reach: r,
      /** Everything is filled in, but it can't be turned on yet. */ blocked: r.emails ? await cantSend(ctx, team._id) : null, /** Why climbOS paused it. */ problem: a.problem ?? null,
      words: { when: triggerWords(g.trigger, names), steps: Object.fromEntries(g.steps.map((s) => [s.id, { n: order.indexOf(s.id) + 2, words: stepWords(s, names) }])) },
      counts: Object.fromEntries(counts.filter((c) => c.step !== "*").map((c) => [c.step, { here: c.here, done: c.done, skipped: c.skipped, failed: c.failed, ways: c.ways, /** What came of its emails. */ mail: mails.get(c.step) ?? null }])), inside: counts.find((c) => c.step === "*")?.here ?? 0,
      tested: a.tested ? { at: a.tested.at, name: a.tested.name, by: await person(ctx, a.tested.by), /** Not changed since. */ fresh: a.tested.rev === a.rev } : null,
      ask: a.ask ? { by: await person(ctx, a.ask.by), of: await person(ctx, a.ask.of), note: a.ask.note, at: a.ask.at } : null, back: a.back ? { by: await person(ctx, a.back.by), why: a.back.why, at: a.back.at } : null, yes: a.yes ? { by: await person(ctx, a.yes.by), at: a.yes.at } : null,
      can: { /** Turning it on is theirs to decide. */ approve: admin || !r.needsYes, resume: a.state === "paused" && a.liveRev === a.rev && (admin || !a.problem) },
      door: g.trigger.kind === "hook" ? `${env("CONVEX_SITE_URL")}/in/automation/${a.door}` : null, /** What another app checks our messages with. */ secret: admin && r.calls.length ? a.secret : null, by: await person(ctx, a.by), at: a.at, changedAt: a.changedAt,
    };
  },
});

// Making and changing

const named = (s: string) => text(s, "The name", 100), startsOf = (t: Trigger) => JSON.stringify({ ...t, filter: undefined });
export async function make(ctx: MutationCtx, team: Id<"teams">, by: Id<"users">, name: string, g: Graph) {
  if ((await ctx.db.query("automations").withIndex("by_team", (q) => q.eq("team", team)).take(400)).filter((a) => !a.gone).length >= MOST) fail("invalid", `A team can have ${MOST} automations. Delete some you don’t use.`);
  const now = Date.now(), body = tidy(g), id = await ctx.db.insert("automations", { team, name: named(name), state: "draft", rev: 1, starts: startsOf(body.trigger), door: randomToken(24), secret: `whsec_${btoa(String.fromCharCode(...bytes(32)))}`, by, at: now, changedAt: now });
  await ctx.db.insert("automationGraphs", { team, automation: id, version: 0, body: JSON.stringify(body), by, at: now });
  return id;
}
export const create = internalMutation({
  args: { ...writer, name: v.optional(v.string()), graph: v.optional(graphShape), zone: v.optional(v.string()) },
  handler: async (ctx, a) => { const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"); return { id: (await make(ctx, team._id, user._id, a.name ?? "New automation", a.graph ?? blank(a.zone))) as string }; },
});
/** Saves the draft. `rev` is the one it was read with, so two people can't overwrite each other. The published version stays as it is. */
export const save = internalMutation({
  args: { ...writer, id: v.string(), rev: v.number(), name: v.optional(v.string()), graph: v.optional(graphShape) },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id), now = Date.now();
    if (args.name !== undefined) await ctx.db.patch(a._id, { name: named(args.name), changedAt: now });
    const row = (await ctx.db.query("automationGraphs").withIndex("by_version", (q) => q.eq("automation", a._id).eq("version", 0)).unique())!;
    let g = JSON.parse(row.body) as Graph, rev = a.rev;
    if (args.graph) {
      if (a.state === "on") fail("invalid", "This automation is on. Pause it to change it.");
      if (a.state === "asked") fail("invalid", "It waits for approval. Take the request back to change it.");
      if (a.rev !== args.rev) fail("changed", "Someone else changed this automation. Open it again to see it as it is now.");
      const body = JSON.stringify((g = tidy(args.graph)));
      if (body !== row.body) { rev++; await ctx.db.patch(row._id, { body, by: user._id, at: now }); await ctx.db.patch(a._id, { rev, starts: startsOf(g.trigger), back: undefined, changedAt: now }); }
    }
    return { rev, problems: await allProblems(ctx, team._id, g) };
  },
});
export const copy = internalMutation({
  args: { ...writer, id: v.string() },
  handler: async (ctx, args) => { const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id); return { id: (await make(ctx, team._id, user._id, `Copy of ${a.name}`.slice(0, 100), (await graphOf(ctx, a._id, 0))!)) as string }; },
});
/** Everyone inside stops where they are, and the history goes too. */
export const remove = internalMutation({
  args: { ...writer, id: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id), inside = (await whole(ctx, a))?.here ?? 0;
    await listen(ctx, team._id, a._id, a.live ? segmentsIn(await graphOf(ctx, a._id, a.live)) : [], []);
    await ctx.db.patch(a._id, { gone: true, state: "paused", hears: undefined, nextAt: undefined, looking: undefined, entry: undefined, changedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.automationRuns.wipe, { automation: a._id });
    await note(ctx, `Deleted the automation ${a.name}`, { team: team._id, user: user._id });
    return { inside };
  },
});

// Turning on

async function ready(ctx: MutationCtx, team: Id<"teams">, a: Auto, rev: number) {
  if (a.rev !== rev) fail("changed", "This automation was changed since you opened it. Look at it again first.");
  if (a.state === "on") fail("invalid", "This automation is on already.");
  const g = (await graphOf(ctx, a._id, 0))!, problems = await allProblems(ctx, team, g), r = reach(g), no = r.emails ? await cantSend(ctx, team) : null;
  if (problems.length) fail("not_ready", problems.length === 1 ? problems[0]!.text : `${problems.length} things need fixing first. The first one: ${problems[0]!.text}`);
  if (no) fail("not_set_up", no);
  return { g, r };
}
/** A member asks for a yes to exactly this version. `of` is the admin they ask. Without one it goes to the owner and every admin. */
export const ask = internalMutation({
  args: { ...writer, id: v.string(), rev: v.number(), of: v.optional(v.id("users")), note: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id);
    if (a.state === "asked") fail("invalid", "Someone asked already. It waits for an admin.");
    const { r } = await ready(ctx, team._id, a, args.rev), admins = (await ctx.db.query("members").withIndex("by_team_user", (q) => q.eq("team", team._id)).take(500)).filter((m) => m.role !== "member" && (!args.of || m.user === args.of)), words = (args.note ?? "").trim().slice(0, 1000);
    if (!admins.length) fail("invalid", "Choose an admin of this team.");
    await limit(ctx, `automationAsk:${user._id}`, 20, HOUR);
    await ctx.db.patch(a._id, { state: "asked", ask: { by: user._id, of: args.of, note: words, at: Date.now() }, back: undefined, changedAt: Date.now() });
    const name = user.name || user.email, does = [r.emails ? `sends up to ${r.emails === 1 ? "1 email" : `${r.emails} emails`} to each person` : "", r.calls.length ? `sends data to ${r.calls.join(", ")}` : "", r.tests ? "starts website tests, which use credit" : ""].filter(Boolean).join(", ");
    for (const m of admins.slice(0, 10)) { const u = await ctx.db.get(m.user); if (u && u._id !== user._id) await send(ctx, u.email, `${name} asks you to turn on “${a.name}”`, `${name} made an automation in climbOS and asks you to turn it on.${does ? `\n\nIt ${does}.` : ""}${words ? `\n\nTheir note: ${words}` : ""}\n\nLook at it and decide:\n${link(a._id)}`); }
    return null;
  },
});
const before = (a: Auto) => (a.live ? ("paused" as const) : ("draft" as const));
export const withdraw = internalMutation({
  args: { ...writer, id: v.string() },
  handler: async (ctx, args) => { const { team } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id); if (a.state !== "asked") fail("invalid", "Nobody asked for approval."); await ctx.db.patch(a._id, { state: before(a), ask: undefined, changedAt: Date.now() }); return null; },
});
/** An admin says what to change first. */
export const sendBack = internalMutation({
  args: { ...writer, id: v.string(), why: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await member(ctx, args.token, args.team, "admin"), a = await autoOf(ctx, team._id, args.id), why = text(args.why, "The reason", 1000);
    if (a.state !== "asked" || !a.ask) fail("invalid", "Nobody asked for approval.");
    await ctx.db.patch(a._id, { state: before(a), ask: undefined, back: { by: user._id, why, at: Date.now() }, changedAt: Date.now() });
    const u = await ctx.db.get(a.ask.by);
    if (u && u._id !== user._id && (await membership(ctx, u._id, team._id))) await send(ctx, u.email, `“${a.name}” needs a change first`, `${user.name || user.email} looked at your automation and wrote:\n\n${why}\n\n${link(a._id)}`);
    return null;
  },
});
/**
 * Turns on exactly the draft numbered `rev`. When it sends email, calls another app or spends credit, only an admin can, signed in to climbOS itself.
 * The draft becomes a version that never changes. People who are inside stay on the version they began with.
 */
export const approve = internalMutation({
  args: { ...writer, id: v.string(), rev: v.number() },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id), { g, r } = await ready(ctx, team._id, a, args.rev), now = Date.now();
    if (r.needsYes || a.problem) { if (args.token.startsWith("cos_")) fail("forbidden", "Turning this on needs an admin’s yes in climbOS itself."); await member(ctx, args.token, args.team, "admin"); }
    const version = (a.live ?? 0) + 1, entry: Entry = { trigger: g.trigger, again: g.again, segment: g.segment, perDay: g.perDay, zone: g.zone, stops: g.stops };
    await ctx.db.insert("automationGraphs", { team: team._id, automation: a._id, version, body: JSON.stringify(g), by: user._id, at: now });
    await listen(ctx, team._id, a._id, a.live ? segmentsIn(await graphOf(ctx, a._id, a.live)) : [], segmentsIn(g));
    await ctx.db.patch(a._id, { live: version, liveRev: a.rev, yes: { by: user._id, at: now }, entry: JSON.stringify(entry), ask: undefined, back: undefined, looking: undefined });
    await turnOn(ctx, (await ctx.db.get(a._id))!);
    await note(ctx, `Turned on the automation ${a.name}, version ${version}`, { team: team._id, user: user._id });
    const u = a.ask && a.ask.by !== user._id ? await ctx.db.get(a.ask.by) : null;
    if (u && (await membership(ctx, u._id, team._id))) await send(ctx, u.email, `“${a.name}” is on`, `${user.name || user.email} said yes to your automation. It’s on now.\n\n${link(a._id)}`);
    return { version };
  },
});
async function turnOn(ctx: MutationCtx, a: Auto) {
  const e = JSON.parse(a.entry!) as Entry, t = e.trigger, now = Date.now();
  await ctx.db.patch(a._id, { state: "on", problem: undefined, hears: t.kind === "happening" ? t.what : undefined, changedAt: now });
  // Someone looked at what went wrong today, so today's counting starts over.
  if (a.problem) { const d = await ctx.db.query("automationDays").withIndex("by_automation", (q) => q.eq("automation", a._id).eq("day", today(now))).unique(); if (d) await ctx.db.patch(d._id, { passed: { started: d.started, failed: d.failed } }); }
  await setClock(ctx, a, e, now);
  await ctx.scheduler.runAfter(0, internal.automationRuns.release, { automation: a._id });
}
/** Nobody new enters, and everyone inside waits where they are. */
export const pause = internalMutation({
  args: { ...writer, id: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id);
    if (a.state !== "on") fail("invalid", "This automation isn’t on.");
    await ctx.db.patch(a._id, { state: "paused", hears: undefined, nextAt: undefined, changedAt: Date.now() });
    await note(ctx, `Paused the automation ${a.name}`, { team: team._id, user: user._id });
    return { inside: (await whole(ctx, a))?.here ?? 0 };
  },
});
/** Goes on with the version that was approved. After a change it needs a new yes. */
export const resume = internalMutation({
  args: { ...writer, id: v.string() },
  handler: async (ctx, args) => {
    const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id);
    if (a.state !== "paused" || !a.live) fail("invalid", "This automation isn’t paused.");
    if (a.liveRev !== a.rev) fail("changed", "It was changed since it was last on. Turn it on again, so the change gets a yes.");
    if (a.problem) await member(ctx, args.token, args.team, "admin");
    const g = (await graphOf(ctx, a._id, a.live))!, missing = await gone(ctx, team._id, g), no = reach(g).emails ? await cantSend(ctx, team._id) : null;
    if (missing.length) fail("not_ready", missing[0]!.text);
    if (no) fail("not_set_up", no);
    await turnOn(ctx, a);
    await note(ctx, `Resumed the automation ${a.name}`, { team: team._id, user: user._id });
    return null;
  },
});

// For the actions

export const draft = internalQuery({
  args: { token: v.string(), team: v.id("teams"), id: v.string() },
  handler: async (ctx, args) => { const { team } = await caller(ctx, args.token, args.team, "crm:read"), a = await autoOf(ctx, team._id, args.id), graph = (await graphOf(ctx, a._id, 0))!; return { id: a._id, name: a.name, rev: a.rev, graph, by: a.yes?.by ?? a.by, segments: await namesFor(ctx, team._id, [graph]) }; },
});
export const testedBy = internalMutation({
  args: { ...writer, id: v.string(), rev: v.number(), name: v.string() },
  handler: async (ctx, args) => { const { team, user } = await acting(ctx, args.token, args.team, "member", "crm:write"), a = await autoOf(ctx, team._id, args.id); if (a.rev === args.rev) await ctx.db.patch(a._id, { tested: { rev: a.rev, name: args.name.slice(0, 200), by: user._id, at: Date.now() } }); return null; },
});
export const inside = internalQuery({ args: { team: v.id("teams"), segment: v.string(), person: v.string() }, handler: async (ctx, a) => await isIn(ctx, a.team, a.segment, a.person) });
/** How often something happened in the last 90 days. */
export const happened = internalQuery({
  args: { ...reader, what: happeningKind, details: v.array(v.string()), once: v.boolean() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), who = new Set<string>(); let n = 0, read = 0, size = 0;
    for await (const h of ctx.db.query("happenings").withIndex("by_kind", (q) => q.eq("team", team._id).eq("kind", a.what).gte("at", Date.now() - 90 * DAY)).order("desc")) {
      if (++read > 10_000 || (size += h.data.length + 400) > 8_000_000) return { n: a.once ? who.size : n, more: true };
      const d = JSON.parse(h.data) as Record<string, unknown>;
      if (d.earlier || d.import || (a.details.length && !a.details.some((x) => isAbout(h, x)))) continue;
      n++; who.add(h.person ?? h.deal ?? h.company ?? h.email ?? h._id);
    }
    return { n: a.once ? who.size : n, more: false };
  },
});
