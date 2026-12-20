// How an automation's runs move. A run is a row, and each step schedules the next. What a step did is written in the same breath as the move to the next one, so nothing is done twice and nothing is forgotten.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "./_generated/server";
import { acting, caller, membership } from "./access";
import { DID, MOST_CHAIN, nextAt, momentOf, orderOf, stepWords, TITLE_OF_WAY, waitFor, waysOf, type Graph, type Step } from "./automationGraph";
import { sendOne, takeOut } from "./automationSend";
import { mayEmail } from "./consent";
import { happen } from "./happenings";
import { bytes, DAY, fail, HOUR, MINUTE } from "./lib";
import { send } from "./mail";
import { modelsOf } from "./models";
import { DOLLAR } from "./money";
import { startRuns } from "./runs";
import { runState } from "./tables/automations";
import { happeningKind } from "./tables/shared";

/** Waits between tries when something outside fails. After the last one the run stops and says why. */
export const TRIES = [MINUTE, 5 * MINUTE, 30 * MINUTE, 2 * HOUR, 6 * HOUR];
/** Work that hasn't answered by then was cut off. A Convex action lives at most 10 minutes. */
const LEASE = 11 * MINUTE, TEAM_DAY = 5000, KEPT = 90 * DAY, site = () => process.env.SITE_URL ?? "https://climbos.app";
export type Auto = Doc<"automations">;
export type Run = Doc<"automationRuns">;
type Row = Doc<"automationSteps">;
/** What is kept beside an automation while it's on, so a happening needn't read its steps. */
export type Entry = Pick<Graph, "trigger" | "again" | "segment" | "perDay" | "zone"> & { stops: Graph["stops"] };

export const today = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);
/** A random id in the shape every other part accepts. */
export function uuid() { const b = [...bytes(16)].map((x, n) => (n === 6 ? (x & 15) | 64 : n === 8 ? (x & 63) | 128 : x).toString(16).padStart(2, "0")).join(""); return `${b.slice(0, 8)}-${b.slice(8, 12)}-${b.slice(12, 16)}-${b.slice(16, 20)}-${b.slice(20)}`; }
export async function graphOf(ctx: QueryCtx | MutationCtx, automation: Id<"automations">, version: number): Promise<Graph | null> {
  const g = await ctx.db.query("automationGraphs").withIndex("by_version", (q) => q.eq("automation", automation).eq("version", version)).unique();
  return g && (JSON.parse(g.body) as Graph);
}

// Counting

const dayOf = async (ctx: MutationCtx, a: Pick<Auto, "_id" | "team">) => {
  const day = today(), old = await ctx.db.query("automationDays").withIndex("by_automation", (q) => q.eq("automation", a._id).eq("day", day)).unique();
  return old ?? (await ctx.db.get(await ctx.db.insert("automationDays", { team: a.team, automation: a._id, day, started: 0, finished: 0, stopped: 0, failed: 0, emails: 0 })))!;
};
async function count(ctx: MutationCtx, r: Pick<Run, "team" | "automation">, step: string, add: { here?: number; done?: number; skipped?: number; failed?: number; way?: string }) {
  const old = await ctx.db.query("automationCounts").withIndex("by_step", (q) => q.eq("automation", r.automation).eq("step", step)).unique();
  const c = old ?? { here: 0, done: 0, skipped: 0, failed: 0, ways: {} as Record<string, number> };
  const next = { here: Math.max(0, c.here + (add.here ?? 0)), done: c.done + (add.done ?? 0), skipped: c.skipped + (add.skipped ?? 0), failed: c.failed + (add.failed ?? 0), ways: add.way ? { ...c.ways, [add.way]: (c.ways[add.way] ?? 0) + 1 } : c.ways, last: Date.now() };
  if (old) await ctx.db.patch(old._id, next); else await ctx.db.insert("automationCounts", { team: r.team, automation: r.automation, step, ...next });
}

// Starting

