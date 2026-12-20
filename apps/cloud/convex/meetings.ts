// Meetings from Meetrao. A booking is kept first, compared with what we knew, and goes into the history of its person as soon as the CRM answers.
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { acting, caller } from "./access";
import { meet } from "./consent";
import { openCrm } from "./crmLink";
import { happen } from "./happenings";
import { DAY, fail, isEmail, MINUTE, normEmail } from "./lib";
import * as meetrao from "./partner/meetrao";
import { enter, job, later, linkOf, personFor, problemOf, told } from "./partners";

const who = { token: v.string(), team: v.id("teams") }, reader = { token: v.string(), team: v.union(v.id("teams"), v.null()) };
const booking = v.object({
  id: v.string(), reference: v.string(), type: v.string(), minutes: v.number(), startsAt: v.number(), endsAt: v.number(), cancelled: v.boolean(), name: v.string(), email: v.string(), zone: v.string(), place: v.string(), url: v.optional(v.string()), rsvp: v.string(),
  answers: v.array(v.object({ question: v.string(), value: v.string() })), createdAt: v.optional(v.number()),
});

/** What people can book, with the link to send them. Meetrao has no way to fill in someone's name in a link, and its API doesn't say where the page is, so without the page's address there is no link. */
export const types = internalAction({
  args: reader,
  handler: async (ctx, a): Promise<(meetrao.MeetingType & { link: string | null })[]> => { const { door } = await enter(ctx, a, "meetrao", "read"); return (await told(meetrao.types(door))).map((t) => ({ ...t, link: door.page && t.on && t.slug ? `${door.page}/${encodeURIComponent(t.slug)}` : null })); },
});

/** Everything from yesterday on, again each time: a booking that moved or was cancelled has no date of its own to ask by. The first time it goes back 30 days. */
export const sync = internalAction({
  args: { team: v.id("teams"), from: v.optional(v.number()), began: v.optional(v.number()) },
  handler: async (ctx, a): Promise<null> => {
    await job(ctx, a.team, "meetrao", async (door) => {
      const now = Date.now(), began = a.began ?? now, page = await meetrao.bookings(door, a.from ?? (door.seenTo ? Math.min(door.seenTo, now) - DAY : now - 30 * DAY), began + 400 * DAY);
      await ctx.runMutation(internal.meetings.keep, { team: a.team, list: page.items, asOf: now });
      if (page.next) await ctx.scheduler.runAfter(500, internal.meetings.sync, { team: a.team, from: page.next, began });
      else await ctx.runMutation(internal.partners.seen, { link: door.id, to: began });
    });
    return null;
  },
});
export const keep = internalMutation({
  args: { team: v.id("teams"), list: v.array(booking), /** When Meetrao said it. */ asOf: v.number(), /** A message that this one moved. */ changed: v.optional(v.boolean()) },
  handler: async (ctx, a) => {
    const l = await linkOf(ctx, a.team, "meetrao");
    if (!l) return;
    let news = false;
    for (const b of a.list) {
      const old = await ctx.db.query("meetings").withIndex("by_booking", (q) => q.eq("team", a.team).eq("booking", b.id)).unique();
      // An answer read before a webhook came in may be stored after it.
      if (old && old.asOf > a.asOf) continue;
      const { id, cancelled, answers, createdAt, ...rest } = b, state = cancelled ? ("cancelled" as const) : ("booked" as const), made = createdAt ?? old?.createdAt ?? a.asOf, todo = [...(old?.todo ?? [])], key = `meeting:${id}`;
      const moved = old ? old.startsAt !== b.startsAt : Boolean(a.changed), moves = (old?.moves ?? 0) + (moved ? 1 : 0);
      if (!old) todo.push({ kind: "meeting.booked", title: `Booked ${b.type}`, key: `${key}:booked`, at: made, earlier: made < l.createdAt });
      if (moved) todo.push({ kind: "meeting.moved", title: `Moved ${b.type}`, key: `${key}:moved:${moves}:${b.startsAt}`, at: a.asOf, ...(old ? { from: old.startsAt } : {}), earlier: false });
      if (cancelled && old?.state !== "cancelled") todo.push({ kind: "meeting.cancelled", title: `Cancelled ${b.type}`, key: `${key}:cancelled`, at: a.asOf, earlier: !old && made < l.createdAt });
      const has = todo.length > (old?.todo.length ?? 0), row = { ...rest, state, answers: JSON.stringify(answers), moves, todo, asOf: a.asOf, createdAt: made, ...(moved ? { outcome: undefined } : {}), ...(has ? { next: Date.now(), tries: 0, problem: undefined } : {}) };
      if (old) await ctx.db.patch(old._id, { ...row, url: b.url }); else await ctx.db.insert("meetings", { team: a.team, booking: id, ...row, tries: 0 });
      news ||= has;
    }
    if (news) await ctx.scheduler.runAfter(0, internal.meetings.settle, { team: a.team });
  },
});

