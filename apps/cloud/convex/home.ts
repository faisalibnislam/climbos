// Home: what needs someone today. One query with a limit on every part. Tasks and deals live in the CRM, so `refresh` keeps its last answer here and Home opens without waiting for it.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { caller, limit, member, membership } from "./access";
import { waiting } from "./approvals";
import { openCrm } from "./crmLink";
import { DAY, HOUR, MINUTE } from "./lib";
import { countsOf, isLost, isWon, latestGrade, seesTests, sumOf } from "./reports";
import { addDays, dayOf, isZone, startOf, stateOf } from "./traffic";

const reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) };
type Task = { id: string; title: string; due: number; about: { kind: string; id: string; title: string }[] };
type Look = { tasks: Task[]; /** There were more than 50. */ more: boolean; deals: { n: number; amount: number } };
/** After this the numbers from the CRM are old enough to ask again. */
const FRESH = 2 * MINUTE;

const lookOf = async (ctx: QueryCtx, team: Id<"teams">, user: Id<"users"> | undefined) => user ? await ctx.db.query("homeLooks").withIndex("by_user", (q) => q.eq("team", team).eq("user", user)).unique() : null;

export const get = internalQuery({
  args: { ...reader, /** The person's own time zone, for what "today" is. */ zone: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team, user } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, now = Date.now(), state = await stateOf(ctx, t), zone = a.zone && isZone(a.zone) ? a.zone : (state?.zone ?? "UTC"), today = dayOf(now, zone), end = startOf(addDays(today, 1), zone), since = startOf(addDays(today, -1), zone);
    const tests = await seesTests(ctx, a.token, t), role = user ? (await membership(ctx, user._id, t))?.role : undefined, link = await ctx.db.query("crms").withIndex("by_team", (q) => q.eq("team", t)).first(), look = await lookOf(ctx, t, user?._id), kept = look?.at ? (JSON.parse(look.body) as Look) : null;
    const week = { from: addDays(dayOf(now, state?.zone ?? "UTC"), -6), to: dayOf(now, state?.zone ?? "UTC") }, both = async (kind: string) => { const l = await countsOf(ctx, state, kind, "", addDays(week.from, -7), week.to); return { n: sumOf(l.filter((r) => r.day >= week.from)), before: sumOf(l.filter((r) => r.day < week.from)) }; };
    const [asks, ideas, meetings, news, people, clicks, grade, deals, setup, home] = await Promise.all([
      waiting(ctx, t, user?._id), tests ? ideasOf(ctx, t) : [],
      ctx.db.query("meetings").withIndex("by_start", (q) => q.eq("team", t).gt("startsAt", now - HOUR).lt("startsAt", end)).take(30), newsOf(ctx, t, user?._id, since, tests), both("person.added"), both("email.clicked"), tests ? latestGrade(ctx, t) : null, currencyOf(ctx, t), setupOf(ctx, t, Boolean(link)),
      ctx.db.query("homes").withIndex("by_team", (q) => q.eq("team", t)).unique(),
    ]);
    return {
      today, zone, asks, /** Ideas of the growth agent nobody decided about. */ ideas,
      /** The person's own, late ones first. Null when the CRM never answered, or for a key without a person. */
      tasks: kept && { items: kept.tasks.filter((x) => x.due < end).slice(0, 20).map((x) => ({ ...x, late: dayOf(x.due, zone) < today, daysLate: Math.max(0, Math.round((Date.parse(today) - Date.parse(dayOf(x.due, zone))) / DAY)) })), total: kept.tasks.filter((x) => x.due < end).length, more: kept.more },
      meetings: meetings.filter((m) => m.state === "booked" && m.endsAt > now).slice(0, 10).map((m) => ({ id: m.booking, type: m.type, name: m.name, person: m.person ?? null, startsAt: m.startsAt, endsAt: m.endsAt, url: m.url && /^https:\/\//.test(m.url) ? m.url : null })),
      news, week: { ...week, zone: state?.zone ?? "UTC", people, /** Clicks, not people. */ clicks, deals: kept && { ...kept.deals, /** Null when deals are in several currencies, so the sum can't be read as one. */ currency: deals }, grade },
      setup: { rows: setup, done: setup.filter((s) => s.done).length, hidden: home?.hidden ?? false, canHide: role === "owner" || role === "admin" },
      /** How old the tasks and deals are. `stale`: call home.refresh. `problem`: the CRM didn't answer last time. */
      crm: { connected: Boolean(link), at: look?.at || null, stale: Boolean(link && user && (!look || look.asked < now - FRESH)), problem: link ? (look?.problem ?? null) : null },
    };
  },
});

/** The newest ideas of the growth agent. A website has at most five open ones. */
async function ideasOf(ctx: QueryCtx, team: Id<"teams">) { return (await ctx.db.query("moves").withIndex("by_site", (q) => q.eq("team", team)).order("desc").take(100)).filter((m) => m.state === "suggested").sort((x, y) => y.at - x.at).slice(0, 5).map((m) => ({ id: m._id as string, host: m.host || { segment: "your segments", email: "your campaigns", automation: "your automations" }[m.kind!], title: m.title, at: m.at })); }
/** The one currency of the open deals, or null. */
async function currencyOf(ctx: QueryCtx, team: Id<"teams">) { const l = new Set((await ctx.db.query("reportDeals").withIndex("by_state", (q) => q.eq("team", team).eq("state", "open")).order("desc").take(300)).flatMap((d) => (d.amount ? [d.amount.currency] : []))); return l.size === 1 ? [...l][0]! : null; }

type Kind = Doc<"happenings">["kind"];
export type News = { kind: Kind | "test"; title: string; /** How many it stands for. */ n: number; at: number; person: string | null; company: string | null; deal: string | null; email: string | null; /** A form, a campaign, a stage, a website or a test. */ about: string | null; score: number | null };
/** News of which many can come in are told together. The words for more than one. */
const MANY: Partial<Record<Kind, (n: number, h: Doc<"happenings">) => string>> = {
  "person.added": (n) => `${n} new people`, "company.added": (n) => `${n} new companies`, "email.stopped": (n) => `${n} people stopped all email`, "site.visited": (n, h) => `${n} visits to ${h.host ?? "your website"} from people you know`,
  "form.filled": (n, h) => `${n} answers to ${(JSON.parse(h.data) as { title?: string }).title ?? "a form"}`, "email.replied": (n) => `${n} replies to your emails`,
};
const ALONE = new Set<Kind>(["deal.added", "deal.moved", "meeting.booked", "meeting.moved", "meeting.cancelled", "invoice.paid", "post.published"]);
/** What others did since yesterday: the newest eight, from the newest 200 lines of the history. What the person did themself is no news to them. */
async function newsOf(ctx: QueryCtx, team: Id<"teams">, user: Id<"users"> | undefined, since: number, tests: boolean) {
  const rows = await ctx.db.query("happenings").withIndex("by_team", (q) => q.eq("team", team).gte("at", since)).order("desc").take(200), groups = new Map<string, Doc<"happenings">[]>();
  for (const h of rows) if ((MANY[h.kind] || ALONE.has(h.kind)) && !(h.by && h.by === user)) { const key = MANY[h.kind] ? `${h.kind} ${h.about ?? ""}` : h._id; groups.set(key, [...(groups.get(key) ?? []), h]); }
  const list: News[] = [...groups.values()].map((l) => { const h = l[0]!, one = l.length === 1; return { kind: h.kind, title: one ? h.title : MANY[h.kind]!(l.length, h), n: l.length, at: h.at, person: one ? (h.person ?? null) : null, company: one ? (h.company ?? null) : null, deal: one ? (h.deal ?? null) : null, email: one ? (h.email ?? null) : null, about: h.about ?? null, score: null }; });
  if (tests) for (const r of await ctx.db.query("reportTests").withIndex("by_team", (q) => q.eq("team", team).gte("finishedAt", since)).order("desc").take(8)) list.push({ kind: "test", title: `${r.host} test finished`, n: 1, at: r.finishedAt, person: null, company: null, deal: null, email: null, about: r.uuid, score: r.score ?? null });
  return { items: list.sort((x, y) => y.at - x.at).slice(0, 8), /** There is more in the history than was looked at. */ more: list.length > 8 || rows.length === 200 };
}
async function setupOf(ctx: QueryCtx, team: Id<"teams">, crm: boolean) {
  const partner = async (p: "livoform" | "meetrao") => Boolean(await ctx.db.query("partners").withIndex("by_team", (q) => q.eq("team", team).eq("partner", p)).first());
  const [people, mailing, forms, meetings, sites, test] = await Promise.all([
    ctx.db.query("addresses").withIndex("by_email", (q) => q.eq("team", team)).first(), ctx.db.query("mailings").withIndex("by_team", (q) => q.eq("team", team)).first(), partner("livoform"), partner("meetrao"),
    ctx.db.query("trafficSites").withIndex("by_team", (q) => q.eq("team", team)).take(20), ctx.db.query("reportTests").withIndex("by_team", (q) => q.eq("team", team)).first(),
  ]);
  return [{ id: "people" as const, done: crm && Boolean(people) }, { id: "sending" as const, done: mailing?.domain?.state === "verified" }, { id: "forms" as const, done: forms }, { id: "meetings" as const, done: meetings }, { id: "visits" as const, done: sites.some((s) => s.seen !== undefined || s.looked?.found) }, { id: "test" as const, done: Boolean(test) }];
}

/** Puts the list of things to set up away for the whole team, or brings it back. */
export const hideSetup = internalMutation({
  args: { token: v.string(), team: v.id("teams"), hidden: v.boolean() },
  handler: async (ctx, a) => { const { team } = await member(ctx, a.token, a.team, "admin"), h = await ctx.db.query("homes").withIndex("by_team", (q) => q.eq("team", team._id)).unique(); if (h) await ctx.db.patch(h._id, { hidden: a.hidden }); else await ctx.db.insert("homes", { team: team._id, hidden: a.hidden }); },
});

// What the CRM has to say

/** Takes the turn to ask, so a page open in five windows asks once. */
export const asking = internalMutation({
  args: { ...reader, force: v.boolean() },
  handler: async (ctx, a) => {
    const { team, user } = await caller(ctx, a.token, a.team, "crm:read"), now = Date.now();
    if (!user) return null;
    const look = await lookOf(ctx, team._id, user._id);
    if (look && look.asked > now - (a.force ? 2000 : FRESH)) return null;
    await limit(ctx, `home:${user._id}`, 300, HOUR);
    if (look) await ctx.db.patch(look._id, { asked: now }); else await ctx.db.insert("homeLooks", { team: team._id, user: user._id, body: "", at: 0, asked: now });
    return { team: team._id, user: user._id, asked: now };
  },
});
/** An answer that was overtaken by a newer question is thrown away. A failure keeps what was there. */
export const answered = internalMutation({
  args: { team: v.id("teams"), user: v.id("users"), asked: v.number(), body: v.optional(v.string()), problem: v.optional(v.string()) },
  handler: async (ctx, a) => { const look = await lookOf(ctx, a.team, a.user); if (look?.asked === a.asked) await ctx.db.patch(look._id, { problem: a.problem, ...(a.body !== undefined ? { body: a.body, at: Date.now() } : {}) }); },
});
/** Asks the CRM for the person's tasks and the open deals, at most every two minutes. `force` after they changed something. Never fails when the CRM is down: home.get says so. */
export const refresh = internalAction({
  args: { ...reader, force: v.optional(v.boolean()) },
  handler: async (ctx, a): Promise<{ asked: boolean; problem: string | null }> => {
    const w: { team: Id<"teams">; user: Id<"users">; asked: number } | null = await ctx.runMutation(internal.home.asking, { token: a.token, team: a.team, force: a.force ?? false });
    if (!w) return { asked: false, problem: null };
    let body: string | undefined, problem: string | undefined;
    try {
      // A day and a half ahead, so the list is still right after midnight.
      const crm = await openCrm(ctx, w.team), [tasks, fields, totals] = await Promise.all([
        crm.list("task", { filter: { match: "all", rules: [{ field: "owner", op: "any", value: [w.user] }, { field: "status", op: "none", value: ["DONE"] }, { field: "due", op: "before", value: new Date(Date.now() + 1.5 * DAY).toISOString() }] }, sort: { field: "due", down: false }, limit: 50 }),
        crm.fields("deal"), crm.totals("deal", "stage", "amount"),
      ]), stages = fields.find((f) => f.key === "stage")?.choices ?? [], open = totals.filter((x) => { const label = stages.find((s) => s.value === x.value)?.label; return !isWon(x.value ?? "", label) && !isLost(x.value ?? "", label); });
      body = JSON.stringify({ tasks: tasks.items.map((i) => ({ id: i.id, title: i.title.slice(0, 300), due: Date.parse(String(i.values.due)), about: i.about.slice(0, 3).map((r) => ({ kind: r.kind, id: r.id, title: r.title.slice(0, 200) })) })).filter((x) => Number.isFinite(x.due)), more: tasks.total > tasks.items.length, deals: { n: open.reduce((n, x) => n + x.count, 0), amount: open.reduce((n, x) => n + x.sum, 0) } } satisfies Look);
    } catch (e) { problem = /no_crm/.test(String((e as { data?: unknown }).data ? JSON.stringify((e as { data: unknown }).data) : "")) ? "Your customer list isn’t connected yet." : "Your customer list isn’t answering. Tasks and deals are from the last time it did."; }
    await ctx.runMutation(internal.home.answered, { team: w.team, user: w.user, asked: w.asked, body, problem });
    return { asked: true, problem: problem ?? null };
  },
});
export const sweep = internalMutation({ args: {}, handler: async (ctx) => { const l = await ctx.db.query("homeLooks").withIndex("by_asked", (q) => q.lt("asked", Date.now() - 30 * DAY)).take(500); for (const r of l) await ctx.db.delete(r._id); if (l.length === 500) await ctx.scheduler.runAfter(0, internal.home.sweep, {}); } });

// The row of work in progress

type Job = { kind: "import" | "duplicates" | "test" | "emails" | "campaign" | "count"; /** What its page is called by. */ id: string; text: string; done: number; /** Null when the size isn't known. */ total: number | null; at: number; /** It stopped and needs someone. */ problem: string | null };
/** Work going on for the team, and what was finished in the last hour. The newest first. */
export const jobs = internalQuery({
  args: reader,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, hour = Date.now() - HOUR, tests = await seesTests(ctx, a.token, t), checks = await caller(ctx, a.token, t, "emails:read").then(() => true, () => false), running: Job[] = [], finished: Job[] = [];
    for (const m of await ctx.db.query("imports").withIndex("by_team", (q) => q.eq("team", t)).order("desc").take(10)) {
      const job: Job = { kind: "import", id: m._id, text: m.doing === "check" ? `Looking who in ${m.name} is already here` : m.doing === "undo" ? `Undoing ${m.name}` : `Importing ${m.name}`, done: Math.min(m.at, m.total), total: m.total, at: m.createdAt, problem: m.status === "paused" ? (m.problem ?? "It’s paused.") : null };
      if (m.status === "working" || (m.status === "paused" && m.problem)) running.push(job); else if (m.status === "finished" && (m.finishedAt ?? 0) > hour) finished.push({ ...job, text: `Imported ${m.name}`, done: m.total, at: m.finishedAt! });
    }
    for (const kind of ["person", "company"] as const) {
      const l = await ctx.db.query("crmLooks").withIndex("by_team", (q) => q.eq("team", t).eq("kind", kind)).order("desc").first(), what = kind === "person" ? "people" : "companies";
      if (l?.status === "reading" || l?.status === "comparing") running.push({ kind: "duplicates", id: kind, text: `Looking for ${what} who are here twice`.replace("companies who", "companies that"), done: l.done, total: l.total || null, at: l.startedAt, problem: null });
      else if (l?.status === "finished" && (l.finishedAt ?? 0) > hour) finished.push({ kind: "duplicates", id: kind, text: `Looked for duplicate ${what}`, done: l.total, total: l.total, at: l.finishedAt!, problem: null });
    }
    if (tests) {
      for (const place of ["cloud", "mac"] as const) for (const r of await ctx.db.query("runs").withIndex("by_team_status", (q) => q.eq("team", t).eq("place", place).eq("status", "running")).take(3)) if (!r.deletedAt) running.push({ kind: "test", id: r.uuid, text: `Testing ${r.host}`, done: r.done, total: r.visitors, at: r.date, problem: null });
      for (const r of await ctx.db.query("reportTests").withIndex("by_team", (q) => q.eq("team", t).gt("finishedAt", hour)).order("desc").take(5)) finished.push({ kind: "test", id: r.uuid, text: `Tested ${r.host}`, done: 1, total: 1, at: r.finishedAt, problem: null });
    }
    if (checks) for (const l of await ctx.db.query("emailLists").withIndex("by_team", (q) => q.eq("team", t).eq("single", false)).order("desc").take(10)) {
      if (l.deletedAt) continue;
      const job: Job = { kind: "emails", id: l.uuid, text: `Checking ${l.name}`, done: l.done, total: l.total, at: l.date, problem: null };
      if (l.status === "checking") running.push(job); else if (l.status === "finished" && (l.finishedAt ?? 0) > hour) finished.push({ ...job, text: `Checked ${l.name}`, at: l.finishedAt! });
    }
    for (const c of await ctx.db.query("campaigns").withIndex("by_state", (q) => q.eq("team", t).eq("state", "sending")).take(5)) running.push({ kind: "campaign", id: c._id, text: `Sending ${c.name}`, done: c.counts.sent, total: c.phase === "send" ? c.counts.to : null, at: c.startedAt ?? c.at, problem: c.problem ?? null });
    for (const c of await ctx.db.query("campaigns").withIndex("by_state", (q) => q.eq("team", t).eq("state", "sent")).order("desc").take(5)) if ((c.finishedAt ?? 0) > hour) finished.push({ kind: "campaign", id: c._id, text: `Sent ${c.name}`, done: c.counts.sent, total: c.counts.to, at: c.finishedAt!, problem: null });
    if ((await stateOf(ctx, t))?.again) running.push({ kind: "count", id: "reports", text: "Counting your history in the new time zone", done: 0, total: null, at: 0, problem: null });
    return { running: running.sort((x, y) => y.at - x.at), finished: finished.sort((x, y) => y.at - x.at) };
  },
});

/** Segments, campaigns, automations, forms and tests by a few letters, up to five of each. People, companies and deals come from crm.search. */
export const search = internalQuery({
  args: { ...reader, text: v.string() },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, words = a.text.trim().toLowerCase().slice(0, 200).split(/\s+/).filter(Boolean);
    if (words.join("").length < 2) return [];
    const pick = <T>(l: T[], name: (x: T) => string) => l.filter((x) => words.every((w) => name(x).toLowerCase().includes(w))).slice(0, 5);
    const [segments, campaigns, automations, forms, tests] = await Promise.all([
      ctx.db.query("segments").withIndex("by_team", (q) => q.eq("team", t).eq("deletedAt", undefined)).take(200), ctx.db.query("campaigns").withIndex("by_team", (q) => q.eq("team", t)).order("desc").take(300), ctx.db.query("automations").withIndex("by_team", (q) => q.eq("team", t)).take(200), ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", t)).take(200),
      seesTests(ctx, a.token, t).then((yes) => (yes ? ctx.db.query("reportTests").withIndex("by_team", (q) => q.eq("team", t)).order("desc").take(300) : [])),
    ]);
    return [
      ...pick(segments, (s) => s.name).map((s) => ({ kind: "segment" as const, id: s._id as string, title: s.name, note: `${(s.tally.all ?? 0).toLocaleString("en")} people` })), ...pick(campaigns, (c) => `${c.name} ${c.subject}`).map((c) => ({ kind: "campaign" as const, id: c._id as string, title: c.name, note: c.subject })),
      ...pick(automations.filter((x) => !x.gone), (x) => x.name).map((x) => ({ kind: "automation" as const, id: x._id as string, title: x.name, note: x.state === "on" ? "On" : x.state === "paused" ? "Paused" : x.state === "asked" ? "Waiting for approval" : "Draft" })),
      ...pick(forms, (f) => f.title).map((f) => ({ kind: "form" as const, id: f.form, title: f.title, note: f.on ? "" : "Not followed" })), ...pick(tests, (r) => r.host).map((r) => ({ kind: "test" as const, id: r.uuid, title: r.host, note: new Date(r.date).toISOString().slice(0, 10) })),
    ];
  },
});