export type Cause = { key: string; who: string; person?: string; company?: string; deal?: string; email?: string; title: string; cause: string; data: Record<string, unknown>; chain: number };
/** Whether this one may enter now: not inside already, and not too soon after the last time. */
async function mayEnter(ctx: MutationCtx, a: Auto, e: Entry, who: string, key: string, but?: Id<"automationRuns">) {
  const seen = await ctx.db.query("automationSeen").withIndex("by_who", (q) => q.eq("automation", a._id).eq("who", who)).unique();
  if (!seen) return true;
  const last = await ctx.db.get(seen.run);
  return seen.key !== key && (!last || last._id === but || (last.status !== "active" && last.status !== "checking")) && e.again !== null && seen.at + e.again * DAY <= Date.now();
}
/** Lets one in, once for each key. Who it is and whether they match is looked up right after. */
export async function enter(ctx: MutationCtx, a: Auto, c: Cause) {
  const e = JSON.parse(a.entry ?? "null") as Entry | null;
  if (!e || a.state !== "on" || a.live === undefined || c.chain >= MOST_CHAIN) return null;
  if (await ctx.db.query("automationRuns").withIndex("by_key", (q) => q.eq("automation", a._id).eq("key", c.key)).first()) return null;
  if (!(await mayEnter(ctx, a, e, c.who, c.key))) return null;
  const data = JSON.stringify(c.data), now = Date.now();
  const run = await ctx.db.insert("automationRuns", {
    team: a.team, automation: a._id, version: a.live, key: c.key, who: c.who, person: c.person, company: c.company, deal: c.deal, email: c.email, title: c.title.slice(0, 200), cause: c.cause.slice(0, 300), data: data.length > 8000 ? "{}" : data,
    chain: c.chain, status: "checking", turn: 0, next: now + LEASE, tries: 0, held: false, emails: 0, at: now,
  });
  await ctx.scheduler.runAfter(0, internal.automationSteps.look, { run, turn: 0 });
  return run;
}
/** Pauses it and tells the team's owner and whoever said yes. */
export async function runaway(ctx: MutationCtx, a: Auto, why: string) {
  if (a.state !== "on") return;
  await ctx.db.patch(a._id, { state: "paused", hears: undefined, nextAt: undefined, problem: why, changedAt: Date.now() });
  const team = await ctx.db.get(a.team);
  for (const id of new Set([team?.owner, a.yes?.by, a.by])) { const u = id && (await ctx.db.get(id)); if (u && !u.suspended && (await membership(ctx, u._id, a.team))) await send(ctx, u.email, `climbOS paused the automation “${a.name}”`, `${why}\n\nNobody new enters it, and everyone inside waits where they are. Look at what happened, then turn it on again or leave it off:\n${site()}/app/automations/${a._id}?tab=runs`); }
}
/** The answer of `automationSteps.look`: they match, or they don't. */
export const looked = internalMutation({
  args: { run: v.id("automationRuns"), turn: v.number(), ok: v.boolean(), person: v.optional(v.string()), company: v.optional(v.string()), title: v.optional(v.string()), email: v.optional(v.string()) },
  handler: async (ctx, { run: id, turn, ok, ...found }) => {
    const r = await ctx.db.get(id), a = r && (await ctx.db.get(r.automation));
    if (!r || r.status !== "checking" || r.turn !== turn) return null;
    // Known by the address only until now. From here on they count as the person, so "once each" holds.
    if (found.person && r.who === r.email) { r.who = found.person; await ctx.db.patch(r._id, { who: r.who }); }
    const e = JSON.parse(a?.entry ?? "null") as Entry | null, g = a && (await graphOf(ctx, a._id, r.version));
    if (!a || a.gone || !e || !g || !ok || !(await mayEnter(ctx, a, e, r.who, r.key, r._id))) { await ctx.db.delete(r._id); return null; }
    if (a.state !== "on") { await ctx.db.patch(r._id, { held: true, next: undefined, turn: turn + 1 }); return null; }
    const day = await dayOf(ctx, a), all = (await ctx.db.query("automationDays").withIndex("by_team", (q) => q.eq("team", a.team).eq("day", day.day)).take(200)).reduce((n, d) => n + d.started - (d.passed?.started ?? 0), 0), mine = day.started - (day.passed?.started ?? 0);
    // The one that is too many isn't lost. It waits with the others until a person has looked.
    if (mine >= e.perDay || all >= TEAM_DAY) {
      await ctx.db.patch(r._id, { held: true, next: undefined, turn: turn + 1 });
      await runaway(ctx, a, mine >= e.perDay ? `${mine.toLocaleString("en")} entered today, which is the most you allow in a day.` : `${all.toLocaleString("en")} entered this team’s automations today, which is the most climbOS allows in a day.`);
      return null;
    }
    const now = Date.now(), seen = await ctx.db.query("automationSeen").withIndex("by_who", (q) => q.eq("automation", a._id).eq("who", r.who)).unique();
    if (seen) await ctx.db.patch(seen._id, { run: r._id, key: r.key, at: now }); else await ctx.db.insert("automationSeen", { team: a.team, automation: a._id, who: r.who, key: r.key, run: r._id, at: now });
    await ctx.db.patch(day._id, { started: day.started + 1 });
    await count(ctx, r, "*", { here: 1 });
    const about = { person: found.person ?? r.person, company: found.company ?? r.company, title: (found.title ?? r.title).slice(0, 200), email: found.email ?? r.email };
    await ctx.db.patch(r._id, { ...about, status: "active", step: undefined, turn: turn + 1, tries: 0, next: now + LEASE });
    await happen(ctx, a.team, { kind: "automation.started", title: `Entered ${a.name}`, key: `run:${r._id}:started`, person: about.person, company: about.company, deal: r.deal, email: about.email, about: a._id, data: { automation: a._id, run: r._id, chain: r.chain + 1 } });
    await arrive(ctx, (await ctx.db.get(r._id))!, g, g.first);
    return null;
  },
});

// Moving

/** Puts the run at a step, or ends it, and starts that step right after. */
async function arrive(ctx: MutationCtx, r: Run, g: Graph, to: string | null) {
  const s = to === null ? undefined : g.steps.find((x) => x.id === to);
  if (!s) return await end(ctx, r, "finished");
  await count(ctx, r, s.id, { here: 1 });
  const turn = r.turn + 1;
  await ctx.db.patch(r._id, { step: s.id, turn, next: Date.now() + LEASE, tries: 0, waits: undefined, why: undefined });
  await ctx.scheduler.runAfter(0, internal.automationRuns.turn, { run: r._id, turn });
}
const rowOf = async (ctx: QueryCtx | MutationCtx, r: Run) => (await ctx.db.query("automationSteps").withIndex("by_run", (q) => q.eq("run", r._id)).order("desc").first());
type State = "done" | "skipped" | "failed";
async function close(ctx: MutationCtx, r: Run, row: Row, state: State, why: string, more: { way?: string; sent?: number; test?: string } = {}) {
  await ctx.db.patch(row._id, { state, why: why.slice(0, 500), endedAt: Date.now(), person: r.person, ...more });
  await count(ctx, r, row.step, { here: -1, [state]: 1, way: more.way });
}
/** The step is over: writes what it did and goes on to the next one. */
async function pass(ctx: MutationCtx, r: Run, g: Graph, row: Row, state: "done" | "skipped", why: string, o: { way?: string; to?: string | null; sent?: number; test?: string } = {}) {
  const s = g.steps.find((x) => x.id === row.step)!;
  await close(ctx, r, row, state, why, { way: o.way, sent: o.sent, test: o.test });
  await arrive(ctx, r, g, o.to !== undefined ? o.to : (waysOf(s)[0] ?? null));
}
/** Ends a run. Whatever was planned for it finds it ended and does nothing. */
export async function end(ctx: MutationCtx, r: Run, status: "finished" | "stopped" | "failed", why?: string) {
  if (r.status !== "active") { if (r.status === "checking") await ctx.db.delete(r._id); return; }
  const now = Date.now(), row = await rowOf(ctx, r), open = row?.state === "working" ? row : null, a = await ctx.db.get(r.automation);
  if (open) await close(ctx, r, open, status === "failed" ? "failed" : "skipped", why ?? "");
  else if (r.step && row?.step !== r.step) await count(ctx, r, r.step, { here: -1 }); // it arrived and hadn't begun
  await ctx.db.patch(r._id, { status, why, next: undefined, waits: undefined, held: false, turn: r.turn + 1, endedAt: now });
  await count(ctx, r, "*", { here: -1, ...(status === "finished" ? { done: 1 } : status === "failed" ? { failed: 1 } : { skipped: 1 }) });
  if (!a || a.gone) return;
  const day = await dayOf(ctx, a), failed = day.failed + (status === "failed" ? 1 : 0);
  await ctx.db.patch(day._id, { [status]: day[status] + 1 });
  if (status === "finished") await happen(ctx, r.team, { kind: "automation.finished", title: `Finished ${a.name}`, key: `run:${r._id}:finished`, person: r.person, company: r.company, deal: r.deal, email: r.email, about: a._id, data: { automation: a._id, run: r._id, chain: r.chain + 1 } });
  const bad = failed - (day.passed?.failed ?? 0);
  if (status === "failed" && bad >= 25 && bad * 2 >= day.started - (day.passed?.started ?? 0)) await runaway(ctx, a, `${bad} runs didn’t finish today. The last one said: ${why ?? "nothing"}`);
}