const LOT = 25;
export const take = internalMutation({
  args: { team: v.id("teams") },
  handler: async (ctx, { team }) => {
    const now = Date.now(), l = await ctx.db.query("meetings").withIndex("by_team_next", (q) => q.eq("team", team).gt("next", 0).lte("next", now)).take(LOT);
    for (const m of l) await ctx.db.patch(m._id, { next: now + 10 * MINUTE, tries: m.tries + 1 });
    return { list: l.map((m) => ({ id: m._id, name: m.name, email: m.email })), more: l.length === LOT };
  },
});
export const settle = internalAction({
  args: { team: v.id("teams") },
  handler: async (ctx, { team }): Promise<null> => {
    const { list, more }: { list: { id: Id<"meetings">; name: string; email: string }[]; more: boolean } = await ctx.runMutation(internal.meetings.take, { team });
    let down = "";
    const crm = list.length ? await openCrm(ctx, team).catch((e) => { down = problemOf(e)?.message ?? "The CRM didn’t answer."; return null; }) : null;
    for (const m of list) {
      if (!crm || down) { await ctx.runMutation(internal.meetings.wait, { id: m.id, problem: down }); continue; }
      try {
        // Without a usable address the booking still shows, and goes into the history without a person.
        const p = isEmail(normEmail(m.email)) ? await personFor(crm, [], { email: m.email, name: m.name, values: {} }) : null;
        await ctx.runMutation(internal.meetings.done, { id: m.id, person: p?.id, company: p?.company });
      } catch (e) {
        const p = problemOf(e);
        if (!p) console.error("meeting", e instanceof Error ? e.message : "");
        if (p?.code === "crm_offline") down = p.message;
        await ctx.runMutation(internal.meetings.wait, { id: m.id, problem: p?.message ?? "climbOS had a problem with this booking. It tries again by itself." });
      }
    }
    if (more && !down) await ctx.scheduler.runAfter(0, internal.meetings.settle, { team });
    return null;
  },
});
export const wait = internalMutation({ args: { id: v.id("meetings"), problem: v.string() }, handler: async (ctx, a) => { const m = await ctx.db.get(a.id); if (m?.todo.length) await ctx.db.patch(m._id, { next: later(m.tries), problem: a.problem }); } });
export const done = internalMutation({
  args: { id: v.id("meetings"), person: v.optional(v.string()), company: v.optional(v.string()) },
  handler: async (ctx, a) => {
    const m = await ctx.db.get(a.id);
    if (!m) return;
    if (a.person) await meet(ctx, m.team, m.email, `Booked ${m.type}`, a.person);
    for (const e of m.todo) await happen(ctx, m.team, { kind: e.kind, title: e.title, key: e.key, at: e.at, person: a.person, company: a.company, email: normEmail(m.email) || undefined, about: m.type, data: { booking: m.booking, type: m.type, startsAt: m.startsAt, ...(e.from ? { from: e.from } : {}), ...(e.earlier ? { earlier: true } : {}) } });
    await ctx.db.patch(m._id, { person: a.person, todo: [], next: undefined, problem: undefined });
  },
});

