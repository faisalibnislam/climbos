// Whether the work paid off, across every part. What happens is counted into days a few minutes later, so a report reads days and never the whole history.
import { idIn, type Crm, type Values } from "@climbos/crm";
import { csv } from "@climbos/crm/sheet";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type ActionCtx, type MutationCtx, type QueryCtx } from "./_generated/server";
import { caller, member, note } from "./access";
import { enter } from "./crmLink";
import { DAY, MINUTE } from "./lib";
import { addDays, bareHost, dates, dayOf, periodOf, SMALL, startOf, stateOf, totalsOf, useZone, visitsIn, type Period } from "./traffic";

type Ctx = QueryCtx | MutationCtx;
type State = Doc<"reportStates">;
const who = { token: v.string(), team: v.union(v.id("teams"), v.null()) };

// Counting

/** Won and lost, whatever they were renamed to. The same rule as on the deal board (apps/web/src/screens/crm/data.ts). */
export const isWon = (x: string, label = "") => /^(won|customer|closed_won)$/i.test(x) || /^won$/i.test(label), isLost = (x: string, label = "") => /^(lost|closed_lost)$/i.test(x) || /^lost$/i.test(label);
/** What each kind is also counted by. A kind that isn't here is only counted as a whole, so a list of people or invoices can't fill the table. */
const BY: Partial<Record<Doc<"happenings">["kind"], (h: Doc<"happenings">, d: Record<string, unknown>) => string | undefined>> = {
  "person.added": (_, d) => (d.import ? "import" : undefined), "form.filled": (h) => h.about, "deal.moved": (h) => h.about,
  "email.sent": (h) => h.about, "email.clicked": (h) => h.about, "email.stopped": (h) => h.about, "email.bounced": (h) => h.about, "segment.joined": (h) => h.about, "segment.left": (h) => h.about, "automation.started": (h) => h.about, "automation.finished": (h) => h.about,
};
async function add(ctx: MutationCtx, list: { state: State; h: Doc<"happenings"> }[]) {
  const sums = new Map<string, { state: State; kind: string; about: string; day: string; n: number }>();
  for (const { state, h } of list) {
    const day = dayOf(h.at, state.zone), about = BY[h.kind]?.(h, JSON.parse(h.data) as Record<string, unknown>)?.slice(0, 100);
    for (const x of about ? ["", about] : [""]) { const key = `${state.team} ${h.kind} ${day} ${x}`, s = sums.get(key) ?? { state, kind: h.kind, about: x, day, n: 0 }; s.n++; sums.set(key, s); }
  }
  for (const { state, n, ...s } of sums.values()) {
    const row = await ctx.db.query("reportCounts").withIndex("by_kind", (q) => q.eq("team", state.team).eq("round", state.round).eq("kind", s.kind).eq("about", s.about).eq("day", s.day)).unique();
    if (row) await ctx.db.patch(row._id, { n: row.n + n }); else await ctx.db.insert("reportCounts", { team: state.team, round: state.round, ...s, n });
  }
}
const moneyOf = (x: unknown) => { const m = x as { amount?: unknown; currency?: unknown } | null; return m && typeof m === "object" && typeof m.amount === "number" && typeof m.currency === "string" ? { amount: m.amount, currency: m.currency } : undefined; };
/** Where a deal stands after this. News that is older than what we know changes nothing but when it was added. */
async function follow(ctx: MutationCtx, h: Doc<"happenings">) {
  const d = JSON.parse(h.data) as Record<string, unknown>;
  if (h.kind === "record.removed" && typeof d.record === "string") { const old = await dealOf(ctx, h.team, d.record); if (old && old.state !== "gone") await ctx.db.patch(old._id, { state: "gone", was: old.state }); return; }
  if (h.kind === "deal.changed" && d.restored && h.deal) { const old = await dealOf(ctx, h.team, h.deal); if (old?.state === "gone") await ctx.db.patch(old._id, { state: old.was ?? "open", was: undefined }); return; }
  if (!h.deal || (h.kind !== "deal.added" && h.kind !== "deal.moved")) return;
  const old = await dealOf(ctx, h.team, h.deal), added = h.kind === "deal.added", stage = String((added ? d.stage : d.to) ?? ""), label = String((added ? d.stageLabel : d.toLabel) ?? "");
  const now = { stage, state: isWon(stage, label) ? ("won" as const) : isLost(stage, label) ? ("lost" as const) : ("open" as const), at: h.at, ...(moneyOf(d.amount) ? { amount: moneyOf(d.amount) } : {}) };
  if (!old) await ctx.db.insert("reportDeals", { team: h.team, deal: h.deal, ...now, ...(added ? { addedAt: h.at } : {}) });
  else await ctx.db.patch(old._id, { ...(h.at >= old.at ? now : {}), ...(added ? { addedAt: h.at } : {}) });
}
const dealOf = async (ctx: Ctx, team: Id<"teams">, deal: string) => await ctx.db.query("reportDeals").withIndex("by_deal", (q) => q.eq("team", team).eq("deal", deal)).first();