/** Does the step a run is at. Steps that only need climbOS's own data are done here, the others in `automationSteps.act`. */
export const turn = internalMutation({
  args: { run: v.id("automationRuns"), turn: v.number() },
  handler: async (ctx, { run, turn: now }) => {
    const r = await ctx.db.get(run);
    if (!r || r.status !== "active" || r.turn !== now) return null;
    const a = await ctx.db.get(r.automation), team = await ctx.db.get(r.team);
    if (!a || a.gone || !team || team.deletedAt) return await end(ctx, r, "stopped", "The automation was deleted.").then(() => null);
    if (a.state !== "on") { await ctx.db.patch(r._id, { held: true, next: undefined, turn: now + 1 }); return null; }
    const g = await graphOf(ctx, a._id, r.version), s = g?.steps.find((x) => x.id === r.step), t = Date.now();
    if (!g || !s) return await end(ctx, r, "failed", "This version of the automation isn’t there any more.").then(() => null);
    const last = await rowOf(ctx, r);
    let row = last?.step === s.id ? last : null;
    const fresh = !row;
    row ??= (await ctx.db.get(await ctx.db.insert("automationSteps", { team: r.team, automation: r.automation, run: r._id, n: (last?.n ?? 0) + 1, step: s.id, kind: s.kind, state: "working", uuid: uuid(), tries: 0, why: "", at: t })))!;
    /** Sleeps until then. The clock wakes it too, should this call get lost. */
    const sleep = async (until: number, waits?: string) => {
      await ctx.db.patch(row._id, { until }); await ctx.db.patch(r._id, { next: until, turn: now + 1, waits });
      await ctx.scheduler.runAt(until, internal.automationRuns.turn, { run: r._id, turn: now + 1 }); return null;
    };
    switch (s.kind) {
      case "stop": await close(ctx, r, row, "done", "Stopped here"); await end(ctx, r, "finished"); return null;
      case "wait": case "until": {
        const until = row.until ?? (s.kind === "wait" ? t + waitFor(s) : s.on ? momentOf(s.on, s.time, g.zone) : nextAt(s.time, g.zone, t, s.days?.length ? (d) => s.days!.includes(d.getUTCDay()) : undefined));
        if (until > t) return await sleep(until);
        await pass(ctx, r, g, row, "done", s.kind === "until" && s.on && fresh ? "That time had passed already" : stepWords(s).replace(/^Wait/, "Waited")); return null;
      }
      case "hear": {
        // It may have happened between the email and this step.
        if (fresh && (await heardSince(ctx, r, s)) || row.way === "next") { await pass(ctx, r, g, row, "done", `It happened: ${DID[s.what!]}`, { way: "next", to: s.next }); return null; }
        const until = row.until ?? t + s.days * DAY;
        if (until > t) return await sleep(until, s.what);
        await pass(ctx, r, g, row, "done", `It didn’t happen in time: ${DID[s.what!]}`, { way: "late", to: s.late }); return null;
      }
      case "split": {
        let at = Math.random() * 100, n = 0;
        while (n < s.parts.length - 1 && at >= s.parts[n]!.share) at -= s.parts[n++]!.share;
        await pass(ctx, r, g, row, "done", `Went to part ${n + 1} of ${s.parts.length} (${s.parts[n]!.share}%)`, { way: String(n), to: s.parts[n]!.next }); return null;
      }
      case "test": {
        try { await pass(ctx, r, g, row, "done", ...(await testAgain(ctx, a, team, s))); }
        catch (e) { if (!(e instanceof ConvexError)) throw e; await end(ctx, r, "failed", said(e)); }
        return null;
      }
    }
    // Work outside. If nobody answers before the lease ends, the clock comes back here and does it again with the same id.
    if (row.tries > TRIES.length) return await end(ctx, r, "failed", r.why ?? "climbOS was cut off while doing this, again and again.").then(() => null);
    await ctx.db.patch(row._id, { tries: row.tries + 1 });
    await ctx.db.patch(r._id, { turn: now + 1, next: t + LEASE });
    await ctx.scheduler.runAfter(0, internal.automationSteps.act, { run: r._id, turn: now + 1 });
    return null;
  },
});
const said = (e: { data: unknown }) => { const d = e.data; return (typeof d === "string" ? (JSON.parse(d) as { message: string }) : (d as { message: string })).message; };
/** The same website, visitors and settings as an earlier test. Made together with the step's own note, so it can't start twice. */
async function testAgain(ctx: MutationCtx, a: Auto, team: Doc<"teams">, s: Extract<Step, { kind: "test" }>): Promise<[string, { test: string }]> {
  const old = await ctx.db.query("runs").withIndex("by_uuid", (q) => q.eq("uuid", s.like!)).unique(), by = a.yes?.by ?? a.by;
  if (!old || old.team !== team._id || old.deletedAt) fail("not_found", "The test it runs again was deleted. Choose another one.");
  if (old.place !== "cloud" || old.signedIn) fail("invalid", "Only a test of a public website, without a sign-in, can be run again by itself.");
  if (!(await membership(ctx, by, team._id))) fail("forbidden", "The person who turned this on isn’t in the team any more. Someone else has to turn it on again.");
  const { use } = await modelsOf(ctx, team), id = uuid(), now = Date.now(), limit = Math.min(s.limit ?? old.limit, old.limit), { condition: _, situations: __, ...setup } = (JSON.parse(old.body) as { setup: Record<string, unknown> }).setup;
  const body = { id, date: new Date(now).toISOString().replace(/\.\d+Z$/, "Z"), setup: { ...setup, spendLimit: limit / DOLLAR, visitorModel: use.visitors, reportModel: use.report, prepareModel: use.prepare, situationModel: use.situations, checkModel: use.check }, status: "running", visits: [], spent: 0 };
  await startRuns(ctx, team, by, [{ uuid: id, body: JSON.stringify(body), host: old.host, visitors: old.visitors, limit, date: now, source: "schedule", place: "cloud", kind: old.kind ?? "full", folder: old.folder }]);
  return [`Started a test of ${old.host}`, { test: id }];
}