const shown = (m: Doc<"meetings">) => ({
  id: m.booking, reference: m.reference, type: m.type, minutes: m.minutes, startsAt: m.startsAt, endsAt: m.endsAt, state: m.state, outcome: m.outcome ?? null, name: m.name, email: m.email, zone: m.zone, place: m.place, url: m.url ?? null, rsvp: m.rsvp, moves: m.moves,
  answers: JSON.parse(m.answers) as { question: string; value: string }[], person: m.person ?? null, problem: m.problem ?? null, /** Over, and nobody said yet whether they came. */ open: m.state === "booked" && !m.outcome && m.endsAt < Date.now(),
});
/** upcoming: the next first. past: the latest first. open: over in the last 60 days without an outcome. `after` is the `startsAt` of the last one shown. */
export const list = internalQuery({
  args: { ...reader, when: v.union(v.literal("upcoming"), v.literal("past"), v.literal("open")), person: v.optional(v.string()), after: v.optional(v.number()), most: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const { team } = await caller(ctx, a.token, a.team, "crm:read"), now = Date.now(), most = Math.min(Math.max(a.most ?? 50, 1), 100), q = ctx.db.query("meetings");
    const rows = (from: number, to: number) => (a.person ? q.withIndex("by_person", (x) => x.eq("team", team._id).eq("person", a.person).gt("startsAt", from).lt("startsAt", to)) : q.withIndex("by_start", (x) => x.eq("team", team._id).gt("startsAt", from).lt("startsAt", to)));
    if (a.when === "open") { const l = (await rows(now - 60 * DAY, a.after ?? now).order("desc").take(1000)).map(shown).filter((m) => m.open); return { items: l.slice(0, most), next: l.length > most ? l[most - 1]!.startsAt : null }; }
    const found = await (a.when === "upcoming" ? rows(a.after ?? now - 1, Number.MAX_SAFE_INTEGER).order("asc") : rows(0, a.after ?? now).order("desc")).take(most + 1);
    return { items: found.slice(0, most).map(shown), next: found.length > most ? found[most - 1]!.startsAt : null };
  },
});
export const get = internalQuery({
  args: { ...reader, id: v.string() },
  handler: async (ctx, a) => { const { team } = await caller(ctx, a.token, a.team, "crm:read"), m = await ctx.db.query("meetings").withIndex("by_booking", (q) => q.eq("team", team._id).eq("booking", a.id)).unique(); if (!m) fail("not_found", "That meeting isn’t here."); return shown(m); },
});
/** Whether they came. Meetrao doesn't know, so a person says it. */
export const mark = internalMutation({
  args: { ...who, id: v.string(), outcome: v.union(v.literal("held"), v.literal("missed")) },
  handler: async (ctx, a) => {
    const { team, user } = await acting(ctx, a.token, a.team, "member", "crm:write"), m = await ctx.db.query("meetings").withIndex("by_booking", (q) => q.eq("team", team._id).eq("booking", a.id)).unique();
    if (!m) fail("not_found", "That meeting isn’t here.");
    if (m.state === "cancelled") fail("invalid", "That meeting was cancelled.");
    if (m.startsAt > Date.now()) fail("invalid", "That meeting hasn’t started yet.");
    if (m.outcome === a.outcome) return;
    await ctx.db.patch(m._id, { outcome: a.outcome });
    await happen(ctx, team._id, { kind: a.outcome === "held" ? "meeting.held" : "meeting.missed", title: a.outcome === "held" ? `Came to ${m.type}` : `Missed ${m.type}`, key: `meeting:${m.booking}:${a.outcome}:${m.startsAt}`, person: m.person, email: m.email || undefined, about: m.type, by: user._id, data: { booking: m.booking, type: m.type, startsAt: m.startsAt } });
  },
});