/** Counts what came in since the last time, for every team. Stays a minute behind, because what is written at the same moment can become visible out of order. */
export const count = internalMutation({
  args: {},
  handler: async (ctx) => {
    const cursor = await ctx.db.query("reportCursor").first(), now = Date.now(), news = await ctx.db.query("happenings").withIndex("by_creation_time", (q) => q.gt("_creationTime", cursor?.at ?? 0).lt("_creationTime", now - MINUTE)).take(200), states = new Map<string, State | null>();
    for (const h of news) if (!states.has(h.team)) {
      const team = await ctx.db.get(h.team), known = team && (await stateOf(ctx, h.team));
      states.set(h.team, !team ? null : (known ?? (await ctx.db.get(await ctx.db.insert("reportStates", { team: h.team, zone: "UTC", chosen: false, since: now, round: 1 })))!));
    }
    const list = news.flatMap((h) => { const state = states.get(h.team); return state ? [{ state, h }] : []; });
    await add(ctx, list);
    for (const { h } of list) await follow(ctx, h);
    // Everything up to a minute ago is in when fewer came than asked for.
    const at = news.at(-1)?._creationTime ?? cursor?.at ?? 0, row = { at, ran: news.length < 200 ? now - MINUTE : (news.at(-1)!._creationTime) };
    if (cursor) await ctx.db.patch(cursor._id, row); else { await ctx.db.insert("reportCursor", row); await ctx.scheduler.runAfter(0, internal.reports.earlier, { cursor: null }); }
    if (news.length === 200) await ctx.scheduler.runAfter(0, internal.reports.count, {});
  },
});
/** After the time zone changed: counts the team's history again, up to what `count` had reached then. The old count goes when this one is ready. */
export const again = internalMutation({
  args: { team: v.id("teams"), round: v.number(), upTo: v.number(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const state = await stateOf(ctx, a.team);
    if (!state || state.round !== a.round) return;
    const p = await ctx.db.query("happenings").withIndex("by_team", (q) => q.eq("team", a.team)).paginate({ cursor: a.cursor, numItems: 200 });
    await add(ctx, p.page.filter((h) => h._creationTime <= a.upTo).map((h) => ({ state, h })));
    if (!p.isDone) { await ctx.scheduler.runAfter(0, internal.reports.again, { ...a, cursor: p.continueCursor }); return; }
    await ctx.db.patch(state._id, { again: undefined });
    await ctx.scheduler.runAfter(0, internal.reports.drop, { team: a.team, round: a.round });
  },
});
export const drop = internalMutation({
  args: { team: v.id("teams"), round: v.number() },
  handler: async (ctx, a) => { const l = await ctx.db.query("reportCounts").withIndex("by_kind", (q) => q.eq("team", a.team).lt("round", a.round)).take(1000); for (const r of l) await ctx.db.delete(r._id); if (l.length === 1000) await ctx.scheduler.runAfter(0, internal.reports.drop, a); },
});
/** The time zone of the team's days, for visits and reports. Earlier visits stay in the days they were counted in. */
export const setZone = internalMutation({
  args: { token: v.string(), team: v.id("teams"), zone: v.string() },
  handler: async (ctx, a) => { const { team, user } = await member(ctx, a.token, a.team, "admin"); await useZone(ctx, team._id, a.zone); await note(ctx, `Set the team’s time zone to ${a.zone}`, { team: team._id, user: user._id }); },
});

/** How often a kind happened, day by day. */
export async function countsOf(ctx: Ctx, state: State | null, kind: string, about: string, from: string, to: string) {
  return state ? await ctx.db.query("reportCounts").withIndex("by_kind", (q) => q.eq("team", state.team).eq("round", state.round).eq("kind", kind).eq("about", about).gte("day", from).lte("day", to)).take(800) : [];
}
export const sumOf = (l: { n: number }[]) => l.reduce((n, r) => n + r.n, 0);
const both = async (ctx: Ctx, s: State | null, kind: string, p: Period, about = "") => { const l = await countsOf(ctx, s, kind, about, p.before.from, p.to); return { n: sumOf(l.filter((r) => r.day >= p.from)), before: sumOf(l.filter((r) => r.day < p.from)) }; };
/** A kind by what it was about: a form, a segment, a stage. */
async function byAbout(ctx: Ctx, s: State | null, kind: string, p: { from: string; to: string }) {
  const by = new Map<string, number>(), l = s ? await ctx.db.query("reportCounts").withIndex("by_day", (q) => q.eq("team", s.team).eq("round", s.round).eq("kind", kind).gte("day", p.from).lte("day", p.to)).order("desc").take(5000) : [];
  for (const r of l) if (r.about) by.set(r.about, (by.get(r.about) ?? 0) + r.n);
  return by;
}
/** Weeks from the first day on. The last may have fewer days, and says how many. */
const weeks = (p: Period, l: { day: string; n: number }[]) => Array.from({ length: Math.ceil(p.days / 7) }, (_, i) => { const from = addDays(p.from, i * 7), last = addDays(from, 6), to = last > p.to ? p.to : last; return { from, to, days: Math.round((Date.parse(to) - Date.parse(from)) / DAY) + 1, n: sumOf(l.filter((r) => r.day >= from && r.day <= to)) }; });

// Reading

const asked = { ...who, ...dates };
/** The dates, the time zone, and up to when everything was counted. Every report says these. */
export type Frame = Period & { countedTo: number | null; /** The time zone changed, and the history is being counted again: numbers are still growing. */ counting: boolean };
async function frame(ctx: Ctx, team: Id<"teams">, a: { from?: string; to?: string }) {
  const state = await stateOf(ctx, team), cursor = await ctx.db.query("reportCursor").first();
  return { state, period: { ...periodOf(state, a), countedTo: cursor?.ran ?? null, counting: state?.again ?? false } satisfies Frame };
}
const MOST_DEALS = 1000;
async function closedIn(ctx: Ctx, team: Id<"teams">, state: "won" | "lost", p: { from: string; to: string }, zone: string) {
  return await ctx.db.query("reportDeals").withIndex("by_state", (q) => q.eq("team", team).eq("state", state).gte("at", startOf(p.from, zone)).lt("at", startOf(addDays(p.to, 1), zone))).order("desc").take(MOST_DEALS);
}
/** One sum for each currency, the largest first. They are never added together. */
const money = (l: Doc<"reportDeals">[]) => { const by = new Map<string, number>(); for (const d of l) if (d.amount) by.set(d.amount.currency, (by.get(d.amount.currency) ?? 0) + d.amount.amount); return [...by].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => b.amount - a.amount); };
const round1 = (n: number) => Math.round(n * 10) / 10, share = (n: number, of: number) => (of ? round1((n / of) * 100) : null);
const linked = async (ctx: Ctx, team: Id<"teams">, p: "livoform" | "meetrao") => Boolean(await ctx.db.query("partners").withIndex("by_team", (q) => q.eq("team", team).eq("partner", p)).first());
/** May this token read tests too? An API key can have one permission without the other. */
export const seesTests = async (ctx: Ctx, token: string, team: Id<"teams">) => await caller(ctx, token, team, "runs:read").then(() => true, () => false);
/** Called when a test is finished. */
export async function tested(ctx: MutationCtx, r: Doc<"runs">) {
  const row = { team: r.team, uuid: r.uuid, host: r.host, date: r.date, finishedAt: r.updatedAt, score: r.score, full: r.score !== undefined && r.kind !== "quick" && !r.condition && !r.retest && (r.side ?? 0) === 0 }, old = await ctx.db.query("reportTests").withIndex("by_uuid", (q) => q.eq("uuid", r.uuid)).first();
  if (old) await ctx.db.patch(old._id, row); else await ctx.db.insert("reportTests", row);
}
/** Called when someone deletes a test. */
export async function untested(ctx: MutationCtx, uuid: string) { const old = await ctx.db.query("reportTests").withIndex("by_uuid", (q) => q.eq("uuid", uuid)).first(); if (old) await ctx.db.delete(old._id); }
/** Once, for the tests from before reports existed: ten at a time, because a test is large. */
export const earlier = internalMutation({
  args: { cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, a) => {
    const p = await ctx.db.query("runs").paginate({ cursor: a.cursor, numItems: 10 });
    for (const r of p.page) if (r.status === "finished" && !r.deletedAt) await tested(ctx, r);
    if (!p.isDone) await ctx.scheduler.runAfter(100, internal.reports.earlier, { cursor: p.continueCursor });
  },
});
/** The newest full test, and the one of the same website before it. */
export async function latestGrade(ctx: Ctx, team: Id<"teams">, until = Number.MAX_SAFE_INTEGER) {
  const l = await ctx.db.query("reportTests").withIndex("by_full", (q) => q.eq("team", team).eq("full", true).lt("date", until)).order("desc").take(100), [last] = l, old = last && l.slice(1).find((r) => r.host === last.host);
  return last ? { host: last.host, score: last.score!, at: last.date, uuid: last.uuid, before: old?.score ?? null } : null;
}