// What an action found out or did

const effect = v.union(
  v.object({ do: v.literal("way"), way: v.union(v.literal("yes"), v.literal("no")) }),
  v.object({ do: v.literal("tell"), to: v.string(), subject: v.string(), text: v.string() }),
  v.object({ do: v.literal("email"), to: v.string(), texts: v.record(v.string(), v.string()) }),
  v.object({ do: v.literal("out"), segment: v.string() }),
  /** Done outside already. `made` is what the step added. */
  v.object({ do: v.literal("done"), made: v.optional(v.object({ person: v.optional(v.string()), company: v.optional(v.string()), deal: v.optional(v.string()) })) }),
);
/** The step worked. Emails, notices and segment changes are made here, together with the note that they were. */
export const did = internalMutation({
  args: { run: v.id("automationRuns"), turn: v.number(), effect, why: v.string(), title: v.optional(v.string()) },
  handler: async (ctx, { run, turn: now, effect: x, why, title }) => {
    let r = await ctx.db.get(run);
    const row = r && (await rowOf(ctx, r)), a = r && (await ctx.db.get(r.automation));
    if (!r || !a || !row || r.status !== "active" || r.turn !== now || row.state !== "working" || row.step !== r.step) return null;
    const g = (await graphOf(ctx, a._id, r.version))!, s = g.steps.find((y) => y.id === row.step)!;
    const made = x.do === "done" ? x.made : undefined, about = { ...(title ? { title: title.slice(0, 200) } : {}), ...(made?.person && !r.person ? { person: made.person } : {}), ...(made?.company && !r.company ? { company: made.company } : {}), ...(made?.deal && !r.deal ? { deal: made.deal } : {}) };
    if (Object.keys(about).length) { await ctx.db.patch(r._id, about); r = { ...r, ...about }; }
    if (x.do === "done") return await pass(ctx, r, g, row, "done", why).then(() => null);
    if (x.do === "way" && s.kind === "check") return await pass(ctx, r, g, row, "done", why, { way: x.way, to: s[x.way] }).then(() => null);
    // Paused while this was being worked out: nothing goes out. Continuing does the step again.
    if (a.state !== "on") { await ctx.db.patch(r._id, { held: true, next: undefined, turn: now + 1 }); return null; }
    if (x.do === "tell") { await send(ctx, x.to, x.subject, x.text); return await pass(ctx, r, g, row, "done", why).then(() => null); }
    if (x.do === "out") { if (r.person) await takeOut(ctx, r.team, x.segment, r.person); return await pass(ctx, r, g, row, "done", why).then(() => null); }
    if (x.do === "email" && s.kind === "email") {
      const no = await holdBack(ctx, r, g, x.to, s.topic);
      if (no && "stop" in no) { await end(ctx, r, "stopped", no.stop); return null; }
      if (no) return await pass(ctx, r, g, row, "skipped", no.skip).then(() => null);
      const out = await sendOne(ctx, { team: r.team, key: row.uuid, person: r.person!, email: x.to, subject: s.subject, doc: s.doc as unknown, text: s.text, from: s.from, topic: s.topic, texts: x.texts, by: a.yes?.by ?? a.by, automation: a._id, name: a.name, run: r._id, chain: r.chain + 1 });
      if ("later" in out) { await later(ctx, r, out.why, out.later); return null; }
      if ("failed" in out) { await end(ctx, r, "failed", out.failed); return null; }
      if ("skipped" in out) return await pass(ctx, r, g, row, "skipped", out.skipped).then(() => null);
      const day = await dayOf(ctx, a);
      await ctx.db.patch(day._id, { emails: day.emails + 1 });
      await ctx.db.patch(r._id, { emails: r.emails + 1 });
      return await pass(ctx, r, g, row, "done", why, { sent: Date.now() }).then(() => null);
    }
    return null;
  },
});
const WHY = { dead: "their address doesn’t take email any more", stopped: "they unsubscribed", unknown: "they haven’t agreed to email", topic: "they don’t want this kind of email" };
/** Asked at the moment of sending: what they agreed to, and how many emails they got lately. */
export async function holdBack(ctx: QueryCtx | MutationCtx, r: Pick<Run, "team" | "person">, g: Graph, email: string, topic?: string): Promise<{ skip: string } | { stop: string } | null> {
  const no = await mayEmail(ctx, r.team, email, topic);
  if (no) return { skip: `Skipped: ${WHY[no]}` };
  const n = (await ctx.db.query("automationSteps").withIndex("by_sent", (q) => q.eq("team", r.team).eq("person", r.person).gt("sent", Date.now() - g.cap.days * DAY)).take(g.cap.emails)).length;
  return n >= g.cap.emails ? { stop: `They got ${n === 1 ? "1 email" : `${n} emails`} in ${g.cap.days === 1 ? "a day" : `${g.cap.days} days`} already, which is the most you allow` } : null;
}
async function later(ctx: MutationCtx, r: Run, why: string, wait?: number) {
  const row = await rowOf(ctx, r), tries = row?.state === "working" && row.step === r.step ? row.tries : r.tries + 1, ms = wait ?? TRIES[tries - 1];
  if (ms === undefined) return await end(ctx, r, "failed", why);
  const turn = r.turn + 1;
  await ctx.db.patch(r._id, { turn, next: Date.now() + ms, why });
  await ctx.scheduler.runAfter(ms, internal.automationRuns.turn, { run: r._id, turn });
}
/** The step didn't work. `again` is for trouble that may pass: it waits longer each time, then gives up and says why. */
export const didnt = internalMutation({
  args: { run: v.id("automationRuns"), turn: v.number(), why: v.string(), how: v.union(v.literal("again"), v.literal("fail"), v.literal("skip"), v.literal("stop")) },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.run);
    if (!r || r.turn !== a.turn) return null;
    if (r.status === "checking") {
      // Nobody has entered yet. It is looked up again for a while, then kept as a run that didn't finish, so it isn't lost without a word.
      const ms = a.how === "again" ? TRIES[r.tries] : undefined, turn = r.turn + 1;
      if (ms !== undefined) { await ctx.db.patch(r._id, { tries: r.tries + 1, turn, next: Date.now() + ms, why: a.why }); await ctx.scheduler.runAfter(ms, internal.automationSteps.look, { run: r._id, turn }); }
      else await ctx.db.patch(r._id, { status: "failed", why: a.why, next: undefined, turn, endedAt: Date.now() });
      return null;
    }
    if (r.status !== "active") return null;
    if (a.how === "again") await later(ctx, r, a.why);
    else if (a.how === "skip") { const row = await rowOf(ctx, r), g = await graphOf(ctx, r.automation, r.version); if (row?.state === "working" && g) await pass(ctx, r, g, row, "skipped", a.why); }
    else await end(ctx, r, a.how === "fail" ? "failed" : "stopped", a.why);
    return null;
  },
});