/** Six numbers, the way from a visit to a won deal, and new people each week. */
export const overview = internalQuery({
  args: asked,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, { state, period } = await frame(ctx, t, a), { before, zone } = period;
    const [people, imported, answers, meetings, clicks, deals, visits, visitsThen, won, wonThen, forms, calendar, added] = await Promise.all([
      both(ctx, state, "person.added", period), both(ctx, state, "person.added", period, "import"), both(ctx, state, "form.filled", period), both(ctx, state, "meeting.booked", period), both(ctx, state, "email.clicked", period), both(ctx, state, "deal.added", period),
      visitsIn(ctx, t, period.from, period.to), visitsIn(ctx, t, before.from, before.to), closedIn(ctx, t, "won", period, zone), closedIn(ctx, t, "won", before, zone), linked(ctx, t, "livoform"), linked(ctx, t, "meetrao"), countsOf(ctx, state, "person.added", "", period.from, period.to),
    ]);
    const grade = (await seesTests(ctx, a.token, t)) ? await latestGrade(ctx, t, startOf(addDays(period.to, 1), zone)) : null;
    // A part that isn't connected is left out, so nobody reads a zero as a bad result.
    const steps = [{ id: "visits", n: visits }, { id: "answers", n: forms ? answers.n : null }, { id: "meetings", n: calendar ? meetings.n : null }, { id: "deals", n: deals.n }, { id: "won", n: won.length }].filter((s): s is { id: string; n: number } => s.n !== null);
    return {
      period,
      people: { ...people, /** How many of them came in with an import. */ imported: imported.n }, visits: visits === null ? null : { n: visits, before: visitsThen ?? 0 }, answers: forms ? answers : null, meetings: calendar ? meetings : null, /** Clicks, not people. */ clicks,
      won: { n: won.length, before: wonThen.length, atLeast: won.length === MOST_DEALS, money: money(won) }, grade,
      /** Each step counts what happened in these dates, not the same people. `share` is a percentage of the step before, null when that was zero. `small`: too few for the share to say much. */
      funnel: steps.map((s, i) => ({ ...s, share: i ? share(s.n, steps[i - 1]!.n) : null, small: i > 0 && steps[i - 1]!.n < SMALL })),
      weeks: weeks(period, added),
    };
  },
});

/** Campaigns that began in these dates, which forms get answers, clicks each week, and which segments grow. */
export const marketing = internalQuery({
  args: asked,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, { state, period } = await frame(ctx, t, a), from = startOf(period.from, period.zone), to = startOf(addDays(period.to, 1), period.zone);
    const sent = (await ctx.db.query("campaigns").withIndex("by_team", (q) => q.eq("team", t)).order("desc").take(500)).filter((c) => c.startedAt !== undefined && c.startedAt >= from && c.startedAt < to).sort((x, y) => y.startedAt! - x.startedAt!);
    const [byForm, joined, left, clicks, forms, segments] = await Promise.all([
      byAbout(ctx, state, "form.filled", period), byAbout(ctx, state, "segment.joined", period), byAbout(ctx, state, "segment.left", period), countsOf(ctx, state, "email.clicked", "", period.from, period.to),
      ctx.db.query("forms").withIndex("by_team", (q) => q.eq("team", t)).take(200), ctx.db.query("segments").withIndex("by_team", (q) => q.eq("team", t).eq("deletedAt", undefined)).take(200),
    ]);
    return {
      period,
      /** Counted since each was sent, also after these dates. Percentages are of those delivered. */
      campaigns: sent.slice(0, 50).map((c) => ({ id: c._id as string, name: c.name, state: c.state, at: c.startedAt!, ...c.counts, clickedShare: share(c.counts.clicked, c.counts.delivered), stoppedShare: share(c.counts.stopped, c.counts.delivered), small: c.counts.delivered < SMALL })),
      campaignsTotal: sent.length, forms: (await linked(ctx, t, "livoform")) || byForm.size ? [...byForm].map(([id, n]) => ({ id, title: forms.find((f) => f.form === id)?.title ?? "A form you no longer follow", n })).sort((x, y) => y.n - x.n).slice(0, 20) : null,
      clicks: weeks(period, clicks),
      segments: segments.map((s) => ({ id: s._id as string, name: s.name, people: s.tally.all ?? 0, joined: joined.get(s._id) ?? 0, left: left.get(s._id) ?? 0 })).map((s) => ({ ...s, grew: s.joined - s.left })).filter((s) => s.joined || s.left).sort((x, y) => y.grew - x.grew).slice(0, 20),
    };
  },
});