// Hearing what happens

type Heard = Doc<"happenings">;
/** Whether this is about the form, segment, stage or page someone chose. Pages also match by their path. */
export const isAbout = (h: Pick<Heard, "about" | "data">, detail: string) => { if (h.about === detail) return true; const d = JSON.parse(h.data) as Record<string, unknown>; return ["page", "path", "url"].some((k) => d[k] === detail) || (Array.isArray(d.pages) && d.pages.includes(detail)); };
async function heardSince(ctx: MutationCtx, r: Run, s: Extract<Step, { kind: "hear" }>) {
  if (!r.person && !r.deal && !r.company) return false;
  const rows = await ctx.db.query("automationSteps").withIndex("by_run", (q) => q.eq("run", r._id)).take(60), before = rows.filter((x) => x.state !== "working"), mail = s.what!.startsWith("email.") ? before.filter((x) => x.sent).at(-1) : undefined, since = (mail ?? before.at(-1))?.endedAt ?? r.at;
  const q = ctx.db.query("happenings"), l = await (r.person ? q.withIndex("by_person", (x) => x.eq("team", r.team).eq("person", r.person).gte("at", since)) : r.deal ? q.withIndex("by_deal", (x) => x.eq("team", r.team).eq("deal", r.deal).gte("at", since)) : q.withIndex("by_company", (x) => x.eq("team", r.team).eq("company", r.company).gte("at", since))).take(200);
  return l.some((h) => h.kind === s.what && (!s.detail || isAbout(h, s.detail)));
}
const isWon = (h: Heard) => { const d = JSON.parse(h.data) as { to?: unknown; toLabel?: unknown }; return /^(won|customer|closed_won)$/i.test(String(d.to ?? "")) || /^won$/i.test(String(d.toLabel ?? "")); };
/** Why a run has to end because of this, or null. */
function ends(h: Heard, stops: Graph["stops"], r: Run) {
  const d = JSON.parse(h.data) as { record?: unknown }, its = JSON.parse(r.data) as { invoice?: unknown };
  switch (h.kind) {
    case "email.replied": return "They replied";
    case "email.stopped": case "email.complained": return "They unsubscribed";
    case "record.removed": return d.record === r.person ? "They were moved to the bin" : d.record === r.deal ? "The deal was moved to the bin" : null;
    case "meeting.booked": return stops.booked ? "They booked a meeting" : null;
    case "deal.moved": return stops.won && isWon(h) ? "A deal was won" : null;
    case "invoice.paid": return stops.paid && (!its.invoice || its.invoice === h.about) ? "They paid" : null;
    default: return null;
  }
}
const FELT = new Set(["email.replied", "email.stopped", "email.complained", "record.removed", "meeting.booked", "deal.moved", "invoice.paid"]);
/** Wakes runs that wait for this, and stops the ones it should stop. */
export async function tellRuns(ctx: MutationCtx, h: Heard, by?: string) {
  const found = new Map<string, Run>(), add = (l: Run[]) => { for (const r of l) found.set(r._id, r); }, q = () => ctx.db.query("automationRuns"), t = h.team;
  if (h.person) add(await q().withIndex("by_person", (x) => x.eq("team", t).eq("person", h.person).eq("status", "active")).take(100));
  else if (h.email) add(await q().withIndex("by_email", (x) => x.eq("team", t).eq("email", h.email).eq("status", "active")).take(100));
  if (h.deal) add(await q().withIndex("by_deal", (x) => x.eq("team", t).eq("deal", h.deal).eq("status", "active")).take(100));
  if (h.company && !h.person) add(await q().withIndex("by_company", (x) => x.eq("team", t).eq("company", h.company).eq("status", "active")).take(100));
  for (const r of found.values()) {
    if (r._id === by) continue; // its own doing
    if (r.waits !== h.kind && !FELT.has(h.kind)) continue;
    const g = await graphOf(ctx, r.automation, r.version), s = g?.steps.find((x) => x.id === r.step);
    if (!g) continue;
    if (r.waits === h.kind && s?.kind === "hear" && (!s.detail || isAbout(h, s.detail))) {
      const row = await rowOf(ctx, r);
      if (row?.state === "working") { await ctx.db.patch(row._id, { way: "next" }); if (!r.held) await ctx.scheduler.runAfter(0, internal.automationRuns.turn, { run: r._id, turn: r.turn }); }
      continue;
    }
    const why = ends(h, g.stops, r);
    if (why) await end(ctx, r, "stopped", why);
  }
}
/** Merged: what belonged to the others belongs to the one that stays. `to` null: erased, so nothing about them is kept. */
export const person = internalMutation({
  args: { team: v.id("teams"), from: v.string(), to: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    if (a.from === a.to) return null;
    const runs = await ctx.db.query("automationRuns").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.from)).take(50), steps = await ctx.db.query("automationSteps").withIndex("by_sent", (q) => q.eq("team", a.team).eq("person", a.from)).take(200), seen = await ctx.db.query("automationSeen").withIndex("by_team_who", (q) => q.eq("team", a.team).eq("who", a.from)).take(200);
    for (const r of runs) {
      if (a.to) { await ctx.db.patch(r._id, { person: a.to, who: r.who === a.from ? a.to : r.who }); continue; }
      await end(ctx, r, "stopped", "They were erased");
      if (await ctx.db.get(r._id)) await ctx.db.patch(r._id, { person: undefined, email: undefined, title: "Someone erased", cause: "", data: "{}", who: "" });
    }
    for (const s of steps) await ctx.db.patch(s._id, a.to ? { person: a.to } : { person: undefined, why: "" });
    for (const x of seen) if (a.to && !(await ctx.db.query("automationSeen").withIndex("by_who", (q) => q.eq("automation", x.automation).eq("who", a.to!)).unique())) await ctx.db.patch(x._id, { who: a.to }); else await ctx.db.delete(x._id);
    if (runs.length || steps.length || seen.length) await ctx.scheduler.runAfter(0, internal.automationRuns.person, a);
    return null;
  },
});