export const dealsIn = internalQuery({
  args: asked,
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), t = team._id, { period } = await frame(ctx, t, a), [won, lost, wonThen, lostThen] = await Promise.all([closedIn(ctx, t, "won", period, period.zone), closedIn(ctx, t, "lost", period, period.zone), closedIn(ctx, t, "won", period.before, period.zone), closedIn(ctx, t, "lost", period.before, period.zone)]);
    const took = won.flatMap((d) => (d.addedAt !== undefined && d.addedAt <= d.at ? [(d.at - d.addedAt) / DAY] : [])).sort((x, y) => x - y), paid = won.filter((d) => d.amount), months = new Map<string, Doc<"reportDeals">[]>();
    for (let m = period.from.slice(0, 7); m <= period.to.slice(0, 7); m = addDays(`${m}-28`, 7).slice(0, 7)) months.set(m, []);
    for (const d of won) months.get(dayOf(d.at, period.zone).slice(0, 7))?.push(d);
    const closed = won.length + lost.length, then = wonThen.length + lostThen.length;
    return {
      period, won: won.slice(0, 200).map((d) => ({ deal: d.deal, amount: d.amount ?? null })), lost: lost.slice(0, 200).map((d) => d.deal),
      numbers: {
        won: won.length, lost: lost.length, atLeast: won.length === MOST_DEALS || lost.length === MOST_DEALS, money: money(won),
        /** Won, of all that were won or lost. */ winRate: { n: share(won.length, closed), before: share(wonThen.length, then), of: closed, small: closed < SMALL },
        /** For each currency, over the deals that had an amount when they were won. */ average: money(paid).map((m) => { const n = paid.filter((d) => d.amount!.currency === m.currency).length; return { currency: m.currency, amount: Math.round((m.amount / n) * 100) / 100, of: n }; }),
        /** The middle one of the deals that climbOS saw from the start. */ daysToWin: took.length ? { n: round1(took.length % 2 ? took[(took.length - 1) / 2]! : (took[took.length / 2 - 1]! + took[took.length / 2]!) / 2), of: took.length, small: took.length < SMALL } : null,
      },
      months: [...months].map(([month, l]) => ({ month, n: l.length, money: money(l) })),
    };
  },
});
type Numbers = { won: number; lost: number; atLeast: boolean; money: { currency: string; amount: number }[]; winRate: { n: number | null; before: number | null; of: number; small: boolean }; average: { currency: string; amount: number; of: number }[]; daysToWin: { n: number; of: number; small: boolean } | null };
type Sales = {
  period: Frame; numbers: Numbers; months: { month: string; n: number; money: { currency: string; amount: number }[] }[];
  /** Null when the CRM doesn't answer. `problem` says why. */ open: { stage: string | null; label: string; n: number; /** As the CRM adds it up, whatever the currencies. */ amount: number }[] | null; owners: { name: string; n: number; money: { currency: string; amount: number }[] }[] | null; reasons: { text: string; n: number }[] | null; /** Lost deals without a reason. */ unsaid: number; problem: string | null;
};
/** Open deals by stage as they are now, and what was won and lost in these dates. The open deals, the owners and the reasons come from the CRM; the rest is there without it. */
export const sales = internalAction({
  args: asked,
  handler: async (ctx, a): Promise<Sales> => {
    const d: { period: Frame; numbers: Numbers; months: Sales["months"]; won: { deal: string; amount: { currency: string; amount: number } | null }[]; lost: string[] } = await ctx.runQuery(internal.reports.dealsIn, a), base = { period: d.period, numbers: d.numbers, months: d.months };
    try {
      const { crm, team } = await enter(ctx, a, false), [fields, totals, won, notes, names] = await Promise.all([crm.fields("deal"), crm.totals("deal", "stage", "amount"), d.won.length ? crm.get("deal", d.won.map((x) => x.deal)) : [], d.lost.length ? notesOn(crm, startOf(d.period.from, d.period.zone)) : [], ctx.runQuery(internal.crm.people, { team })]);
      const stages = fields.find((f) => f.key === "stage")?.choices ?? [], open = [...stages.filter((s) => !isWon(s.value, s.label) && !isLost(s.value, s.label)).map((s) => ({ stage: s.value as string | null, label: s.label })), { stage: null, label: "No stage" }].flatMap((s) => { const t = totals.find((x) => x.value === s.stage); return t || s.stage !== null ? [{ ...s, n: t?.count ?? 0, amount: t?.sum ?? 0 }] : []; });
      const by = new Map<string, { name: string; n: number; money: Map<string, number> }>(), why = new Map<string, { text: string; n: number }>(), lost = new Set(d.lost), said = new Set<string>();
      for (const w of d.won) {
        const owner = (won.find((i) => i.id === w.deal)?.values as Values | undefined)?.owner, id = typeof owner === "string" ? owner : "", o = by.get(id) ?? { name: id ? (names.find((p: { id: string }) => p.id === id)?.name ?? "Someone who left") : "Nobody", n: 0, money: new Map() };
        o.n++; if (w.amount) o.money.set(w.amount.currency, (o.money.get(w.amount.currency) ?? 0) + w.amount.amount); by.set(id, o);
      }
      for (const x of notes) for (const r of x.about) if (lost.has(r) && !said.has(r) && x.text) { said.add(r); const key = x.text.toLowerCase(), y = why.get(key) ?? { text: x.text, n: 0 }; y.n++; why.set(key, y); }
      return { ...base, open, owners: [...by.values()].map((o) => ({ name: o.name, n: o.n, money: [...o.money].map(([currency, amount]) => ({ currency, amount })) })).sort((x, y) => y.n - x.n), reasons: [...why.values()].sort((x, y) => y.n - x.n).slice(0, 10), unsaid: d.lost.length - said.size, problem: null };
    } catch { return { ...base, open: null, owners: null, reasons: null, unsaid: 0, problem: "Your customer list isn’t answering, so open deals, owners and reasons are missing." }; }
  },
});
/** The board asks why a deal was lost and keeps the answer as a note with this title. The newest 200 since then. */
const notesOn = async (crm: Crm, since: number) => (await crm.list("note", { filter: { match: "all", rules: [{ field: "title", op: "is", value: "Why it was lost" }, { field: "createdAt", op: "after", value: new Date(since).toISOString() }] }, sort: { field: "createdAt", down: true }, limit: 200 })).items.map((i) => ({ about: i.about.filter((r) => r.kind === "deal").map((r) => idIn(r)!), text: String(i.values.body ?? "").replace(/\s+/g, " ").trim().slice(0, 140) }));

const AROUND = 14;
/** One website: its grade over time, its open problems now, and whether the fixes of these dates worked. Without `host`, the one tested last. */
export const website = internalQuery({
  args: { ...asked, host: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "runs:read"), t = team._id, { period } = await frame(ctx, t, a), from = startOf(period.from, period.zone), to = startOf(addDays(period.to, 1), period.zone), today = dayOf(Date.now(), period.zone);
    const tests = await ctx.db.query("reportTests").withIndex("by_full", (q) => q.eq("team", t).eq("full", true)).order("desc").take(1000), sites = await ctx.db.query("trafficSites").withIndex("by_team", (q) => q.eq("team", t)).take(20), hosts = [...new Set([...tests, ...sites].map((x) => bareHost(x.host)))].slice(0, 50), host = a.host ? bareHost(a.host) : hosts[0];
    if (!host) return { period, hosts, host: null, grades: [], problems: [], fixes: [] };
    const rows = (await Promise.all([host, `www.${host}`].map((h) => ctx.db.query("problems").withIndex("by_site", (q) => q.eq("team", t).eq("host", h)).take(500)))).flat(), moves = (await Promise.all([host, `www.${host}`].map((h) => ctx.db.query("moves").withIndex("by_site", (q) => q.eq("team", t).eq("host", h)).order("desc").take(300)))).flat();
    const site = sites.find((s) => s.host === host), open = new Map<string, number>(), done = rows.flatMap((p) => {
      // A person's word that it's fixed isn't a result: it stays "said" until a test looked.
      const m = moves.find((x) => x.problem === p.key && x.state === "done"), at = p.state === "fixed" ? p.changed : m?.changed;
      const result = p.state === "fixed" ? (p.how === "measured" ? ("worked" as const) : m?.result === "unseen" || p.missed > 0 ? ("unseen" as const) : ("said" as const)) : m?.result === "still" || p.back ? ("still" as const) : m?.result === "unseen" ? ("unseen" as const) : null;
      return at !== undefined && result && at >= from && at < to ? [{ p, at, result }] : [];
    }).sort((x, y) => y.at - x.at).slice(0, 20);
    for (const p of rows) if (p.state === "open") open.set(p.severity, (open.get(p.severity) ?? 0) + 1);
    const fixes = [];
    for (const { p, at, result } of done) {
      const day = dayOf(at, period.zone), end = addDays(day, AROUND), pages = site ? ((await ctx.db.query("trafficProblems").withIndex("by_host", (q) => q.eq("team", t).eq("host", host).eq("problem", p.key)).unique())?.pages ?? []).slice(0, 3) : [];
      const around = await Promise.all(pages.map(async (page) => ({ then: await totalsOf(ctx, site!._id, page, addDays(day, -AROUND), addDays(day, -1)), now: await totalsOf(ctx, site!._id, page, addDays(day, 1), end) }))), before = around.reduce((n, x) => n + x.then.views, 0), after = around.reduce((n, x) => n + x.now.views, 0);
      fixes.push({ problem: p.key, title: p.title, severity: p.severity, at, result, /** How often the pages with the problem were seen in the 14 days before and after that day. More or fewer visits don't prove the fix did it. */ visits: pages.length ? { pages, before, after, /** The 14 days after aren't over. */ unfinished: end >= today, small: before < SMALL || after < SMALL } : null });
    }
    return { period, hosts, host, grades: tests.filter((r) => bareHost(r.host) === host && r.date >= from && r.date < to).map((r) => ({ uuid: r.uuid, score: r.score!, at: r.date })).reverse(), problems: ["critical", "high", "medium", "low"].map((severity) => ({ severity, n: open.get(severity) ?? 0 })), fixes };
  },
});
const tab = v.union(v.literal("overview"), v.literal("marketing"), v.literal("sales"), v.literal("website"));
/** One tab as CSV, with the dates and the time zone on top. */
export const exportTab = internalAction({
  args: { ...asked, tab, host: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ name: string; csv: string }> => {
    const { tab: which, host, ...base } = a, out: (string | number | null)[][] = [];
    const cash = (l: { currency: string; amount: number }[]) => l.map((m) => `${m.amount} ${m.currency}`).join(" + "), iso = (at: number) => new Date(at).toISOString().slice(0, 10), block = (title: string, head: string[], rows: (string | number | null)[][]) => { out.push([], [title], head, ...(rows.length ? rows : [["Nothing in these dates."]])); };
    let p: Frame;
    if (which === "overview") {
      const r = await ctx.runQuery(internal.reports.overview, base); p = r.period;
      block("Totals", ["What", "In these dates", "The same number of days before"], [["New people", r.people.n, r.people.before], ["Of them imported", r.people.imported, null], ...(r.visits ? [["Visits", r.visits.n, r.visits.before]] : []), ...(r.answers ? [["Form answers", r.answers.n, r.answers.before]] : []), ...(r.meetings ? [["Meetings booked", r.meetings.n, r.meetings.before]] : []), ["Clicks in emails", r.clicks.n, r.clicks.before], ["Deals won", r.won.n, r.won.before], ["Won amount", cash(r.won.money), null]]);
      block("From a visit to a won deal", ["Step", "Number", "Percent of the step before"], r.funnel.map((s: { id: string; n: number; share: number | null }) => [{ visits: "Visits", answers: "Form answers", meetings: "Meetings", deals: "Deals", won: "Won" }[s.id] ?? s.id, s.n, s.share]));
      block("New people each week", ["From", "To", "People"], r.weeks.map((w: { from: string; to: string; n: number }) => [w.from, w.to, w.n]));
    } else if (which === "marketing") {
      const r = await ctx.runQuery(internal.reports.marketing, base); p = r.period;
      block("Campaigns", ["Campaign", "Sent on", "Sent", "Delivered", "Clicked", "Unsubscribed", "Bounced"], r.campaigns.map((c: { name: string; at: number; sent: number; delivered: number; clicked: number; stopped: number; bounced: number }) => [c.name, iso(c.at), c.sent, c.delivered, c.clicked, c.stopped, c.bounced]));
      block("Form answers", ["Form", "Answers"], (r.forms ?? []).map((f: { title: string; n: number }) => [f.title, f.n]));
      block("Clicks each week", ["From", "To", "Clicks"], r.clicks.map((w: { from: string; to: string; n: number }) => [w.from, w.to, w.n]));
      block("Segments", ["Segment", "People now", "Joined", "Left"], r.segments.map((s: { name: string; people: number; joined: number; left: number }) => [s.name, s.people, s.joined, s.left]));
    } else if (which === "sales") {
      const r: Sales = await ctx.runAction(internal.reports.sales, base); p = r.period;
      block("Totals", ["What", "Number"], [["Deals won", r.numbers.won], ["Deals lost", r.numbers.lost], ["Percent won", r.numbers.winRate.n], ["Won amount", cash(r.numbers.money)], ["Days to win (the middle one)", r.numbers.daysToWin?.n ?? null]]);
      if (r.problem) out.push([], [r.problem]);
      if (r.open) block("Open deals now", ["Stage", "Deals", "Amount"], r.open.map((s) => [s.label, s.n, s.amount]));
      if (r.owners) block("Who won what", ["Name", "Deals", "Amount"], r.owners.map((o) => [o.name, o.n, cash(o.money)]));
      if (r.reasons) block("Why deals were lost", ["Reason", "Deals"], r.reasons.map((x) => [x.text, x.n]));
      block("Won each month", ["Month", "Deals", "Amount"], r.months.map((m) => [m.month, m.n, cash(m.money)]));
    } else {
      const r = await ctx.runQuery(internal.reports.website, { ...base, host }); p = r.period;
      block(`Grade of ${r.host ?? "your website"}`, ["Date", "Points of 100"], r.grades.map((g) => [iso(g.at), g.score]));
      block("Open problems now", ["How bad", "Problems"], r.problems.map((x) => [x.severity, x.n]));
      block("Did the fixes work?", ["Problem", "Date", "Result", "Views in the 14 days before", "Views in the 14 days after"], r.fixes.map((f) => [f.title, iso(f.at), { worked: "It worked", unseen: "Not seen again", still: "Still there", said: "Marked as fixed, not tested yet" }[f.result], f.visits?.before ?? null, f.visits?.after ?? null]));
    }
    return { name: `climbOS ${which} ${p.from} to ${p.to}.csv`, csv: csv([[`From ${p.from} to ${p.to}, time zone ${p.zone}${p.unfinished ? ", today isn’t over" : ""}`], ...out].map((r) => r.map((x) => (x === null ? "" : String(x))))) };
  },
});