// Timed work

/** Wakes what is due and was missed, and work that was cut off. */
export const tick = internalMutation({
  args: {},
  handler: async (ctx) => {
    const now = Date.now();
    for (const r of await ctx.db.query("automationRuns").withIndex("by_next", (q) => q.gt("next", 0).lt("next", now - MINUTE)).take(200)) {
      await ctx.db.patch(r._id, { next: now + LEASE, ...(r.status === "checking" ? { tries: r.tries + 1 } : {}) });
      if (r.status === "checking" && r.tries > TRIES.length) await ctx.db.delete(r._id);
      else if (r.status === "checking") await ctx.scheduler.runAfter(0, internal.automationSteps.look, { run: r._id, turn: r.turn });
      else await ctx.scheduler.runAfter(0, internal.automationRuns.turn, { run: r._id, turn: r.turn });
    }
    return null;
  },
});
/** Lets the runs that were held go on, a piece at a time. Waits that ended meanwhile end now. */
export const release = internalMutation({
  args: { automation: v.id("automations") },
  handler: async (ctx, { automation }) => {
    const a = await ctx.db.get(automation);
    if (a?.state !== "on") return null;
    const l = await ctx.db.query("automationRuns").withIndex("by_held", (q) => q.eq("automation", automation).eq("held", true)).take(100);
    for (const r of l) {
      await ctx.db.patch(r._id, { held: false, next: Date.now() + LEASE });
      if (r.status === "checking") await ctx.scheduler.runAfter(0, internal.automationSteps.look, { run: r._id, turn: r.turn }); else await ctx.scheduler.runAfter(0, internal.automationRuns.turn, { run: r._id, turn: r.turn });
    }
    if (l.length === 100) await ctx.scheduler.runAfter(1000, internal.automationRuns.release, { automation });
    return null;
  },
});
async function eraseRun(ctx: MutationCtx, r: Run) { for (const s of await ctx.db.query("automationSteps").withIndex("by_run", (q) => q.eq("run", r._id)).take(60)) await ctx.db.delete(s._id); await ctx.db.delete(r._id); }
/** Runs that ended 90 days ago, with their steps. The counts stay. */
export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const l = await ctx.db.query("automationRuns").withIndex("by_ended", (q) => q.gt("endedAt", 0).lt("endedAt", Date.now() - KEPT)).take(100), old = await ctx.db.query("automationDays").withIndex("by_day", (q) => q.lt("day", today(Date.now() - 400 * DAY))).take(200);
    for (const r of l) await eraseRun(ctx, r);
    for (const d of old) await ctx.db.delete(d._id);
    if (l.length === 100 || old.length === 200) await ctx.scheduler.runAfter(0, internal.automationRuns.sweep, {});
    return null;
  },
});
/** Everything of a deleted automation, a piece at a time. */
export const wipe = internalMutation({
  args: { automation: v.id("automations") },
  handler: async (ctx, { automation }) => {
    const runs = await ctx.db.query("automationRuns").withIndex("by_automation", (q) => q.eq("automation", automation)).take(80);
    for (const r of runs) await eraseRun(ctx, r);
    const rest = runs.length ? [] : [
      ...(await ctx.db.query("automationSeen").withIndex("by_who", (q) => q.eq("automation", automation)).take(300)), ...(await ctx.db.query("automationCounts").withIndex("by_step", (q) => q.eq("automation", automation)).take(300)),
      ...(await ctx.db.query("automationDays").withIndex("by_automation", (q) => q.eq("automation", automation)).take(300)), ...(await ctx.db.query("stepMails").withIndex("by_step", (q) => q.eq("automation", automation)).take(300)), ...(await ctx.db.query("automationGraphs").withIndex("by_version", (q) => q.eq("automation", automation)).take(10)),
    ];
    for (const x of rest) await ctx.db.delete(x._id);
    if (runs.length || rest.length) await ctx.scheduler.runAfter(0, internal.automationRuns.wipe, { automation }); else if (await ctx.db.get(automation)) await ctx.db.delete(automation);
    return null;
  },
});

// For the screens

const reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) }, writer = { token: v.string(), team: v.id("teams") };
export async function autoOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string): Promise<Auto> {
  const key = ctx.db.normalizeId("automations", id), a = key && (await ctx.db.get(key));
  if (!a || a.team !== team || a.gone) fail("not_found", "That automation isn’t there any more.");
  return a;
}
const place = (g: Graph | null, step: string | undefined) => { const n = g && step ? orderOf(g).indexOf(step) : -1, s = n >= 0 ? g!.steps.find((x) => x.id === step)! : null; return s && { id: s.id, /** As numbered on the canvas, where the trigger is 1. */ n: n + 2, kind: s.kind, words: stepWords(s) }; };
const shape = (r: Run, g: Graph | null) => ({
  id: r._id as string, person: r.person ?? null, company: r.company ?? null, deal: r.deal ?? null, name: r.title, cause: r.cause, version: r.version, at: r.at, endedAt: r.endedAt ?? null, emails: r.emails,
  state: r.status === "active" && r.held ? ("held" as const) : r.status, /** When it goes on, while it waits. */ until: r.status === "active" && !r.held && (r.next ?? 0) > Date.now() && !isBusy(r, g) ? r.next! : null, why: r.why ?? null, now: r.status === "finished" ? null : place(g, r.step),
});
const isBusy = (r: Run, g: Graph | null) => { const k = g?.steps.find((s) => s.id === r.step)?.kind; return !r.why && k !== "wait" && k !== "until" && k !== "hear"; };
/** The newest first. `before` is the `at` of the last one shown. `find` looks at names among the newest 500. */
export const list = internalQuery({
  args: { ...reader, automation: v.string(), state: v.optional(runState), find: v.optional(v.string()), before: v.optional(v.number()), most: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), auto = await autoOf(ctx, team._id, a.automation), end = a.before ?? Number.MAX_SAFE_INTEGER, most = Math.min(Math.max(a.most ?? 50, 1), 100), find = a.find?.trim().toLowerCase();
    const q = ctx.db.query("automationRuns"), rows = a.state ? q.withIndex("by_status", (x) => x.eq("automation", auto._id).eq("status", a.state!).lt("at", end)) : q.withIndex("by_automation", (x) => x.eq("automation", auto._id).lt("at", end));
    const found = (await rows.order("desc").take(find ? 500 : most * 2)).filter((r) => r.status !== "checking" && (!find || r.title.toLowerCase().includes(find) || r.email?.includes(find))), page = found.slice(0, most), graphs = new Map<number, Graph | null>();
    for (const n of new Set(page.map((r) => r.version))) graphs.set(n, await graphOf(ctx, auto._id, n));
    return { items: page.map((r) => shape(r, graphs.get(r.version) ?? null)), more: found.length > most };
  },
});
/** The four numbers above the runs, for the last 30 days. */
export const counts = internalQuery({
  args: { ...reader, automation: v.string() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), auto = await autoOf(ctx, team._id, a.automation), days = await ctx.db.query("automationDays").withIndex("by_automation", (q) => q.eq("automation", auto._id).gte("day", today(Date.now() - 30 * DAY))).take(40), all = await ctx.db.query("automationCounts").withIndex("by_step", (q) => q.eq("automation", auto._id).eq("step", "*")).unique();
    const sum = (k: "started" | "finished" | "stopped" | "failed" | "emails") => days.reduce((n, d) => n + d[k], 0);
    return { inside: all?.here ?? 0, started: sum("started"), finished: sum("finished"), stopped: sum("stopped"), failed: sum("failed"), emails: sum("emails") };
  },
});
async function runOf(ctx: QueryCtx | MutationCtx, team: Id<"teams">, id: string) {
  const key = ctx.db.normalizeId("automationRuns", id), r = key && (await ctx.db.get(key));
  if (!r || r.team !== team || r.status === "checking") fail("not_found", "That run isn’t there any more. Runs are kept for 90 days.");
  return { r, a: await autoOf(ctx, team, r.automation) };
}
/** One run with every step it took, when and why. */
export const get = internalQuery({
  args: { ...reader, id: v.string() },
  handler: async (ctx, args) => {
    const { team } = await caller(ctx, args.token, args.team, "crm:read"), { r, a } = await runOf(ctx, team._id, args.id), g = await graphOf(ctx, a._id, r.version);
    const rows = await ctx.db.query("automationSteps").withIndex("by_run", (q) => q.eq("run", r._id)).take(60);
    return {
      ...shape(r, g), automation: a._id as string, title: a.name,
      steps: rows.map((s) => ({ ...(place(g, s.step) ?? { id: s.step, n: 0, kind: s.kind, words: "" }), state: s.state, what: s.why || (s.state === "working" ? (r.why ?? "") : ""), way: s.way ? (TITLE_OF_WAY[s.way] ?? `Part ${Number(s.way) + 1}`) : null, until: s.state === "working" ? (s.until ?? null) : null, tries: s.tries, test: s.test ?? null, at: s.at, endedAt: s.endedAt ?? null })),
    };
  },
});
/** Takes someone out. Nothing more happens to them from this automation. */
export const stop = internalMutation({
  args: { ...writer, id: v.string() },
  handler: async (ctx, a) => { const { team } = await acting(ctx, a.token, a.team, "member", "crm:write"), { r } = await runOf(ctx, team._id, a.id); if (r.status !== "active") fail("invalid", "This run is over already."); await end(ctx, r, "stopped", "Taken out"); return null; },
});
/** Goes on with a run that didn't finish: the same step again, or past it. What it did before isn't done again. */
export const again = internalMutation({
  args: { ...writer, id: v.string(), skip: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const { team } = await acting(ctx, args.token, args.team, "admin", "crm:write"), { r, a } = await runOf(ctx, team._id, args.id), g = await graphOf(ctx, a._id, r.version), now = Date.now(), turn = r.turn + 1;
    if (r.status !== "failed") fail("invalid", "Only a run that didn’t finish can be tried again.");
    if (!g) fail("not_found", "This version of the automation isn’t there any more.");
    if (a.state !== "on") fail("invalid", "Turn the automation on first.");
    if (!r.step) { // it never got in
      if (args.skip) fail("invalid", "There is no step to skip: it never got in.");
      await ctx.db.patch(r._id, { status: "checking", why: undefined, endedAt: undefined, tries: 0, turn, next: now + LEASE });
      await ctx.scheduler.runAfter(0, internal.automationSteps.look, { run: r._id, turn }); return null;
    }
    const other = r.person ? (await ctx.db.query("automationRuns").withIndex("by_person", (q) => q.eq("team", r.team).eq("person", r.person).eq("status", "active")).take(50)).some((x) => x.automation === a._id) : false;
    if (other) fail("invalid", `${r.title} is inside this automation again already.`);
    const row = (await rowOf(ctx, r))!, s = g.steps.find((x) => x.id === r.step)!, to = s.kind === "check" ? s.no : s.kind === "hear" ? s.late : (waysOf(s)[0] ?? null);
    await count(ctx, r, "*", { here: 1, failed: -1 });
    await ctx.db.patch(r._id, { status: "active", why: undefined, endedAt: undefined, held: false, tries: 0, turn, next: now + LEASE });
    const back = (await ctx.db.get(r._id))!;
    if (args.skip) { await ctx.db.patch(row._id, { state: "skipped", why: `Skipped by a person. ${row.why}`.trim().slice(0, 500) }); await count(ctx, r, r.step, { failed: -1, skipped: 1 }); await arrive(ctx, back, g, to); return null; }
    await ctx.db.patch(row._id, { state: "working", tries: 0, endedAt: undefined, why: "" });
    await count(ctx, r, r.step, { here: 1, failed: -1 });
    await ctx.scheduler.runAfter(0, internal.automationRuns.turn, { run: r._id, turn });
    return null;
  },
});

// For the actions

export const work = internalQuery({
  args: { run: v.id("automationRuns"), turn: v.number() },
  handler: async (ctx, a) => {
    const r = await ctx.db.get(a.run), auto = r && (await ctx.db.get(r.automation));
    if (!r || !auto || auto.gone || r.turn !== a.turn || (r.status !== "checking" && r.status !== "active")) return null;
    const g = await graphOf(ctx, auto._id, r.version), row = r.status === "active" ? await rowOf(ctx, r) : null;
    return g && { run: r, graph: g, row, auto: { id: auto._id, name: auto.name, secret: auto.secret, by: auto.yes?.by ?? auto.by }, step: row && row.state === "working" ? (g.steps.find((s) => s.id === row.step) ?? null) : null };
  },
});
/** Whether each of these happened to a company or a deal. For people, `segments.acts` answers it. */
export const done = internalQuery({
  args: { team: v.id("teams"), company: v.optional(v.string()), deal: v.optional(v.string()), list: v.array(v.object({ did: v.boolean(), what: happeningKind, detail: v.optional(v.string()), times: v.optional(v.number()), within: v.optional(v.union(v.object({ days: v.number() }), v.object({ from: v.string(), to: v.string() }))) })) },
  handler: async (ctx, a) => {
    const q = ctx.db.query("happenings"), rows = await (a.deal ? q.withIndex("by_deal", (x) => x.eq("team", a.team).eq("deal", a.deal)).order("desc").take(1000) : a.company ? q.withIndex("by_company", (x) => x.eq("team", a.team).eq("company", a.company)).order("desc").take(1000) : []);
    return a.list.map((d) => {
      const w = d.within, [from, to] = !w ? [0, Infinity] : "days" in w ? [Date.now() - w.days * DAY, Infinity] : [Date.parse(w.from), Date.parse(w.to) + DAY];
      return rows.filter((h) => h.kind === d.what && h.at >= from && h.at < to && (!d.detail || isAbout(h, d.detail))).length >= (d.times ?? 1) === d.did;
    });
  },
});
/** For `times` of a trigger: how often it happened to them lately. */
export const often = internalQuery({
  args: { team: v.id("teams"), person: v.string(), what: happeningKind, details: v.array(v.string()), days: v.number() },
  handler: async (ctx, a) => (await ctx.db.query("happenings").withIndex("by_person", (q) => q.eq("team", a.team).eq("person", a.person).gte("at", Date.now() - a.days * DAY)).take(2000)).filter((h) => h.kind === a.what && (!a.details.length || a.details.some((d) => isAbout(h, d)))).length,
});
export const allowed = internalQuery({
  args: { team: v.id("teams"), person: v.optional(v.string()), email: v.string(), topic: v.optional(v.string()), emails: v.number(), days: v.number() },
  handler: async (ctx, a) => await holdBack(ctx, a, { cap: { emails: a.emails, days: a.days } } as Graph, a.email, a.topic),
});
